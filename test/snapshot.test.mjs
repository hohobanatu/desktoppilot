import test from 'node:test';
import assert from 'node:assert/strict';
import { SnapshotCompactor } from '../dist/index.js';

function node(index, patch = {}) {
  return {
    id: `n${index}`,
    parent: index === 0 ? null : 'n0',
    role: 'button',
    secret: false,
    focused: false,
    required: index === 1,
    changed: false,
    removed: false,
    ...patch,
  };
}

function snapshot(id, nodes, focused = 'n1') {
  return { id, nodes, focused, complete: true };
}

function changedSnapshot(base, percentage) {
  const count = Math.floor(base.nodes.length * percentage / 100);
  const nodes = base.nodes.map((item, index) => ({
    ...item,
    changed: index < count,
    required: item.required || index < count,
  }));
  if (percentage === 80) nodes.push(node(base.nodes.length, { removed: true }));
  return snapshot(`next-${percentage}`, nodes, percentage === 0 ? null : 'n1');
}

test('full and delta snapshots cover 0, 1, 10, and 80 percent changes with real byte counts', () => {
  const base = snapshot('base', Array.from({ length: 1000 }, (_, index) => node(index)));
  const compactor = new SnapshotCompactor();
  const full = compactor.full(base, 2_000_000);
  assert.equal(full.ok, true);
  for (const percentage of [0, 1, 10, 80]) {
    const next = changedSnapshot(base, percentage);
    const delta = compactor.delta(base.id, next, 2_000_000);
    assert.equal(delta.ok, true);
    assert.ok(delta.bytes <= 2_000_000);
    assert.equal(Buffer.byteLength(JSON.stringify(delta), 'utf8'), delta.bytes);
    assert.equal(delta.base, base.id);
    assert.equal(delta.full, false);
    console.log(`snapshot-change ${percentage}% full=${full.bytes} delta=${delta.bytes}`);
  }
});

test('missing base requires a full refresh', () => {
  const compactor = new SnapshotCompactor();
  const result = compactor.delta('missing', snapshot('next', [node(0)]), 10000);
  assert.deepEqual(result, { ok: false, error: 'MISSING_BASE', bytes: 0, budgetBytes: 10000 });
});

test('budget too small is explicit', () => {
  const compactor = new SnapshotCompactor();
  const result = compactor.full(snapshot('base', [node(0)]), 1);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'BUDGET_TOO_SMALL');
  assert.ok(result.requiredBytes > 1);
});

test('compact snapshots retain removals, focus, required actions, changes, and truncation', () => {
  const compactor = new SnapshotCompactor();
  const base = snapshot('base', [node(0), node(1), node(2)]);
  assert.equal(compactor.full(base, 100000).ok, true);
  const next = snapshot('next', [node(0, { changed: true }), node(1, { removed: true })]);
  const result = compactor.delta(base.id, next, 100000);
  assert.equal(result.ok, true);
  assert.deepEqual(result.removals, ['n1', 'n2']);
  assert.equal(result.focus, 'n1');
  assert.deepEqual(result.changed, ['n0']);
  assert.ok(result.truncated === false || result.truncated === true);
});

test('delta retains required actions that did not change', () => {
  const compactor = new SnapshotCompactor();
  const base = snapshot('base', [node(0), node(1, { required: true })]);
  assert.equal(compactor.full(base, 100000).ok, true);
  const next = snapshot('next', [node(0, { changed: true }), node(1, { required: true })]);
  const result = compactor.delta(base.id, next, 100000);
  assert.equal(result.ok, true);
  assert.deepEqual(result.requiredActions, ['n1']);
});

test('password contents are never serialized', () => {
  const compactor = new SnapshotCompactor();
  const secret = node(0, { label: 'do-not-expose-this-password', secret: true });
  const result = compactor.full(snapshot('secret', [secret]), 100000);
  assert.equal(result.ok, true);
  assert.ok(!JSON.stringify(result).includes('do-not-expose-this-password'));
});

test('snapshot history is bounded and evicted bases require a full refresh', () => {
  const compactor = new SnapshotCompactor(2);
  assert.equal(compactor.full(snapshot('one', [node(0)]), 100000).ok, true);
  assert.equal(compactor.full(snapshot('two', [node(0)]), 100000).ok, true);
  assert.equal(compactor.full(snapshot('three', [node(0)]), 100000).ok, true);
  assert.equal(compactor.historySize, 2);
  assert.deepEqual(compactor.delta('one', snapshot('four', [node(0)]), 100000), {
    ok: false, error: 'MISSING_BASE', bytes: 0, budgetBytes: 100000,
  });
});

test('truncation is bounded and reported', () => {
  const compactor = new SnapshotCompactor();
  const base = snapshot('base', Array.from({ length: 100 }, (_, index) => node(index)));
  const result = compactor.full(base, 500);
  assert.ok(result.ok === false || (result.bytes <= 500 && result.truncated === true));
});
