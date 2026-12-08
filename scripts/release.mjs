import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const type = process.argv[2];
if (!['patch', 'minor', 'major'].includes(type)) throw new Error('Expected patch, minor, or major');
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' });
if (run('git', ['status', '--porcelain']).trim()) throw new Error('Release requires a clean working tree');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const root = read('package.json');
const client = read('packages/client/package.json');
const react = read('packages/react/package.json');
if (client.version !== root.version || react.version !== root.version || react.peerDependencies['@apized/client'] !== root.version || react.devDependencies['@apized/client'] !== root.version) throw new Error('Workspace versions are not synchronized');
const parts = root.version.split('.').map(Number);
if (parts.length !== 3 || parts.some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('Expected a stable version');
if (type === 'major') { parts[0]++; parts[1] = 0; parts[2] = 0; }
if (type === 'minor') { parts[1]++; parts[2] = 0; }
if (type === 'patch') parts[2]++;
const next = parts.join('.');
if (run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${next}`]).trim()) throw new Error(`Tag ${next} already exists on origin`);
for (const path of ['packages/client/package.json', 'packages/react/package.json']) {
  const text = readFileSync(path, 'utf8');
  const updated = text.replaceAll(`"${root.version}"`, `"${next}"`);
  writeFileSync(path, updated);
}
run('bun', ['install', '--lockfile-only']);
const result = spawnSync('release', [type, '--skip-questions', '--publish', '--show-url'], { stdio: 'inherit', shell: false });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
