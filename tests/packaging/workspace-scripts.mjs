/**
 * The root `build` and `test` scripts run packages one after another on purpose: `@apized/react`
 * compiles against `@apized/client`'s emitted types, so a parallel run resolves an empty dist and
 * fails in CI while passing locally, where dist already exists. (A single `--filter '@apized/*'`
 * runs the packages concurrently and did exactly that.)
 *
 * Ordering means the package names are listed by hand, so this test fails when a workspace package
 * is not covered, rather than letting a new package be silently skipped by the release pipeline.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const packages = readdirSync(join(root, 'packages'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8')))
  .filter(manifest => !manifest.private)
  .map(manifest => manifest.name)
  .sort();

test('the root build and test scripts cover every package', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(packages.length > 0, 'expected at least one publishable package');
  for (const script of ['build', 'test']) {
    for (const name of packages) {
      assert.ok(scripts[script].includes(name), `root ${script} script does not run ${name}`);
    }
  }
});

test('the root scripts are sequential, because react compiles against client output', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const script of ['build', 'test']) {
    assert.ok(scripts[script].includes('&&'), `root ${script} must chain packages in order`);
    assert.ok(!scripts[script].includes("--filter '@apized/*'"), `root ${script} must not run every package concurrently`);
  }
});
