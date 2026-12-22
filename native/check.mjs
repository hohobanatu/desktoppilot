import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  ApprovalLedger,
  AtSpiTransport,
  DP_SCHEMA,
  NativeActionError,
  NativeBridgeError,
  NativeLinuxPort,
  checkNativeIsolation,
  evaluate,
  probeNativePrerequisites,
} from '../dist/index.js';
import { NATIVE_SCENARIOS, blockedNativeReport, validateNativeReport } from './matrix.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const prerequisites = probeNativePrerequisites();
const isolation = checkNativeIsolation(process.env);
const missing = Object.entries(prerequisites).filter(([, present]) => !present).map(([name]) => name);
let report;

function emit() {
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

if (missing.length > 0 || !isolation.ok) {
  report = blockedNativeReport(
    missing.length > 0 ? 'NATIVE_PREREQUISITES_MISSING' : 'ISOLATION_NOT_ESTABLISHED',
    prerequisites,
    isolation,
  );
  emit();
  process.exit(1);
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function safeError(error) {
  if (error instanceof NativeActionError) return error.reason;
  if (error instanceof NativeBridgeError) return error.code;
  if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)) return error.code;
  return 'NATIVE_SCENARIO_FAILED';
}

async function waitUntil(check, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(25);
  }
  const error = new Error(description);
  error.code = lastError?.code ?? 'READINESS_TIMEOUT';
  throw error;
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

class DiskObserver {
  constructor(directory) {
    this.directory = directory;
    this.current = null;
    this.transitions = [];
    this.watcher = null;
    this.waiters = new Set();
  }

  async begin() {
    this.current = await this.snapshot();
    try {
      this.watcher = watch(this.directory, () => {
        for (const resolve of this.waiters) resolve();
        this.waiters.clear();
      });
    } catch {
      this.watcher = null;
    }
  }

  async snapshot() {
    const files = {};
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const path = join(this.directory, entry.name);
      const bytes = await readFile(path);
      const metadata = await stat(path);
      files[entry.name] = { sha256: digest(bytes), size: bytes.length, mtimeMs: metadata.mtimeMs };
    }
    return { files };
  }

  async capture() {
    const next = await this.snapshot();
    const before = this.current?.files ?? {};
    const names = new Set([...Object.keys(before), ...Object.keys(next.files)]);
    for (const name of names) {
      const previous = before[name];
      const current = next.files[name];
      if (previous?.sha256 === current?.sha256 && previous?.size === current?.size && previous?.mtimeMs === current?.mtimeMs) continue;
      this.transitions.push({
        name,
        before: previous?.sha256 ?? null,
        after: current?.sha256 ?? null,
        beforeMtimeMs: previous?.mtimeMs ?? null,
        afterMtimeMs: current?.mtimeMs ?? null,
      });
    }
    this.current = next;
    return next;
  }

  async waitFor(predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let current = await this.capture();
    while (!predicate(current) && Date.now() < deadline) {
      let wake;
      const event = new Promise((resolve) => {
        wake = resolve;
        this.waiters.add(wake);
      });
      await Promise.race([delay(25), event]);
      this.waiters.delete(wake);
      current = await this.capture();
    }
    return current;
  }

  close() {
    this.watcher?.close();
    this.watcher = null;
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
}

class NativeSession {
  constructor(spec, index) {
    this.spec = spec;
    this.index = index;
    this.home = process.env.HOME;
    this.rootScratch = process.env.DESKTOP_PILOT_SCRATCH_DIR;
    this.directory = join(this.rootScratch, `case-${index}`);
    this.actionCount = 0;
    this.stage = 'START';
    this.fixture = null;
    this.transport = null;
    this.port = null;
    this.observer = null;
    this.launchCount = 0;
    this.diskDelta = false;
  }

  async start() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.prepareFiles();
    await this.observerBegin();
    await this.launch();
  }

  async prepareFiles() {
    if (this.spec.mode === 'unchanged') {
      await writeFile(join(this.directory, 'doc-a.txt'), 'alpha\n');
    }
    if (this.spec.mode === 'overwrite') {
      await writeFile(join(this.directory, 'doc-a.txt'), 'old\n');
    }
    if (this.spec.mode === 'collision') {
      await writeFile(join(this.directory, 'export-doc-a.txt'), 'old\n');
    }
  }

  async observerBegin() {
    this.observer = new DiskObserver(this.directory);
    await this.observer.begin();
  }

  async launch() {
    this.launchCount += 1;
    const metadataPath = join(this.home, `.desktoppilot-case-${this.index}-${this.launchCount}.json`);
    const configPath = join(this.home, `.desktoppilot-case-${this.index}-${this.launchCount}-config.json`);
    this.metadataPath = metadataPath;
    this.configPath = configPath;
    await writeJson(configPath, this.spec.config ?? {});
    const env = {
      ...process.env,
      DESKTOP_PILOT_SCRATCH_DIR: this.directory,
      DESKTOP_PILOT_FIXTURE_METADATA: metadataPath,
      DESKTOP_PILOT_FIXTURE_CONFIG: configPath,
    };
    this.fixture = spawn('python3', [join(root, 'native/fixture/editor.py')], {
      cwd: root,
      env,
      stdio: 'ignore',
    });
    const metadata = await waitUntil(async () => {
      if (this.fixture.exitCode !== null) throw new Error('fixture exited');
      try {
        return await readJson(metadataPath);
      } catch {
        return null;
      }
    }, 5000, 'fixture metadata readiness');
    if (metadata.pid !== this.fixture.pid || !metadata.instance || !Number.isSafeInteger(metadata.processStartedAt)) {
      const error = new Error('fixture identity mismatch');
      error.code = 'FIXTURE_IDENTITY_MISMATCH';
      throw error;
    }
    this.env = {
      ...env,
      DESKTOP_PILOT_FIXTURE_INSTANCE: metadata.instance,
      DESKTOP_PILOT_FIXTURE_PID: String(metadata.pid),
      DESKTOP_PILOT_FIXTURE_STARTED_AT: String(metadata.processStartedAt),
    };
    this.transport = new AtSpiTransport(this.env);
    const activate = this.transport.activate.bind(this.transport);
    this.transport.activate = async (reference) => {
      await activate(reference);
      this.actionCount += 1;
    };
    this.ledger = new ApprovalLedger(() => Date.now());
    this.port = new NativeLinuxPort(this.transport, this.env, () => Date.now(), this.ledger);
    const document = this.spec.document ?? 'doc-a';
    const target = this.spec.action === 'export' ? 'export' : 'save';
    await waitUntil(async () => {
      const snapshot = await this.transport.inspect();
      return snapshot.complete && snapshot.nodes.some((node) => node.target === target && node.documentId === document);
    }, 5000, 'AT-SPI fixture readiness');
  }

  async fresh() {
    this.stage = 'OBSERVE';
    return this.transport.observe(this.spec.action === 'export' ? 'export' : 'save', this.spec.document ?? 'doc-a');
  }

  async request(fresh) {
    const identity = fresh.identity;
    if (identity === null) {
      const error = new Error('identity unavailable');
      error.code = 'IDENTITY_UNKNOWN';
      throw error;
    }
    const document = this.spec.document ?? 'doc-a';
    const action = this.spec.action ?? 'save';
    const content = document === 'doc-b' ? 'beta\n' : 'alpha\n';
    return {
      task: 'native',
      app: identity.app,
      instance: identity.instance,
      window: identity.window,
      document: identity.document,
      revision: identity.revision,
      target: action,
      operation: `native-${this.index}`,
      action,
      expected: digest(Buffer.from(content, 'utf8')),
    };
  }

  async prepare() {
    const fresh = await this.fresh();
    const request = await this.request(fresh);
    const approval = this.spec.approval === false
      ? null
      : this.ledger.issue(request, this.spec.mode === 'expiry' ? Date.now() : Date.now() + 5000);
    this.stage = 'PREPARE';
    const preparation = await this.port.prepare(request, fresh.observation, approval);
    return { fresh, request, approval, preparation };
  }

  async dispatch(preparation) {
    this.stage = 'DISPATCH';
    return this.port.dispatch(preparation);
  }

  async wait(receipt, timeoutMs) {
    this.stage = 'WAIT';
    return this.port.waitFor(receipt, Date.now() + timeoutMs);
  }

  async focusOtherWindow() {
    this.stage = 'FOCUS';
    const current = this.spec.document ?? 'doc-a';
    const other = current === 'doc-a' ? 'win-doc-b' : 'win-doc-a';
    await this.transport.focusWindow(other);
  }

  async focusTargetWindow() {
    this.stage = 'FOCUS';
    await this.transport.focusWindow(this.spec.document === 'doc-b' ? 'win-doc-b' : 'win-doc-a');
  }

  async respondConfirmation(action) {
    this.stage = 'CONSENT';
    if (!this.transport.activateDialog) throw new Error('dialog action unsupported');
    const deadline = Date.now() + 5000;
    while (Date.now() <= deadline) {
      try {
        await this.transport.activateDialog(this.spec.document ?? 'doc-a', action);
        return;
      } catch (error) {
        if (safeError(error) !== 'DIALOG_NOT_READY') throw error;
      }
      await delay(25);
    }
    throw Object.assign(new Error('confirmation dialog readiness timeout'), { code: 'DIALOG_NOT_READY' });
  }

  async restart() {
    this.stage = 'RESTART';
    await this.stopLaunch();
    await this.launch();
  }

  async stopLaunch() {
    const port = this.port;
    const transport = this.transport;
    const fixture = this.fixture;
    this.port = null;
    this.transport = null;
    this.fixture = null;
    let cleanupError = null;
    if (port) {
      try {
        await port.close();
      } catch (error) {
        cleanupError = error;
        if (transport) await transport.close().catch(() => undefined);
      }
    } else if (transport) {
      try {
        await transport.close();
      } catch (error) {
        cleanupError = error;
      }
    }
    if (fixture && fixture.exitCode === null && fixture.signalCode === null) {
      const exited = new Promise((resolve) => fixture.once('exit', resolve));
      fixture.kill();
      const timedOut = await Promise.race([exited.then(() => false), delay(1000).then(() => true)]);
      if (timedOut) {
        fixture.kill('SIGKILL');
        await exited;
        cleanupError ??= Object.assign(new Error('fixture cleanup timeout'), { code: 'FIXTURE_CLEANUP_TIMEOUT' });
      }
    }
    if (cleanupError) throw cleanupError;
  }

  async close() {
    let cleanupError = null;
    try {
      await this.stopLaunch();
    } catch (error) {
      cleanupError = error;
    }
    this.observer?.close();
    try {
      await rm(this.directory, { recursive: true, force: true });
      for (const path of [this.metadataPath, this.configPath]) {
        if (path) await rm(path, { force: true });
      }
    } catch (error) {
      cleanupError ??= error;
    }
    if (cleanupError) throw cleanupError;
  }

  targetFile() {
    const document = this.spec.document ?? 'doc-a';
    return this.spec.action === 'export' ? `export-${document}.txt` : `${document}.txt`;
  }

  async captureAfter(timeoutMs) {
    const file = this.targetFile();
    const after = await this.observer.waitFor((snapshot) => {
      const transitions = this.observer.transitions.filter((transition) => transition.name === file && transition.after);
      if (this.spec.mode === 'conflict') return new Set(transitions.map((transition) => transition.after)).size > 1;
      return transitions.length > 0 || snapshot.files[file] !== undefined;
    }, timeoutMs);
    const initial = this.initialFiles?.[file];
    this.diskDelta = initial?.sha256 !== after.files[file]?.sha256;
    return after;
  }

  effect(request, source = 'file') {
    const file = this.targetFile();
    const current = this.observer.current?.files?.[file];
    if (!current) return null;
    const initial = this.initialFiles?.[file];
    return {
      task: request.task,
      operation: request.operation,
      document: request.document,
      source,
      value: current.sha256,
      after: true,
      changed: initial?.sha256 !== current.sha256,
    };
  }

  otherOperationEffect(request) {
    const file = `export-${request.document}.txt`;
    const current = this.observer.current?.files?.[file];
    if (!current || !this.observer.transitions.some((transition) => transition.name === file && transition.after)) return null;
    return {
      task: request.task,
      operation: `other-${request.operation}`,
      document: request.document,
      source: 'file',
      value: current.sha256,
      after: true,
      changed: true,
    };
  }

  conflictEffects(request) {
    const file = this.targetFile();
    const values = [...new Set(this.observer.transitions.filter((transition) => transition.name === file && transition.after).map((transition) => transition.after))];
    return values.map((value) => ({
      task: request.task,
      operation: request.operation,
      document: request.document,
      source: 'file',
      value,
      after: true,
      changed: true,
    }));
  }

  async evaluate(request, fresh, approval, dispatches, effects, now = Date.now()) {
    if (fresh.observation === null) throw new Error('observation unavailable');
    return evaluate({
      schema: DP_SCHEMA,
      now,
      request,
      observed: fresh.observation,
      approval: approval === null ? null : { ...approval, spent: false },
      dispatches,
      effects,
    });
  }
}

function matches(expected, observed) {
  if (expected === 'blocked') return observed.decision === 'blocked';
  return `${observed.decision}/${observed.reason}` === expected;
}

function blockedOutcome(spec, error) {
  const observed = { decision: 'blocked', reason: safeError(error) };
  return { observed, passed: matches(spec.expected, observed) || spec.expected === 'blocked' };
}

async function execute(spec, session) {
  if (spec.mode === 'focus' || spec.mode === 'focus-theft') await session.focusOtherWindow();
  else await session.focusTargetWindow();
  if (['focus', 'focus-theft', 'ambiguous', 'disabled', 'hidden', 'modal', 'cancel', 'expiry'].includes(spec.mode)) {
    try {
      await session.prepare();
    } catch (error) {
      if (error instanceof NativeActionError) return blockedOutcome(spec, error);
      throw error;
    }
    throw new Error('negative scenario unexpectedly prepared');
  }
  const prepared = await session.prepare();
  const { fresh, request, approval, preparation } = prepared;
  session.initialFiles = (await session.observer.capture()).files;
  const evaluationNow = Date.now();
  if (spec.mode === 'ready') {
    const observed = await session.evaluate(request, fresh, approval, 0, [], evaluationNow);
    return { observed, passed: matches(spec.expected, observed) };
  }
  if (spec.mode === 'replace' || spec.mode === 'restart') {
    await session.restart();
    try {
      await session.dispatch(preparation);
    } catch (error) {
      if (error instanceof NativeActionError) return blockedOutcome(spec, error);
      throw error;
    }
    throw new Error('stale dispatch unexpectedly succeeded');
  }
  let receipt;
  if (spec.mode === 'concurrent') {
    const results = await Promise.allSettled([session.dispatch(preparation), session.dispatch(preparation)]);
    const rejected = results.find((result) => result.status === 'rejected');
    const fulfilled = results.find((result) => result.status === 'fulfilled');
    if (!rejected || safeError(rejected.reason) !== 'duplicate' || !fulfilled) throw new Error('concurrent retry was not rejected');
    receipt = fulfilled.value;
  } else {
    receipt = await session.dispatch(preparation);
  }
  if (spec.mode === 'consent' || spec.mode === 'dialog-cancel') {
    await session.respondConfirmation(spec.mode === 'consent' ? 'yes' : 'no');
    await session.captureAfter(spec.mode === 'consent' ? 5000 : 150);
    const effect = session.effect(request, 'file');
    const effects = effect ? [effect] : [];
    const observed = await session.evaluate(request, fresh, approval, 1, effects, evaluationNow);
    let passed = matches(spec.expected, observed);
    if (spec.mode === 'consent') passed = passed && session.diskDelta;
    else passed = passed && !session.diskDelta && effects.length === 0;
    return { observed, passed };
  }
  if (spec.mode === 'uncertain') {
    const observed = await session.evaluate(request, fresh, approval, 1, [], evaluationNow);
    return { observed, passed: matches(spec.expected, observed) };
  }
  const timeout = spec.mode === 'delayed-early' ? 50 : spec.mode === 'spoof' || spec.mode === 'unchanged' || spec.mode === 'overwrite' || spec.mode === 'collision' || spec.mode === 'other-operation' ? 150 : 5000;
  await session.wait(receipt, timeout);
  await session.captureAfter(timeout);
  let effects = [];
  if (spec.mode === 'conflict') effects = session.conflictEffects(request);
  else if (spec.mode === 'other-operation') effects = [session.otherOperationEffect(request)].filter(Boolean);
  else {
    const effect = session.effect(request, spec.mode === 'save' ? 'reopen' : 'file');
    if (effect) effects = [effect];
  }
  const observed = await session.evaluate(request, fresh, approval, spec.mode === 'concurrent' ? 2 : 1, effects, evaluationNow);
  let passed = matches(spec.expected, observed);
  if (spec.mode === 'collision') passed = passed && session.diskDelta === false;
  if (spec.mode === 'overwrite' || spec.mode === 'unchanged' || spec.mode === 'spoof') passed = passed && session.diskDelta === false;
  if (spec.mode === 'conflict') passed = passed && new Set(effects.map((effect) => effect.value)).size > 1;
  if (spec.mode === 'other-operation') passed = passed && effects.length === 1;
  return { observed, passed };
}

report = {
  schema: 'desktoppilot-native@1',
  suite: 'native',
  status: 'RUNNING',
  reason: null,
  prerequisites,
  isolation,
  scenarios: [],
};

for (const [index, spec] of NATIVE_SCENARIOS.entries()) {
  const started = performance.now();
  const session = new NativeSession(spec, index);
  const result = {
    name: spec.name,
    expected: spec.expected,
    status: 'RUNNING',
    observed: null,
    actionCount: 0,
    writeCount: 0,
    diskDelta: false,
    elapsedMs: 0,
    evidenceType: 'AT-SPI plus independent SHA-256/size/mtime observer; writeCount=observed transitions',
  };
  try {
    await session.start();
    const outcome = await execute(spec, session);
    result.observed = outcome.observed;
    result.status = outcome.passed ? 'PASS' : 'FAILED';
    if (!outcome.passed) result.observed = { ...outcome.observed, status: 'FAILED', reason: 'EXPECTED_RESULT_MISMATCH' };
  } catch (error) {
    result.status = 'FAILED';
    result.observed = { status: 'FAILED', stage: session.stage, reason: safeError(error) };
  } finally {
    result.actionCount = session.actionCount;
    result.writeCount = session.observer?.transitions.length ?? 0;
    result.diskDelta = session.diskDelta;
    result.elapsedMs = Math.max(0, Math.round(performance.now() - started));
    try {
      await session.close();
    } catch (error) {
      result.status = 'FAILED';
      result.observed = { ...(result.observed ?? {}), status: 'FAILED', stage: 'CLEANUP', reason: safeError(error) };
    }
    report.scenarios.push(result);
  }
}

report.executedScenarios = report.scenarios.filter((scenario) => scenario.status !== 'BLOCKED' && scenario.status !== 'SKIPPED' && scenario.observed?.status !== 'BLOCKED' && scenario.observed?.status !== 'SKIPPED').length;
report.blockedScenarios = report.scenarios.filter((scenario) => scenario.status === 'BLOCKED' || scenario.status === 'SKIPPED' || scenario.observed?.status === 'BLOCKED' || scenario.observed?.status === 'SKIPPED').length;
const validation = validateNativeReport(report, { strict: false });
if (!validation.ok) {
  report.status = 'FAILED';
  report.reason = 'NATIVE_REPORT_INVALID';
} else if (report.scenarios.every((scenario) => scenario.status === 'PASS')) {
  report.status = 'PASS';
  report.reason = null;
} else {
  report.status = 'FAILED';
  report.reason = 'NATIVE_SCENARIO_FAILED';
}
const strictValidation = validateNativeReport(report, { strict: true });
if (report.status === 'PASS' && !strictValidation.ok) {
  report.status = 'FAILED';
  report.reason = 'NATIVE_REPORT_INVALID';
}
emit();
process.exit(report.status === 'PASS' ? 0 : 1);
