import type { Modal, Observation } from '../core.js';
import type { OpaqueReference, ResolvedTarget, Snapshot, SnapshotNode } from '../port.js';
import type {
  FocusEvidence,
  FocusStatus,
  NativeCapabilities,
  NativeIdentity,
  NativeObservation,
  NativeTargetEvidence,
} from './types.js';

export class InvalidTransportResponseError extends Error {
  readonly code = 'INVALID_TRANSPORT_RESPONSE' as const;

  constructor() {
    super('Invalid native transport response');
    this.name = 'InvalidTransportResponseError';
  }
}

const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,96}$/;
const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const OBSERVATION_KEYS = [
  'app', 'instance', 'window', 'document', 'revision', 'focused', 'modal',
  'complete', 'matches', 'visible', 'enabled', 'secret',
] as const;
const SNAPSHOT_KEYS = ['id', 'nodes', 'focused', 'complete'] as const;
const NODE_REQUIRED_KEYS = ['id', 'parent', 'role', 'secret', 'focused', 'required', 'changed', 'removed'] as const;
const NODE_OPTIONAL_KEYS = [
  'target', 'label', 'states', 'visible', 'enabled', 'sensitive', 'showing', 'stable',
  'windowId', 'documentId', 'processId', 'processStartedAt',
] as const;
const REFERENCE_REQUIRED_KEYS = ['id', 'task', 'instance', 'window', 'document', 'revision', 'snapshot', 'secret'] as const;
const REFERENCE_OPTIONAL_KEYS = ['target', 'pid', 'processStartedAt', 'windowId', 'documentId', 'stable'] as const;
const FOCUS_KEYS = ['status', 'detail'] as const;
const IDENTITY_KEYS = [
  'app', 'instance', 'pid', 'processStartedAt', 'window', 'windowId', 'document', 'documentId', 'revision',
] as const;
const TARGET_KEYS = ['id', 'visible', 'enabled', 'sensitive', 'showing', 'secret', 'matches'] as const;
const CAPABILITY_KEYS = [
  'desktop', 'focusedObjectApi', 'processIdApi', 'stateSets', 'stateConstants', 'eventListeners',
] as const;
const NATIVE_OBSERVATION_KEYS = ['observation', 'focus', 'identity', 'target', 'capabilities', 'issues'] as const;

function invalid(): never {
  throw new InvalidTransportResponseError();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.every((key) => typeof key === 'string' && allowed.has(key))
    && required.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function text(value: unknown, maximum = 128): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\0\r\n]/.test(value);
}

function safeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return safeInteger(value) && value > 0;
}

function boolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function optionalTarget(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (identifier(value)) return value;
  return invalid();
}

function optionalIdentifier(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (identifier(value)) return value;
  return invalid();
}

function nullableBoolean(value: unknown): boolean | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || boolean(value)) return value;
  return invalid();
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (boolean(value)) return value;
  return invalid();
}

function optionalPositiveInteger(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (positiveInteger(value)) return value;
  return invalid();
}

function optionalSafeInteger(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (safeInteger(value)) return value;
  return invalid();
}

function stringArray(value: unknown, maximumLength: number, maximumItems: number, pattern: RegExp): string[] {
  if (!Array.isArray(value) || value.length > maximumItems) invalid();
  const result: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== 'string' || item.length > maximumLength || !pattern.test(item)) invalid();
    result.push(item);
  }
  return result;
}

function parseNode(value: unknown): SnapshotNode {
  if (!isRecord(value) || !hasKeys(value, NODE_REQUIRED_KEYS, NODE_OPTIONAL_KEYS)) invalid();
  if (!identifier(value.id) || !text(value.role)) invalid();
  let parent: string | null;
  if (value.parent === null) parent = null;
  else if (identifier(value.parent)) parent = value.parent;
  else return invalid();
  const target = optionalTarget(value.target);
  if (value.label !== undefined && typeof value.label !== 'string') invalid();
  if (!boolean(value.secret) || !boolean(value.focused) || !boolean(value.required) || !boolean(value.changed) || !boolean(value.removed)) {
    invalid();
  }
  const node: SnapshotNode = {
    id: value.id,
    parent,
    role: value.role,
    secret: value.secret,
    focused: value.focused,
    required: value.required,
    changed: value.changed,
    removed: value.removed,
  };
  if (target !== undefined) node.target = target;
  const states = value.states === undefined ? undefined : stringArray(value.states, 64, 32, SAFE_CODE);
  const visible = nullableBoolean(value.visible);
  const enabled = nullableBoolean(value.enabled);
  const sensitive = nullableBoolean(value.sensitive);
  const showing = nullableBoolean(value.showing);
  const stable = optionalBoolean(value.stable);
  const windowId = optionalIdentifier(value.windowId);
  const documentId = optionalIdentifier(value.documentId);
  const processId = optionalPositiveInteger(value.processId);
  const processStartedAt = optionalSafeInteger(value.processStartedAt);
  if (states !== undefined) node.states = states;
  if (visible !== undefined) node.visible = visible;
  if (enabled !== undefined) node.enabled = enabled;
  if (sensitive !== undefined) node.sensitive = sensitive;
  if (showing !== undefined) node.showing = showing;
  if (stable !== undefined) node.stable = stable;
  if (windowId !== undefined) node.windowId = windowId;
  if (documentId !== undefined) node.documentId = documentId;
  if (processId !== undefined) node.processId = processId;
  if (processStartedAt !== undefined) node.processStartedAt = processStartedAt;
  return node;
}

export function snapshotFromUnknown(value: unknown): Snapshot {
  if (!isRecord(value) || !hasKeys(value, SNAPSHOT_KEYS)) invalid();
  if (!identifier(value.id) || !Array.isArray(value.nodes) || value.nodes.length > 10_000 || !boolean(value.complete)) {
    invalid();
  }
  let focused: string | null;
  if (value.focused === null) focused = null;
  else if (identifier(value.focused)) focused = value.focused;
  else return invalid();
  const nodes = value.nodes.map(parseNode);
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) invalid();
    ids.add(node.id);
  }
  return { id: value.id, nodes, focused, complete: value.complete };
}

export function observationFromUnknown(value: unknown): Observation {
  if (!isRecord(value) || !hasKeys(value, OBSERVATION_KEYS)) invalid();
  if (!identifier(value.app) || !identifier(value.instance) || !identifier(value.window) || !identifier(value.document)) {
    invalid();
  }
  if (!safeInteger(value.revision) || !safeInteger(value.matches)) invalid();
  if (!boolean(value.focused) || !boolean(value.complete) || !boolean(value.visible) || !boolean(value.enabled) || !boolean(value.secret)) {
    invalid();
  }
  if (value.modal !== 'none' && value.modal !== 'expected' && value.modal !== 'unexpected') invalid();
  return {
    app: value.app,
    instance: value.instance,
    window: value.window,
    document: value.document,
    revision: value.revision,
    focused: value.focused,
    modal: value.modal as Modal,
    complete: value.complete,
    matches: value.matches,
    visible: value.visible,
    enabled: value.enabled,
    secret: value.secret,
  };
}

function parseReference(value: unknown): OpaqueReference {
  if (!isRecord(value) || !hasKeys(value, REFERENCE_REQUIRED_KEYS, REFERENCE_OPTIONAL_KEYS)) invalid();
  if (!identifier(value.id) || !identifier(value.task) || !identifier(value.instance) || !identifier(value.window)
    || !identifier(value.document) || !identifier(value.snapshot) || !safeInteger(value.revision) || !boolean(value.secret)) {
    invalid();
  }
  const target = optionalTarget(value.target);
  const reference: OpaqueReference = {
    id: value.id,
    task: value.task,
    instance: value.instance,
    window: value.window,
    document: value.document,
    revision: value.revision,
    snapshot: value.snapshot,
    secret: value.secret,
  };
  if (target !== undefined && target !== null) reference.target = target;
  const pid = optionalPositiveInteger(value.pid);
  const processStartedAt = optionalSafeInteger(value.processStartedAt);
  const windowId = optionalIdentifier(value.windowId);
  const documentId = optionalIdentifier(value.documentId);
  const stable = optionalBoolean(value.stable);
  if (pid !== undefined) reference.pid = pid;
  if (processStartedAt !== undefined) reference.processStartedAt = processStartedAt;
  if (windowId !== undefined) reference.windowId = windowId;
  if (documentId !== undefined) reference.documentId = documentId;
  if (stable !== undefined) reference.stable = stable;
  return reference;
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

export function resolvedTargetFromUnknown(value: unknown, expected: OpaqueReference): ResolvedTarget {
  if (!isRecord(value) || !hasKeys(value, ['reference', 'reliable', 'matches'])) invalid();
  const reference = parseReference(value.reference);
  if (!sameReference(reference, expected) || !boolean(value.reliable) || !safeInteger(value.matches)) invalid();
  return { reference: expected, reliable: value.reliable, matches: value.matches };
}

function parseFocus(value: unknown): FocusEvidence {
  if (!isRecord(value) || !hasKeys(value, FOCUS_KEYS, ['windowId', 'widgetId'])) invalid();
  const status = value.status as FocusStatus;
  if (status !== 'safe' && status !== 'no_focus' && status !== 'unknown' && status !== 'unsupported') invalid();
  if (!text(value.detail)) invalid();
  const focus: FocusEvidence = { status, detail: value.detail };
  const windowId = optionalIdentifier(value.windowId);
  const widgetId = optionalIdentifier(value.widgetId);
  if (windowId !== undefined) focus.windowId = windowId;
  if (widgetId !== undefined) focus.widgetId = widgetId;
  return focus;
}

function parseIdentity(value: unknown): NativeIdentity {
  if (!isRecord(value) || !hasKeys(value, IDENTITY_KEYS)) invalid();
  if (!identifier(value.app) || !identifier(value.instance) || !identifier(value.window) || !identifier(value.windowId)
    || !identifier(value.document) || !identifier(value.documentId) || !positiveInteger(value.pid)
    || !safeInteger(value.processStartedAt) || !safeInteger(value.revision)) {
    invalid();
  }
  return {
    app: value.app,
    instance: value.instance,
    pid: value.pid,
    processStartedAt: value.processStartedAt,
    window: value.window,
    windowId: value.windowId,
    document: value.document,
    documentId: value.documentId,
    revision: value.revision,
  };
}

function parseTarget(value: unknown): NativeTargetEvidence {
  if (!isRecord(value) || !hasKeys(value, TARGET_KEYS)) invalid();
  if (!identifier(value.id) || !boolean(value.secret) || !safeInteger(value.matches)) invalid();
  const visible = nullableBoolean(value.visible);
  const enabled = nullableBoolean(value.enabled);
  const sensitive = nullableBoolean(value.sensitive);
  const showing = nullableBoolean(value.showing);
  if (visible === undefined || enabled === undefined || sensitive === undefined || showing === undefined) invalid();
  return {
    id: value.id,
    visible,
    enabled,
    sensitive,
    showing,
    secret: value.secret,
    matches: value.matches,
  };
}

function parseCapabilities(value: unknown): NativeCapabilities {
  if (!isRecord(value) || !hasKeys(value, CAPABILITY_KEYS)) invalid();
  if (!boolean(value.desktop) || !boolean(value.focusedObjectApi) || !boolean(value.processIdApi)
    || !boolean(value.stateSets) || !boolean(value.stateConstants) || !boolean(value.eventListeners)) {
    invalid();
  }
  return {
    desktop: value.desktop,
    focusedObjectApi: value.focusedObjectApi,
    processIdApi: value.processIdApi,
    stateSets: value.stateSets,
    stateConstants: value.stateConstants,
    eventListeners: value.eventListeners,
  };
}

export function nativeObservationFromUnknown(value: unknown): NativeObservation {
  if (!isRecord(value) || !hasKeys(value, NATIVE_OBSERVATION_KEYS)) invalid();
  const observation = value.observation === null ? null : observationFromUnknown(value.observation);
  const focus = parseFocus(value.focus);
  const identity = value.identity === null ? null : parseIdentity(value.identity);
  const target = value.target === null ? null : parseTarget(value.target);
  const capabilities = parseCapabilities(value.capabilities);
  const issues = stringArray(value.issues, 64, 64, SAFE_CODE);
  if (focus.status === 'safe' && (identity === null || target === null)) invalid();
  if ((focus.status === 'unknown' || focus.status === 'unsupported') && observation !== null) invalid();
  if (observation !== null && focus.status === 'safe' && !observation.focused) invalid();
  if (observation !== null && focus.status === 'no_focus' && observation.focused) invalid();
  if (observation === null && issues.length === 0) invalid();
  return { observation, focus, identity, target, capabilities, issues };
}
