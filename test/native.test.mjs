import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApprovalLedger,
  AtSpiTransport,
  NativeActionError,
  NativeIsolationError,
  NativeLinuxPort,
  checkNativeIsolation,
  probeNativePrerequisites,
} from '../dist/index.js';

const request = {
  task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  target: 'save', operation: 'o', action: 'save', expected: 'v2',
};
const observation = {
  app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  focused: true, modal: 'none', complete: true, matches: 1,
  visible: true, enabled: true, secret: false,
};
const env = {
  HOME: '/tmp/desktoppilot-private-home',
  DESKTOP_PILOT_PRIVATE_HOME: '/tmp/desktoppilot-private-home',
  DISPLAY: ':99',
  DESKTOP_PILOT_PRIVATE_DISPLAY: ':99',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/desktoppilot-private-bus',
  DESKTOP_PILOT_PRIVATE_DBUS: 'unix:path=/tmp/desktoppilot-private-bus',
  DESKTOP_PILOT_SCRATCH_DIR: '/tmp/desktoppilot-private-home/scratch',
  DESKTOP_PILOT_ISOLATED: '1',
  DESKTOP_PILOT_NO_REAL_DESKTOP: '1',
  DESKTOP_PILOT_FIXTURE_INSTANCE: 'p1',
  DESKTOP_PILOT_FIXTURE_PID: '123',
  DESKTOP_PILOT_FIXTURE_STARTED_AT: '456',
};
const capabilities = {
  desktop: true,
  focusedObjectApi: false,
  processIdApi: true,
  stateSets: true,
  stateConstants: true,
  eventListeners: false,
};

function nativeObservation(overrides = {}) {
  const observed = { ...observation, ...overrides };
  return {
    observation: observed,
    focus: {
      status: observed.focused ? 'safe' : 'no_focus',
      detail: observed.focused ? 'STATE_FOCUS_CONFIRMED' : 'NO_FOCUSED_STATE',
      windowId: observed.window,
    },
    identity: {
      app: observed.app,
      instance: observed.instance,
      pid: 123,
      processStartedAt: 456,
      window: observed.window,
      windowId: observed.window,
      document: observed.document,
      documentId: observed.document,
      revision: observed.revision,
    },
    target: {
      id: 'save',
      visible: observed.visible,
      enabled: observed.enabled,
      sensitive: true,
      showing: true,
      secret: observed.secret,
      matches: observed.matches,
    },
    capabilities,
    issues: [],
  };
}

function node(overrides = {}) {
  return {
    id: 'save', parent: 'window:w', role: 'button', target: 'save', secret: false,
    focused: true, required: true, changed: false, removed: false, stable: true,
    windowId: 'w', documentId: 'doc', processId: 123, processStartedAt: 456,
    visible: true, enabled: true, sensitive: true, showing: true,
    states: ['STATE_FOCUSED', 'STATE_ENABLED', 'STATE_SENSITIVE', 'STATE_SHOWING'],
    ...overrides,
  };
}

function transport(overrides = {}) {
  const snapshot = {
    id: 'snapshot-1',
    focused: 'save',
    complete: true,
    nodes: [node()],
  };
  return {
    actions: 0,
    closed: false,
    snapshot,
    async inspect() { return this.snapshot; },
    async observe() { return nativeObservation(overrides.observation); },
    async resolve(reference) { return { reference, reliable: true, matches: 1 }; },
    async activate() { this.actions += 1; },
    async waitFor() { return nativeObservation(); },
    async close() { this.closed = true; },
    ...overrides.transport,
  };
}

function ticket() {
  return { request: structuredClone(request), expires: 101, allow: true, spent: false };
}

test('native mode refuses an unestablished isolation environment', () => {
  assert.equal(checkNativeIsolation({}).ok, false);
  assert.throws(() => new NativeLinuxPort(transport(), {}), NativeIsolationError);
});

test('AT-SPI transport also refuses direct unisolated construction', () => {
  assert.throws(() => new AtSpiTransport({}), NativeIsolationError);
});

test('native adapter requires a fresh ready observation and consumes once', async () => {
  const backend = transport();
  const ledger = new ApprovalLedger(() => 100);
  const port = new NativeLinuxPort(backend, env, () => 100, ledger);
  const approval = ledger.issue(request, 101);
  const preparation = await port.prepare(request, observation, approval);
  const receipt = await port.dispatch(preparation);
  assert.equal(backend.actions, 1);
  assert.equal(receipt.effects.length, 0);
  assert.equal(approval.spent, true);
  await assert.rejects(port.dispatch(preparation), NativeActionError);
  await port.close();
  assert.equal(backend.closed, true);
});

test('native adapter selects the requested target among required actions', async () => {
  const backend = transport({
    transport: {
      inspect: async () => ({
        id: 'snapshot-1', focused: 'save', complete: true,
        nodes: [node(), node({ id: 'export', target: 'export', focused: false })],
      }),
    },
  });
  const port = new NativeLinuxPort(backend, env, () => 100);
  const preparation = await port.prepare(request, observation, ticket());
  assert.equal(preparation.reference.id, 'save');
});

test('native adapter stops when focus changes before dispatch', async () => {
  const backend = transport({ observation: { focused: false } });
  const port = new NativeLinuxPort(backend, env, () => 100);
  await assert.rejects(port.prepare(request, observation, ticket()), (error) => error instanceof NativeActionError && error.reason === 'focus');
  assert.equal(backend.actions, 0);
});

test('native adapter refuses a stale snapshot reference', async () => {
  const backend = transport();
  const port = new NativeLinuxPort(backend, env, () => 100);
  const preparation = await port.prepare(request, observation, ticket());
  backend.inspect = async () => ({ ...backend.snapshot, id: 'snapshot-2' });
  await assert.rejects(port.dispatch(preparation), (error) => error instanceof NativeActionError && error.reason === 'stale');
  assert.equal(backend.actions, 0);
});

test('native adapter distinguishes unknown and unsupported focus', async () => {
  for (const [status, reason, issue] of [['unknown', 'focus_unknown', 'STATE_VALUES_UNKNOWN'], ['unsupported', 'focus_unsupported', 'STATE_APIS_UNSUPPORTED']]) {
    const backend = transport({
      transport: {
        observe: async () => ({ ...nativeObservation(), observation: null, focus: { status, detail: issue }, issues: [issue] }),
      },
    });
    const port = new NativeLinuxPort(backend, env, () => 100);
    await assert.rejects(port.prepare(request, observation, ticket()), (error) => error instanceof NativeActionError && error.reason === reason);
    assert.equal(backend.actions, 0);
  }
});

test('native adapter requires fixture process identity', async () => {
  const backend = transport();
  const port = new NativeLinuxPort(backend, { ...env, DESKTOP_PILOT_FIXTURE_PID: '999' }, () => 100);
  await assert.rejects(port.prepare(request, observation, ticket()), (error) => error instanceof NativeActionError && error.reason === 'fixture_identity');
  assert.equal(backend.actions, 0);
});

test('native adapter reports a rebound snapshot node as stale', async () => {
  const backend = transport();
  backend.inspect = async () => ({
    ...backend.snapshot,
    nodes: [node({ processId: 999 })],
  });
  const port = new NativeLinuxPort(backend, env, () => 100);
  await assert.rejects(port.prepare(request, observation, ticket()), (error) => error instanceof NativeActionError && error.reason === 'stale');
  assert.equal(backend.actions, 0);
});

test('native prerequisite probe reports missing coverage without skipping assertions', () => {
  const result = probeNativePrerequisites();
  assert.equal(typeof result.python, 'boolean');
  assert.equal(typeof result.gtk, 'boolean');
  assert.equal(typeof result.atspi, 'boolean');
  assert.equal(typeof result.xvfb, 'boolean');
  assert.equal(typeof result.dbus, 'boolean');
});
