import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseStatus, RpiConnect, AUTH_KEY_RE } from '../src/system/connect.js';

const KEY = 'rpuak_AbCdEf0123456789';

test('parseStatus: signed in + subscribed, signed out, not running', () => {
  assert.deepEqual(
    parseStatus('Signed in: yes\nSubscribed to events: yes\nScreen sharing: allowed (0 sessions active)\n'),
    { running: true, signedIn: true, subscribed: true },
  );
  assert.deepEqual(parseStatus('Signed in: no\n'), { running: true, signedIn: false, subscribed: false });
  assert.deepEqual(
    parseStatus('Raspberry Pi Connect is not running, run rpi-connect on'),
    { running: false, signedIn: false, subscribed: false },
  );
});

test('auth keys: personal and organisation prefixes only', () => {
  assert.ok(AUTH_KEY_RE.test(KEY));
  assert.ok(AUTH_KEY_RE.test('rpoak_AbCdEf0123456789'));
  assert.ok(!AUTH_KEY_RE.test('hello'));
  assert.ok(!AUTH_KEY_RE.test('rpuak_short'));
  assert.ok(!AUTH_KEY_RE.test(KEY + ' --other'));
});

/** Fake rpi-connect: records calls and what was in the key file. */
function fake({ signinWorks = true, subscribed = true } = {}) {
  const calls = [];
  const st = { on: false, signedIn: false, keySeen: '', keyFile: '' };
  const exec = async (args) => {
    calls.push(args.join(' ').replace(/@.*/, '@<file>'));
    const [cmd, arg] = args;
    if (cmd === 'on') st.on = true;
    if (cmd === 'off') st.on = false;
    if (cmd === 'signout') st.signedIn = false;
    if (cmd === 'signin') {
      st.keyFile = arg.replace('--auth-key=@', '');
      st.keySeen = fs.readFileSync(st.keyFile, 'utf8').trim();
      if (!signinWorks) return { code: 1, stdout: '', stderr: 'Error: auth key expired\n' };
      st.signedIn = true;
    }
    if (cmd === 'status') {
      if (!st.on) return { code: 1, stdout: 'Raspberry Pi Connect is not running, run rpi-connect on\n', stderr: '' };
      return { code: 0, stdout: `Signed in: ${st.signedIn ? 'yes' : 'no'}\nSubscribed to events: ${st.signedIn && subscribed ? 'yes' : 'no'}\n`, stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { calls, st, exec };
}

function make(f, extra = {}) {
  const seen = [];
  const runs = [];
  const c = new RpiConnect({
    onStatus: (s) => seen.push(s), supported: true, exec: f.exec,
    runCmd: async (cmd, args) => { runs.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' }; },
    keyDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-connect-test-')), signinWaitMs: 0, pollMs: 1, ...extra,
  });
  return { c, seen, runs };
}

test('sign in: lingering on, Connect on, key passed in a file that is then deleted', async () => {
  const f = fake();
  const { c, seen, runs } = make(f);
  const s = await c.signIn('  ' + KEY + '\n');
  assert.equal(s.state, 'connected');
  assert.equal(s.error, '');
  assert.deepEqual(runs, ['loginctl enable-linger pi']);
  assert.deepEqual(f.calls.slice(0, 2), ['on', 'signin --auth-key=@<file>']);
  assert.equal(f.st.keySeen, KEY);
  assert.equal(fs.existsSync(f.st.keyFile), false);
  assert.equal(fs.readdirSync(c.keyDir).length, 0);
  assert.ok(seen.some((x) => x.state === 'busy'));
});

test('sign in: a failed key leaves the box with the reason, key file still deleted', async () => {
  const f = fake({ signinWorks: false });
  const { c } = make(f);
  const s = await c.signIn(KEY);
  assert.equal(s.state, 'signedOut');
  assert.match(s.error, /auth key expired/);
  assert.equal(fs.existsSync(f.st.keyFile), false);
});

test('sign in: not a key → message, nothing run', async () => {
  const f = fake();
  const { c, runs } = make(f);
  const s = await c.signIn('my password');
  assert.equal(s.state, 'signedOut');
  assert.match(s.error, /rpuak_/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(runs, []);
});

test('signed in but not reaching Connect shows as disconnected (red)', async () => {
  const f = fake({ subscribed: false });
  const { c } = make(f);
  assert.equal((await c.signIn(KEY)).state, 'disconnected');
});

test('sign out: signs out, turns Connect off, back to the key box', async () => {
  const f = fake();
  const { c } = make(f);
  await c.signIn(KEY);
  const s = await c.signOut();
  assert.equal(s.state, 'signedOut');
  assert.equal(s.error, '');
  assert.deepEqual(f.calls.slice(-3), ['signout', 'off', 'status']);
});

test('unsupported (32-bit / no rpi-connect): never runs anything', async () => {
  const f = fake();
  const { c } = make(f, { supported: false });
  await c.refresh();
  await c.signIn(KEY);
  assert.deepEqual(f.calls, []);
});
