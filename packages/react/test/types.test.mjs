/**
 * Proves the descriptor-typed hooks restrict their callers.
 *
 * `test/fixtures/consumer.ts` suppresses every case the design says must be rejected. TypeScript
 * reports an *unused* suppression directive as an error, so a clean compile means each of those
 * lines genuinely fails to typecheck. `consumer.bogus.ts` is the negative control: a suppression on
 * a valid call must be refused, so the assertions above cannot pass vacuously.
 *
 * Nothing is skipped: if `typescript` cannot be resolved the test fails, because a green suite must
 * mean "the hooks reject these calls", not "we did not look".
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
    throw new Error(`Cannot resolve typescript/bin/tsc, so the hook types cannot be typechecked: ${cause.message}`);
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

test('descriptor hook consumers typecheck, including every suppression they assert', () => {
  const result = typecheck(join(fixtures, 'consumer.ts'));
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `expected the hook types to compile:\n${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.trim(), '', 'no compiler diagnostics are expected');
});

test('a suppression on a line that compiles is refused, so the assertions above are not vacuous', () => {
  const result = typecheck(join(fixtures, 'consumer.bogus.ts'));
  assert.notEqual(result.status, 0, 'a bogus suppression must fail the build; the typecheck harness is not asserting anything');
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /Unused '@ts-expect-error' directive/, `expected an unused-directive error, received:\n${output}`);
});
