// First-boot provisioning files written to the SD card's boot partition by SETUP.html.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { run } from './run.js';
import { COLORS } from '../tilt/colors.js';
import { config } from '../config.js';

const unquote = (s) => s.trim().replace(/^"(.*)"$/, '$1');

/** Parses SETUP.html's wpa_supplicant.conf: first network's ssid/psk and the country line. */
export function parseWpaSupplicant(text) {
  const out = { country: undefined, ssid: undefined, psk: undefined };
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(country|ssid|psk)\s*=(.*)$/);
    if (!m || out[m[1]] !== undefined) continue;
    out[m[1]] = m[1] === 'country' ? m[2].trim().toUpperCase() : unquote(m[2]);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NM_DIR = '/etc/NetworkManager/system-connections';

/**
 * Logs to the console and, when logFile is given, appends to it and flushes it to the SD card.
 * Raspberry Pi OS keeps the journal in RAM only, so without the file a first-boot WiFi problem
 * leaves no trace after a restart; without the flush, a power cut loses the last lines.
 */
function makeLog(logFile) {
  return (level, message, detail = '') => {
    const line = `[wifi] ${message}${detail ? ` ${detail}` : ''}`;
    (level === 'warn' ? console.warn : console.log)(line);
    if (!logFile) return;
    let fd;
    try {
      fd = fs.openSync(logFile, 'a');
      fs.writeSync(fd, `${new Date().toISOString()} ${line}\n`);
      fs.fsyncSync(fd);
    } catch {
      // logging must never stop the import
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
}

/** GLib key-file string escaping (NetworkManager keyfiles), keeping every character of a value. */
const keyfileString = (s) => s
  .replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
  .replace(/ /g, '\\s'); // \s: GKeyFile would otherwise drop leading/trailing spaces

/**
 * A NetworkManager keyfile for a WiFi network that autoconnects and never stops retrying
 * (autoconnect-retries=0; NetworkManager's default blocks it for 5 min after 4 failures).
 * The SSID is written as its bytes, which NetworkManager reads back exactly whatever it contains.
 */
export function wifiKeyfile({ id, ssid, psk, uuid = randomUUID() }) {
  const lines = [
    '[connection]', `id=${keyfileString(id)}`, `uuid=${uuid}`, 'type=wifi',
    'autoconnect=true', 'autoconnect-retries=0', '',
    '[wifi]', 'mode=infrastructure', `ssid=${[...Buffer.from(ssid, 'utf8')].join(';')};`, '',
  ];
  if (psk) lines.push('[wifi-security]', 'key-mgmt=wpa-psk', `psk=${keyfileString(psk)}`, '');
  lines.push('[ipv4]', 'method=auto', '', '[ipv6]', 'addr-gen-mode=default', 'method=auto', '');
  return lines.join('\n');
}

/**
 * wpa_supplicant.conf on the boot partition → a saved NetworkManager WiFi profile; file removed on
 * success. Legacy called `raspi-config nonint do_wifi_ssid_passphrase`, which on NetworkManager
 * systems runs `nmcli device wifi connect` — that fails if NM isn't up yet or hasn't scanned the
 * network seconds after boot, and was never retried. A saved profile autoconnects whenever the
 * network appears.
 *
 * The profile is written as a keyfile and loaded with `nmcli connection load`, so the password is
 * never on a command line (sudo logs command lines to the journal). Connecting is left to
 * NetworkManager's autoconnect: an earlier `nmcli connection up` here cancelled the autoconnect
 * already in progress, and on a slow first boot that could fail the WPA handshake; NetworkManager
 * then asked nmcli for a new password, got none, and blocked autoconnect until the next boot.
 */
export async function importWifi(
  bootDir,
  {
    attempts = 12, retryMs = 10000, connectTimeoutMs = 600000, pollMs = 5000, restartAfterMs = 180000,
    minRestartGapMs = 30000, logFile, exec = run, // exec: tests
  } = {},
) {
  const log = makeLog(logFile);
  const file = path.join(bootDir, 'wpa_supplicant.conf');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  const { country, ssid, psk } = parseWpaSupplicant(text);
  if (!ssid) {
    log('warn', 'wpa_supplicant.conf has no ssid; leaving it in place');
    return false;
  }
  log('info', `importing network "${ssid}"`);

  // Pi OS keeps WiFi rfkill-blocked until a regulatory country is set. SETUP.html always writes
  // country=GB, so only use it when the Pi has no country yet (our images set one).
  if (country && /^[A-Z]{2}$/.test(country)) {
    const current = await exec('raspi-config', ['nonint', 'get_wifi_country'], { sudo: true });
    if (current.code !== 0 || !/^[A-Z]{2}$/.test(current.stdout.trim())) {
      await exec('raspi-config', ['nonint', 'do_wifi_country', country], { sudo: true });
    }
  }
  await exec('rfkill', ['unblock', 'wifi'], { sudo: true });

  const name = `tiltpi-${ssid}`;
  const dest = path.posix.join(NM_DIR, `tiltpi-${ssid.replace(/[^A-Za-z0-9._-]/g, '_')}.nmconnection`);
  for (let i = 1; i <= attempts; i++) {
    const r = await saveProfile(name, ssid, psk, dest, exec);
    if (r.code === 0) {
      log('info', `saved network "${ssid}"`);
      await exec('rm', [file], { sudo: true });
      await waitForWifi(name, ssid, { connectTimeoutMs, pollMs, restartAfterMs, minRestartGapMs, exec, log });
      return true;
    }
    log('warn', `saving network failed (attempt ${i}/${attempts}):`, r.stderr.trim());
    if (i < attempts) await sleep(retryMs);
  }
  return false;
}

/** Replaces any profile of that name with the keyfile (root-only, as NetworkManager requires). */
async function saveProfile(name, ssid, psk, dest, exec) {
  await exec('nmcli', ['connection', 'delete', 'id', name], { sudo: true }); // an older copy
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-wifi-'));
  try {
    const tmp = path.join(dir, 'profile.nmconnection');
    fs.writeFileSync(tmp, wifiKeyfile({ id: name, ssid, psk }), { mode: 0o600 });
    const installed = await exec('install', ['-m', '600', '-o', 'root', '-g', 'root', tmp, dest], { sudo: true });
    if (installed.code !== 0) return installed;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return exec('nmcli', ['connection', 'load', dest], { sudo: true });
}

/**
 * Waits for NetworkManager to autoconnect the profile, restarting NetworkManager (after logging
 * what it reported) when it is stuck. A restart clears an autoconnect block, as the power cycle
 * that used to be needed did; NetworkManager keeps trying after this gives up.
 *
 * Stuck means: not connected for restartAfterMs, or asking for the password. On a Pi 3 B+ first
 * boot, association was rejected a few times (status 16, all-zero BSSID: rejected by the WiFi chip
 * itself, cause not reported); NetworkManager took that for a wrong password
 * and asked for a new one: the desktop showed a password dialog, and after 2 min with no answer
 * NetworkManager gave up on the profile. The password is saved, so a restart is the right answer.
 */
async function waitForWifi(name, ssid, { connectTimeoutMs, pollMs, restartAfterMs, minRestartGapMs, exec, log }) {
  const start = Date.now();
  let lastRestart = start;
  let needAuthPolls = 0;
  for (;;) {
    const state = await exec('nmcli', ['-g', 'GENERAL.STATE', 'connection', 'show', name], { sudo: true });
    if (state.stdout.trim() === 'activated') {
      log('info', `"${ssid}" connected`);
      return true;
    }
    // "connecting (need authentication)" also flashes by at the start of every activation while
    // NetworkManager reads the saved password, so only count it on consecutive polls.
    const devices = await exec('nmcli', ['-t', '-f', 'DEVICE,STATE', 'device'], { sudo: true });
    needAuthPolls = /need auth/.test(devices.stdout) ? needAuthPolls + 1 : 0;
    const now = Date.now();
    if (now - start >= connectTimeoutMs) break;
    const askingForPassword = needAuthPolls >= 2 && now - lastRestart >= minRestartGapMs;
    if (askingForPassword || now - lastRestart >= restartAfterMs) {
      await logDiagnostics(ssid, Math.round((now - start) / 1000), exec, log);
      log('warn', askingForPassword
        ? 'NetworkManager is asking for the saved password; restarting NetworkManager'
        : 'restarting NetworkManager');
      await exec('systemctl', ['restart', 'NetworkManager'], { sudo: true });
      lastRestart = Date.now();
      needAuthPolls = 0;
    }
    await sleep(pollMs);
  }
  await logDiagnostics(ssid, Math.round(connectTimeoutMs / 1000), exec, log);
  log('warn', `"${ssid}" still not connected; NetworkManager keeps trying in the background`);
  return false;
}

async function logDiagnostics(ssid, seconds, exec, log) {
  const radio = await exec('nmcli', ['-t', '-f', 'WIFI-HW,WIFI', 'radio'], { sudo: true });
  const device = await exec('nmcli', ['-t', '-f', 'DEVICE,STATE', 'device'], { sudo: true });
  log('warn', `"${ssid}" not connected after ${seconds} s:`,
    `radio ${radio.stdout.trim()} | ${device.stdout.trim().replace(/\n/g, ' ')}`);
  const journal = await exec('journalctl', [
    '-u', 'NetworkManager', '-u', 'wpa_supplicant', '-n', '25', '-o', 'short-monotonic', '--no-pager',
  ], { sudo: true });
  for (const line of journal.stdout.trim().split('\n').filter(Boolean)) log('warn', '  |', line);
}

/**
 * Timezone/Locale from the first cloud_log_<color>.json that has them (SETUP.html adds the
 * browser's), without consuming the file.
 */
export function peekCloudLogSetup(bootDir) {
  for (const color of COLORS.map((c) => c.toLowerCase())) {
    try {
      const { Timezone, Locale } = JSON.parse(fs.readFileSync(path.join(bootDir, `cloud_log_${color}.json`), 'utf8'));
      if (Timezone || Locale) return { Timezone, Locale };
    } catch {
      // missing or unreadable: try the next color
    }
  }
  return {};
}

/** Reads and deletes every cloud_log_<color>.json present. Returns their parsed contents. */
export async function takeCloudLogFiles(bootDir) {
  const found = [];
  for (const color of COLORS.map((c) => c.toLowerCase())) {
    const file = path.join(bootDir, `cloud_log_${color}.json`);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    found.push(data);
    if (config.dryRun) fs.rmSync(file, { force: true }); // dev: the file is in a local folder
    else await run('rm', [file], { sudo: true });
  }
  return found;
}
