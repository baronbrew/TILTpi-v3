// App version, latest-release check (GitHub API) and self-update.
//
// "Update App" installs the latest published GitHub release (its tag). Entering DEV_CODE in the
// beta box installs the newest commit of DEV_BRANCH instead, for testing. deploy/update.sh does the
// work in its own systemd unit and reports progress in <dataDir>/update-status.json (one JSON
// object: state, step, kind, ref, commit, time), which the System tab shows under the button.
import fs from 'node:fs';
import path from 'node:path';
import { run, query } from './run.js';

export const RELEASE_NOTES =
  'Rebuilt on Node.js and React with native JavaScript Bluetooth scanning. Same features, settings and logging as before.';

/** Text entered in the beta box to test the development version. */
export const DEV_CODE = 'tiltpi-dev';
/** Branch the development version is installed from. */
export const DEV_BRANCH = 'main';

/** Tags and branches passed to update.sh (also keeps the status JSON free of quotes). */
const REF_RE = /^[A-Za-z0-9._-]+$/;
/** Status states while an update is in progress. */
export const UPDATE_ACTIVE = new Set(['starting', 'running', 'restarting']);

/** 'v3.0.0', 'v.3.0.0' and '3.0.0' → '3.0.0'. */
export function normalizeVersion(v) {
  return String(v ?? '').trim().replace(/^v\.?/i, '');
}

/** Compares 'x.y.z[-pre]' versions: <0, 0 or >0. A pre-release sorts before its release. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [main, pre = ''] = normalizeVersion(v).split('-', 2);
    return { nums: main.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** The commit checked out in appDir when HEAD is detached (as update.sh leaves it), else ''. */
function headCommit(appDir) {
  try {
    const head = fs.readFileSync(path.join(appDir, '.git', 'HEAD'), 'utf8').trim();
    return /^[0-9a-f]{40}$/.test(head) ? head : '';
  } catch {
    return '';
  }
}

/**
 * Installed version. `dev` is true when the last update installed the development version and
 * that commit is still the one checked out (a later manual `git pull` makes the status stale).
 */
export function currentVersion(appDir, status = null) {
  let version = '';
  try {
    version = normalizeVersion(JSON.parse(fs.readFileSync(path.join(appDir, 'server', 'package.json'), 'utf8')).version);
  } catch { /* unknown */ }
  const commit = headCommit(appDir);
  const dev = !!(status && status.kind === 'dev' && status.commit && status.commit === commit
    && (status.state === 'done' || status.state === 'restarting'));
  const name = !version ? 'unknown' : 'v' + version + (dev ? ` + ${DEV_CODE} (${commit.slice(0, 7)})` : '');
  return { name, version, dev, notes: RELEASE_NOTES };
}

/**
 * Mirrors the legacy "filter" node output {enabled, label, text}, plus `tag`: the latest
 * release's tag ('' when unknown), which "Update App" installs.
 */
export async function checkLatestRelease(repo, current, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'User-Agent': 'tiltpi', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 404) {
      return { enabled: false, tag: '', label: 'Latest Update: None', text: 'No release has been published yet.' };
    }
    if (res.status !== 200) throw new Error('status ' + res.status);
    const resp = await res.json();
    const tag = String(resp.tag_name ?? '');
    if (!REF_RE.test(tag)) throw new Error('unexpected tag ' + tag);
    const title = resp.name && resp.name !== tag ? `${resp.name} (${tag})` : tag;
    if (current.dev) {
      return {
        enabled: true, tag, label: 'Latest Release: ' + title,
        text: 'You are testing the development version. Press Update App to go back to this release.',
      };
    }
    const cmp = current.version ? compareVersions(current.version, tag) : -1;
    if (cmp === 0) return { enabled: false, tag, label: '', text: 'Running most current version.' };
    if (cmp > 0) {
      return {
        enabled: false, tag, label: 'Latest Release: ' + title,
        text: 'This Tilt Pi is running a newer version than the latest release.',
      };
    }
    return { enabled: true, tag, label: 'Latest Update: ' + title, text: resp.body ?? '' };
  } catch {
    return {
      enabled: false,
      tag: '',
      label: 'Latest Update: Unknown',
      text: 'Failed to retrieve latest release information. Check internet connectivity.',
    };
  }
}

// ---------------------------------------------------------------- update status file

export function updateStatusFile(dataDir) {
  return path.join(dataDir, 'update-status.json');
}

export function readUpdateStatus(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s === 'object' ? s : null;
  } catch {
    return null;
  }
}

export function writeUpdateStatus(file, status) {
  const s = { ...status, time: new Date().toISOString() };
  fs.writeFileSync(file + '.tmp', JSON.stringify(s) + '\n');
  fs.renameSync(file + '.tmp', file);
  return s;
}

/** Last line update.sh's commands printed (the error, when it failed), at most 200 characters. */
export function lastLogLine(logFile) {
  try {
    const lines = fs.readFileSync(logFile, 'utf8').split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('== ') && !l.startsWith('FAILED:'));
    return (lines.at(-1) ?? '').slice(0, 200);
  } catch {
    return '';
  }
}

/** What an update installs, as shown to the user: 'v3.0.1' or 'tiltpi-dev (main abc1234)'. */
export function updateTarget(s) {
  if (s.kind !== 'dev') return s.ref;
  return `${DEV_CODE} (${[s.ref, String(s.commit ?? '').slice(0, 7)].filter(Boolean).join(' ')})`;
}

/** Status line under "Update App". */
export function updateStatusText(s, logLine = '') {
  if (!s) return '';
  const target = updateTarget(s);
  const step = String(s.step ?? '');
  switch (s.state) {
    case 'starting':
      return `Starting update to ${target}…`;
    case 'running':
      return `Updating to ${target}: ${step.charAt(0).toUpperCase() + step.slice(1)}…`;
    case 'restarting':
      return `Restarting Tilt Pi to finish the update to ${target}…`;
    case 'done':
      return `Updated to ${target} on ${new Date(s.time).toLocaleString()}.`
        + (s.dryRun ? ' (Dry run: nothing was installed.)' : '');
    case 'failed':
      return `Update to ${target} failed while ${step || 'starting'}.`
        + (logLine ? ` Last message: ${logLine}` : '')
        + ' Press Update App to try again.';
    default:
      return '';
  }
}

// ---------------------------------------------------------------- running update.sh

/**
 * Runs deploy/update.sh in its own systemd unit so restarting the tiltpi service does not kill
 * the update half-way. Resolves when the unit has started, not when the update is done.
 * @param {{kind:'release'|'dev', ref:string, statusFile:string}} target
 */
export function startUpdate(appDir, { kind, ref, statusFile }) {
  if ((kind !== 'release' && kind !== 'dev') || !REF_RE.test(ref)) {
    return Promise.resolve({ code: 1, stdout: '', stderr: 'Invalid update target' });
  }
  const script = path.join(appDir, 'deploy', 'update.sh');
  return run('systemd-run', ['--unit', 'tiltpi-update', '--collect', '/bin/bash', script, kind, ref, path.resolve(statusFile)], {
    sudo: true,
  });
}

/** True while update.sh's systemd unit is running. */
export async function updateRunning() {
  return (await query('systemctl', ['is-active', '--quiet', 'tiltpi-update'])).code === 0;
}
