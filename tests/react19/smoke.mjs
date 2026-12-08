// Run with: node apized-web/tests/react19/smoke.mjs
// Exercise packed libraries with React 19 and a real React DOM root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../..');
const temp = mkdtempSync(join(here, '.consumer-'));
const run = (command, args, cwd = web) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' });
try {
  run('npm', ['run', 'build']);
  const archives = ['client', 'react'].map(name => {
    const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], join(web, 'packages', name)));
    return join(temp, packed.filename);
  });
  writeFileSync(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const queryVersion = JSON.parse(readFileSync(join(web, 'node_modules/@tanstack/react-query/package.json'), 'utf8')).version;
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...archives,
    'react@19.0.0', 'react-dom@19.0.0', 'jsdom@24.1.3', `@tanstack/react-query@${queryVersion}`], temp);
  for (const name of ['client', 'react']) {
    assert(realpathSync(join(temp, 'node_modules/@apized', name)).startsWith(`${realpathSync(temp)}${sep}`), `${name} must be installed from its tarball`);
  }
  copyFileSync(join(here, 'consumer.mjs'), join(temp, 'consumer.mjs'));
  process.stdout.write(run(process.execPath, ['consumer.mjs'], temp));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
