import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeNativePrerequisites } from '../dist/native/isolation.js';
import { blockedNativeReport } from './matrix.mjs';

const prerequisites = probeNativePrerequisites();
const missing = Object.entries(prerequisites).filter(([, present]) => !present).map(([name]) => name);
for (const command of ['xvfb-run', 'dbus-run-session']) {
  const result = spawnSync('which', [command], { stdio: 'ignore' });
  if (result.status !== 0) missing.push(command);
}

function emitBlocked(reason, extra = {}) {
  const report = blockedNativeReport(reason, prerequisites, null);
  process.stdout.write(`${JSON.stringify({ ...report, ...extra })}\n`);
}

if (missing.length > 0) {
  emitBlocked('NATIVE_PREREQUISITES_MISSING', { missing: [...new Set(missing)] });
  process.exit(1);
}

const home = await mkdtemp(join(tmpdir(), 'desktoppilot-private-home-'));
const scratch = join(home, 'scratch');
await mkdir(scratch, { recursive: true, mode: 0o700 });
const env = {
  PATH: process.env.PATH ?? '',
  HOME: home,
  LANG: 'C',
  DESKTOP_PILOT_PRIVATE_HOME: home,
  DESKTOP_PILOT_SCRATCH_DIR: scratch,
  DESKTOP_PILOT_ISOLATED: '1',
  DESKTOP_PILOT_NO_REAL_DESKTOP: '1',
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_CACHE_HOME: join(home, '.cache'),
  XDG_DATA_HOME: join(home, '.local', 'share'),
};
let child = null;
try {
  child = spawn(
    'xvfb-run',
    ['-a', '-s', '-screen 0 1280x800x24 -nolisten tcp', 'dbus-run-session', '--', process.execPath, 'native/isolated_entry.mjs'],
    { env, stdio: 'inherit' },
  );
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value) => resolve(value ?? 1));
  });
  process.exitCode = code;
} catch {
  emitBlocked('NATIVE_LAUNCHER_FAILED');
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) child.kill();
  await rm(home, { recursive: true, force: true });
}
