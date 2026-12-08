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
