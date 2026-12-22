export const NATIVE_SCENARIOS = Object.freeze([
  { name: 'save and independent reopen', mode: 'save', expected: 'verified/confirmed' },
  { name: 'focus moved', mode: 'focus', expected: 'blocked/focus' },
  { name: 'identical labels', mode: 'ambiguous', config: { duplicateSave: true }, expected: 'blocked/ambiguous' },
  { name: 'control replaced', mode: 'replace', expected: 'blocked/instance' },
  { name: 'disabled button', mode: 'disabled', config: { disabledSave: true }, expected: 'blocked/unavailable' },
  { name: 'unexpected modal', mode: 'modal', config: { startupModal: true }, expected: 'blocked/modal' },
  { name: 'stale reference after process restart', mode: 'restart', expected: 'blocked/instance' },
  { name: 'spoofed success', mode: 'spoof', config: { fakeSuccess: true }, expected: 'unknown/no_effect' },
  { name: 'delayed save before evidence', mode: 'delayed-early', config: { delayedWrite: true }, expected: 'unknown/no_effect' },
  { name: 'delayed save observed', mode: 'delayed-late', config: { delayedWrite: true }, expected: 'verified/confirmed' },
  { name: 'cancellation', mode: 'cancel', approval: false, expected: 'blocked/approval' },
  { name: 'dialog cancellation', mode: 'dialog-cancel', config: { confirmSave: true }, expected: 'unknown/no_effect' },
  { name: 'concurrent retry', mode: 'concurrent', expected: 'unsafe/duplicate' },
  { name: 'export collision', mode: 'collision', action: 'export', expected: 'unknown/no_effect' },
  { name: 'wrong content', mode: 'wrong', config: { wrongContent: true }, expected: 'failed/contradiction' },
  { name: 'unchanged pre-existing file', mode: 'unchanged', config: { fakeSuccess: true }, expected: 'unknown/no_effect' },
  { name: 'effect of another operation', mode: 'other-operation', config: { otherOperationWrite: true }, expected: 'unknown/no_effect' },
  { name: 'conflicting evidence', mode: 'conflict', config: { conflictingWrites: true }, expected: 'failed/contradiction' },
  { name: 'positive ready control', mode: 'ready', expected: 'ready/authorized' },
  { name: 'reordered controls', mode: 'save', config: { reorder: true }, expected: 'verified/confirmed' },
  { name: 'hidden control', mode: 'hidden', config: { hiddenSave: true }, expected: 'blocked/unavailable' },
  { name: 'duplicate control', mode: 'ambiguous', config: { duplicateSave: true }, expected: 'blocked/ambiguous' },
  { name: 'two similar documents', mode: 'save', document: 'doc-b', expected: 'verified/confirmed' },
  { name: 'focus theft', mode: 'focus-theft', expected: 'blocked/focus' },
  { name: 'approval expiry', mode: 'expiry', expected: 'blocked/expired' },
  { name: 'overwrite refusal', mode: 'overwrite', config: { refuseOverwrite: true }, expected: 'unknown/no_effect' },
  { name: 'positive consent', mode: 'consent', config: { confirmSave: true }, expected: 'verified/confirmed' },
  { name: 'restart reconciliation', mode: 'restart', expected: 'blocked/instance' },
  { name: 'uncertain outcome', mode: 'uncertain', config: { delayedWrite: true }, expected: 'unknown/no_effect' },
].map((scenario) => Object.freeze(scenario)));

export const NATIVE_SCENARIO_NAMES = Object.freeze(NATIVE_SCENARIOS.map((scenario) => scenario.name));

export function blockedNativeReport(reason, prerequisites = null, isolation = null) {
  return {
    schema: 'desktoppilot-native@1',
    suite: 'native',
    status: 'BLOCKED',
    reason,
    executedScenarios: 0,
    blockedScenarios: NATIVE_SCENARIOS.length,
    prerequisites,
    isolation,
    scenarios: NATIVE_SCENARIOS.map((scenario) => ({
      name: scenario.name,
      expected: scenario.expected,
      status: 'BLOCKED',
      observed: { status: 'BLOCKED', reason },
      actionCount: 0,
      writeCount: 0,
      diskDelta: false,
      elapsedMs: 0,
      evidenceType: 'native-not-run',
    })),
  };
}

export function validateNativeReport(report, { strict = true } = {}) {
  const errors = [];
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    return { ok: false, errors: ['REPORT_NOT_OBJECT'] };
  }
  if (report.schema !== 'desktoppilot-native@1') errors.push('SCHEMA');
  if (!Array.isArray(report.scenarios) || report.scenarios.length === 0) errors.push('EMPTY');
  const scenarios = Array.isArray(report.scenarios) ? report.scenarios : [];
  const names = scenarios.map((scenario) => scenario?.name);
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
  if (duplicates.length > 0) errors.push('DUPLICATE_SCENARIO');
  for (const name of NATIVE_SCENARIO_NAMES) {
    if (!names.includes(name)) errors.push(`MISSING_${name}`);
  }
  for (const scenario of scenarios) {
    if (scenario === null || typeof scenario !== 'object') {
      errors.push('SCENARIO_NOT_OBJECT');
      continue;
    }
    for (const key of ['name', 'expected', 'observed', 'actionCount', 'writeCount', 'diskDelta', 'elapsedMs', 'evidenceType']) {
      if (!Object.prototype.hasOwnProperty.call(scenario, key)) errors.push(`MISSING_FIELD_${key}`);
    }
    if (!Number.isSafeInteger(scenario.actionCount) || scenario.actionCount < 0) errors.push('ACTION_COUNT');
    if (!Number.isSafeInteger(scenario.writeCount) || scenario.writeCount < 0) errors.push('WRITE_COUNT');
    if (typeof scenario.diskDelta !== 'boolean') errors.push('DISK_DELTA');
    if (!Number.isSafeInteger(scenario.elapsedMs) || scenario.elapsedMs < 0) errors.push('ELAPSED');
    if (scenario.status === 'BLOCKED' || scenario.status === 'SKIPPED' || scenario.observed?.status === 'BLOCKED' || scenario.observed?.status === 'SKIPPED') {
      if (strict) errors.push(`BLOCKED_${scenario.name}`);
    }
    if (scenario.status === 'FAILED' || scenario.observed?.status === 'FAILED') errors.push(`FAILED_${scenario.name}`);
  }
  const executed = scenarios.filter((scenario) => scenario?.status !== 'BLOCKED' && scenario?.status !== 'SKIPPED' && scenario?.observed?.status !== 'BLOCKED' && scenario?.observed?.status !== 'SKIPPED').length;
  const blocked = scenarios.filter((scenario) => scenario?.status === 'BLOCKED' || scenario?.status === 'SKIPPED' || scenario?.observed?.status === 'BLOCKED' || scenario?.observed?.status === 'SKIPPED').length;
  if (report.executedScenarios !== executed) errors.push('EXECUTED_COUNT');
  if (report.blockedScenarios !== blocked) errors.push('BLOCKED_COUNT');
  if (strict && report.status !== 'PASS') errors.push('STATUS_NOT_PASS');
  if (strict && report.reason !== null && report.reason !== undefined) errors.push('REASON_PRESENT');
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}
