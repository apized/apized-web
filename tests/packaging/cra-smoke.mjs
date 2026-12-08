// Builds a disposable CRA 5 consumer using packed packages.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../..');
const auth = resolve(web, '../auth-web');
const temp = mkdtempSync(join(here, '.cra-'));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, CI: 'true' } });
try {
  run('npm', ['run', 'build'], web);
  const archives = ['client', 'react'].map(name => {
    const [result] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], join(web, 'packages', name)));
    return join(temp, result.filename);
  });
  mkdirSync(join(temp, 'src')); mkdirSync(join(temp, 'public'));
  writeFileSync(join(temp, 'package.json'), JSON.stringify({ private: true, dependencies: { '@apized/client': `file:${archives[0]}`, '@apized/react': `file:${archives[1]}`, 'react': '18.2.0', 'react-dom': '18.2.0', '@tanstack/react-query': '^5.0.0', 'react-scripts': '5.0.1' }, browserslist: ['defaults'] }));
  writeFileSync(join(temp, 'public/index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Smoke</title></head><body><div id="root"></div></body></html>');
  writeFileSync(join(temp, 'src/index.js'), `import React from 'react';\nimport {createRoot} from 'react-dom/client';\nimport {createClient} from '@apized/client';\nimport {ApizedProvider,useApizedList} from '@apized/react';\nimport {QueryClient,QueryClientProvider} from '@tanstack/react-query';\nconst client=createClient({baseUrl:'https://example.test/'});\nfunction App(){const q=useApizedList(['roles'],'roles',undefined,false);return React.createElement('span',null,String(q.fetchStatus));}\ncreateRoot(document.getElementById('root')).render(React.createElement(QueryClientProvider,{client:new QueryClient()},React.createElement(ApizedProvider,{client},React.createElement(App))));\n`);
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts'], temp);
  run('npm', ['exec', '--', 'react-scripts', 'build'], temp);
  console.log('CRA 5 production build using packed client and React packages passed.');
} finally { rmSync(temp, { recursive: true, force: true }); }
