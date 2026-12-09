import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWpaSupplicant } from '../src/system/provisioning.js';

test('parses the wpa_supplicant.conf that SETUP.html writes', () => {
  const text = 'country=GB\nctrl_interface=DIR=/var/run/wpa_supplicant GROUP=netdev\nupdate_config=1\n'
    + 'network={\n\tssid="My Net"\n\tpsk="pass=word 1"\n}';
  assert.deepEqual(parseWpaSupplicant(text), { country: 'GB', ssid: 'My Net', psk: 'pass=word 1' });
});

test('handles CRLF line endings and an open network', () => {
  const text = 'country=us\r\nnetwork={\r\n\tssid="Open"\r\n\tpsk=""\r\n}\r\n';
  assert.deepEqual(parseWpaSupplicant(text), { country: 'US', ssid: 'Open', psk: '' });
});

test('peekCloudLogSetup reads the Timezone/Locale SETUP.html adds, without deleting the file', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { peekCloudLogSetup } = await import('../src/system/provisioning.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-boot-'));
  assert.deepEqual(peekCloudLogSetup(dir), {});
  const file = path.join(dir, 'cloud_log_red.json');
  fs.writeFileSync(file, JSON.stringify({ Color: 'RED', Comment: '', Beer: ['x', true], Timezone: 'Europe/Berlin', Locale: 'de-DE' }));
  assert.deepEqual(peekCloudLogSetup(dir), { Timezone: 'Europe/Berlin', Locale: 'de-DE' });
  assert.ok(fs.existsSync(file));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('importWifi records problems in the log file, which survives a restart', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { importWifi } = await import('../src/system/provisioning.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-wifi-'));
  const logFile = path.join(dir, 'provisioning.log');
  assert.equal(await importWifi(dir, { logFile }), false); // no file: nothing to do, nothing logged
  assert.equal(fs.existsSync(logFile), false);
  fs.writeFileSync(path.join(dir, 'wpa_supplicant.conf'), 'country=US\nnetwork={\n}\n');
  assert.equal(await importWifi(dir, { logFile }), false);
  assert.match(fs.readFileSync(logFile, 'utf8'), /^\d{4}-\d\d-\d\dT.*Z \[wifi\] wpa_supplicant.conf has no ssid; leaving it in place\n$/);
  assert.ok(fs.existsSync(path.join(dir, 'wpa_supplicant.conf')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('wifiKeyfile writes a profile NetworkManager reads back exactly', async () => {
  const { wifiKeyfile } = await import('../src/system/provisioning.js');
  const text = wifiKeyfile({ id: 'tiltpi-My Net', ssid: 'Café;1', psk: String.raw` a\b c;#x `, uuid: 'u-1' });
  assert.ok(text.startsWith('[connection]\nid=tiltpi-My\\sNet\nuuid=u-1\ntype=wifi\nautoconnect=true\nautoconnect-retries=0\n'));
  assert.ok(text.includes('\nssid=67;97;102;195;169;59;49;\n')); // UTF-8 bytes
  assert.ok(text.includes(String.raw`
key-mgmt=wpa-psk
psk=\sa\\b\sc;#x\s
`)); // GKeyFile escapes: \s space, \\ backslash
  const open = wifiKeyfile({ id: 'tiltpi-Open', ssid: 'Open', psk: '' });
  assert.doesNotMatch(open, /wifi-security|psk/);
});

test('importWifi saves the profile without the password on any command line, then waits for autoconnect', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { config } = await import('../src/config.js');
  const { importWifi } = await import('../src/system/provisioning.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-wifi-'));
  const logFile = path.join(dir, 'provisioning.log');
  fs.writeFileSync(path.join(dir, 'wpa_supplicant.conf'), 'country=GB\nnetwork={\n\tssid="Net"\n\tpsk="SecretPass1"\n}');
  const printed = [];
  const { log, warn } = console;
  console.log = console.warn = (...a) => printed.push(a.join(' '));
  const dryRun = config.dryRun;
  config.dryRun = true; // commands are printed, not run; the connection never reports "activated"
  try {
    const saved = await importWifi(dir, { logFile, connectTimeoutMs: 60, pollMs: 5, restartAfterMs: 20 });
    assert.equal(saved, true);
  } finally {
    config.dryRun = dryRun;
    Object.assign(console, { log, warn });
  }
  const all = printed.join('\n');
  assert.doesNotMatch(all, /SecretPass1/);
  assert.match(all, /sudo "-n" "install" "-m" "600" "-o" "root" "-g" "root" .* "\/etc\/NetworkManager\/system-connections\/tiltpi-Net\.nmconnection"/);
  assert.match(all, /"nmcli" "connection" "load" "\/etc\/NetworkManager\/system-connections\/tiltpi-Net\.nmconnection"/);
  assert.doesNotMatch(all, /"connection" "up"/); // autoconnect is not interrupted
  const logText = fs.readFileSync(logFile, 'utf8');
  assert.match(logText, /\[wifi\] saved network "Net"\n/);
  assert.match(logText, /\[wifi\] restarting NetworkManager\n/);
  assert.match(logText, /\[wifi\] "Net" still not connected; NetworkManager keeps trying in the background\n$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('importWifi restarts NetworkManager at once when it asks for the saved password', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { importWifi } = await import('../src/system/provisioning.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-wifi-'));
  const logFile = path.join(dir, 'provisioning.log');
  fs.writeFileSync(path.join(dir, 'wpa_supplicant.conf'), 'network={\n\tssid="Net"\n\tpsk="SecretPass1"\n}');
  const calls = [];
  let restarted = false;
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (cmd === 'systemctl') restarted = true;
    if (args.includes('GENERAL.STATE')) return ok(restarted ? 'activated\n' : 'activating\n');
    if (args.join(' ') === '-t -f DEVICE,STATE device') return ok('wlan0:connecting (need authentication)\nlo:connected (externally)\n');
    return ok();
  };
  const saved = await importWifi(dir, { logFile, exec, pollMs: 1, minRestartGapMs: 0, restartAfterMs: 600000 });
  assert.equal(saved, true);
  assert.equal(calls.filter((c) => c === 'systemctl restart NetworkManager').length, 1);
  assert.ok(calls.every((c) => !c.includes('SecretPass1')));
  const logText = fs.readFileSync(logFile, 'utf8');
  assert.match(logText, /asking for the saved password; restarting NetworkManager\n.*\[wifi\] "Net" connected\n$/);
  fs.rmSync(dir, { recursive: true, force: true });
});
