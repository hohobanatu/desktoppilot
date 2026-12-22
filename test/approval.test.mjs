import test from 'node:test';
import assert from 'node:assert/strict';
import { ApprovalError, ApprovalLedger, normalizeTimeout, withDeadline } from '../dist/index.js';

const request = {
  task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  target: 'save', operation: 'o', action: 'save', expected: 'v2',
};

test('approval is bound to the request and consumed at most once', () => {
  let now = 100;
  const ledger = new ApprovalLedger(() => now);
  const ticket = ledger.issue(request, 101);
  assert.equal(ledger.consume(request, ticket).spent, true);
  assert.throws(() => ledger.consume(request, ticket), ApprovalError);
});

test('approval cannot be consumed for another target', () => {
  const ledger = new ApprovalLedger(() => 100);
  const ticket = ledger.issue(request, 101);
  assert.throws(() => ledger.consume({ ...request, target: 'export' }, ticket), ApprovalError);
});

test('exact expiry is rejected', () => {
  let now = 100;
  const ledger = new ApprovalLedger(() => now);
  const ticket = ledger.issue(request, 101);
  now = 101;
  assert.throws(() => ledger.consume(request, ticket), ApprovalError);
});

test('revocation and cancellation prevent dispatch', () => {
  const ledger = new ApprovalLedger(() => 100);
  const ticket = ledger.issue(request, 101);
  assert.equal(ledger.revoke(request), 1);
  assert.throws(() => ledger.consume(request, ticket), ApprovalError);
  const second = ledger.issue(request, 101);
  ledger.reserve(request);
  assert.equal(ledger.cancel(request), 1);
  assert.throws(() => ledger.consume(request, second), ApprovalError);
});

test('concurrency reservations are exclusive and releasable', () => {
  const ledger = new ApprovalLedger(() => 100);
  const release = ledger.reserve(request);
  assert.throws(() => ledger.reserve(request), ApprovalError);
  release();
  release();
  assert.doesNotThrow(() => ledger.reserve(request)());
});

test('restart reconciliation revokes old process-lifetime tickets', () => {
  const ledger = new ApprovalLedger(() => 100);
  const ticket = ledger.issue(request, 101);
  assert.equal(ledger.reconcileRestart('p1'), 1);
  assert.throws(() => ledger.consume(request, ticket), ApprovalError);
  assert.equal(ledger.reconcileRestart('other'), 0);
});

test('approval history is bounded and settled tickets stay rejected', () => {
  let now = 100;
  const ledger = new ApprovalLedger(() => now, 1);
  const first = ledger.issue(request, 101);
  assert.equal(ledger.trackedTickets, 1);
  assert.throws(
    () => ledger.issue({ ...request, target: 'export' }, 101),
    (error) => error instanceof ApprovalError && error.code === 'CAPACITY_EXCEEDED',
  );
  ledger.consume(request, first);
  assert.equal(ledger.trackedTickets, 0);
  assert.throws(() => ledger.consume(request, first), ApprovalError);
  const second = ledger.issue(request, 102);
  now = 102;
  assert.equal(ledger.trackedTickets, 0);
  assert.throws(() => ledger.consume(request, second), ApprovalError);
});

test('reservation capacity fails closed and recovers after release', () => {
  const ledger = new ApprovalLedger(() => 100, 1);
  const release = ledger.reserve(request);
  assert.throws(
    () => ledger.reserve({ ...request, target: 'export' }),
    (error) => error instanceof ApprovalError && error.code === 'CAPACITY_EXCEEDED',
  );
  release();
  assert.doesNotThrow(() => ledger.reserve({ ...request, target: 'export' })());
  assert.throws(() => new ApprovalLedger(() => 100, 0), TypeError);
});

test('timeout validation rejects NaN, negative, fractional, and overflowing delays', () => {
  assert.equal(normalizeTimeout(0), 0);
  assert.equal(normalizeTimeout(2_147_483_647), 2_147_483_647);
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, 2_147_483_648]) {
    assert.throws(() => normalizeTimeout(value), RangeError);
  }
});

test('deadline wait rejects instead of retrying', async () => {
  await assert.rejects(withDeadline(Promise.resolve('ok'), Number.NaN), RangeError);
  await assert.rejects(withDeadline(new Promise(() => {}), 5), (error) => error instanceof ApprovalError && error.code === 'DEADLINE_EXCEEDED');
  assert.equal(await withDeadline(Promise.resolve('ok'), 100), 'ok');
});
