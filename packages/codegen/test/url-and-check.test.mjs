import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

/**
 * Async spawn. A synchronous spawn would block this process's event loop, so the HTTP server below
 * could never answer the child and the test would deadlock rather than fail.
 */
function runCli(args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [cli, ...args], { encoding: 'utf8' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

// The smallest document that adapts: one collection route with paging, one item route.
const spec = `openapi: 3.0.1
info:
  title: Live
  version: 0.0.1
paths:
  /things:
    get:
      parameters:
      - name: page
        in: query
        schema:
          type: integer
          default: 1
      - name: pageSize
        in: query
        schema:
          type: integer
          default: 50
      responses:
        '200':
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Page_Thing_'
  /things/{id}:
    get:
      responses:
        '200':
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Thing'
components:
  schemas:
    Thing:
      type: object
      properties:
        id:
          type: string
          format: uuid
          readOnly: true
        name:
          type: string
    Page_Thing_:
      type: object
      properties:
        content:
          type: array
          items:
            $ref: '#/components/schemas/Thing'
        page:
          type: integer
        pageSize:
          type: integer
        total:
          type: integer
        totalPages:
          type: integer
`;

const ui = `<!doctype html><html><body><script>
  window.url = contextPath + '/swagger/live-api.yml';
</script></body></html>`;

async function serve({ rootFails = false } = {}) {
  const server = createServer((request, response) => {
    if (rootFails && (request.url === '/' || request.url === '')) {
      response.writeHead(404);
      response.end('no bootstrap at the root');
      return;
    }
    if (request.url?.startsWith('/swagger-ui')) {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(ui);
      return;
    }
    if (request.url?.startsWith('/swagger/live-api.yml')) {
      response.writeHead(200, { 'content-type': 'application/yaml' });
      response.end(spec);
      return;
    }
    response.writeHead(404);
    response.end('nope');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, origin: `http://127.0.0.1:${port}` };
}

test('--url follows the Swagger UI bootstrap and --check detects drift', async () => {
  const { server, origin } = await serve();
  const directory = mkdtempSync(join(tmpdir(), 'apized-codegen-url-'));
  const target = join(directory, 'live.generated.ts');
  try {
    const first = await runCli(['--url', `${origin}/swagger-ui/`, '--out', target]);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stderr, /Following the Swagger UI bootstrap/);
    const generated = readFileSync(target, 'utf8');
    assert.match(generated, /export const thingResource/);
    assert.match(generated, /pageIndexBase = 1/);

    const checked = await runCli(['--url', `${origin}/swagger-ui/`, '--out', target, '--check']);
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(checked.stderr, /is up to date/);

    writeFileSync(target, `${generated}\n// drift\n`, 'utf8');
    const drifted = await runCli(['--url', `${origin}/swagger-ui/`, '--out', target, '--check']);
    assert.equal(drifted.status, 1, 'drift must fail the check');
    assert.match(drifted.stderr, /is out of date/);
    assert.equal(readFileSync(target, 'utf8').includes('// drift'), true, '--check must not write');
  } finally {
    rmSync(directory, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
});

test('a bare server root falls back to /swagger-ui/ instead of failing on its 404', async () => {
  // The help text promises "a server root or its /swagger-ui/", so the root has to work even when it
  // serves no bootstrap itself.
  const { server, origin } = await serve({ rootFails: true });
  const directory = mkdtempSync(join(tmpdir(), 'apized-codegen-root-'));
  const target = join(directory, 'root.generated.ts');
  try {
    const result = await runCli(['--url', origin, '--out', target]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /trying .*swagger-ui/);
    assert.match(readFileSync(target, 'utf8'), /export const thingResource/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
});

test('--check without --out is a usage error rather than a silent pass', () => {
  const result = spawnSync(process.execPath, [cli, '--openapi', join(fileURLToPath(new URL('..', import.meta.url)), 'test/fixtures/openapi/advert.openapi.json'), '--check'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--check needs --out/);
});

test('a URL that serves neither a document nor a Swagger link fails with a clear message', async () => {
  const { server, origin } = await serve();
  try {
    const result = await runCli(['--url', `${origin}/missing`, '--out', join(tmpdir(), 'never-written.ts')]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /returned 404/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
