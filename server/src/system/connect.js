// Raspberry Pi Connect (System tab → Raspberry Pi), 64-bit images only.
//
// The user pastes an auth key (made on connect.raspberrypi.com; personal keys start rpuak_ and
// expire 6 h after creation, organisation keys start rpoak_; each key links one device, once).
// We run `rpi-connect on`, `rpi-connect signin --auth-key=@<file>` and read `rpi-connect status`:
//   Signed in: yes
//   Subscribed to events: yes
// "Signed in" = linked to an account; "Subscribed to events" = connected to the Connect service.
// When Connect is off, status says "Raspberry Pi Connect is not running".
//
// rpi-connect runs as a systemd *user* service of the app user. The app is a system service with
// no session, so the CLI is run with that user's runtime dir and session bus, and lingering is
// turned on so the user's services (and Connect) start at boot without anyone signing in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { run } from './run.js';

export const CONNECT_URL = 'https://connect.raspberrypi.com';
export const CONNECT_BIN = '/usr/bin/rpi-connect';
/** Personal (rpuak_) or organisation (rpoak_) auth key. */
export const AUTH_KEY_RE = /^rp(uak|oak)_[A-Za-z0-9_-]{8,200}$/;
export const CHECK_MS = 30000;
const SIGNIN_WAIT_MS = 30000; // for status to say "Signed in: yes" after signin returns
const SIGNIN_POLL_MS = 2000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Shown only on 64-bit Raspberry Pi OS with rpi-connect installed (the desktop image). */
export function connectSupported() {
  return process.arch === 'arm64' && fs.existsSync(CONNECT_BIN);
}

/** `rpi-connect status` text → {running, signedIn, subscribed}. */
export function parseStatus(text) {
  const t = String(text ?? '');
  if (/not running/i.test(t)) return { running: false, signedIn: false, subscribed: false };
  const field = (name) => (t.match(new RegExp('^\\s*' + name + ':\\s*(\\S+)', 'im'))?.[1] ?? '').toLowerCase();
  return { running: true, signedIn: field('Signed in') === 'yes', subscribed: field('Subscribed to events') === 'yes' };
}

/** Runs rpi-connect as this (app) user, reaching its systemd user service. */
export function execConnect(args, timeoutMs = 60000) {
  const uid = process.getuid?.() ?? 1000;
  const runtime = `/run/user/${uid}`;
  const env = { ...process.env, XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` };
  return new Promise((resolve) => {
    execFile(CONNECT_BIN, args, { env, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

/** Development stand-in for rpi-connect (dry-run): any well-formed key signs in. */
export function dryRunConnect() {
  let on = false;
  let signedIn = false;
  return async ([cmd, arg]) => {
    if (cmd === 'on') on = true;
    else if (cmd === 'off') on = false;
    else if (cmd === 'signout') signedIn = false;
    else if (cmd === 'signin') {
      const file = String(arg).replace(/^--auth-key=@/, '');
      if (!AUTH_KEY_RE.test(fs.readFileSync(file, 'utf8').trim())) return { code: 1, stdout: '', stderr: 'Invalid auth key (dry run)' };
      signedIn = true;
    } else if (cmd === 'status') {
      if (!on) return { code: 1, stdout: 'Raspberry Pi Connect is not running, run rpi-connect on\n', stderr: '' };
      return { code: 0, stdout: `Signed in: ${signedIn ? 'yes' : 'no'}\nSubscribed to events: ${signedIn ? 'yes' : 'no'}\n`, stderr: '' };
    }
    console.log(`[dry-run] rpi-connect ${cmd}`);
    return { code: 0, stdout: '', stderr: '' };
  };
}

/** Last non-empty line of a command's output, for error messages. */
function lastLine(r) {
  return `${r.stderr}\n${r.stdout}`.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
}

/**
 * Status for the UI: {supported, state, error}
 *   state: 'signedOut' (show the auth key box) | 'busy' (signing in/out) |
 *          'connected' (green) | 'disconnected' (signed in, not reaching Connect: red)
 *   error: why the last sign-in failed (red light under the box), '' otherwise
 */
export class RpiConnect {
  constructor({ onStatus, user = 'pi', supported = connectSupported(), exec = execConnect, runCmd = run,
    keyDir = os.homedir(), signinWaitMs = SIGNIN_WAIT_MS, pollMs = SIGNIN_POLL_MS }) {
    this.onStatus = onStatus;
    this.user = user;
    this.exec = exec;
    this.runCmd = runCmd;
    this.keyDir = keyDir;
    this.signinWaitMs = signinWaitMs;
    this.pollMs = pollMs;
    this.status = { supported, state: 'signedOut', busyText: '', error: '' };
  }

  #set(patch) {
    this.status = { ...this.status, ...patch };
    this.onStatus(this.status);
    return this.status;
  }

  async #read() {
    return parseStatus((await this.exec(['status'], 15000)).stdout);
  }

  #stateOf(s) {
    if (!s.signedIn) return 'signedOut';
    return s.subscribed ? 'connected' : 'disconnected';
  }

  /** Re-reads `rpi-connect status` (every CHECK_MS, and after sign-in/out). */
  async refresh() {
    if (!this.status.supported || this.status.state === 'busy') return this.status;
    const state = this.#stateOf(await this.#read());
    this.#set({ state, error: state === 'signedOut' ? this.status.error : '' });
    return this.status;
  }

  async signIn(rawKey) {
    if (!this.status.supported || this.status.state === 'busy') return this.status;
    const key = String(rawKey ?? '').trim();
    if (!AUTH_KEY_RE.test(key)) {
      return this.#set({ error: 'That is not a Raspberry Pi Connect auth key (they start with rpuak_ or rpoak_).' });
    }
    this.#set({ state: 'busy', busyText: 'Signing in to Raspberry Pi Connect…', error: '' });
    let error = '';
    try {
      // Keep the user's services (and Connect) running without a signed-in session.
      const linger = await this.runCmd('loginctl', ['enable-linger', this.user], { sudo: true });
      if (linger.code !== 0) console.warn('[connect] loginctl enable-linger failed:', lastLine(linger));
      const on = await this.exec(['on']);
      if (on.code !== 0) {
        error = 'Could not start Raspberry Pi Connect: ' + (lastLine(on) || 'exit code ' + on.code);
      } else {
        error = await this.#signInWithKeyFile(key);
      }
    } catch (e) {
      error = 'Sign-in failed: ' + e.message;
    }
    this.#set({ state: 'signedOut', busyText: '' });
    await this.refresh();
    if (this.status.state === 'signedOut') {
      console.warn('[connect]', error);
      this.#set({ error: error || 'Sign-in did not complete.' });
    } else {
      console.log('[connect] signed in');
    }
    return this.status;
  }

  // The key goes in a private file (rpi-connect's @file form), never on a command line.
  async #signInWithKeyFile(key) {
    const dir = fs.mkdtempSync(path.join(this.keyDir, '.tiltpi-connect-'));
    const file = path.join(dir, 'auth.key');
    let r;
    try {
      fs.chmodSync(dir, 0o700);
      fs.writeFileSync(file, key + '\n', { mode: 0o600 });
      r = await this.exec(['signin', `--auth-key=@${file}`], 90000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    for (let waited = 0; waited <= this.signinWaitMs; waited += this.pollMs) {
      if ((await this.#read()).signedIn) return '';
      if (r.code !== 0) break; // signin itself failed: no point waiting
      await sleep(this.pollMs);
    }
    const why = lastLine(r);
    return 'Sign-in failed' + (why ? `: ${why}` : '.')
      + ' Each auth key works once, and personal keys expire 6 hours after they are made.';
  }

  /** Signs out and turns Connect off (sign-in turned it on). */
  async signOut() {
    if (!this.status.supported || this.status.state === 'busy') return this.status;
    this.#set({ state: 'busy', busyText: 'Signing out…', error: '' });
    const out = await this.exec(['signout']);
    if (out.code !== 0) console.warn('[connect] signout:', lastLine(out));
    const off = await this.exec(['off']);
    if (off.code !== 0) console.warn('[connect] off:', lastLine(off));
    this.#set({ state: 'signedOut', busyText: '' });
    await this.refresh();
    if (this.status.state !== 'signedOut') this.#set({ error: 'Sign-out failed: ' + (lastLine(out) || 'still signed in') });
    else console.log('[connect] signed out');
    return this.status;
  }
}
