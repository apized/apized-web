// Run with: node apized-web/tests/vite/smoke.mjs
// Build and install packed packages into a disposable Vite consumer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../..');
const temp = mkdtempSync(join(here, '.consumer-'));
const run = (command, args, cwd = web) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const version = name => JSON.parse(readFileSync(join(web, 'node_modules', name, 'package.json'), 'utf8')).version;

try {
  run('npm', ['run', 'build']);
  const archives = ['client', 'react'].map(name => {
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], join(web, 'packages', name)));
    return join(temp, packed.filename);
  });
  writeFileSync(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  // Pin Vite and match the workspace peer versions; registry access may be required.
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...archives,
    'vite@5.4.21', `react@${version('react')}`, `react-dom@${version('react')}`,
    `@tanstack/react-query@${version('@tanstack/react-query')}`], temp);
  for (const name of ['client', 'react']) {
    const installed = realpathSync(join(temp, 'node_modules/@apized', name));
    assert(installed.startsWith(`${realpathSync(temp)}${sep}`), `${name} must resolve to the installed tarball`);
  }
  for (const file of ['index.html', 'main.tsx']) copyFileSync(join(here, file), join(temp, file));
  run(process.execPath, [join(temp, 'node_modules/vite/bin/vite.js'), 'build'], temp);
  assert(readFileSync(join(temp, 'dist/index.html'), 'utf8').includes('/assets/'), 'Vite must emit a bundled entry');
  console.log('Packed Vite consumer build passed.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
