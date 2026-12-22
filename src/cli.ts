#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { evaluate, InvalidInputError } from './core.js';

function write(output: object): void {
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== 'check' || args[1] !== '--input' || !args[2]) {
    write({ error: 'INVALID_INPUT' });
    process.exitCode = 3;
    return;
  }

  let text: string;
  try {
    text = await readFile(args[2], 'utf8');
  } catch {
    write({ error: 'IO_OR_INTERNAL' });
    process.exitCode = 2;
    return;
  }

  let input: unknown;
  try {
    input = JSON.parse(text) as unknown;
  } catch {
    write({ error: 'INVALID_INPUT' });
    process.exitCode = 3;
    return;
  }

  try {
    write(evaluate(input));
  } catch (error) {
    if (error instanceof InvalidInputError) {
      write({ error: 'INVALID_INPUT' });
      process.exitCode = 3;
      return;
    }
    write({ error: 'IO_OR_INTERNAL' });
    process.exitCode = 2;
  }
}

await main();
