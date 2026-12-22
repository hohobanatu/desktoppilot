import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));

async function walk(relative) {
  const result = [];
  async function visit(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const child = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== '__pycache__') await visit(join(directory, entry.name), child);
      } else if (!entry.name.endsWith('.pyc')) {
        result.push(child);
      }
    }
  }
  await visit(join(root, relative), relative);
  return result;
}

async function files(...groups) {
  const result = [];
  for (const group of groups) {
    if (group.includes('*')) result.push(...await walk(group.slice(0, -2)));
    else result.push(group);
  }
  return [...new Set(result)].sort();
}

function zip(output, entries) {
  const result = spawnSync('python3', [join(root, 'scripts', 'zip.py'), join(root, output), root, ...entries], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Could not create ${output}`);
}

const source = await files(
  '.gitignore', 'LICENSE', 'README.md', 'INTEGRATION.md', 'AUDIT.md', 'THIRD_PARTY_NOTICES.md', 'package.json', 'package-lock.json', 'tsconfig.json',
  'src/*', 'test/*', 'scripts/*', 'native/*', 'licenses/*', '.github/workflows/*',
);
const dist = await files(
  'package.json', 'README.md', 'INTEGRATION.md', 'AUDIT.md', 'THIRD_PARTY_NOTICES.md', 'LICENSE', 'dist/*', 'native/bridge/*', 'native/fixture/*', 'licenses/*',
);
const evidence = await files('evidence/*', 'results.json', 'verification.log');
zip('source.zip', source);
zip('dist.zip', dist);
zip('evidence.zip', evidence);

const sums = [];
for (const name of ['source.zip', 'dist.zip', 'evidence.zip', 'results.json', 'verification.log']) {
  const bytes = await readFile(join(root, name));
  sums.push(`${createHash('sha256').update(bytes).digest('hex')}  ${name}`);
}
await writeFile(join(root, 'SHA256SUMS'), `${sums.join('\n')}\n`);
process.stdout.write(`Created source.zip (${source.length} files), dist.zip (${dist.length} files), evidence.zip (${evidence.length} files), and SHA256SUMS\n`);
