import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourcePath = join(root, 'src', 'core.ts');
const original = await readFile(sourcePath, 'utf8');
const mutations = [
  ['duplicate-dispatch-guard', "if (valid.dispatches > 1) return { decision: 'unsafe', reason: 'duplicate' };", "if (false) return { decision: 'unsafe', reason: 'duplicate' };"],
  ['instance-identity-guard', 'if (observed.app !== request.app || observed.instance !== request.instance) return \'instance\';', 'if (observed.app !== request.app) return \'instance\';'],
  ['window-identity-guard', 'if (observed.window !== request.window) return \'window\';', 'if (false) return \'window\';'],
  ['revision-freshness-guard', 'if (observed.revision !== request.revision) return \'stale\';', 'if (false) return \'stale\';'],
  ['focus-guard', 'if (!observed.focused) return \'focus\';', 'if (false) return \'focus\';'],
  ['modal-guard', 'if (observed.modal === \'unexpected\') return \'modal\';', 'if (false) return \'modal\';'],
  ['ambiguity-guard', 'if (observed.matches > 1) return \'ambiguous\';', 'if (false) return \'ambiguous\';'],
  ['secret-guard', 'if (observed.secret) return \'secret\';', 'if (false) return \'secret\';'],
  ['exact-expiry-guard', 'if (approval.expires <= now) return \'expired\';', 'if (approval.expires < now) return \'expired\';'],
  ['edit-evidence-source-guard', "if (action === 'edit') return source === 'readback';", "if (action === 'edit') return source === 'file';"],
];

const results = [];
for (const [name, before, after] of mutations) {
  if (!original.includes(before)) throw new Error(`Mutation source not found: ${name}`);
  const directory = await mkdtemp(join(tmpdir(), 'desktoppilot-mutation-'));
  try {
    await cp(join(root, 'src'), join(directory, 'src'), { recursive: true });
    await mkdir(join(directory, 'test'), { recursive: true });
    await cp(join(root, 'test', 'core.test.mjs'), join(directory, 'test', 'core.test.mjs'));
    await cp(join(root, 'package.json'), join(directory, 'package.json'));
    await cp(join(root, 'tsconfig.json'), join(directory, 'tsconfig.json'));
    await symlink(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
    await writeFile(join(directory, 'src', 'core.ts'), original.replace(before, after));
    const build = spawnSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(directory, 'tsconfig.json')], { encoding: 'utf8' });
    const run = build.status === 0
      ? spawnSync(process.execPath, ['--test', join(directory, 'test', 'core.test.mjs')], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
      : null;
    const output = `${run?.stdout ?? ''}\n${run?.stderr ?? ''}`;
    const failingTests = [...output.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1]);
    results.push({
      name,
      buildStatus: build.status,
      testStatus: run?.status ?? null,
      detected: build.status === 0 && run?.status !== 0,
      failingTests,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const report = { suite: 'mutation', mutants: results, detected: results.filter((result) => result.detected).length, total: results.length };
await mkdir(join(root, 'evidence'), { recursive: true });
await writeFile(join(root, 'evidence', 'mutations.json'), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report)}\n`);
if (results.some((result) => !result.detected)) process.exitCode = 1;
