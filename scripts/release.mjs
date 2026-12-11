import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const type = process.argv[2];
if (!['patch', 'minor', 'major'].includes(type)) throw new Error('Expected patch, minor, or major');
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' });
if (run('git', ['status', '--porcelain']).trim()) throw new Error('Release requires a clean working tree');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const root = read('package.json');

// Every non-private workspace package is released together at the root version, so adding a package
// to packages/ is enough; it cannot silently drift out of the release.
const manifests = readdirSync('packages', { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => `packages/${entry.name}/package.json`)
  .filter(path => !read(path).private)
  .sort();
if (!manifests.length) throw new Error('No publishable packages found under packages/');

const internal = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
for (const path of manifests) {
  const pkg = read(path);
  if (pkg.version !== root.version) throw new Error(`${pkg.name} version ${pkg.version} does not match ${root.version}`);
  for (const field of internal) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (name.startsWith('@apized/') && range !== root.version) throw new Error(`${pkg.name} ${field} ${name} is ${range}, expected ${root.version}`);
    }
  }
}

const parts = root.version.split('.').map(Number);
if (parts.length !== 3 || parts.some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('Expected a stable version');
if (type === 'major') { parts[0]++; parts[1] = 0; parts[2] = 0; }
if (type === 'minor') { parts[1]++; parts[2] = 0; }
if (type === 'patch') parts[2]++;
const next = parts.join('.');
if (run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${next}`]).trim()) throw new Error(`Tag ${next} already exists on origin`);

for (const path of manifests) {
  const text = readFileSync(path, 'utf8');
  const updated = text.replaceAll(`"${root.version}"`, `"${next}"`);
  if (updated === text) throw new Error(`${path} did not contain version ${root.version}`);
  writeFileSync(path, updated);
}
run('bun', ['install', '--lockfile-only']);
const result = spawnSync('release', [type, '--skip-questions', '--publish', '--show-url'], { stdio: 'inherit', shell: false });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
