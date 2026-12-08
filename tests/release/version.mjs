// Exercise the actual release script in disposable workspaces without publishing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const temp = mkdtempSync(join(here, '.version-'));
const run = (cwd, ...args) => execFileSync('bun', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const json = path => JSON.parse(readFileSync(path, 'utf8'));

function fixture(name) {
  const dir = join(temp, name);
  mkdirSync(join(dir, '.changeset'), { recursive: true });
  for (const path of ['package.json', 'bun.lock', '.changeset/config.json']) {
    copyFileSync(join(root, path), join(dir, path));
  }
  for (const name of ['client', 'react']) {
    mkdirSync(join(dir, 'packages', name), { recursive: true });
    copyFileSync(join(root, 'packages', name, 'package.json'), join(dir, 'packages', name, 'package.json'));
  }
  run(dir, 'install', '--frozen-lockfile', '--ignore-scripts');
  return dir;
}

function changeset(dir, name, pkg = 'client') {
  writeFileSync(join(dir, '.changeset', `${name}.md`), `---\n"@apized/${pkg}": patch\n---\n\nRelease automation test.\n`);
}

function verify(dir, expected) {
  const client = json(join(dir, 'packages/client/package.json'));
  const react = json(join(dir, 'packages/react/package.json'));
  assert.equal(client.version, expected);
  assert.equal(react.version, expected);
  assert.equal(react.peerDependencies['@apized/client'], expected);
  assert.equal(react.devDependencies['@apized/client'], expected);
  // Bun's text lockfile is JSON with trailing commas.
  const lock = JSON.parse(readFileSync(join(dir, 'bun.lock'), 'utf8').replace(/,\s*([}\]])/g, '$1'));
  assert.equal(lock.workspaces['packages/client'].version, expected);
  assert.equal(lock.workspaces['packages/react'].version, expected);
  assert.equal(lock.workspaces['packages/react'].peerDependencies['@apized/client'], expected);
  assert.equal(lock.workspaces['packages/react'].devDependencies['@apized/client'], expected);
  run(dir, 'install', '--frozen-lockfile', '--ignore-scripts');
}

try {
  const base = json(join(root, 'packages/client/package.json')).version;
  assert.match(base, /^\d+\.\d+\.\d+$/, 'test expects a stable starting version');
  const [major, minor, patch] = base.split('.').map(Number);
  const next = `${major}.${minor}.${patch + 1}`;
  const stable = fixture('stable');
  changeset(stable, 'stable-test');
  run(stable, 'run', 'release:version');
  verify(stable, next);

  const reactOnly = fixture('react-only');
  changeset(reactOnly, 'react-test', 'react');
  run(reactOnly, 'run', 'release:version');
  verify(reactOnly, next);

  const prerelease = fixture('prerelease');
  run(prerelease, 'x', 'changeset', 'pre', 'enter', 'beta');
  changeset(prerelease, 'prerelease-test');
  run(prerelease, 'run', 'release:version');
  verify(prerelease, `${next}-beta.0`);
  console.log('Stable and prerelease versioning and frozen lockfile checks passed.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
