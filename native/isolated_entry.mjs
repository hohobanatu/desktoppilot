import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { blockedNativeReport } from './matrix.mjs';

function executable(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    const path = join(directory, name);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
    }
  }
  return null;
}

function windowManager() {
  for (const name of ['openbox', 'fluxbox', 'metacity', 'xfwm4', 'marco', 'muffin', 'kwin_x11', 'mutter', 'compiz']) {
    const path = executable(name);
    if (path) return path;
  }
  return null;
}

function emitBlocked(reason) {
  process.stdout.write(`${JSON.stringify(blockedNativeReport(reason))}\n`);
}

process.env.DESKTOP_PILOT_PRIVATE_DISPLAY ??= process.env.DISPLAY;
process.env.DESKTOP_PILOT_PRIVATE_DBUS ??= process.env.DBUS_SESSION_BUS_ADDRESS;

const wm = windowManager();
if (wm === null) {
  emitBlocked('PRIVATE_WM_UNAVAILABLE');
  process.exit(1);
}
const child = spawn(wm, [], { env: process.env, stdio: 'ignore' });
let exited = false;
let spawnFailed = false;
child.once('error', () => {
  spawnFailed = true;
  exited = true;
});
child.once('exit', () => {
  exited = true;
});
process.on('exit', () => {
  if (!exited) child.kill();
});

const hasXprop = executable('xprop') !== null;
const deadline = Date.now() + 2000;
let ready = !hasXprop;
while (!ready && Date.now() < deadline) {
  if (exited || child.exitCode !== null) break;
  const result = spawnSync('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK'], { env: process.env, encoding: 'utf8' });
  if (result.status === 0 && result.stdout.includes('_NET_SUPPORTING_WM_CHECK')) {
    ready = true;
    break;
  }
  await delay(50);
}
if (spawnFailed) ready = false;
if (!ready) {
  emitBlocked(spawnFailed ? 'NATIVE_LAUNCHER_FAILED' : 'PRIVATE_WM_UNAVAILABLE');
  child.kill();
  process.exit(1);
}
process.env.DESKTOP_PILOT_PRIVATE_WM = '1';
await import('./check.mjs');
