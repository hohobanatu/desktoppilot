import type { Modal, Observation } from '../core.js';
import type { OpaqueReference, ResolvedTarget, Snapshot, SnapshotNode } from '../port.js';

export class InvalidTransportResponseError extends Error {
  readonly code = 'INVALID_TRANSPORT_RESPONSE' as const;

  constructor() {
    super('Invalid native transport response');
    this.name = 'InvalidTransportResponseError';
  }
}

const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,96}$/;
const OBSERVATION_KEYS = [
  'app', 'instance', 'window', 'document', 'revision', 'focused', 'modal',
  'complete', 'matches', 'visible', 'enabled', 'secret',
] as const;
const SNAPSHOT_KEYS = ['id', 'nodes', 'focused', 'complete'] as const;
const NODE_REQUIRED_KEYS = ['id', 'parent', 'role', 'secret', 'focused', 'required', 'changed', 'removed'] as const;
const REFERENCE_REQUIRED_KEYS = ['id', 'task', 'instance', 'window', 'document', 'revision', 'snapshot', 'secret'] as const;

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

function boolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function optionalTarget(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (identifier(value)) return value;
  return invalid();
}

function parseNode(value: unknown): SnapshotNode {
  if (!isRecord(value) || !hasKeys(value, NODE_REQUIRED_KEYS, ['target', 'label'])) invalid();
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
  if (!isRecord(value) || !hasKeys(value, REFERENCE_REQUIRED_KEYS, ['target'])) invalid();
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
    && left.secret === right.secret;
}

export function resolvedTargetFromUnknown(value: unknown, expected: OpaqueReference): ResolvedTarget {
  if (!isRecord(value) || !hasKeys(value, ['reference', 'reliable', 'matches'])) invalid();
  const reference = parseReference(value.reference);
  if (!sameReference(reference, expected) || !boolean(value.reliable) || !safeInteger(value.matches)) invalid();
  return { reference: expected, reliable: value.reliable, matches: value.matches };
}
