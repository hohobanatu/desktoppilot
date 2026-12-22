import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeNativePrerequisites } from '../dist/native/isolation.js';

const prerequisites = probeNativePrerequisites();
const missing = Object.entries(prerequisites).filter(([, present]) => !present).map(([name]) => name);
if (missing.length > 0) {
  process.stdout.write(`${JSON.stringify({ status: 'BLOCKED', reason: 'NATIVE_PREREQUISITES_MISSING', missing })}\n`);
  process.exit(1);
}

const home = await mkdtemp(join(tmpdir(), 'desktoppilot-private-home-'));
const scratch = join(home, 'scratch');
await mkdir(scratch, { recursive: true });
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

try {
  const child = spawn(
    'xvfb-run',
    ['-a', '-s', '-screen 0 1280x800x24 -nolisten tcp', 'dbus-run-session', '--', process.execPath, 'native/check.mjs'],
    { env, stdio: 'inherit' },
  );
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (value) => resolve(value ?? 1));
  });
  process.exitCode = code;
} catch {
  process.stdout.write(`${JSON.stringify({ status: 'BLOCKED', reason: 'NATIVE_LAUNCHER_FAILED' })}\n`);
  process.exitCode = 1;
} finally {
  await rm(home, { recursive: true, force: true });
}
