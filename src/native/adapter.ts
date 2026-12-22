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
import type { NativeIdentity, NativeObservation } from './types.js';

export interface NativeTransport {
  inspect(): Promise<Snapshot>;
  observe(target?: string, document?: string): Promise<NativeObservation>;
  resolve(reference: OpaqueReference): Promise<ResolvedTarget>;
  activate(reference: OpaqueReference): Promise<void>;
  waitFor(reference: OpaqueReference, deadline: number): Promise<NativeObservation>;
  focusWindow?(windowId: string): Promise<void>;
  activateDialog?(document: string, action: 'yes' | 'no'): Promise<void>;
  close(): Promise<void>;
}

export class NativeActionError extends Error {
  constructor(readonly reason: string) {
    super(`Native action refused: ${reason}`);
    this.name = 'NativeActionError';
  }
}

const ISSUE_REASONS: Readonly<Record<string, string>> = {
  FOCUS_UNSUPPORTED: 'focus_unsupported',
  FOCUS_UNKNOWN: 'focus_unknown',
  NO_FOCUS: 'focus',
  STATE_APIS_UNSUPPORTED: 'focus_unsupported',
  STATE_VALUES_UNKNOWN: 'focus_unknown',
  MULTIPLE_FOCUSED_WINDOWS: 'focus_unknown',
  NO_FOCUSED_STATE: 'focus',
  FOCUS_MISMATCH: 'focus',
  WINDOW_NOT_ACTIVE: 'focus',
  IDENTITY_UNKNOWN: 'identity_unknown',
  PID_UNSUPPORTED: 'identity_unsupported',
  STATE_UNKNOWN: 'state_unknown',
  TREE_INCOMPLETE: 'incomplete',
  OBSERVATION_UNKNOWN: 'observation_incomplete',
  TARGET_AMBIGUOUS: 'ambiguous',
  TARGET_MISSING: 'missing',
  DOCUMENT_MISSING: 'missing',
  DOCUMENT_AMBIGUOUS: 'ambiguous',
  REVISION_UNKNOWN: 'stale',
  FIXTURE_IDENTITY_MISMATCH: 'fixture_identity',
  SNAPSHOT_STALE: 'stale',
};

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

function sameReference(left: OpaqueReference, right: OpaqueReference): boolean {
  return left.id === right.id
    && left.task === right.task
    && left.target === right.target
    && left.instance === right.instance
    && left.window === right.window
    && left.document === right.document
    && left.revision === right.revision
    && left.snapshot === right.snapshot
    && left.secret === right.secret
    && left.pid === right.pid
    && left.processStartedAt === right.processStartedAt
    && left.windowId === right.windowId
    && left.documentId === right.documentId
    && left.stable === right.stable;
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
    const fresh = await this.transport.observe(request.target, request.document);
    const observed = this.requireObservation(fresh);
    this.assertReady(request, observed, approval);
    const identity = fresh.identity;
    this.assertFixtureIdentity(identity, request);
    this.assertIdentityBinding(identity, observed);
    const target = fresh.target;
    if (target === null) throw new NativeActionError('missing');
    if (target.matches === 0) throw new NativeActionError('missing');
    if (target.matches > 1) throw new NativeActionError('ambiguous');
    if (target.visible === null || target.enabled === null || target.sensitive === null || target.showing === null) {
      throw new NativeActionError('state_unknown');
    }

    const snapshot = await this.inspect();
    const candidates = snapshot.nodes.filter(
      (node) => node.id === target.id && !node.removed && node.target === request.target,
    );
    if (candidates.length === 0) throw new NativeActionError('missing');
    if (candidates.length > 1) throw new NativeActionError('ambiguous');
    const node = candidates[0]!;
    if (
      node.stable !== true
      || node.secret !== target.secret
      || node.documentId !== request.document
      || node.windowId !== identity.window
      || node.processId !== identity.pid
      || node.processStartedAt !== identity.processStartedAt
    ) {
      throw new NativeActionError('stale');
    }
    const reference: OpaqueReference = {
      id: node.id,
      task: request.task,
      target: request.target,
      instance: identity.instance,
      window: identity.window,
      document: identity.document,
      revision: identity.revision,
      snapshot: snapshot.id,
      secret: target.secret,
      pid: identity.pid,
      processStartedAt: identity.processStartedAt,
      windowId: identity.windowId,
      documentId: identity.documentId,
      stable: true,
    };
    const resolved = await this.resolve(reference);
    if (!resolved.reliable || resolved.matches !== 1) throw new NativeActionError('stale');
    return { request, reference, observation: observed, approval };
  }

  async dispatch(preparation: Preparation): Promise<DispatchReceipt> {
    this.assertOpen();
    const key = requestKey(preparation.request);
    if (this.dispatched.has(key)) throw new NativeActionError('duplicate');
    const fresh = await this.prepare(preparation.request, preparation.observation, preparation.approval);
    if (!sameReference(fresh.reference, preparation.reference)) throw new NativeActionError('stale');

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
    const fresh = await this.transport.waitFor(receipt.reference, deadline);
    return this.requireObservation(fresh);
  }

  async observe(): Promise<Observation> {
    this.assertOpen();
    return this.requireObservation(await this.transport.observe());
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.transport.close();
    }
  }

  private requireObservation(fresh: NativeObservation): Observation {
    if (fresh.issues.length > 0) {
      const issue = fresh.issues[0]!;
      throw new NativeActionError(ISSUE_REASONS[issue] ?? 'observation_incomplete');
    }
    if (fresh.focus.status === 'unsupported') throw new NativeActionError('focus_unsupported');
    if (fresh.focus.status === 'unknown') throw new NativeActionError('focus_unknown');
    if (fresh.observation === null) throw new NativeActionError('observation_incomplete');
    if (fresh.focus.status === 'safe' && !fresh.observation.focused) throw new NativeActionError('focus_unknown');
    if (fresh.focus.status === 'no_focus' && fresh.observation.focused) throw new NativeActionError('focus_unknown');
    return fresh.observation;
  }

  private assertFixtureIdentity(identity: NativeIdentity | null, request: Request): asserts identity is NativeIdentity {
    const expectedInstance = this.env.DESKTOP_PILOT_FIXTURE_INSTANCE;
    const expectedPid = Number(this.env.DESKTOP_PILOT_FIXTURE_PID);
    const expectedStartedAt = Number(this.env.DESKTOP_PILOT_FIXTURE_STARTED_AT);
    if (
      expectedInstance === undefined
      || !Number.isSafeInteger(expectedPid)
      || expectedPid <= 0
      || !Number.isSafeInteger(expectedStartedAt)
      || expectedStartedAt < 0
      || identity === null
    ) {
      throw new NativeActionError('fixture_identity');
    }
    if (identity.instance !== request.instance || identity.instance !== expectedInstance) {
      throw new NativeActionError('instance');
    }
    if (identity.pid !== expectedPid || identity.processStartedAt !== expectedStartedAt || request.instance !== expectedInstance) {
      throw new NativeActionError('fixture_identity');
    }
  }

  private assertIdentityBinding(identity: NativeIdentity, observed: Observation): void {
    if (
      identity.app !== observed.app
      || identity.instance !== observed.instance
      || identity.window !== observed.window
      || identity.windowId !== observed.window
      || identity.document !== observed.document
      || identity.documentId !== observed.document
      || identity.revision !== observed.revision
    ) {
      throw new NativeActionError('stale');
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
