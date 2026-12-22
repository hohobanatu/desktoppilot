import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const canonical = {
  schema: 'dp@1', now: 100,
  request: { task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4, target: 'save', operation: 'o', action: 'save', expected: 'v2' },
  observed: { app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4, focused: true, modal: 'none', complete: true, matches: 1, visible: true, enabled: true, secret: false },
  approval: null, dispatches: 0, effects: [],
};

async function withDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), 'desktoppilot-cli-'));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
}

test('CLI emits exactly one compact JSON line for a valid refusal', async () => {
  await withDirectory(async (directory) => {
    const input = join(directory, 'input.json');
    await writeFile(input, JSON.stringify(canonical), 'utf8');
    const result = runCli(['check', '--input', input], directory);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{"decision":"blocked","reason":"approval"}\n');
    assert.equal(result.stderr, '');
  });
});

test('CLI accepts a ready scenario', async () => {
  await withDirectory(async (directory) => {
    const input = join(directory, 'input.json');
    const value = structuredClone(canonical);
    value.approval = { request: structuredClone(value.request), expires: 101, allow: true, spent: false };
    await writeFile(input, JSON.stringify(value), 'utf8');
    const result = runCli(['check', '--input', input], directory);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{"decision":"ready","reason":"authorized"}\n');
    assert.equal(result.stderr, '');
  });
});

test('CLI reports malformed JSON with exit 3 and no diagnostics', async () => {
  await withDirectory(async (directory) => {
    const input = join(directory, 'bad.json');
    await writeFile(input, '{not json', 'utf8');
    const result = runCli(['check', '--input', input], directory);
    assert.equal(result.status, 3);
    assert.equal(result.stdout, '{"error":"INVALID_INPUT"}\n');
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes(directory));
  });
});

test('CLI reports schema errors with exit 3', async () => {
  await withDirectory(async (directory) => {
    const input = join(directory, 'bad.json');
    await writeFile(input, JSON.stringify({ ...canonical, schema: 'dp@2' }), 'utf8');
    const result = runCli(['check', '--input', input], directory);
    assert.equal(result.status, 3);
    assert.equal(result.stdout, '{"error":"INVALID_INPUT"}\n');
    assert.equal(result.stderr, '');
  });
});

test('CLI reports missing files with exit 2', async () => {
  await withDirectory(async (directory) => {
    const result = runCli(['check', '--input', join(directory, 'missing.json')], directory);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '{"error":"IO_OR_INTERNAL"}\n');
    assert.equal(result.stderr, '');
  });
});

test('CLI rejects invalid arguments without a stack trace', () => {
  const result = runCli([], resolve('.'));
  assert.equal(result.status, 3);
  assert.equal(result.stdout, '{"error":"INVALID_INPUT"}\n');
  assert.equal(result.stderr, '');
});
