import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidTransportResponseError,
  observationFromUnknown,
  resolvedTargetFromUnknown,
  snapshotFromUnknown,
} from '../dist/index.js';

const observation = {
  app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  focused: true, modal: 'none', complete: true, matches: 1,
  visible: true, enabled: true, secret: false,
};

const reference = {
  id: 'save', task: 't', target: 'save', instance: 'p1', window: 'w', document: 'doc',
  revision: 4, snapshot: 'snap', secret: false,
};

test('native observation parser accepts valid data and rejects malformed fields', () => {
  assert.deepEqual(observationFromUnknown(observation), observation);
  assert.throws(() => observationFromUnknown({ ...observation, matches: -1 }), InvalidTransportResponseError);
  assert.throws(() => observationFromUnknown({ ...observation, extra: true }), InvalidTransportResponseError);
  assert.throws(() => observationFromUnknown({ ...observation, modal: 'unknown' }), InvalidTransportResponseError);
});

test('native snapshot parser removes labels and rejects duplicate identities', () => {
  const node = {
    id: 'save', parent: null, role: 'button', target: 'save', label: 'do-not-expose',
    secret: true, focused: true, required: true, changed: false, removed: false,
  };
  const parsed = snapshotFromUnknown({ id: 'snap', nodes: [node], focused: 'save', complete: true });
  assert.equal(parsed.nodes[0].label, undefined);
  assert.ok(!JSON.stringify(parsed).includes('do-not-expose'));
  assert.throws(
    () => snapshotFromUnknown({ id: 'snap', nodes: [node, { ...node }], focused: 'save', complete: true }),
    InvalidTransportResponseError,
  );
});

test('native resolution rejects a bridge-substituted reference', () => {
  const response = { reference, reliable: true, matches: 1 };
  const resolved = resolvedTargetFromUnknown(response, reference);
  assert.equal(resolved.reference, reference);
  assert.equal(resolved.reliable, true);
  assert.throws(
    () => resolvedTargetFromUnknown({ ...response, reference: { ...reference, id: 'other' } }, reference),
    InvalidTransportResponseError,
  );
  assert.throws(
    () => resolvedTargetFromUnknown({ ...response, reliable: 'yes' }, reference),
    InvalidTransportResponseError,
  );
});
