import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NATIVE_SCENARIOS,
  NATIVE_SCENARIO_NAMES,
  blockedNativeReport,
  validateNativeReport,
} from '../native/matrix.mjs';

const required = [
  'save and independent reopen',
  'focus moved',
  'identical labels',
  'control replaced',
  'disabled button',
  'unexpected modal',
  'stale reference after process restart',
  'spoofed success',
  'delayed save before evidence',
  'delayed save observed',
  'cancellation',
  'dialog cancellation',
  'concurrent retry',
  'export collision',
  'wrong content',
  'unchanged pre-existing file',
  'effect of another operation',
  'conflicting evidence',
  'positive ready control',
];

test('native matrix covers the reported scenarios with unique names', () => {
  assert.equal(NATIVE_SCENARIOS.length, 29);
  assert.equal(new Set(NATIVE_SCENARIO_NAMES).size, NATIVE_SCENARIO_NAMES.length);
  for (const name of required) assert.ok(NATIVE_SCENARIO_NAMES.includes(name), name);
});

test('blocked native reports retain every named case without pass claims', () => {
  const report = blockedNativeReport('NATIVE_PREREQUISITES_MISSING');
  assert.equal(report.status, 'BLOCKED');
  assert.equal(report.scenarios.length, NATIVE_SCENARIOS.length);
  assert.ok(report.scenarios.every((scenario) => scenario.status === 'BLOCKED' && scenario.actionCount === 0));
  assert.equal(validateNativeReport(report, { strict: false }).ok, true);
  assert.equal(validateNativeReport(report, { strict: true }).ok, false);
});

test('strict native validation rejects empty, duplicate, blocked, and failed reports', () => {
  const passing = blockedNativeReport(null);
  passing.status = 'PASS';
  passing.executedScenarios = passing.scenarios.length;
  passing.blockedScenarios = 0;
  passing.scenarios = passing.scenarios.map((scenario) => ({
    ...scenario,
    status: 'PASS',
    observed: { decision: 'ready', reason: 'authorized' },
  }));
  assert.equal(validateNativeReport(passing, { strict: true }).ok, true);
  assert.equal(validateNativeReport({ ...passing, scenarios: [] }, { strict: true }).ok, false);
  const duplicate = structuredClone(passing);
  duplicate.scenarios[1].name = duplicate.scenarios[0].name;
  assert.equal(validateNativeReport(duplicate, { strict: true }).ok, false);
  const blocked = structuredClone(passing);
  blocked.scenarios[0].status = 'BLOCKED';
  assert.equal(validateNativeReport(blocked, { strict: true }).ok, false);
  const failed = structuredClone(passing);
  failed.scenarios[0].status = 'FAILED';
  assert.equal(validateNativeReport(failed, { strict: true }).ok, false);
});
