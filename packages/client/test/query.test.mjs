import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../dist/index.js';

function setup() {
  const calls = [];
  const resource = createClient({ baseUrl: 'https://example.test', fetch: async (url) => { calls.push(url); return Response.json({ content: [] }); } }).resource('items');
  return { resource, calls };
}

test('validates search and sort separately from selected fields', async () => {
  const { resource, calls } = setup();
  await resource.list({ fields: ['*', 'category.*', 'category.name'], search: [{ field: 'name', operator: '=', value: 'yes' }], sort: [{ field: 'name', direction: 'desc' }] });
  assert.equal(calls[0].searchParams.get('fields'), '*,category.*,category.name');
  assert.equal(calls[0].searchParams.get('sort'), 'name<');
  await assert.rejects(resource.list({ fields: ['*.name'] }), TypeError);
  await assert.rejects(resource.list({ search: [{ field: '*', operator: '=', value: 'x' }] }), TypeError);
  for (const field of ['category.name', 'category.parent.name', 'metadata.key']) {
    await assert.rejects(resource.list({ search: [{ field, operator: '=', value: 'x' }] }), TypeError);
  }
  assert.equal(calls.length, 1);
  await assert.rejects(resource.list({ sort: [{ field: 'category.name', direction: 'asc' }] }), TypeError);
  await assert.rejects(resource.list({ sort: [{ field: '*', direction: 'asc' }] }), TypeError);
});

test('rejects unsupported operators, invalid directions and invalid values at runtime', async () => {
  const { resource, calls } = setup();
  for (const operator of ['bogus']) await assert.rejects(resource.list({ search: [{ field: 'name', operator, value: 'x' }] }), TypeError);
  for (const value of [undefined, null, NaN, Infinity, {}, []]) await assert.rejects(resource.list({ search: [{ field: 'name', operator: '=', value }] }), TypeError);
  await assert.rejects(resource.list({ sort: [{ field: 'name', direction: 'ascending' }] }), TypeError);
  assert.equal(calls.length, 0);
});

test('serializes single-value in and not-in operators', async () => {
  const { resource, calls } = setup();
  await resource.list({ search: [{ field: 'name', operator: '<>', value: 'alpha' }] });
  await resource.list({ search: [{ field: 'name', operator: '<!>', value: 'beta' }] });
  assert.equal(calls[0].searchParams.get('search'), 'name<>alpha');
  assert.equal(calls[1].searchParams.get('search'), 'name<!>beta');
  await assert.rejects(resource.list({ search: [{ field: 'name', operator: '<>', value: 'alpha,beta' }] }), TypeError);
});

test('serializes multiple independent terms and paging', async () => {
  const { resource, calls } = setup();
  await resource.list({ page: 2, pageSize: 1, search: [{ field: 'name', operator: '!=', value: 'alpha' }, { field: 'enabled', operator: '=', value: false }], sort: [{ field: 'name', direction: 'asc' }, { field: 'id', direction: 'desc' }] });
  assert.equal(calls[0].searchParams.get('search'), 'name!=alpha,enabled=false');
  assert.equal(calls[0].searchParams.get('sort'), 'name>,id<');
  assert.equal(calls[0].searchParams.get('page'), '2');
});

test('nested paths stay rejected by default and can be opted into explicitly', async () => {
  const calls = [];
  const client = createClient({ baseUrl: 'https://example.test', fetch: async (url) => { calls.push(url); return Response.json({ content: [] }); } });

  // Default: unchanged behaviour, dotted fields rejected before any request is made.
  await assert.rejects(client.resource('items').list({ search: [{ field: 'category.name', operator: '=', value: 'x' }] }), /Nested search is not supported/);
  await assert.rejects(client.resource('items').list({ sort: [{ field: 'category.name', direction: 'asc' }] }), /Nested sorting is not portable/);
  assert.equal(calls.length, 0);

  // Opted in: dotted fields are accepted and serialized like any other path.
  const nested = createClient({ baseUrl: 'https://example.test', allowNestedPaths: true, fetch: async (url) => { calls.push(url); return Response.json({ content: [] }); } });
  await nested.resource('items').list({
    search: [{ field: 'category.name', operator: '=', value: 'x' }, { field: 'name', operator: '~=', value: 'y' }],
    sort: [{ field: 'category.createdAt', direction: 'desc' }],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.get('search'), 'category.name=x,name~=y');
  assert.equal(calls[0].searchParams.get('sort'), 'category.createdAt<');

  // Opting in does not bypass path validation.
  for (const field of ['', 'category..name', '.name', 'name.', 'category-name']) {
    await assert.rejects(nested.resource('items').list({ search: [{ field, operator: '=', value: 'x' }] }), TypeError);
  }
  assert.equal(calls.length, 1);
});
