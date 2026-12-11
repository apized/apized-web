/**
 * Proves the generated code is real TypeScript, not just text that looks like it.
 *
 * Nothing here is skipped: if `typescript` cannot be resolved the test fails, because a green suite
 * must mean "the generated types compile", not "we did not look".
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
    throw new Error(`Cannot resolve typescript/bin/tsc, so the generated types cannot be typechecked: ${cause.message}`);
  }
}

function typecheck(...files) {
  const result = spawnSync(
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
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `expected the generated types to compile:\n${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.trim(), '', 'no compiler warnings are expected');
}

test('each generated fixture compiles on its own', () => {
  for (const name of ['minimal', 'full', 'nested', 'empty']) {
    typecheck(join(fixtures, `${name}.generated.ts`));
  }
});

test('a consumer of the generated types typechecks, including the suppressions that must fail', () => {
  // `@ts-expect-error` fails the build when unused, so a passing run proves every unsupported
  // capability really is inexpressible in the generated types.
  typecheck(join(fixtures, 'consumer.full.ts'), join(fixtures, 'consumer.nested.ts'));
});
