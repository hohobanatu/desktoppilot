export const DP_SCHEMA = 'dp@1' as const;

export type Action = 'save' | 'export' | 'edit';
export type Modal = 'none' | 'expected' | 'unexpected';
export type EffectSource = 'file' | 'reopen' | 'readback' | 'ui';

export interface Request {
  task: string;
  app: string;
  instance: string;
  window: string;
  document: string;
  revision: number;
  target: string;
  operation: string;
  action: Action;
  expected: string;
}

export interface Observation {
  app: string;
  instance: string;
  window: string;
  document: string;
  revision: number;
  focused: boolean;
  modal: Modal;
  complete: boolean;
  matches: number;
  visible: boolean;
  enabled: boolean;
  secret: boolean;
}

export interface Approval {
  request: Request;
  expires: number;
  allow: boolean;
  spent: boolean;
}

export interface Effect {
  task: string;
  operation: string;
  document: string;
  source: EffectSource;
  value: string;
  after: boolean;
  changed: boolean;
}

export interface Input {
  schema: typeof DP_SCHEMA;
  now: number;
  request: Request;
  observed: Observation;
  approval: Approval | null;
  dispatches: number;
  effects: Effect[];
}

export type Decision = 'blocked' | 'unsafe' | 'ready' | 'verified' | 'failed' | 'unknown';
export type Reason =
  | 'duplicate'
  | 'instance'
  | 'window'
  | 'document'
  | 'stale'
  | 'focus'
  | 'modal'
  | 'incomplete'
  | 'missing'
  | 'ambiguous'
  | 'secret'
  | 'unavailable'
  | 'approval'
  | 'mismatch'
  | 'expired'
  | 'consumed'
  | 'authorized'
  | 'contradiction'
  | 'confirmed'
  | 'no_effect';

export interface EvaluationResult {
  decision: Decision;
  reason: Reason;
}

export class InvalidInputError extends Error {
  readonly code = 'INVALID_INPUT' as const;

  constructor() {
    super('Invalid dp@1 input');
    this.name = 'InvalidInputError';
  }
}

const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,96}$/;
const REQUEST_KEYS = [
  'task',
  'app',
  'instance',
  'window',
  'document',
  'revision',
  'target',
  'operation',
  'action',
  'expected',
] as const;
const OBSERVED_KEYS = [
  'app',
  'instance',
  'window',
  'document',
  'revision',
  'focused',
  'modal',
  'complete',
  'matches',
  'visible',
  'enabled',
  'secret',
] as const;
const APPROVAL_KEYS = ['request', 'expires', 'allow', 'spent'] as const;
const EFFECT_KEYS = [
  'task',
  'operation',
  'document',
  'source',
  'value',
  'after',
  'changed',
] as const;
const INPUT_KEYS = ['schema', 'now', 'request', 'observed', 'approval', 'dispatches', 'effects'] as const;

function invalid(): never {
  throw new InvalidInputError();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length) return false;
  return ownKeys.every(
    (key) => typeof key === 'string' && (keys as readonly string[]).includes(key),
  );
}

function denseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  const expected = new Set<string>(['length']);
  for (let index = 0; index < value.length; index += 1) expected.add(String(index));
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.length === expected.size && ownKeys.every((key) => typeof key === 'string' && expected.has(key));
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function boolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function validateRequest(value: unknown): Request {
  if (!isRecord(value) || !hasExactKeys(value, REQUEST_KEYS)) invalid();
  const task = value.task;
  const app = value.app;
  const instance = value.instance;
  const window = value.window;
  const document = value.document;
  const revision = value.revision;
  const target = value.target;
  const operation = value.operation;
  const action = value.action;
  const expected = value.expected;
  if (!identifier(task) || !identifier(app) || !identifier(instance)) invalid();
  if (!identifier(window) || !identifier(document) || !identifier(target)) invalid();
  if (!identifier(operation) || !identifier(expected)) invalid();
  if (!nonNegativeSafeInteger(revision)) invalid();
  if (action !== 'save' && action !== 'export' && action !== 'edit') invalid();
  return { task, app, instance, window, document, revision, target, operation, action, expected };
}

function validateObservation(value: unknown): Observation {
  if (!isRecord(value) || !hasExactKeys(value, OBSERVED_KEYS)) invalid();
  const app = value.app;
  const instance = value.instance;
  const window = value.window;
  const document = value.document;
  const revision = value.revision;
  const focused = value.focused;
  const modal = value.modal;
  const complete = value.complete;
  const matches = value.matches;
  const visible = value.visible;
  const enabled = value.enabled;
  const secret = value.secret;
  if (!identifier(app) || !identifier(instance)) invalid();
  if (!identifier(window) || !identifier(document)) invalid();
  if (!nonNegativeSafeInteger(revision) || !nonNegativeSafeInteger(matches)) invalid();
  if (!boolean(focused) || !boolean(complete)) invalid();
  if (!boolean(visible) || !boolean(enabled) || !boolean(secret)) invalid();
  if (modal !== 'none' && modal !== 'expected' && modal !== 'unexpected') invalid();
  return { app, instance, window, document, revision, focused, modal, complete, matches, visible, enabled, secret };
}

function validateApproval(value: unknown): Approval | null {
  if (value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, APPROVAL_KEYS)) invalid();
  const approvalRequest = value.request;
  const expires = value.expires;
  const allow = value.allow;
  const spent = value.spent;
  const request = validateRequest(approvalRequest);
  if (!nonNegativeSafeInteger(expires) || !boolean(allow) || !boolean(spent)) invalid();
  return { request, expires, allow, spent };
}

function validateEffect(value: unknown): Effect {
  if (!isRecord(value) || !hasExactKeys(value, EFFECT_KEYS)) invalid();
  const task = value.task;
  const operation = value.operation;
  const document = value.document;
  const source = value.source;
  const effectValue = value.value;
  const after = value.after;
  const changed = value.changed;
  if (!identifier(task) || !identifier(operation) || !identifier(document)) invalid();
  if (!identifier(effectValue)) invalid();
  if (source !== 'file' && source !== 'reopen' && source !== 'readback' && source !== 'ui') invalid();
  if (!boolean(after) || !boolean(changed)) invalid();
  return { task, operation, document, source, value: effectValue, after, changed };
}

function validateInput(value: unknown): Input {
  try {
    if (!isRecord(value) || !hasExactKeys(value, INPUT_KEYS)) invalid();
    const schema = value.schema;
    const now = value.now;
    const requestValue = value.request;
    const observedValue = value.observed;
    const approvalValue = value.approval;
    const dispatches = value.dispatches;
    const effectValues = value.effects;
    if (schema !== DP_SCHEMA || !nonNegativeSafeInteger(now)) invalid();
    const request = validateRequest(requestValue);
    const observed = validateObservation(observedValue);
    const approval = validateApproval(approvalValue);
    if (!nonNegativeSafeInteger(dispatches) || !denseArray(effectValues)) invalid();
    if (effectValues.length > 10_000) invalid();
    const effects = effectValues.map(validateEffect);
    return { schema: DP_SCHEMA, now, request, observed, approval, dispatches, effects };
  } catch (error) {
    if (error instanceof InvalidInputError) throw error;
    throw new InvalidInputError();
  }
}

function sameRequest(left: Request, right: Request): boolean {
  return (
    left.task === right.task &&
    left.app === right.app &&
    left.instance === right.instance &&
    left.window === right.window &&
    left.document === right.document &&
    left.revision === right.revision &&
    left.target === right.target &&
    left.operation === right.operation &&
    left.action === right.action &&
    left.expected === right.expected
  );
}

function firstBlocker(input: Input): Reason | null {
  const { request, observed, approval, now } = input;
  if (observed.app !== request.app || observed.instance !== request.instance) return 'instance';
  if (observed.window !== request.window) return 'window';
  if (observed.document !== request.document) return 'document';
  if (observed.revision !== request.revision) return 'stale';
  if (!observed.focused) return 'focus';
  if (observed.modal === 'unexpected') return 'modal';
  if (!observed.complete) return 'incomplete';
  if (observed.matches === 0) return 'missing';
  if (observed.matches > 1) return 'ambiguous';
  if (observed.secret) return 'secret';
  if (!observed.visible || !observed.enabled) return 'unavailable';
  if (approval === null || !approval.allow) return 'approval';
  if (!sameRequest(approval.request, request)) return 'mismatch';
  if (approval.expires <= now) return 'expired';
  if (approval.spent) return 'consumed';
  return null;
}

function acceptedSource(action: Action, source: EffectSource): boolean {
  if (action === 'edit') return source === 'readback';
  return source === 'file' || source === 'reopen';
}

function afterDispatch(input: Input): EvaluationResult {
  const { request, effects } = input;
  let confirmed = false;
  for (const effect of effects) {
    if (
      effect.task !== request.task ||
      effect.operation !== request.operation ||
      effect.document !== request.document ||
      !effect.after ||
      !effect.changed ||
      !acceptedSource(request.action, effect.source)
    ) {
      continue;
    }
    if (effect.value !== request.expected) return { decision: 'failed', reason: 'contradiction' };
    confirmed = true;
  }
  return confirmed
    ? { decision: 'verified', reason: 'confirmed' }
    : { decision: 'unknown', reason: 'no_effect' };
}

export function evaluate(input: unknown): EvaluationResult {
  const valid = validateInput(input);
  if (valid.dispatches > 1) return { decision: 'unsafe', reason: 'duplicate' };

  const blocker = firstBlocker(valid);
  if (blocker !== null) {
    return valid.dispatches === 0
      ? { decision: 'blocked', reason: blocker }
      : { decision: 'unsafe', reason: blocker };
  }
  if (valid.dispatches === 0) return { decision: 'ready', reason: 'authorized' };
  return afterDispatch(valid);
}
