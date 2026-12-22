import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const library = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const canonical = {
  schema: 'dp@1', now: 100,
  request: { task: 't', app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4, target: 'save', operation: 'o', action: 'save', expected: 'v2' },
  observed: { app: 'a', instance: 'p1', window: 'w', document: 'doc', revision: 4, focused: true, modal: 'none', complete: true, matches: 1, visible: true, enabled: true, secret: false },
  approval: null, dispatches: 0, effects: [],
};

test('separate library consumer imports the built package', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'desktoppilot-library-'));
  try {
    const script = join(directory, 'consumer.mjs');
    await writeFile(script, `import { evaluate } from ${JSON.stringify(pathToFileURL(library).href)};\nconst input = ${JSON.stringify(canonical)};\nprocess.stdout.write(JSON.stringify(evaluate(input)) + '\\n');\n`);
    const result = spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '{"decision":"blocked","reason":"approval"}\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('external CLI consumer works from another working directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'desktoppilot-external-'));
  try {
    const input = join(directory, 'scenario.json');
    await writeFile(input, JSON.stringify(canonical));
    const result = spawnSync(process.execPath, [cli, 'check', '--input', input], { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '{"decision":"blocked","reason":"approval"}\n');
    assert.equal(result.stderr, '');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
