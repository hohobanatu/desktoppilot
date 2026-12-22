import { evaluate, DP_SCHEMA } from '../core.js';
import type { Approval, Observation, Request } from '../core.js';
import { ApprovalLedger } from '../approval.js';
import type {
  DesktopPort,
  DispatchReceipt,
  OpaqueReference,
  Preparation,
  ResolvedTarget,
  Snapshot,
} from '../port.js';
import { checkNativeIsolation, NativeIsolationError } from './isolation.js';
import type { NativeIsolationReport } from './isolation.js';

export interface NativeTransport {
  inspect(): Promise<Snapshot>;
  observe(target?: string): Promise<Observation>;
  resolve(reference: OpaqueReference): Promise<ResolvedTarget>;
  activate(reference: OpaqueReference): Promise<void>;
  waitFor(reference: OpaqueReference, deadline: number): Promise<Observation>;
  close(): Promise<void>;
}

export class NativeActionError extends Error {
  constructor(readonly reason: string) {
    super(`Native action refused: ${reason}`);
    this.name = 'NativeActionError';
  }
}

function requestKey(request: Request): string {
  return JSON.stringify([
    request.task,
    request.app,
    request.instance,
    request.window,
    request.document,
    request.revision,
    request.target,
    request.operation,
    request.action,
    request.expected,
  ]);
}

export class NativeLinuxPort implements DesktopPort {
  readonly isolation: NativeIsolationReport;
  private readonly dispatched = new Set<string>();
  private closed = false;

  constructor(
    private readonly transport: NativeTransport,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly now: () => number = Date.now,
    private readonly ledger?: ApprovalLedger,
  ) {
    const isolation = checkNativeIsolation(env);
    if (!isolation.ok) throw new NativeIsolationError();
    this.isolation = isolation;
  }

  async inspect(): Promise<Snapshot> {
    this.assertOpen();
    return this.transport.inspect();
  }

  async resolve(reference: OpaqueReference): Promise<ResolvedTarget> {
    this.assertOpen();
    return this.transport.resolve(reference);
  }

  async prepare(
    request: Request,
    _observation: Observation,
    approval: Approval,
  ): Promise<Preparation> {
    this.assertOpen();
    const fresh = await this.transport.observe(request.target);
    this.assertReady(request, fresh, approval);
    const snapshot = await this.inspect();
    const required = snapshot.nodes.filter(
      (node) => node.required && !node.removed && (node.target == null || node.target === request.target),
    );
    if (required.length !== 1) throw new NativeActionError('ambiguous');
    const node = required[0]!;
    const reference: OpaqueReference = {
      id: node.id,
      task: request.task,
      target: request.target,
      instance: request.instance,
      window: request.window,
      document: request.document,
      revision: request.revision,
      snapshot: snapshot.id,
      secret: fresh.secret,
    };
    const resolved = await this.resolve(reference);
    if (!resolved.reliable || resolved.matches !== 1) throw new NativeActionError('stale');
    return { request, reference, observation: fresh, approval };
  }

  async dispatch(preparation: Preparation): Promise<DispatchReceipt> {
    this.assertOpen();
    const key = requestKey(preparation.request);
    if (this.dispatched.has(key)) throw new NativeActionError('duplicate');
    const fresh = await this.transport.observe(preparation.request.target);
    this.assertReady(preparation.request, fresh, preparation.approval);
    const snapshot = await this.inspect();
    if (snapshot.id !== preparation.reference.snapshot) throw new NativeActionError('stale');
    const resolved = await this.resolve(preparation.reference);
    if (!resolved.reliable || resolved.matches !== 1) throw new NativeActionError('stale');

    this.dispatched.add(key);
    if (this.ledger !== undefined) this.ledger.consume(preparation.request, preparation.approval);
    await this.transport.activate(preparation.reference);
    return {
      task: preparation.request.task,
      operation: preparation.request.operation,
      document: preparation.request.document,
      instance: preparation.request.instance,
      reference: preparation.reference,
      effects: [],
    };
  }

  async waitFor(receipt: DispatchReceipt, deadline: number): Promise<Observation> {
    this.assertOpen();
    return this.transport.waitFor(receipt.reference, deadline);
  }

  async observe(): Promise<Observation> {
    this.assertOpen();
    return this.transport.observe();
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.transport.close();
    }
  }

  private assertReady(request: Request, observed: Observation, approval: Approval): void {
    const result = evaluate({
      schema: DP_SCHEMA,
      now: this.now(),
      request,
      observed,
      approval,
      dispatches: 0,
      effects: [],
    });
    if (result.decision !== 'ready') throw new NativeActionError(result.reason);
  }

  private assertOpen(): void {
    if (this.closed) throw new NativeActionError('closed');
  }
}
