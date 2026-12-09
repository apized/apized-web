// Run from any directory with: node apized-web/tests/packaging/smoke.mjs
// Installs packed artifacts into a disposable consumer, never the workspace itself.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../..');
const temp = mkdtempSync(join(here, '.consumer-'));
const run = (command, args, cwd = web) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const version = name => JSON.parse(readFileSync(join(web, 'node_modules', name, 'package.json'), 'utf8')).version;

try {
  run('npm', ['run', 'build']);
  const archives = ['client', 'react'].map(name => {
    const pkg = join(web, 'packages', name);
    const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    assert.equal(manifest.publishConfig?.registry, 'https://registry.npmjs.org', `${name} must target npm`);
    assert.equal(manifest.publishConfig?.access, 'public', `${name} must be public`);
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], pkg));
    const paths = packed.files.map(file => file.path);
    assert(paths.includes('dist/index.js') && paths.includes('dist/index.cjs') && paths.includes('dist/index.d.ts'), `${name} must ship ESM, CommonJS, and declarations`);
    for (const path of paths) assert(path === 'package.json' || path === 'README.md' || path.startsWith('dist/'), `Unexpected packaged file: ${path}`);
    return join(temp, packed.filename);
  });
  writeFileSync(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  // Pin to locally installed peer versions; npm may need registry access to resolve them.
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...archives,
    `react@${version('react')}`, `@types/react@${version('@types/react')}`,
    `@tanstack/react-query@${version('@tanstack/react-query')}`], temp);
  for (const name of ['client', 'react']) {
    const installed = realpathSync(join(temp, 'node_modules/@apized', name));
    assert(installed.startsWith(`${temp}/`), `${name} must resolve to the installed tarball, not a workspace link`);
  }
  copyFileSync(join(here, 'consumer.ts'), join(temp, 'consumer.ts'));
  copyFileSync(join(here, 'role-example.ts'), join(temp, 'role-example.ts'));
  run(process.execPath, [join(web, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'consumer.ts', 'role-example.ts'], temp);
  run(process.execPath, [join(web, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'esnext', '--moduleResolution', 'node', 'consumer.ts', 'role-example.ts'], temp);
  writeFileSync(join(temp, 'runtime.mjs'), `
import assert from 'node:assert/strict';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedGet } from '@apized/react';
const client = createClient({ baseUrl: 'https://example.test/', credentials: 'include', fetch: async (url, init) => {
  assert.equal(init.credentials, 'include');
  if (url.pathname === '/roles') {
    assert.equal(url.searchParams.get('page'), '1');
    assert.equal(url.searchParams.get('sort'), 'createdAt<');
    assert.equal(url.searchParams.get('search'), 'name~=admin');
    return Response.json({ content: [{ id: 'one', name: 'admin' }], page: 1, pageSize: 5, total: 1, totalPages: 1 });
  }
  assert.equal(url.pathname, '/items/one');
  return Response.json({ id: 'one' });
} });
assert.deepEqual(await client.resource('items').get('one'), { id: 'one' });
const roles = await client.resource('roles').list({ page: 1, pageSize: 5, search: [{ field: 'name', operator: '~=', value: 'admin' }], sort: [{ field: 'createdAt', direction: 'desc' }] });
assert.equal(roles.content[0].name, 'admin');
assert.equal(typeof ApizedProvider, 'function');
assert.equal(typeof useApizedGet, 'function');
`);
  run(process.execPath, ['runtime.mjs'], temp);
  writeFileSync(join(temp, 'commonjs.cjs'), `
const assert = require('node:assert/strict');
const client = require('@apized/client');
const react = require('@apized/react');
assert.equal(typeof client.createClient, 'function');
assert.equal(typeof react.useApizedListController, 'function');
`);
  run(process.execPath, ['commonjs.cjs'], temp);
  console.log('Packed consumer runtime and TypeScript smoke tests passed.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
