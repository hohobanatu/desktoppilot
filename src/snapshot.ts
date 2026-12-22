import type { Snapshot, SnapshotNode } from './port.js';

export interface CompactItem {
  id: string;
  parent: string | null;
  role: string;
  target: string | null;
  focused: boolean;
  required: boolean;
  changed: boolean;
}

export interface CompactSuccess {
  ok: true;
  format: 'dp-snapshot@1';
  snapshot: string;
  base: string | null;
  full: boolean;
  items: CompactItem[];
  removals: string[];
  focus: string | null;
  requiredActions: string[];
  changed: string[];
  truncated: boolean;
  remaining: number;
  bytes: number;
  budgetBytes: number;
}

export interface CompactFailure {
  ok: false;
  error: 'BUDGET_TOO_SMALL' | 'MISSING_BASE';
  bytes: number;
  budgetBytes: number;
  requiredBytes?: number;
}

export type CompactResult = CompactSuccess | CompactFailure;

type CompactFields = Omit<CompactSuccess, 'bytes'>;

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function cloneNode(node: SnapshotNode): SnapshotNode {
  const clone = { ...node };
  if (clone.secret) delete clone.label;
  return clone;
}

function sameNode(left: SnapshotNode | undefined, right: SnapshotNode): boolean {
  return (
    left !== undefined &&
    left.parent === right.parent &&
    left.role === right.role &&
    left.target === right.target &&
    left.label === right.label &&
    left.secret === right.secret &&
    left.focused === right.focused &&
    left.required === right.required &&
    left.changed === right.changed &&
    left.removed === right.removed
  );
}

function itemFor(node: SnapshotNode): CompactItem {
  return {
    id: node.id,
    parent: node.parent,
    role: node.role,
    target: node.target ?? null,
    focused: node.focused,
    required: node.required,
    changed: node.changed,
  };
}

function seal(fields: CompactFields): CompactSuccess {
  let bytes = 0;
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const candidate: CompactSuccess = { ...fields, bytes };
    const measured = utf8Bytes(candidate);
    if (measured === bytes) return candidate;
    bytes = measured;
  }
  const candidate: CompactSuccess = { ...fields, bytes };
  return candidate;
}

function failure(error: CompactFailure['error'], budgetBytes: number, requiredBytes?: number): CompactFailure {
  return requiredBytes === undefined
    ? { ok: false, error, bytes: 0, budgetBytes }
    : { ok: false, error, bytes: requiredBytes, budgetBytes, requiredBytes };
}

export class SnapshotCompactor {
  private readonly states = new Map<string, SnapshotNode[]>();

  constructor(private readonly maxStates = 32) {
    if (!Number.isSafeInteger(maxStates) || maxStates < 1) {
      throw new TypeError('Snapshot history must contain at least one state');
    }
  }

  get historySize(): number {
    return this.states.size;
  }

  full(snapshot: Snapshot, budgetBytes: number): CompactResult {
    this.assertBudget(budgetBytes);
    const nodes = this.remember(snapshot);
    const visible = nodes.filter((node) => !node.removed);
    const removals = nodes.filter((node) => node.removed).map((node) => node.id);
    const fields: CompactFields = {
      ok: true,
      format: 'dp-snapshot@1',
      snapshot: snapshot.id,
      base: null,
      full: true,
      items: visible.map(itemFor),
      removals,
      focus: snapshot.focused,
      requiredActions: visible.filter((node) => node.required).map((node) => node.id),
      changed: visible.filter((node) => node.changed).map((node) => node.id),
      truncated: false,
      remaining: 0,
      budgetBytes,
    };
    return this.fit(fields, visible.length + removals.length);
  }

  delta(baseId: string, snapshot: Snapshot, budgetBytes: number): CompactResult {
    this.assertBudget(budgetBytes);
    const base = this.states.get(baseId);
    if (base === undefined) return failure('MISSING_BASE', budgetBytes);
    const nodes = this.remember(snapshot);

    const baseById = new Map(base.map((node) => [node.id, node]));
    const nextIds = new Set(nodes.map((node) => node.id));
    const removals = base.filter((node) => !nextIds.has(node.id)).map((node) => node.id);
    const changed: SnapshotNode[] = [];
    const visible: SnapshotNode[] = [];
    for (const node of nodes) {
      if (node.removed) {
        if (!removals.includes(node.id)) removals.push(node.id);
        continue;
      }
      visible.push(node);
      if (!sameNode(baseById.get(node.id), node)) changed.push(node);
    }

    removals.sort();
    const fields: CompactFields = {
      ok: true,
      format: 'dp-snapshot@1',
      snapshot: snapshot.id,
      base: baseId,
      full: false,
      items: changed.map(itemFor),
      removals,
      focus: snapshot.focused,
      requiredActions: visible.filter((node) => node.required).map((node) => node.id),
      changed: changed.map((node) => node.id),
      truncated: false,
      remaining: 0,
      budgetBytes,
    };
    return this.fit(fields, changed.length + removals.length);
  }

  private remember(snapshot: Snapshot): SnapshotNode[] {
    const nodes = snapshot.nodes.map(cloneNode);
    this.states.delete(snapshot.id);
    this.states.set(snapshot.id, nodes);
    while (this.states.size > this.maxStates) {
      const oldest = this.states.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.states.delete(oldest);
    }
    return nodes;
  }

  private fit(fields: CompactFields, originalCount: number): CompactResult {
    let items = [...fields.items];
    let removals = [...fields.removals];
    let requiredActions = [...fields.requiredActions];
    let truncated = false;
    let remaining = 0;

    for (;;) {
      const retained = new Set(items.map((item) => item.id));
      const candidate: CompactFields = {
        ...fields,
        items,
        removals,
        requiredActions,
        changed: fields.changed.filter((id) => retained.has(id)),
        truncated,
        remaining,
      };
      const sealed = seal(candidate);
      if (sealed.bytes <= fields.budgetBytes) return sealed;
      if (items.length > 0) {
        items = items.slice(0, -1);
        truncated = true;
        remaining = originalCount - items.length - removals.length;
        if (remaining < 0) remaining = 0;
        continue;
      }
      if (removals.length > 0) {
        remaining += removals.length;
        removals = [];
        truncated = true;
        continue;
      }
      if (requiredActions.length > 0) {
        requiredActions = [];
        truncated = true;
        continue;
      }
      return failure('BUDGET_TOO_SMALL', fields.budgetBytes, sealed.bytes);
    }
  }

  private assertBudget(budgetBytes: number): void {
    if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 0) {
      throw new TypeError('Snapshot budget must be a nonnegative safe integer');
    }
  }
}

export function compactFull(snapshot: Snapshot, budgetBytes: number): CompactResult {
  return new SnapshotCompactor().full(snapshot, budgetBytes);
}
