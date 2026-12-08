import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, ResponseError, createClient } from '../dist/index.js';

function setup(response = () => Response.json({ content: [], page: 1, pageSize: 10, total: 0, totalPages: 0 })) {
  const calls = [];
  const client = createClient({ baseUrl: 'https://example.test/api', credentials: 'include', headers: async () => ({ authorization: 'Bearer token' }), fetch: async (url, init) => { calls.push({ url, init }); return response(); } });
  return { resource: client.resource('products'), calls };
}

test('serializes list options, escaping URL characters', async () => {
  const { resource, calls } = setup();
  await resource.list({ page: 1, pageSize: 10, fields: ['id', 'category.name'], search: [{ field: 'name', operator: '~=', value: 'A & B' }], sort: [{ field: 'name', direction: 'asc' }] });
  const { url, init } = calls[0];
  assert.equal(url.pathname, '/api/products');
  assert.equal(url.searchParams.get('search'), 'name~=A & B');
  assert.equal(url.searchParams.get('sort'), 'name>');
  assert.equal(url.searchParams.get('fields'), 'id,category.name');
  assert.equal(init.credentials, 'include');
  assert.equal(init.headers.get('authorization'), 'Bearer token');
});

test('writes partial updates and handles empty deletes', async () => {
  const { resource, calls } = setup(() => Response.json({ id: 'a/b', name: 'new', version: 3 }));
  await resource.update('a/b', { name: 'new', version: 3 });
  await resource.remove('abc');
  assert.equal(calls[0].url.pathname, '/api/products/a%2Fb');
  assert.equal(calls[0].init.body, '{"name":"new","version":3}');
  assert.equal(calls[1].init.method, 'DELETE');
  const empty = setup(() => new Response(null, { status: 204 }));
  assert.equal(await empty.resource.remove('abc'), undefined);
});

test('preserves non-JSON error body and status', async () => {
  const { resource } = setup(() => new Response('forbidden', { status: 403 }));
  await assert.rejects(resource.get('1'), error => error instanceof ApiError && error.status === 403 && error.body === 'forbidden');
});

test('rejects ambiguous search commas, bad pages and escaping paths', async () => {
  const { resource } = setup();
  await assert.rejects(resource.list({ search: [{ field: 'name', operator: '=', value: 'a,b' }] }), TypeError);
  for (const value of ['', 'A=B', 'A!=B', 'a>b']) {
    await assert.rejects(resource.list({ search: [{ field: 'name', operator: '=', value }] }), TypeError);
  }
  await assert.rejects(resource.list({ page: 0 }), RangeError);
  const client = createClient({ baseUrl: 'https://example.test/api' });
  assert.throws(() => client.resource('../secret'), TypeError);
  assert.throws(() => client.resource('//other.test'), TypeError);
});
