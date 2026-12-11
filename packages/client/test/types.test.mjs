/**
 * Proves the descriptor typings are real, not decorative.
 *
 * `test/fixtures/consumer.ts` uses `@ts-expect-error` on every case the design says must be
 * rejected. TypeScript reports an *unused* directive as an error, so a clean compile means each of
 * those lines genuinely fails to typecheck instead of being quietly accepted. `consumer.bogus.ts` is
 * the negative control: the same valid call carrying a directive must be refused, which is what
 * stops the harness from passing on a vacuous assertion.
 *
 * Nothing here is skipped. If `typescript` cannot be resolved the test fails, because a green suite
 * must mean "the descriptor types really restrict callers", not "we did not look".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtures = join(packageRoot, 'test', 'fixtures');

function typescriptCompiler() {
  try {
    return require.resolve('typescript/bin/tsc');
  } catch (cause) {
    throw new Error(`Cannot resolve typescript/bin/tsc, so the descriptor types cannot be typechecked: ${cause.message}`);
  }
}

function typecheck(...files) {
  return spawnSync(
    process.execPath,
    [
      typescriptCompiler(),
      '--noEmit',
      '--strict',
      '--exactOptionalPropertyTypes',
      '--target', 'ES2022',
      '--module', 'ESNext',
      '--moduleResolution', 'bundler',
      ...files,
    ],
    { encoding: 'utf8', cwd: packageRoot },
  );
}

test('generated descriptor shapes and their consumer typecheck', () => {
  // The consumer's suppressions are assertable only if they are errors in the accepted file: an
  // unused `@ts-expect-error` is itself a compile error, so a zero exit here is the proof.
  const result = typecheck(join(fixtures, 'consumer.ts'));
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `expected the descriptor types to compile:\n${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.trim(), '', 'no compiler diagnostics are expected');
});

test('real generated output is accepted without a cast, restrictions included', () => {
  // `codegen-output.ts` imports the codegen golden fixture rather than restating its shape, so this
  // is the one place the two packages' contract is checked against what codegen really emits.
  const result = typecheck(join(fixtures, 'codegen-output.ts'));
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `expected generated descriptors to be consumable:\n${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.trim(), '', 'no compiler diagnostics are expected');
});

test('output generated from the live OpenAPI snapshot is accepted without a cast', () => {
  // The contract path is proved by `codegen-output.ts`; this proves the OpenAPI path, which is what an
  // application actually uses. Its suppressions are genuine or the compiler reports an unused one.
  const result = typecheck(join(fixtures, 'codegen-live.ts'));
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `expected live-snapshot descriptors to be consumable:\n${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.trim(), '', 'no compiler diagnostics are expected');
});

test('a suppression on a line that compiles is refused, so the assertions above are not vacuous', () => {
  const result = typecheck(join(fixtures, 'consumer.bogus.ts'));
  assert.notEqual(result.status, 0, 'a bogus suppression must fail the build; the typecheck harness is not asserting anything');
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /Unused '@ts-expect-error' directive/, `expected an unused-directive error, received:\n${output}`);
});
