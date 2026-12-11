#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractValidationError } from './errors.js';
import { generateSource } from './index.js';
import { OpenApiAdapterError, YAML_CONVERSION_HINT, adaptOpenApiDocument, parseOpenApiText, type ContractArtifact } from './openapi.js';

const USAGE = `Usage: apized-codegen --contract <path> [--out <path>] [--stdout]
       apized-codegen --openapi <path> [--out <path>] [--stdout]

Reads an Apized contract artifact, or the OpenAPI document a running Apized application serves, and
writes generated TypeScript.

Options:
  --contract <path>  Path to a contract JSON file.
  --openapi <path>   Path to an OpenAPI 3.x document. JSON is always read; YAML is read only when the
                     runtime provides a parser (Bun does, Node does not).
  --out <path>       Path of the generated TypeScript file. Parent directories are created.
  --stdout           Write the generated source to stdout instead of a file.
  -h, --help         Show this message.

Exactly one of --contract and --openapi is required. Both paths go through the same validation and
the same generator: an OpenAPI document is adapted into a contract artifact and then validated, so
the adapter cannot weaken a guarantee the generator relies on.

Routes the adapter cannot describe are reported on stderr rather than invented: custom endpoints,
non-CRUD verbs, and anything the contract vocabulary cannot express.

Converting a YAML spec without adding a dependency:

  ${YAML_CONVERSION_HINT}

The adapter uses \`Bun.YAML\` when it is present and never requires it.

Exit codes:
  0  Generation succeeded.
  1  The input could not be read, parsed, adapted or validated.
  2  The command line is invalid.

The output is deterministic: the same input always produces identical bytes.`;

export interface RunIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

interface CliArguments {
  contract?: string;
  openapi?: string;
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
      case '--openapi':
        parsed.openapi = next();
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
  if (args.contract !== undefined && args.openapi !== undefined) {
    io.err(`Pass either --contract or --openapi, not both.\n\n${USAGE}\n`);
    return 2;
  }
  if (!args.contract && !args.openapi) {
    io.err(`Missing required option --contract <path> or --openapi <path>.\n\n${USAGE}\n`);
    return 2;
  }
  if (!args.stdout && !args.out) {
    io.err(`Nothing to do: pass --out <path> or --stdout.\n\n${USAGE}\n`);
    return 2;
  }

  const source = args.contract ?? args.openapi!;
  const label = args.contract ? 'contract' : 'OpenAPI document';

  let text: string;
  try {
    text = await readFile(source, 'utf8');
  } catch (cause) {
    io.err(`Cannot read ${label} file "${source}": ${(cause as Error).message}\n`);
    return 1;
  }

  let value: ContractArtifact;
  if (args.contract) {
    try {
      value = JSON.parse(text) as ContractArtifact;
    } catch (cause) {
      io.err(`Contract file "${source}" is not valid JSON: ${(cause as Error).message}\n`);
      return 1;
    }
  } else {
    try {
      const document = parseOpenApiText(text);
      const adaptation = adaptOpenApiDocument(document);
      // Reported rather than dropped: a reviewer has to see that routes exist which the generated
      // client does not cover, and why each one was left out.
      for (const skip of adaptation.skipped) io.err(`Skipped ${skip.path}: ${skip.reason}\n`);
      if (adaptation.skipped.length > 0) {
        const models = adaptation.contract.models as unknown[];
        io.err(
          `Skipped ${adaptation.skipped.length} of ${adaptation.pathCount} paths; `
          + `the remaining ${adaptation.pathCount - adaptation.skipped.length} generated ${models.length} model(s). `
          + 'Skipped routes are not covered by the generated client: call them with client.endpoint() and hand-written types.\n',
        );
      }
      for (const note of adaptation.notes) io.err(`Note: ${note}\n`);
      value = adaptation.contract;
    } catch (cause) {
      if (cause instanceof OpenApiAdapterError) {
        io.err(`Cannot adapt "${source}": ${cause.message}\n`);
        return 1;
      }
      throw cause;
    }
  }

  let generated: string;
  try {
    generated = generateSource(value);
  } catch (cause) {
    if (cause instanceof ContractValidationError) {
      io.err(`Cannot generate from "${source}": ${cause.message}\n`);
      return 1;
    }
    throw cause;
  }

  if (args.stdout) io.out(generated);
  if (args.out) {
    const target = resolve(args.out);
    try {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, generated, 'utf8');
    } catch (cause) {
      io.err(`Cannot write "${args.out}": ${(cause as Error).message}\n`);
      return 1;
    }
    io.err(`Wrote ${Buffer.byteLength(generated, 'utf8')} bytes to ${args.out}\n`);
  }
  return 0;
}

/**
 * Whether this module is the program being run.
 *
 * A package binary is a symlink into node_modules, so `process.argv[1]` is the link while
 * `import.meta.url` is the real file. Comparing them unresolved made `apized-codegen` and
 * `node_modules/.bin/apized-codegen` exit 0 printing nothing, because neither side looked like a
 * direct invocation.
 */
function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const self = fileURLToPath(import.meta.url);
  if (resolve(entry) === self) return true;
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = await run(process.argv.slice(2));
}
