import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const cli = join(packageRoot, 'dist', 'cli.js');
const fixtures = join(packageRoot, 'test', 'fixtures');

const run = (args, options = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: options.cwd ?? packageRoot });

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'apized-codegen-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('the binary works through a symlink, which is how a package installs it', () => {
  // node_modules/.bin/<name> is a symlink, so argv[1] is the link while import.meta.url is the real
  // file. Comparing them unresolved made the published binary exit 0 printing nothing.
  const directory = mkdtempSync(join(tmpdir(), 'apized-codegen-bin-'));
  try {
    const link = join(directory, 'apized-codegen');
    symlinkSync(cli, link);
    const result = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: apized-codegen/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('writes the generated file and creates parent directories', (t) => {
  const directory = workspace(t);
  const out = join(directory, 'nested', 'deeper', 'notes.ts');
  const result = run(['--contract', join(fixtures, 'minimal.contract.json'), '--out', out]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(out, 'utf8'), readFileSync(join(fixtures, 'minimal.generated.ts'), 'utf8'));
  assert.match(result.stderr, /Wrote \d+ bytes/);
  assert.equal(result.stdout, '', 'a file run must not write generated source to stdout');
});

test('prints to stdout with --stdout and writes no file', (t) => {
  const directory = workspace(t);
  const result = run(['--contract', join(fixtures, 'minimal.contract.json'), '--stdout'], { cwd: directory });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, readFileSync(join(fixtures, 'minimal.generated.ts'), 'utf8'));
  assert.deepEqual(readdirSync(directory), []);
});

test('accepts --flag=value spelling', (t) => {
  const directory = workspace(t);
  const out = join(directory, 'out.ts');
  const result = run([`--contract=${join(fixtures, 'full.contract.json')}`, `--out=${out}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(out, 'utf8'), readFileSync(join(fixtures, 'full.generated.ts'), 'utf8'));
});

test('fails with a clear message and a non-zero exit when the contract is invalid', (t) => {
  const directory = workspace(t);
  const invalid = join(directory, 'wrong-major.json');
  const contract = JSON.parse(readFileSync(join(fixtures, 'minimal.contract.json'), 'utf8'));
  contract.contractVersion = '2.0';
  writeFileSync(invalid, JSON.stringify(contract));

  const out = join(directory, 'notes.ts');
  const result = run(['--contract', invalid, '--out', out]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot generate from ".*wrong-major\.json": Invalid Apized contract at contractVersion/);
  assert.match(result.stderr, /major version 2/);
  assert.equal(existsSync(out), false, 'a failed run must not leave a partially generated file');
});

test('reports an unreadable file and malformed JSON without a stack trace', (t) => {
  const directory = workspace(t);
  const missing = run(['--contract', join(directory, 'absent.json'), '--stdout']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Cannot read contract file/);
  assert.doesNotMatch(missing.stderr, /at .*\.js:\d+/, 'the message must not be a stack trace');

  const broken = join(directory, 'broken.json');
  writeFileSync(broken, '{ "contractVersion": ');
  const malformed = run(['--contract', broken, '--stdout']);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /is not valid JSON/);
});

test('rejects an unusable command line with exit code 2', () => {
  const noArguments = run([]);
  assert.equal(noArguments.status, 2);
  assert.match(noArguments.stderr, /Missing required option --contract <path>/);
  assert.match(noArguments.stderr, /Usage: apized-codegen/);

  const noDestination = run(['--contract', join(fixtures, 'minimal.contract.json')]);
  assert.equal(noDestination.status, 2);
  assert.match(noDestination.stderr, /pass --out <path> or --stdout/);

  const unknown = run(['--contract', join(fixtures, 'minimal.contract.json'), '--verbose', '--stdout']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown option: --verbose/);

  const noValue = run(['--contract']);
  assert.equal(noValue.status, 2);
  assert.match(noValue.stderr, /requires a value/);
});

test('--help prints usage and exits zero', () => {
  const result = run(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: apized-codegen --contract <path> \[--out <path>\] \[--stdout\]/);
  assert.match(result.stdout, /Exit codes/);
});

test('regenerating over an existing file is byte-stable', (t) => {
  const directory = workspace(t);
  const out = join(directory, 'notes.ts');
  const args = ['--contract', join(fixtures, 'full.contract.json'), '--out', out];
  assert.equal(run(args).status, 0);
  const first = readFileSync(out, 'utf8');
  assert.equal(run(args).status, 0);
  assert.equal(readFileSync(out, 'utf8'), first);
});
