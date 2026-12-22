import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';

export interface NativeIsolationReport {
  ok: boolean;
  reason: 'OK' | 'ISOLATION_NOT_ESTABLISHED';
  checks: Readonly<Record<string, boolean>>;
}

export class NativeIsolationError extends Error {
  readonly code = 'NATIVE_ISOLATION_REQUIRED' as const;

  constructor() {
    super('Native isolation is not established');
    this.name = 'NativeIsolationError';
  }
}

function inside(parent: string, child: string): boolean {
  if (!isAbsolute(parent) || !isAbsolute(child)) return false;
  const relative = resolve(child).startsWith(`${resolve(parent)}/`);
  return relative || resolve(child) === resolve(parent);
}

export function checkNativeIsolation(env: NodeJS.ProcessEnv = process.env): NativeIsolationReport {
  const home = env.HOME;
  const privateHome = env.DESKTOP_PILOT_PRIVATE_HOME;
  const display = env.DISPLAY;
  const privateDisplay = env.DESKTOP_PILOT_PRIVATE_DISPLAY;
  const dbus = env.DBUS_SESSION_BUS_ADDRESS;
  const privateDBus = env.DESKTOP_PILOT_PRIVATE_DBUS;
  const scratch = env.DESKTOP_PILOT_SCRATCH_DIR;
  const checks = {
    explicit: env.DESKTOP_PILOT_ISOLATED === '1',
    privateHome:
      typeof home === 'string' &&
      typeof privateHome === 'string' &&
      isAbsolute(home) &&
      home === privateHome,
    privateDisplay:
      typeof display === 'string' &&
      typeof privateDisplay === 'string' &&
      display === privateDisplay &&
      /^:[0-9]+$/.test(display),
    privateDBus:
      typeof dbus === 'string' &&
      typeof privateDBus === 'string' &&
      dbus === privateDBus &&
      dbus.startsWith('unix:'),
    scratch:
      typeof scratch === 'string' &&
      typeof privateHome === 'string' &&
      inside(privateHome, scratch),
    noRealDesktop: env.DESKTOP_PILOT_NO_REAL_DESKTOP === '1',
  };
  const ok = Object.values(checks).every(Boolean);
  return { ok, reason: ok ? 'OK' : 'ISOLATION_NOT_ESTABLISHED', checks };
}

export function assertNativeIsolation(env: NodeJS.ProcessEnv = process.env): void {
  if (!checkNativeIsolation(env).ok) throw new NativeIsolationError();
}

export interface NativePrerequisites {
  python: boolean;
  gtk: boolean;
  atspi: boolean;
  xvfb: boolean;
  dbus: boolean;
}

function succeeds(command: string, args: readonly string[]): boolean {
  const result = spawnSync(command, [...args], { stdio: 'ignore' });
  return result.error === undefined && result.status === 0;
}

export function probeNativePrerequisites(): NativePrerequisites {
  const python = succeeds('python3', ['--version']);
  const gtk = succeeds('python3', [
    '-c',
    "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk",
  ]);
  const atspi = succeeds('python3', ['-c', 'import pyatspi']);
  const xvfb = succeeds('Xvfb', ['-help']);
  const dbus = succeeds('dbus-daemon', ['--version']);
  return { python, gtk, atspi, xvfb, dbus };
}
