#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractValidationError } from './errors.js';
import { generateSource } from './index.js';

const USAGE = `Usage: apized-codegen --contract <path> [--out <path>] [--stdout]

Reads an Apized contract artifact and writes generated TypeScript.

Options:
  --contract <path>  Path to the contract JSON file (required).
  --out <path>       Path of the generated TypeScript file. Parent directories are created.
  --stdout           Write the generated source to stdout instead of a file.
  -h, --help         Show this message.

Exit codes:
  0  Generation succeeded.
  1  The contract could not be read, parsed or validated.
  2  The command line is invalid.

The output is deterministic: the same contract always produces identical bytes.`;

export interface RunIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

interface CliArguments {
  contract?: string;
  out?: string;
  stdout: boolean;
  help: boolean;
}

function parseArguments(argv: readonly string[]): CliArguments {
  const parsed: CliArguments = { stdout: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const [flag, inline] = argument.startsWith('--') && argument.includes('=')
      ? [argument.slice(0, argument.indexOf('=')), argument.slice(argument.indexOf('=') + 1)]
      : [argument, undefined];
    const next = (): string => {
      if (inline !== undefined) return inline;
      const value = argv[++index];
      if (value === undefined) throw new TypeError(`Option ${flag} requires a value`);
      return value;
    };
    switch (flag) {
      case '--contract':
        parsed.contract = next();
        break;
      case '--out':
        parsed.out = next();
        break;
      case '--stdout':
        if (inline !== undefined) throw new TypeError('Option --stdout does not take a value');
        parsed.stdout = true;
        break;
      case '-h':
      case '--help':
        parsed.help = true;
        break;
      default:
        throw new TypeError(`Unknown option: ${argument}`);
    }
  }
  return parsed;
}

/**
 * Runs the CLI and returns its exit code.
 *
 * Kept free of `process.exit` so the behaviour is testable and callers can embed it.
 */
export async function run(argv: readonly string[], io: RunIo = { out: text => process.stdout.write(text), err: text => process.stderr.write(text) }): Promise<number> {
  let args: CliArguments;
  try {
    args = parseArguments(argv);
  } catch (cause) {
    io.err(`${(cause as Error).message}\n\n${USAGE}\n`);
    return 2;
  }

  if (args.help) {
    io.out(`${USAGE}\n`);
    return 0;
  }
  if (!args.contract) {
    io.err(`Missing required option --contract <path>.\n\n${USAGE}\n`);
    return 2;
  }
  if (!args.stdout && !args.out) {
    io.err(`Nothing to do: pass --out <path> or --stdout.\n\n${USAGE}\n`);
    return 2;
  }

  let text: string;
  try {
    text = await readFile(args.contract, 'utf8');
  } catch (cause) {
    io.err(`Cannot read contract file "${args.contract}": ${(cause as Error).message}\n`);
    return 1;
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    io.err(`Contract file "${args.contract}" is not valid JSON: ${(cause as Error).message}\n`);
    return 1;
  }

  let source: string;
  try {
    source = generateSource(value);
  } catch (cause) {
    if (cause instanceof ContractValidationError) {
      io.err(`Cannot generate from "${args.contract}": ${cause.message}\n`);
      return 1;
    }
    throw cause;
  }

  if (args.stdout) io.out(source);
  if (args.out) {
    const target = resolve(args.out);
    try {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, source, 'utf8');
    } catch (cause) {
      io.err(`Cannot write "${args.out}": ${(cause as Error).message}\n`);
      return 1;
    }
    io.err(`Wrote ${Buffer.byteLength(source, 'utf8')} bytes to ${args.out}\n`);
  }
  return 0;
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exitCode = await run(process.argv.slice(2));
}
