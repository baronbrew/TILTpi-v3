import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeVersion, compareVersions, currentVersion, checkLatestRelease, updateStatusText,
  updateTarget, readUpdateStatus, writeUpdateStatus, lastLogLine, startUpdate,
} from '../src/system/updater.js';

const SHA = 'abcdef0123456789abcdef0123456789abcdef01';

function tmpApp({ version = '3.0.1', head = 'ref: refs/heads/main' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-upd-'));
  fs.mkdirSync(path.join(dir, 'server'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'server', 'package.json'), JSON.stringify({ version }));
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), head + '\n');
  return dir;
}

const release = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });

test('versions: tags and the legacy "v." prefix compare as numbers', () => {
  assert.equal(normalizeVersion('v.2.9.3'), '2.9.3');
  assert.equal(normalizeVersion('v3.0.0'), '3.0.0');
  assert.equal(compareVersions('v3.0.0', '3.0.0'), 0);
  assert.ok(compareVersions('3.0.10', 'v3.0.9') > 0);
  assert.ok(compareVersions('3.0.0-alpha.1', 'v3.0.0') < 0);
  assert.ok(compareVersions('3.1.0', '3.0.9') > 0);
});

test('currentVersion: from package.json; dev only when the dev install is still checked out', () => {
  const app = tmpApp({ head: SHA });
  assert.deepEqual(
    { name: currentVersion(app).name, dev: currentVersion(app).dev },
    { name: 'v3.0.1', dev: false },
  );
  const dev = { kind: 'dev', ref: 'main', commit: SHA, state: 'done' };
  assert.equal(currentVersion(app, dev).name, 'v3.0.1 + tiltpi-dev (abcdef0)');
  assert.equal(currentVersion(app, dev).dev, true);
  // A later manual git pull: HEAD no longer the dev commit.
  assert.equal(currentVersion(tmpApp(), dev).dev, false);
  assert.equal(currentVersion(app, { ...dev, state: 'failed' }).dev, false);
});

test('latest release: matched by tag, not by the release title', async () => {
  const cur = { version: '3.0.0', dev: false };
  const r = await checkLatestRelease('o/r', cur, release({ tag_name: 'v3.0.0', name: 'v3 Initial Release' }));
  assert.deepEqual(r, { enabled: false, tag: 'v3.0.0', label: '', text: 'Running most current version.' });
});

test('latest release: newer tag is offered with its title, tag and notes', async () => {
  const cur = { version: '3.0.0', dev: false };
  const r = await checkLatestRelease('o/r', cur, release({ tag_name: 'v3.0.1', name: 'Fixes', body: 'notes' }));
  assert.deepEqual(r, { enabled: true, tag: 'v3.0.1', label: 'Latest Update: Fixes (v3.0.1)', text: 'notes' });
});

test('latest release: a newer installed version is not offered as an update', async () => {
  const r = await checkLatestRelease('o/r', { version: '3.0.2', dev: false }, release({ tag_name: 'v3.0.1' }));
  assert.equal(r.enabled, false);
  assert.equal(r.tag, 'v3.0.1');
  assert.match(r.text, /newer version/);
});

test('latest release: while testing the dev version, the release is offered as the way back', async () => {
  const r = await checkLatestRelease('o/r', { version: '3.0.1', dev: true }, release({ tag_name: 'v3.0.1', name: 'v3.0.1' }));
  assert.equal(r.enabled, true);
  assert.equal(r.label, 'Latest Release: v3.0.1');
  assert.match(r.text, /development version/);
});

test('latest release: none published, network failure, odd tag', async () => {
  const none = await checkLatestRelease('o/r', { version: '3.0.1' }, release({}, 404));
  assert.equal(none.tag, '');
  assert.equal(none.text, 'No release has been published yet.');
  const down = await checkLatestRelease('o/r', { version: '3.0.1' }, async () => { throw new Error('offline'); });
  assert.equal(down.tag, '');
  assert.equal(down.label, 'Latest Update: Unknown');
  const odd = await checkLatestRelease('o/r', { version: '3.0.1' }, release({ tag_name: 'v1"; rm -rf' }));
  assert.equal(odd.tag, '');
});

test('status text for each update state', () => {
  const rel = { kind: 'release', ref: 'v3.0.1', commit: '' };
  assert.equal(updateTarget(rel), 'v3.0.1');
  assert.equal(updateTarget({ kind: 'dev', ref: 'main', commit: SHA }), 'tiltpi-dev (main abcdef0)');
  assert.equal(updateStatusText(null), '');
  assert.equal(updateStatusText({ ...rel, state: 'starting' }), 'Starting update to v3.0.1…');
  assert.equal(updateStatusText({ ...rel, state: 'running', step: 'downloading' }), 'Updating to v3.0.1: Downloading…');
  assert.match(updateStatusText({ ...rel, state: 'restarting' }), /^Restarting Tilt Pi/);
  assert.match(updateStatusText({ ...rel, state: 'done', time: new Date().toISOString() }), /^Updated to v3.0.1 on /);
  assert.equal(
    updateStatusText({ ...rel, state: 'failed', step: 'downloading' }, 'fatal: Authentication failed'),
    'Update to v3.0.1 failed while downloading. Last message: fatal: Authentication failed Press Update App to try again.',
  );
});

test('status file round trip and last log line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-upd-'));
  const file = path.join(dir, 'update-status.json');
  assert.equal(readUpdateStatus(file), null);
  writeUpdateStatus(file, { state: 'running', step: 'downloading', kind: 'release', ref: 'v3.0.1' });
  assert.equal(readUpdateStatus(file).step, 'downloading');
  assert.ok(readUpdateStatus(file).time);
  const log = path.join(dir, 'update.log');
  fs.writeFileSync(log, 'Tilt Pi update: release v3.0.1\n== Mon downloading\nfatal: could not read from remote\nFAILED: downloading\n');
  assert.equal(lastLogLine(log), 'fatal: could not read from remote');
  assert.equal(lastLogLine(path.join(dir, 'missing.log')), '');
});

test('startUpdate refuses targets update.sh would not accept', async () => {
  assert.equal((await startUpdate('/x', { kind: 'branch', ref: 'main', statusFile: '/s' })).code, 1);
  assert.equal((await startUpdate('/x', { kind: 'dev', ref: 'main;reboot', statusFile: '/s' })).code, 1);
  assert.equal((await startUpdate('/x', { kind: 'release', ref: 'a/b', statusFile: '/s' })).code, 1);
});
