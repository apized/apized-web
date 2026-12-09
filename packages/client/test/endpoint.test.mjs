import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, ApiError, ResponseError } from '../dist/index.js';

test('custom endpoints encode scoped paths and explicit query values and forward credentials', async () => {
  const calls = [];
  let token = 'first';
  const client = createClient({ baseUrl: 'https://example.test/api/', credentials: 'include', headers: () => ({ authorization: token }), fetch: async (url, init) => { calls.push({ url, init }); return Response.json([{ id: 1 }]); } });
  assert.deepEqual(await client.endpoint('actions').request('GET', { query: { q: 'a&b /?', tag: ['x y', 'z'], enabled: false } }), [{ id: 1 }]);
  token = 'second';
  await client.endpoint('orgs/[org]/reset', { org: 'a/b ?#' }).request('POST', { body: { yes: true }, headers: { 'x-extra': 'ok' } });
  assert.equal(calls[0].url.href, 'https://example.test/api/actions?q=a%26b+%2F%3F&tag=x+y&tag=z&enabled=false');
  assert.equal(calls[1].url.href, 'https://example.test/api/orgs/a%2Fb%20%3F%23/reset');
  assert.equal(calls[1].init.credentials, 'include');
  assert.equal(calls[1].init.headers.get('authorization'), 'second');
  assert.equal(calls[1].init.headers.get('content-type'), 'application/json');
  assert.equal(calls[1].init.body, '{"yes":true}');
  assert.throws(() => client.endpoint('../escape'), TypeError);
  assert.throws(() => client.endpoint('orgs/[org]/reset', { org: '..' }), TypeError);
});

test('custom endpoints support methods, no content and transport errors', async () => {
  const methods = [];
  const client = createClient({ baseUrl: 'https://example.test/', fetch: async (_url, init) => { methods.push(init.method); return new Response(null, { status: 204 }); } });
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(await client.endpoint('action').request(method, { response: 'none' }), undefined);
  assert.deepEqual(methods, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  assert.throws(() => client.endpoint('action').request('TRACE'), TypeError);
  await assert.rejects(client.endpoint('action').request('GET'), ResponseError);
  const failed = createClient({ baseUrl: 'https://example.test', fetch: async () => Response.json({ error: 'denied' }, { status: 403 }) });
  await assert.rejects(failed.endpoint('action').request('POST', { response: 'none' }), error => error instanceof ApiError && error.status === 403 && error.body.error === 'denied');
});
