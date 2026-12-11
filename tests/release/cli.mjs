// Exercise the real release CLI against disposable local repositories, never GitHub.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const temp = mkdtempSync(join(here, '.cli-'));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const base = json(join(root, 'package.json')).version;
assert.match(base, /^\d+\.\d+\.\d+$/);
const [major, minor, patch] = base.split('.').map(Number);
const versions = { patch: `${major}.${minor}.${patch + 1}`, minor: `${major}.${minor + 1}.0`, major: `${major + 1}.0.0` };

// Stub only the CLI's network-dependent boundaries; Git commands and bump.js remain real.
const preload = join(temp, 'mock.cjs');
writeFileSync(preload, `
const Module = require('module');
const fs = require('fs');
const load = Module._load;
Module._load = function (id, parent, main) {
  if (id === 'update-check') return async () => null;
  if (parent && /release[\\/]bin[\\/]release\\.js$/.test(parent.filename)) {
    if (id === '../lib/connect') return async () => ({ repos: {
      getReleases: async () => ({ data: [] }),
      createRelease: async body => { fs.writeFileSync(process.env.RELEASE_TEST_RESULT, JSON.stringify(body)); return { data: { html_url: 'https://example.invalid/release' } }; }
    } });
    if (id === '../lib/repo') return { branchSynced: async () => true, getRepo: async () => ({ user: 'test', repo: 'test' }) };
    if (id === '../lib/changelog') return async () => ({ changelog: 'Test', credits: new Set() });
  }
  return load.apply(this, arguments);
};
// Unexpected network access in a Node child is a test failure.
for (const name of ['http', 'https']) {
  const mod = require(name);
  mod.request = mod.get = () => { throw new Error('Unexpected network request'); };
}
`);

function fixture(name) {
  const dir = join(temp, name);
  const remote = join(temp, `${name}.git`);
  mkdirSync(dir, { recursive: true });
  for (const path of ['package.json', 'bun.lock', 'scripts/release.mjs', 'packages/client/package.json', 'packages/react/package.json', 'packages/codegen/package.json']) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(join(root, path), join(dir, path));
  }
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
  cpSync(join(root, 'node_modules'), join(dir, 'node_modules'), { recursive: true, dereference: false });
  git(temp, 'init', '--bare', remote);
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.name', 'Release Test');
  git(dir, 'config', 'user.email', 'release-test@example.invalid');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'Initial fixture');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-u', 'origin', 'main');
  return { dir, remote };
}

function run(dir, type, result) {
  return spawnSync('bun', ['run', type], {
    cwd: dir, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, NODE_OPTIONS: `--require=${preload}`, RELEASE_TEST_RESULT: result, GIT_TERMINAL_PROMPT: '0' }
  });
}

try {
  for (const [type, expected] of Object.entries(versions)) {
    const { dir, remote } = fixture(type);
    const result = join(temp, `${type}.json`);
    const before = git(dir, 'rev-parse', 'HEAD');
    writeFileSync(join(dir, 'untracked.txt'), 'dirty');
    const dirty = run(dir, type, result);
    assert.notEqual(dirty.status, 0, `${type}: dirty tree must be rejected`);
    assert.match(dirty.stderr + dirty.stdout, /clean working tree/);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), before);
    assert.equal(git(remote, 'tag', '--list'), '');
    rmSync(join(dir, 'untracked.txt'));
    const release = run(dir, type, result);
    assert.equal(release.status, 0, `${type}: ${release.stderr}\n${release.stdout}`);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    assert.equal(git(dir, 'log', '-1', '--format=%s'), expected);
    assert.equal(git(remote, 'rev-parse', `refs/tags/${expected}`), git(dir, 'rev-parse', 'HEAD'));
    assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), git(dir, 'rev-parse', 'HEAD'));
    const body = json(result);
    assert.equal(body.tag_name, expected);
    assert.equal(body.draft, false);
    assert.equal(json(join(dir, 'package.json')).version, expected);
    for (const name of ['client', 'react', 'codegen']) assert.equal(json(join(dir, `packages/${name}/package.json`)).version, expected);
    const react = json(join(dir, 'packages/react/package.json'));
    assert.equal(react.peerDependencies['@apized/client'], expected);
    assert.equal(react.devDependencies['@apized/client'], expected);
    const lock = JSON.parse(readFileSync(join(dir, 'bun.lock'), 'utf8').replace(/,\s*([}\]])/g, '$1'));
    for (const name of ['client', 'react', 'codegen']) assert.equal(lock.workspaces[`packages/${name}`].version, expected);
    assert.equal(lock.workspaces['packages/react'].peerDependencies['@apized/client'], expected);
    assert.equal(lock.workspaces['packages/react'].devDependencies['@apized/client'], expected);
    execFileSync('bun', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: dir, stdio: 'pipe' });
  }
  console.log('Release CLI patch, minor, major and dirty-tree checks passed against local remotes.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
export {};
