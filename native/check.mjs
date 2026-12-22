import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ApprovalLedger,
  AtSpiTransport,
  DP_SCHEMA,
  evaluate,
  NativeLinuxPort,
  checkNativeIsolation,
  probeNativePrerequisites,
} from '../dist/index.js';

if (process.env.DESKTOP_PILOT_ISOLATED === '1' && process.env.DESKTOP_PILOT_NO_REAL_DESKTOP === '1') {
  process.env.DESKTOP_PILOT_PRIVATE_DISPLAY ??= process.env.DISPLAY;
  process.env.DESKTOP_PILOT_PRIVATE_DBUS ??= process.env.DBUS_SESSION_BUS_ADDRESS;
}

const report = {
  suite: 'native',
  status: 'BLOCKED',
  reason: null,
  scenarios: [],
  prerequisites: probeNativePrerequisites(),
  isolation: checkNativeIsolation(process.env),
};

function emit() {
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

async function diskDigest(directory) {
  const result = {};
  for (const name of (await readdir(directory)).sort()) {
    const bytes = await readFile(join(directory, name));
    result[name] = createHash('sha256').update(bytes).digest('hex');
  }
  return result;
}

const missing = Object.entries(report.prerequisites).filter(([, present]) => !present).map(([name]) => name);
if (missing.length > 0 || !report.isolation.ok) {
  report.reason = missing.length > 0 ? 'NATIVE_PREREQUISITES_MISSING' : 'ISOLATION_NOT_ESTABLISHED';
  emit();
  process.exit(1);
}

let fixture;
let port;
let transport;
try {
  report.status = 'RUNNING';
  const before = await diskDigest(process.env.DESKTOP_PILOT_SCRATCH_DIR);
  fixture = spawn('python3', ['native/fixture/editor.py'], {
    env: { ...process.env, DESKTOP_PILOT_SINGLE_DOCUMENT: '1' },
    stdio: 'ignore',
  });
  await delay(750);
  transport = new AtSpiTransport(process.env);
  const observed = await transport.observe();
  const expected = createHash('sha256').update('alpha\n', 'utf8').digest('hex');
  const request = {
    task: 'native', app: observed.app, instance: observed.instance, window: observed.window,
    document: observed.document, revision: observed.revision, target: 'save', operation: 'native-save',
    action: 'save', expected,
  };
  const ledger = new ApprovalLedger();
  const approval = ledger.issue(request, Date.now() + 5000);
  port = new NativeLinuxPort(transport, process.env, Date.now, ledger);
  const preparation = await port.prepare(request, observed, approval);
  const started = Date.now();
  const receipt = await port.dispatch(preparation);
  const afterObservation = await port.waitFor(receipt, Date.now() + 5000);
  const after = await diskDigest(process.env.DESKTOP_PILOT_SCRATCH_DIR);
  const diskDelta = before['doc-a.txt'] !== after['doc-a.txt'];
  const decision = evaluate({
    schema: DP_SCHEMA,
    now: Date.now(),
    request,
    observed,
    approval: { ...approval, spent: false },
    dispatches: 1,
    effects: [{
      task: request.task,
      operation: request.operation,
      document: request.document,
      source: 'file',
      value: after['doc-a.txt'] ?? 'missing',
      after: true,
      changed: diskDelta,
    }],
  });
  const scenario = {
    name: 'native-positive-control',
    expected: 'verified/confirmed with independent disk evidence',
    observed: { decision, after: afterObservation },
    actionCount: 1,
    diskDelta,
    elapsedMs: Date.now() - started,
    evidenceType: 'AT-SPI plus independent SHA-256 observer',
  };
  report.scenarios.push(scenario);
  if (!diskDelta || decision.decision !== 'verified' || decision.reason !== 'confirmed') {
    throw new Error('Independent disk evidence did not confirm the expected write');
  }
  report.status = 'PASS';
  report.reason = null;
} catch {
  report.status = 'FAILED';
  report.reason = 'NATIVE_SCENARIO_FAILED';
} finally {
  if (port) await port.close().catch(() => undefined);
  else if (transport) await transport.close().catch(() => undefined);
  if (fixture && fixture.exitCode === null && fixture.signalCode === null) {
    const exited = new Promise((resolve) => fixture.once('exit', resolve));
    fixture.kill();
    await Promise.race([exited, delay(1000)]);
  }
  emit();
}

process.exit(report.status === 'PASS' ? 0 : 1);
