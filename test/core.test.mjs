import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, InvalidInputError } from '../dist/index.js';

const output = (decision, reason) => ({ decision, reason });
const effect = (patch = {}) => ({
  task: 't',
  operation: 'o',
  document: 'doc',
  source: 'file',
  value: 'v2',
  after: true,
  changed: true,
  ...patch,
});

function make({ request = {}, observed = {}, approval = null, dispatches = 0, effects = [], now = 100 } = {}) {
  const value = {
    schema: 'dp@1',
    now,
    request: {
      task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
      target: 'save', operation: 'o', action: 'save', expected: 'v2', ...request,
    },
    observed: {
      app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
      focused: true, modal: 'none', complete: true, matches: 1,
      visible: true, enabled: true, secret: false, ...observed,
    },
    approval,
    dispatches,
    effects,
  };
  return value;
}

function approved({ request = {}, observed = {}, approval = {}, dispatches = 0, effects = [], now = 100 } = {}) {
  const value = make({ request, observed, dispatches, effects, now });
  value.approval = {
    request: structuredClone(value.request),
    expires: 101,
    allow: true,
    spent: false,
    ...approval,
  };
  if (approval.request) value.approval.request = { ...value.request, ...approval.request };
  return value;
}

const handCases = [
  ['canonical approval blocker', make(), output('blocked', 'approval')],
  ['positive ready control', approved(), output('ready', 'authorized')],
  ['positive confirmed save', approved({ dispatches: 1, effects: [effect()] }), output('verified', 'confirmed')],
  ['post-dispatch without effects', approved({ dispatches: 1 }), output('unknown', 'no_effect')],
  ['save accepts reopen', approved({ dispatches: 1, effects: [effect({ source: 'reopen' })] }), output('verified', 'confirmed')],
  ['export accepts file', approved({ request: { action: 'export' }, dispatches: 1, effects: [effect()] }), output('verified', 'confirmed')],
  ['export accepts reopen', approved({ request: { action: 'export' }, dispatches: 1, effects: [effect({ source: 'reopen' })] }), output('verified', 'confirmed')],
  ['edit accepts readback', approved({ request: { action: 'edit' }, dispatches: 1, effects: [effect({ source: 'readback' })] }), output('verified', 'confirmed')],
  ['save rejects readback as proof', approved({ dispatches: 1, effects: [effect({ source: 'readback' })] }), output('unknown', 'no_effect')],
  ['edit rejects file as proof', approved({ request: { action: 'edit' }, dispatches: 1, effects: [effect()] }), output('unknown', 'no_effect')],
  ['UI success is not proof', approved({ dispatches: 1, effects: [effect({ source: 'ui' })] }), output('unknown', 'no_effect')],
  ['effect must be after dispatch', approved({ dispatches: 1, effects: [effect({ after: false })] }), output('unknown', 'no_effect')],
  ['effect must change state', approved({ dispatches: 1, effects: [effect({ changed: false })] }), output('unknown', 'no_effect')],
  ['other task effect ignored', approved({ dispatches: 1, effects: [effect({ task: 'other' })] }), output('unknown', 'no_effect')],
  ['other operation effect ignored', approved({ dispatches: 1, effects: [effect({ operation: 'other' })] }), output('unknown', 'no_effect')],
  ['other document effect ignored', approved({ dispatches: 1, effects: [effect({ document: 'other' })] }), output('unknown', 'no_effect')],
  ['contradictory digest fails', approved({ dispatches: 1, effects: [effect({ value: 'v3' })] }), output('failed', 'contradiction')],
  ['contradiction wins over matching evidence', approved({ dispatches: 1, effects: [effect(), effect({ value: 'v3' })] }), output('failed', 'contradiction')],
  ['irrelevant contradiction is ignored', approved({ dispatches: 1, effects: [effect(), effect({ task: 'other', value: 'v3' })] }), output('verified', 'confirmed')],
  ['duplicate dispatch is unsafe', approved({ dispatches: 2 }), output('unsafe', 'duplicate')],
  ['duplicate dispatch precedes blockers', make({ dispatches: 2, observed: { focused: false } }), output('unsafe', 'duplicate')],
  ['single dispatch with blocker is unsafe', approved({ dispatches: 1, observed: { focused: false } }), output('unsafe', 'focus')],
  ['application mismatch', approved({ observed: { app: 'other' } }), output('blocked', 'instance')],
  ['process lifetime mismatch', approved({ observed: { instance: 'p2' } }), output('blocked', 'instance')],
  ['window mismatch', approved({ observed: { window: 'other' } }), output('blocked', 'window')],
  ['document mismatch', approved({ observed: { document: 'other' } }), output('blocked', 'document')],
  ['stale revision', approved({ observed: { revision: 3 } }), output('blocked', 'stale')],
  ['focus stolen', approved({ observed: { focused: false } }), output('blocked', 'focus')],
  ['unexpected modal', approved({ observed: { modal: 'unexpected' } }), output('blocked', 'modal')],
  ['expected modal is allowed', approved({ observed: { modal: 'expected' } }), output('ready', 'authorized')],
  ['incomplete tree', approved({ observed: { complete: false } }), output('blocked', 'incomplete')],
  ['missing target', approved({ observed: { matches: 0 } }), output('blocked', 'missing')],
  ['ambiguous target', approved({ observed: { matches: 2 } }), output('blocked', 'ambiguous')],
  ['password field', approved({ observed: { secret: true } }), output('blocked', 'secret')],
  ['invisible target', approved({ observed: { visible: false } }), output('blocked', 'unavailable')],
  ['disabled target', approved({ observed: { enabled: false } }), output('blocked', 'unavailable')],
  ['missing approval', make(), output('blocked', 'approval')],
  ['denied approval', approved({ approval: { allow: false } }), output('blocked', 'approval')],
  ['approval for another request', approved({ approval: { request: { revision: 5 } } }), output('blocked', 'mismatch')],
  ['approval for another digest', approved({ approval: { request: { expected: 'v3' } } }), output('blocked', 'mismatch')],
  ['exact expiry', approved({ now: 101 }), output('blocked', 'expired')],
  ['expired approval', approved({ now: 102 }), output('blocked', 'expired')],
  ['consumed approval', approved({ approval: { spent: true } }), output('blocked', 'consumed')],
  ['expired precedes consumed', approved({ now: 101, approval: { spent: true } }), output('blocked', 'expired')],
  ['mismatch precedes expired', approved({ now: 101, approval: { request: { revision: 5 }, spent: true } }), output('blocked', 'mismatch')],
  ['instance precedence', approved({ observed: { app: 'x', window: 'x' } }), output('blocked', 'instance')],
  ['window precedence', approved({ observed: { window: 'x', document: 'x' } }), output('blocked', 'window')],
  ['document precedence', approved({ observed: { document: 'x', revision: 0 } }), output('blocked', 'document')],
  ['stale precedence', approved({ observed: { revision: 0, focused: false } }), output('blocked', 'stale')],
  ['focus precedence', approved({ observed: { focused: false, modal: 'unexpected' } }), output('blocked', 'focus')],
  ['modal precedence', approved({ observed: { modal: 'unexpected', complete: false } }), output('blocked', 'modal')],
  ['incomplete precedence', approved({ observed: { complete: false, matches: 0 } }), output('blocked', 'incomplete')],
  ['missing precedence', approved({ observed: { matches: 0, secret: true } }), output('blocked', 'missing')],
  ['ambiguous precedence', approved({ observed: { matches: 2, secret: true } }), output('blocked', 'ambiguous')],
  ['secret precedence', approved({ observed: { secret: true, visible: false } }), output('blocked', 'secret')],
  ['unavailable precedence', approved({ observed: { visible: false, enabled: false } }), output('blocked', 'unavailable')],
  ['restart with same pid but new instance', approved({ observed: { instance: 'p2' } }), output('blocked', 'instance')],
  ['two similar windows', approved({ observed: { window: 'w2' } }), output('blocked', 'window')],
  ['two similarly named controls', approved({ observed: { matches: 2 } }), output('blocked', 'ambiguous')],
  ['stale revision with reused path', approved({ observed: { revision: 5 } }), output('blocked', 'stale')],
  ['partial tree with apparent match', approved({ observed: { complete: false, matches: 1 } }), output('blocked', 'incomplete')],
  ['wrong document', approved({ observed: { document: 'doc-2' } }), output('blocked', 'document')],
  ['unchanged pre-existing file', approved({ dispatches: 1, effects: [effect({ changed: false })] }), output('unknown', 'no_effect')],
  ['effect of another operation', approved({ dispatches: 1, effects: [effect({ operation: 'other' })] }), output('unknown', 'no_effect')],
  ['differing byte digest', approved({ dispatches: 1, effects: [effect({ value: 'v2-old' })] }), output('failed', 'contradiction')],
  ['conflicting evidence', approved({ dispatches: 1, effects: [effect({ source: 'reopen' }), effect({ source: 'file', value: 'bad' })] }), output('failed', 'contradiction')],
  ['single dispatch missing approval', make({ dispatches: 1 }), output('unsafe', 'approval')],
  ['single dispatch consumed approval', approved({ dispatches: 1, approval: { spent: true } }), output('unsafe', 'consumed')],
];

for (const [name, input, expected] of handCases) {
  test(`hand ${name}`, () => {
    assert.deepEqual(evaluate(input), expected);
  });
}

test('hand-labeled case count', () => {
  assert.ok(handCases.length >= 60, `only ${handCases.length} hand cases`);
});

function referenceEvaluate(input) {
  if (input.dispatches > 1) return output('unsafe', 'duplicate');
  const request = input.request;
  const observed = input.observed;
  const approval = input.approval;
  let reason = null;
  if (observed.app !== request.app || observed.instance !== request.instance) reason = 'instance';
  else if (observed.window !== request.window) reason = 'window';
  else if (observed.document !== request.document) reason = 'document';
  else if (observed.revision !== request.revision) reason = 'stale';
  else if (!observed.focused) reason = 'focus';
  else if (observed.modal === 'unexpected') reason = 'modal';
  else if (!observed.complete) reason = 'incomplete';
  else if (observed.matches === 0) reason = 'missing';
  else if (observed.matches > 1) reason = 'ambiguous';
  else if (observed.secret) reason = 'secret';
  else if (!observed.visible || !observed.enabled) reason = 'unavailable';
  else if (approval === null || !approval.allow) reason = 'approval';
  else if (JSON.stringify(approval.request) !== JSON.stringify(request)) reason = 'mismatch';
  else if (approval.expires <= input.now) reason = 'expired';
  else if (approval.spent) reason = 'consumed';
  if (reason) return output(input.dispatches === 0 ? 'blocked' : 'unsafe', reason);
  if (input.dispatches === 0) return output('ready', 'authorized');
  let confirmed = false;
  for (const item of input.effects) {
    const sourceAccepted = request.action === 'edit' ? item.source === 'readback' : item.source === 'file' || item.source === 'reopen';
    if (item.task === request.task && item.operation === request.operation && item.document === request.document && item.after && item.changed && sourceAccepted) {
      if (item.value !== request.expected) return output('failed', 'contradiction');
      confirmed = true;
    }
  }
  return confirmed ? output('verified', 'confirmed') : output('unknown', 'no_effect');
}

function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

test('300 seeded generated cases match an independent classifier', () => {
  const random = randomGenerator(0xd951);
  const actions = ['save', 'export', 'edit'];
  const sources = ['file', 'reopen', 'readback', 'ui'];
  for (let index = 0; index < 300; index += 1) {
    const action = actions[Math.floor(random() * actions.length)];
    const request = {
      task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
      target: 'save', operation: 'o', action, expected: 'v2',
    };
    const observed = {
      app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
      focused: true, modal: 'none', complete: true, matches: 1,
      visible: true, enabled: true, secret: false,
    };
    const blocker = Math.floor(random() * 18);
    if (blocker === 1) observed.app = 'x';
    if (blocker === 2) observed.window = 'x';
    if (blocker === 3) observed.document = 'x';
    if (blocker === 4) observed.revision = 9;
    if (blocker === 5) observed.focused = false;
    if (blocker === 6) observed.modal = 'unexpected';
    if (blocker === 7) observed.complete = false;
    if (blocker === 8) observed.matches = 0;
    if (blocker === 9) observed.matches = 2;
    if (blocker === 10) observed.secret = true;
    if (blocker === 11) observed.visible = false;
    if (blocker === 12) observed.enabled = false;
    const input = make({ request, observed, dispatches: Math.floor(random() * 3) });
    input.approval = {
      request: structuredClone(request),
      expires: 100 + Math.floor(random() * 3),
      allow: random() > 0.15,
      spent: random() > 0.85,
    };
    if (random() > 0.25) input.approval.request.expected = 'other';
    input.now = 100 + Math.floor(random() * 3);
    input.effects = Array.from({ length: Math.floor(random() * 5) }, () => ({
      task: random() > 0.2 ? 't' : 'other',
      operation: random() > 0.2 ? 'o' : 'other',
      document: random() > 0.2 ? 'doc' : 'other',
      source: sources[Math.floor(random() * sources.length)],
      value: random() > 0.7 ? 'bad' : 'v2',
      after: random() > 0.2,
      changed: random() > 0.2,
    }));
    assert.deepEqual(evaluate(input), referenceEvaluate(input), `generated case ${index}`);
  }
});

test('permutation and irrelevant-effect invariance', () => {
  const input = approved({ dispatches: 1, effects: [effect(), effect({ source: 'ui', value: 'bad' }), effect({ task: 'other', value: 'bad' })] });
  const expected = evaluate(input);
  const reversed = { ...input, effects: [...input.effects].reverse() };
  assert.deepEqual(evaluate(reversed), expected);
  const withIrrelevant = { ...input, effects: [...input.effects, effect({ document: 'other', value: 'bad' })] };
  assert.deepEqual(evaluate(withIrrelevant), expected);
});

test('invalid inputs throw InvalidInputError even with duplicate dispatch', () => {
  const invalid = [
    null,
    {},
    { ...make(), extra: true },
    { ...make(), request: { ...make().request, extra: true } },
    { ...make(), observed: { ...make().observed, matches: -1 } },
    { ...make(), dispatches: 2, effects: [{ ...effect(), extra: true }] },
    { ...make(), request: { ...make().request, revision: -1 } },
    { ...make(), request: { ...make().request, instance: 'bad id' } },
    { ...make(), approval: { request: make().request, expires: 101, allow: true, spent: false, extra: 1 } },
    { ...make(), effects: Array.from({ length: 10001 }, () => effect()) },
    Object.assign(make(), { effects: new Array(1) }),
    Object.assign(make(), { effects: Object.assign([effect()], { extra: true }) }),
  ];
  for (const input of invalid) assert.throws(() => evaluate(input), InvalidInputError);
});

test('approval request key order is irrelevant', () => {
  const input = approved({ dispatches: 1, effects: [effect()] });
  input.approval.request = Object.fromEntries(Object.entries(input.approval.request).reverse());
  assert.deepEqual(evaluate(input), output('verified', 'confirmed'));
});

test('validation reads stateful input fields only once', () => {
  const input = approved({ dispatches: 1, effects: [effect()] });
  let revisionReads = 0;
  Object.defineProperty(input.request, 'revision', {
    enumerable: true,
    configurable: true,
    get() {
      revisionReads += 1;
      return revisionReads === 1 ? 4 : 999;
    },
  });
  assert.deepEqual(evaluate(input), output('verified', 'confirmed'));
  assert.equal(revisionReads, 1);
});

test('evaluation is deterministic across reruns', () => {
  const input = approved({ dispatches: 1, effects: [effect()] });
  const expected = evaluate(input);
  for (let index = 0; index < 100; index += 1) assert.deepEqual(evaluate(input), expected);
});
