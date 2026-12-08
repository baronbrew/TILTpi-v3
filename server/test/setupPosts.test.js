import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TiltPiApp } from '../src/app.js';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

function makeApp(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-setup-'));
  let ip = '';
  const app = new TiltPiApp(
    { dataDir, appDir: dataDir, dryRun: true, user: 'test' },
    { getIpv4: async () => ip, waitPollMs: 5 },
  );
  t.after(() => {
    app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  app.settings.setTilt('RED', { Beer: ['Untitled', true] }); // as SETUP.html's cloud_log_red.json
  return { app, rt: app.settings.runtime('RED'), setIp: (v) => (ip = v) };
}

test('setup email waits for the network, however long; the link waits for the cloud sheet', async (t) => {
  const { app, rt, setIp } = makeApp(t);
  const done = app.sendSetupPosts('RED', 'me@example.com');

  await tick();
  assert.ok(!rt.comment, 'nothing is posted before the Pi has an address');
  setIp('169.254.10.20'); // link-local: WiFi not really up yet
  await tick();
  assert.ok(!rt.comment);

  setIp('192.168.0.225');
  await tick();
  assert.equal(rt.comment, 'me@example.com');
  assert.equal(rt.lastpost, 0, 'the email goes out with the next reading');

  // The cloud hasn't confirmed the log: the email must stay the comment (later posts retry it).
  rt.lastpost = 123;
  await tick(80);
  assert.equal(rt.comment, 'me@example.com');

  app.settings.setTilt('RED', { Beer: ['Untitled', 'sheet-id'] }); // reply to the email post
  await done;
  assert.equal(rt.comment, 'http://192.168.0.225:1880/ui');
  assert.equal(rt.lastpost, 0);
});

test('no email: the dashboard link goes out once the network is up', async (t) => {
  const { app, rt, setIp } = makeApp(t);
  const done = app.sendSetupPosts('RED', '');
  await tick();
  assert.ok(!rt.comment);
  setIp('10.0.0.7');
  await done;
  assert.equal(rt.comment, 'http://10.0.0.7:1880/ui');
});

test('stopping the app ends a provisioning wait without posting', async (t) => {
  const { app, rt } = makeApp(t);
  const done = app.sendSetupPosts('RED', 'me@example.com');
  await tick();
  app.stop();
  await done;
  assert.ok(!rt.comment);
});
