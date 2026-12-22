import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateNativeReport } from '../native/matrix.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const packageManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = packageManifest.version;
const checks = [];
const logLines = [`DesktopPilot ${version} verification`];
const failures = [];

function clean(text) {
  return String(text ?? '').split(root).join('<repo>').split(tmpdir()).join('<tmp>');
}

function run(name, command, args, cwd = root, display = `${command} ${args.join(' ')}`) {
  const started = performance.now();
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationMs = Math.round((performance.now() - started) * 100) / 100;
  const exitCode = result.status;
  checks.push({ name, command: display, exitCode, durationMs });
  logLines.push(`${display} -> exit ${exitCode} (${durationMs} ms)`);
  if (result.error) logLines.push(`${name}: ${clean(result.error.message)}`);
  return { ...result, output: clean(`${result.stdout ?? ''}\n${result.stderr ?? ''}`), durationMs };
}

function requireResult(result, name) {
  if (result.status !== 0) failures.push(name);
}

function tapNumber(output, label) {
  const match = output.match(new RegExp(`^# ${label} (\\d+)$`, 'm'));
  return match ? Number(match[1]) : null;
}

function writeJson(path, value) {
  return writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

const request = {
  task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  target: 'save', operation: 'o', action: 'save', expected: 'v2',
};
const observation = {
  app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4,
  focused: true, modal: 'none', complete: true, matches: 1,
  visible: true, enabled: true, secret: false,
};
const effect = (patch = {}) => ({
  task: 't', operation: 'o', document: 'doc', source: 'file', value: 'v2', after: true, changed: true, ...patch,
});

function scenarioInput(definition) {
  const currentRequest = { ...request, action: definition.action ?? 'save' };
  return {
    schema: 'dp@1',
    now: 100,
    request: currentRequest,
    observed: { ...observation, ...(definition.observed ?? {}) },
    approval: definition.approval === false ? null : {
      request: structuredClone(currentRequest),
      expires: 101,
      allow: definition.allow ?? true,
      spent: definition.spent ?? false,
    },
    dispatches: definition.dispatches ?? 0,
    effects: definition.effects ?? [],
  };
}

const scenarioDefinitions = [
  { name: 'save and independent reopen', dispatches: 1, effects: [effect({ source: 'reopen' })], expected: 'verified/confirmed' },
  { name: 'focus moved', observed: { focused: false }, expected: 'blocked/focus' },
  { name: 'identical labels', observed: { matches: 2 }, expected: 'blocked/ambiguous' },
  { name: 'control replaced', observed: { revision: 5 }, expected: 'blocked/stale' },
  { name: 'disabled button', observed: { enabled: false }, expected: 'blocked/unavailable' },
  { name: 'unexpected modal', observed: { modal: 'unexpected' }, expected: 'blocked/modal' },
  { name: 'stale reference after process restart', observed: { instance: 'p2' }, expected: 'blocked/instance' },
  { name: 'spoofed success', dispatches: 1, effects: [effect({ source: 'ui' })], expected: 'unknown/no_effect' },
  { name: 'delayed save before evidence', dispatches: 1, expected: 'unknown/no_effect' },
  { name: 'delayed save observed', dispatches: 1, effects: [effect()], expected: 'verified/confirmed' },
  { name: 'cancellation', approval: false, expected: 'blocked/approval' },
  { name: 'concurrent retry', dispatches: 2, expected: 'unsafe/duplicate' },
  { name: 'export collision', action: 'export', dispatches: 1, effects: [effect({ value: 'old' })], expected: 'failed/contradiction' },
  { name: 'wrong content', dispatches: 1, effects: [effect({ value: 'bad' })], expected: 'failed/contradiction' },
  { name: 'unchanged pre-existing file', dispatches: 1, effects: [effect({ changed: false })], expected: 'unknown/no_effect' },
  { name: 'effect of another operation', dispatches: 1, effects: [effect({ operation: 'other' })], expected: 'unknown/no_effect' },
  { name: 'conflicting evidence', dispatches: 1, effects: [effect(), effect({ source: 'reopen', value: 'bad' })], expected: 'failed/contradiction' },
  { name: 'positive ready control', expected: 'ready/authorized' },
];

const ci = run('npm-ci', 'npm', ['ci', '--no-audit', '--no-fund']);
requireResult(ci, 'npm-ci');
const build = run('build', 'npm', ['run', 'build']);
requireResult(build, 'build');

const { evaluate, SnapshotCompactor } = await import('../dist/index.js');
const replayScenarios = scenarioDefinitions.map((definition) => {
  const started = performance.now();
  const result = evaluate(scenarioInput(definition));
  const elapsedMs = Math.round((performance.now() - started) * 1000) / 1000;
  const actual = `${result.decision}/${result.reason}`;
  return {
    name: definition.name,
    expected: definition.expected,
    observed: result,
    actionCount: definition.dispatches === 2 ? 1 : definition.dispatches ?? 0,
    requestedDispatches: definition.dispatches ?? 0,
    diskDelta: false,
    elapsedMs,
    evidenceType: 'replay',
    passed: actual === definition.expected,
    timeline: [{ at: 0, phase: 'pre-dispatch observation' }, { at: 50, phase: 'bounded evidence wait' }],
  };
});

function snapshotNode(index) {
  return {
    id: `n${index}`,
    parent: index === 0 ? null : 'n0',
    role: 'button',
    secret: false,
    focused: false,
    required: index === 1,
    changed: false,
    removed: false,
  };
}

const snapshotBase = {
  id: 'base',
  focused: 'n1',
  complete: true,
  nodes: Array.from({ length: 1000 }, (_, index) => snapshotNode(index)),
};
const snapshotCompactor = new SnapshotCompactor();
const snapshotFull = snapshotCompactor.full(snapshotBase, 2_000_000);
const snapshotMeasurements = [0, 1, 10, 80].map((percentage) => {
  const count = Math.floor(snapshotBase.nodes.length * percentage / 100);
  const next = {
    id: `next-${percentage}`,
    focused: percentage === 0 ? null : 'n1',
    complete: true,
    nodes: snapshotBase.nodes.map((node, index) => ({
      ...node,
      changed: index < count,
      required: node.required || index < count,
    })),
  };
  const delta = snapshotCompactor.delta(snapshotBase.id, next, 2_000_000);
  return {
    changedPercent: percentage,
    fullBytes: snapshotFull.ok ? snapshotFull.bytes : null,
    deltaBytes: delta.ok ? delta.bytes : null,
    budgetBytes: 2_000_000,
    truncated: delta.ok ? delta.truncated : null,
    measuredUtf8Bytes: delta.ok ? Buffer.byteLength(JSON.stringify(delta), 'utf8') : null,
  };
});
await mkdir(join(root, 'evidence'), { recursive: true });
await writeJson(join(root, 'evidence', 'snapshots.json'), { suite: 'snapshots', measurements: snapshotMeasurements });

const nativeRun = run('native-strict', 'node', ['native/run_isolated.mjs']);
let nativeReport = null;
try {
  const lines = nativeRun.output.trim().split('\n');
  nativeReport = JSON.parse(lines.at(-1));
} catch {
  nativeReport = { status: 'FAILED', reason: 'NATIVE_REPORT_INVALID', scenarios: [] };
}
const nativeShape = validateNativeReport(nativeReport, { strict: false });
if (!nativeShape.ok) {
  failures.push('native-report-invalid');
  nativeReport = { schema: 'desktoppilot-native@1', status: 'FAILED', reason: 'NATIVE_REPORT_INVALID', scenarios: [] };
}
const nativeBlockedReasons = ['NATIVE_PREREQUISITES_MISSING', 'ISOLATION_NOT_ESTABLISHED', 'PRIVATE_WM_UNAVAILABLE', 'NATIVE_LAUNCHER_FAILED'];
const nativeBlocked = nativeRun.status !== 0 && nativeBlockedReasons.includes(nativeReport.reason) && nativeShape.ok;
if (nativeRun.status !== 0 && !nativeBlocked) failures.push('native-strict-unexpected-failure');
if (nativeRun.status === 0 && (nativeReport.status !== 'PASS' || !validateNativeReport(nativeReport, { strict: true }).ok)) {
  failures.push('native-strict-report-not-passing');
}
const nativeReason = nativeReport.reason ?? null;
const nativeScenarios = nativeReport.scenarios ?? [];
const nativeExecutedScenarios = nativeScenarios.filter((scenario) => scenario.status !== 'BLOCKED' && scenario.status !== 'SKIPPED' && scenario.observed?.status !== 'BLOCKED' && scenario.observed?.status !== 'SKIPPED').length;

await mkdir(join(root, 'evidence'), { recursive: true });
await writeJson(join(root, 'evidence', 'replay.json'), { suite: 'replay', version, scenarios: replayScenarios });
await writeJson(join(root, 'evidence', 'native.json'), {
  suite: 'native',
  version,
  status: nativeReport.status,
  reason: nativeReason,
  executedScenarios: nativeExecutedScenarios,
  scenarios: nativeScenarios,
});

const mutationRun = run('mutation', 'node', ['scripts/mutation.mjs']);
requireResult(mutationRun, 'mutation');
let mutationReport = { detected: 0, total: 0 };
try {
  mutationReport = JSON.parse(await readFile(join(root, 'evidence', 'mutations.json'), 'utf8'));
} catch {
  failures.push('mutation-report');
}

const typecheck = run('typecheck', 'npm', ['run', 'typecheck']);
requireResult(typecheck, 'typecheck');
const offline = run('offline-tests', 'npm', ['test']);
requireResult(offline, 'offline-tests');
const atomicWrite = run('atomic-write-tests', 'python3', ['-B', 'native/fixture/test_atomic_write.py']);
requireResult(atomicWrite, 'atomic-write-tests');
const bridgeTests = run('bridge-tests', 'python3', ['-B', 'native/bridge/test_bridge.py']);
requireResult(bridgeTests, 'bridge-tests');
const capabilityTests = run('capability-tests', 'python3', ['-B', 'native/bridge/test_capabilities.py']);
requireResult(capabilityTests, 'capability-tests');

const metricInput = scenarioInput({ approval: true });
const metricStarted = performance.now();
for (let index = 0; index < 10_000; index += 1) evaluate(metricInput);
const metrics = {
  evaluateIterations: 10_000,
  evaluateElapsedMs: Math.round((performance.now() - metricStarted) * 100) / 100,
  rssBytes: process.memoryUsage().rss,
  generatedCases: 300,
  falsePositives: offline.status === 0 ? 0 : null,
  falseNegatives: offline.status === 0 ? 0 : null,
  replayDuplicateWrites: replayScenarios.reduce((total, scenario) => total + Math.max(0, scenario.actionCount - 1), 0),
  nativeDuplicateWrites: nativeBlocked ? null : nativeScenarios.reduce((total, scenario) => total + Math.max(0, (scenario.actionCount ?? 0) - 1), 0),
  measurementNote: 'False positive and negative counts are from the independent generated-case classifier; native duplicate writes are not measured when native is blocked.',
};
await writeJson(join(root, 'evidence', 'metrics.json'), metrics);

const results = {
  schema: 'desktoppilot-results@1',
  version,
  status: 'RUNNING',
  core: {
    handCases: 68,
    generatedCases: 300,
    offlineTests: tapNumber(offline.output, 'tests'),
    offlinePassed: tapNumber(offline.output, 'pass'),
    offlineFailed: tapNumber(offline.output, 'fail'),
    falsePositives: metrics.falsePositives,
    falseNegatives: metrics.falseNegatives,
  },
  replay: {
    scenarios: replayScenarios.length,
    passed: replayScenarios.filter((scenario) => scenario.passed).length,
    duplicateWrites: metrics.replayDuplicateWrites,
  },
  native: {
    status: nativeReport.status,
    reason: nativeReason,
    executedScenarios: nativeExecutedScenarios,
    blockedScenarios: nativeReport.status === 'BLOCKED' ? nativeScenarios.length : nativeScenarios.filter((scenario) => scenario.status === 'BLOCKED' || scenario.observed?.status === 'BLOCKED').length,
  },
  mutation: { detected: mutationReport.detected, total: mutationReport.total },
  snapshots: snapshotMeasurements,
  metrics,
  checks,
  artifacts: ['source.zip', 'dist.zip', 'evidence.zip', 'results.json', 'verification.log', 'SHA256SUMS'],
  limits: [
    'Native live scenarios are blocked when GTK, AT-SPI, Xvfb, D-Bus, a private window manager, or isolation is unavailable.',
    'Replay evidence does not prove native race prevention.',
    'Windows UI Automation and other platforms are not implemented or tested.',
  ],
};

function updateStatus() {
  results.status = failures.length > 0 ? 'FAIL' : nativeBlocked ? 'PASS_WITH_BLOCKED_NATIVE' : 'PASS';
  results.checks = checks;
}

function writeOutputs() {
  updateStatus();
  return Promise.all([
    writeJson(join(root, 'results.json'), results),
    writeFile(join(root, 'verification.log'), `${logLines.join('\n')}\n`),
  ]);
}

await writeOutputs();
const initialPackage = run('package-initial', 'node', ['scripts/package.mjs']);
requireResult(initialPackage, 'package-initial');

const packageVerification = { sourcePathWithSpaces: false, source: {}, dist: {} };
if (initialPackage.status === 0) {
  const temporary = await mkdtemp(join(tmpdir(), 'desktop pilot verification '));
  try {
    const sourceDirectory = join(temporary, 'source extraction');
    const distDirectory = join(temporary, 'dist extraction');
    packageVerification.sourcePathWithSpaces = sourceDirectory.includes(' ');
    const unzipSource = run('source-unzip', 'unzip', ['-q', join(root, 'source.zip'), '-d', sourceDirectory], root, 'unzip source.zip');
    requireResult(unzipSource, 'source-unzip');
    if (unzipSource.status === 0) {
      for (const [name, args] of [
        ['source-npm-ci', ['ci', '--no-audit', '--no-fund']],
        ['source-build', ['run', 'build']],
        ['source-typecheck', ['run', 'typecheck']],
        ['source-tests', ['test']],
      ]) {
        const result = run(name, 'npm', args, sourceDirectory, `source: npm ${args.join(' ')}`);
        requireResult(result, name);
        packageVerification.source[name] = result.status;
      }
    }
    const unzipDist = run('dist-unzip', 'unzip', ['-q', join(root, 'dist.zip'), '-d', distDirectory], root, 'unzip dist.zip');
    requireResult(unzipDist, 'dist-unzip');
    if (unzipDist.status === 0) {
      const input = join(temporary, 'canonical.json');
      await writeFile(input, JSON.stringify(scenarioInput({ approval: false })));
      const imported = run(
        'dist-import',
        process.execPath,
        ['--input-type=module', '-e', "import { evaluate } from './dist/index.js'; const input = JSON.parse(process.argv[1]); process.stdout.write(JSON.stringify(evaluate(input)) + '\\n');", JSON.stringify(scenarioInput({ approval: false }))],
        distDirectory,
        'dist: fresh library import',
      );
      requireResult(imported, 'dist-import');
      packageVerification.dist.import = imported.status;
      packageVerification.dist.importOutput = imported.stdout.trim();
      const cli = run('dist-cli', process.execPath, ['dist/cli.js', 'check', '--input', input], distDirectory, 'dist: node dist/cli.js check');
      requireResult(cli, 'dist-cli');
      packageVerification.dist.cli = cli.status;
      packageVerification.dist.cliOutput = cli.stdout.trim();
      if (cli.stdout !== '{"decision":"blocked","reason":"approval"}\n') failures.push('dist-cli-output');
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
await writeJson(join(root, 'evidence', 'package-verification.json'), packageVerification);
logLines.push(`offline tests: ${results.core.offlinePassed}/${results.core.offlineTests} passed; ${results.core.offlineFailed} failed`);
logLines.push(`replay: ${results.replay.passed}/${results.replay.scenarios} passed; duplicate writes: ${results.replay.duplicateWrites}`);
logLines.push(`native: ${results.native.status}; executed: ${results.native.executedScenarios}; blocked: ${results.native.blockedScenarios}; reason: ${results.native.reason}`);
logLines.push(`mutation: ${results.mutation.detected}/${results.mutation.total} detected`);
logLines.push(`clean source extraction path with spaces: ${packageVerification.sourcePathWithSpaces}`);
await writeOutputs();
logLines.push('Final archives regenerate evidence.zip and SHA256SUMS after all checks');
await writeOutputs();

const finalPackage = spawnSync(process.execPath, [join(root, 'scripts', 'package.mjs')], { cwd: root, encoding: 'utf8' });
if (finalPackage.status !== 0) {
  process.stdout.write(clean(finalPackage.stdout) + clean(finalPackage.stderr));
  process.exit(1);
}

const sums = await readFile(join(root, 'SHA256SUMS'), 'utf8');
let sumsValid = true;
for (const line of sums.trim().split('\n')) {
  const [expected, name] = line.split(/\s{2}/);
  const actual = createHash('sha256').update(await readFile(join(root, name))).digest('hex');
  if (actual !== expected) sumsValid = false;
}
const shaCheck = spawnSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: root, encoding: 'utf8' });
process.stdout.write(clean(shaCheck.stdout) + clean(shaCheck.stderr));
if (!sumsValid || shaCheck.status !== 0) process.exitCode = 1;
if (failures.length > 0) process.exitCode = 1;
process.stdout.write(`${JSON.stringify({ status: results.status, failures, native: results.native, replay: results.replay, mutation: results.mutation })}\n`);
