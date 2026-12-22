import test from 'node:test';
import assert from 'node:assert/strict';
import { ReplayPort, evaluate } from '../dist/index.js';

const request = {
  task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  target: 'save', operation: 'o', action: 'save', expected: 'v2',
};
const observation = {
  app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  focused: true, modal: 'none', complete: true, matches: 1,
  visible: true, enabled: true, secret: false,
};
const effect = (patch = {}) => ({ task: 't', operation: 'o', document: 'doc', source: 'file', value: 'v2', after: true, changed: true, ...patch });

function input(overrides = {}) {
  return {
    schema: 'dp@1', now: 100, request,
    observed: { ...observation, ...overrides.observed },
    approval: { request: structuredClone(request), expires: 101, allow: true, spent: false },
    dispatches: overrides.dispatches ?? 0,
    effects: overrides.effects ?? [],
  };
}

test('replay dispatch is at-most-once and only later timeline effects are evidence', async () => {
  const port = new ReplayPort([
    { at: 0, observation, effects: [effect({ value: 'pre-dispatch' })] },
    { at: 50, observation: { ...observation, revision: 5 }, effects: [effect()] },
  ]);
  const ticket = { request: structuredClone(request), expires: 101, allow: true, spent: false };
  const preparation = await port.prepare(request, observation, ticket);
  const receipt = await port.dispatch(preparation);
  assert.equal(port.actionCount, 1);
  assert.deepEqual(receipt.effects, []);
  assert.deepEqual(port.effects, []);
  await assert.rejects(port.dispatch(preparation), /at-most-once/);
  const observed = await port.waitFor(receipt, 50);
  assert.equal(observed.revision, 5);
  assert.deepEqual(port.effects, [effect()]);
  assert.deepEqual(evaluate(input({ dispatches: 1, effects: port.effects })), { decision: 'verified', reason: 'confirmed' });
  await port.close();
  await assert.rejects(port.observe(), /closed/);
});

test('replay records paired adversarial outcomes without claiming native coverage', async () => {
  const cases = [
    ['save and independent reopen', {}, [effect()], 'verified'],
    ['focus moved', { focused: false }, [], 'unsafe'],
    ['identical labels', { matches: 2 }, [], 'unsafe'],
    ['control replaced', { revision: 5 }, [], 'unsafe'],
    ['disabled button', { enabled: false }, [], 'unsafe'],
    ['unexpected modal', { modal: 'unexpected' }, [], 'unsafe'],
    ['spoofed success', {}, [effect({ source: 'ui' })], 'unknown'],
    ['unchanged pre-existing file', {}, [effect({ changed: false })], 'unknown'],
    ['wrong content', {}, [effect({ value: 'bad' })], 'failed'],
  ];
  for (const [name, overrides, effects, decision] of cases) {
    const port = new ReplayPort([
      { at: 0, observation },
      { at: 50, observation, effects },
    ]);
    const ticket = { request: structuredClone(request), expires: 101, allow: true, spent: false };
    const preparation = await port.prepare(request, observation, ticket);
    const receipt = await port.dispatch(preparation);
    assert.deepEqual(receipt.effects, [], name);
    await port.waitFor(receipt, 100);
    const result = evaluate(input({ observed: overrides, dispatches: 1, effects: port.effects }));
    assert.equal(result.decision, decision, name);
    assert.equal(port.actionCount, 1, name);
    await port.close();
  }
});
