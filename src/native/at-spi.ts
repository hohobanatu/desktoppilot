import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { normalizeTimeout } from '../approval.js';
import type { OpaqueReference, ResolvedTarget, Snapshot } from '../port.js';
import type { NativeTransport } from './adapter.js';
import { assertNativeIsolation } from './isolation.js';
import { nativeObservationFromUnknown, resolvedTargetFromUnknown, snapshotFromUnknown } from './validation.js';
import type { NativeObservation } from './types.js';

interface Response {
  id: number;
  ok: boolean;
  value?: unknown;
  error?: string;
}

const DEFAULT_BRIDGE = fileURLToPath(new URL('../../native/bridge/at_spi_bridge.py', import.meta.url));
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export class NativeBridgeError extends Error {
  constructor(readonly code: string) {
    super(`Native bridge error: ${code}`);
    this.name = 'NativeBridgeError';
  }
}

export class AtSpiTransport implements NativeTransport {
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }>();
  private nextId = 1;
  private closed = false;

  constructor(private readonly env: NodeJS.ProcessEnv) {
    assertNativeIsolation(env);
    this.process = spawn('python3', [DEFAULT_BRIDGE], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.process.stderr.on('data', () => undefined);
    const lines = createInterface({ input: this.process.stdout });
    lines.on('line', (line) => this.onLine(line));
    this.process.on('error', () => this.rejectAll(new Error('AT-SPI bridge unavailable')));
    this.process.on('exit', () => this.rejectAll(new Error('AT-SPI bridge exited')));
  }

  async inspect(): Promise<Snapshot> {
    return snapshotFromUnknown(await this.call('inspect', {}));
  }

  async observe(target?: string, document?: string): Promise<NativeObservation> {
    return nativeObservationFromUnknown(await this.call('observe', { target, document }));
  }

  async resolve(reference: OpaqueReference): Promise<ResolvedTarget> {
    return resolvedTargetFromUnknown(await this.call('resolve', { reference }), reference);
  }

  async activate(reference: OpaqueReference): Promise<void> {
    await this.call('activate', { reference });
  }

  async waitFor(reference: OpaqueReference, deadline: number): Promise<NativeObservation> {
    const remaining = deadline - Date.now() + 1000;
    const timeoutMs = Number.isFinite(remaining) ? Math.max(1, remaining) : remaining;
    return nativeObservationFromUnknown(await this.call('waitFor', { reference, deadline }, timeoutMs));
  }

  async focusWindow(windowId: string): Promise<void> {
    await this.call('focusWindow', { windowId });
  }

  async activateDialog(document: string, action: 'yes' | 'no'): Promise<void> {
    await this.call('activateDialog', { document, action });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.call('close', {});
    } catch {
      this.process.kill();
    } finally {
      this.process.kill();
      this.rejectAll(new Error('AT-SPI bridge closed'));
    }
  }

  private call(method: string, params: Record<string, unknown>, timeoutMs = 5000): Promise<unknown> {
    if (this.closed && method !== 'close') return Promise.reject(new Error('AT-SPI transport is closed'));
    const timeout = normalizeTimeout(timeoutMs);
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('AT-SPI bridge deadline exceeded'));
      }, Math.max(1, timeout));
      this.pending.set(id, { resolve, reject, timer });
      this.process.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error('AT-SPI bridge write failed'));
        }
      });
    });
  }

  private onLine(line: string): void {
    let response: Response;
    try {
      response = JSON.parse(line) as Response;
    } catch {
      this.rejectAll(new Error('AT-SPI bridge protocol error'));
      return;
    }
    if (response === null || typeof response !== 'object' || !Number.isSafeInteger(response.id) || response.id <= 0 || typeof response.ok !== 'boolean') {
      this.rejectAll(new Error('AT-SPI bridge protocol error'));
      return;
    }
    const pending = this.pending.get(response.id);
    if (pending === undefined) return;
    this.pending.delete(response.id);
    clearTimeout(pending.timer);
    if (response.ok) {
      pending.resolve(response.value);
      return;
    }
    if (typeof response.error === 'string' && ERROR_CODE.test(response.error)) {
      pending.reject(new NativeBridgeError(response.error));
    } else {
      pending.reject(new Error('AT-SPI bridge request failed'));
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
