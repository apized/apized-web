import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../dist/index.js';

/** The same shape `@apized/codegen` emits, as a plain runtime value. */
const employeeResource = {
  name: 'Employee',
  path: 'organizations/[organization]/employees',
  operations: [
    { kind: 'create', method: 'POST' },
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
    { kind: 'remove', method: 'DELETE' },
    { kind: 'update', method: 'PUT', overridden: true },
  ],
  scopes: ['organization'],
  maxPageSize: 50,
};

const organizationResource = {
  name: 'Organization',
  path: 'organizations',
  operations: [
    { kind: 'create', method: 'POST' },
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
    { kind: 'remove', method: 'DELETE' },
    { kind: 'update', method: 'PUT' },
  ],
  scopes: [],
  maxPageSize: 100,
};

const serviceResource = {
  name: 'Service',
  path: 'services',
  operations: [{ kind: 'get', method: 'GET' }, { kind: 'list', method: 'GET' }],
  scopes: [],
};

const skillResource = { name: 'Skill', path: 'skills', operations: [], scopes: [], maxPageSize: 75 };

function setup(body = { content: [] }) {
  const calls = [];
  const client = createClient({
    baseUrl: 'https://example.test/api',
    fetch: async (url, init) => { calls.push({ url, init }); return Response.json(body); },
  });
  return { client, calls };
}

test('a descriptor resource resolves its declared path and scope values', async () => {
  const { client, calls } = setup();
  const employees = client.resource(employeeResource, { organization: 'a/b ?#' });
  assert.equal(employees.descriptor, employeeResource);
  await employees.list({ page: 2, pageSize: 20, fields: ['id', 'name'] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/api/organizations/a%2Fb%20%3F%23/employees');
  assert.equal(calls[0].url.searchParams.get('page'), '2');
  assert.equal(calls[0].url.searchParams.get('pageSize'), '20');
  assert.equal(calls[0].url.searchParams.get('fields'), 'id,name');
  assert.equal(calls[0].init.method, 'GET');
});

test('only the operations the descriptor declares exist on the surface', () => {
  const { client } = setup();
  assert.deepEqual(Object.keys(client.resource(employeeResource, { organization: 'acme' })).sort(), ['create', 'descriptor', 'get', 'list', 'remove', 'update']);
  assert.deepEqual(Object.keys(client.resource(serviceResource)).sort(), ['descriptor', 'get', 'list']);
  assert.deepEqual(Object.keys(client.resource(skillResource)), ['descriptor']);
  // The type-level test proves these are compile errors; this proves the object is not silently
  // carrying a callable that would 404.
  assert.equal(client.resource(serviceResource).create, undefined);
  assert.equal(client.resource(serviceResource).remove, undefined);
});

test('each operation issues the verb the descriptor declares', async () => {
  const { client, calls } = setup({ id: 'one' });
  const organizations = client.resource(organizationResource);
  await organizations.create({ name: 'one' });
  await organizations.get('one');
  await organizations.update('one', { name: 'two' });
  await organizations.remove('one');
  assert.deepEqual(calls.map(call => call.init.method), ['POST', 'GET', 'PUT', 'DELETE']);
  assert.deepEqual(calls.map(call => call.url.pathname), ['/api/organizations', '/api/organizations/one', '/api/organizations/one', '/api/organizations/one']);
  assert.equal(calls[0].init.body, '{"name":"one"}');
  assert.equal(calls[2].init.body, '{"name":"two"}');
});

test('an overridden route is still the same operation and keeps its declared verb', async () => {
  const { client, calls } = setup({ id: 'one' });
  const custom = { ...employeeResource, operations: [{ kind: 'update', method: 'PATCH', overridden: true }] };
  await client.resource(custom, { organization: 'acme' }).update('one', { name: 'two' });
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(Object.keys(client.resource(custom, { organization: 'acme' })).sort(), ['descriptor', 'update']);
});

test('scope values must match the descriptor exactly and never reach the transport', () => {
  const { client, calls } = setup();
  assert.throws(() => client.resource(employeeResource), /Missing scope parameters for Employee: organization/);
  assert.throws(() => client.resource(employeeResource, {}), /Missing scope parameters for Employee: organization/);
  assert.throws(() => client.resource(employeeResource, { organisation: 'acme' }), /Missing scope parameters for Employee: organization/);
  assert.throws(() => client.resource(employeeResource, { organization: 'acme', extra: 'x' }), /Unexpected scope parameters for Employee: extra/);
  assert.throws(() => client.resource(employeeResource, { organization: '' }), /Invalid scope parameter: organization/);
  assert.throws(() => client.resource(employeeResource, { organization: 42 }), /Invalid scope parameter: organization/);
  assert.throws(() => client.resource(employeeResource, { organization: '..' }), /Invalid scope parameter: organization/);
  assert.throws(() => client.resource(organizationResource, { organization: 'acme' }), /declares no scopes, so it takes no scope argument; received: organization/);
  assert.throws(() => client.resource(skillResource, {}), /declares no scopes, so it takes no scope argument$/);
  // An explicit `undefined` means "absent", matching how the type overload reads it.
  client.resource(skillResource, undefined);
  assert.equal(calls.length, 0);
});

test('a non-literal scope object is checked at runtime, in both directions', async () => {
  const { client, calls } = setup();
  // Excess-property checking only covers a fresh object literal. A scope object that reached the
  // call site through a variable never meets it, so the runtime guard is the real defence there.
  const withExtraKey = Object.assign({ organization: 'acme' }, { extra: 'x' });
  const withMisspelledKey = Object.assign({}, { organisation: 'acme' });
  const exactlyRight = Object.assign({}, { organization: 'acme' });
  assert.throws(() => client.resource(employeeResource, withExtraKey), /Unexpected scope parameters for Employee: extra/);
  assert.throws(() => client.resource(employeeResource, withMisspelledKey), /Missing scope parameters for Employee: organization/);
  assert.equal(calls.length, 0);
  // An inherited key is not an own key, so the same guard rejects it too.
  assert.throws(() => client.resource(employeeResource, Object.create({ organization: 'acme' })), /Missing scope parameters for Employee: organization/);
  assert.equal(calls.length, 0);
  await client.resource(employeeResource, exactlyRight).list();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/api/organizations/acme/employees');
});

test('a malformed descriptor is refused before any request', () => {
  const { client, calls } = setup();
  const variants = [
    [null, /must be an object/],
    [{ path: 'items', operations: [], scopes: [] }, /nonempty name/],
    [{ name: 'Item', operations: [], scopes: [] }, /nonempty path/],
    [{ name: 'Item', path: 'items', scopes: [] }, /operations array/],
    [{ name: 'Item', path: 'items', operations: [] }, /scopes array/],
    [{ name: 'Item', path: 'items', operations: [{ kind: 'patch', method: 'PATCH' }], scopes: [] }, /Unsupported operation kind/],
    [{ name: 'Item', path: 'items', operations: [{ kind: 'list', method: 'TRACE' }], scopes: [] }, /Unsupported method/],
    [{ name: 'Item', path: 'items', operations: [{ kind: 'list', method: 'GET' }, { kind: 'list', method: 'GET' }], scopes: [] }, /more than once/],
    [{ name: 'Item', path: 'items', operations: [{ kind: 'list', method: 'GET', overridden: 'yes' }], scopes: [] }, /overridden flag/],
    [{ name: 'Item', path: 'items', operations: [], scopes: [''] }, /invalid scope name/],
    [{ name: 'Item', path: 'items', operations: [], scopes: [], maxPageSize: 0 }, /invalid maxPageSize/],
    [{ name: 'Item', path: 'items', operations: [], scopes: [], maxPageSize: 2.5 }, /invalid maxPageSize/],
    [{ name: 'Item', path: '../escape', operations: [], scopes: [] }, /Invalid resource path|resource path must be/],
  ];
  for (const [descriptor, message] of variants) assert.throws(() => client.resource(descriptor), message);
  assert.equal(calls.length, 0);
});

test('maxPageSize throws before the request instead of clamping', async () => {
  const { client, calls } = setup();
  const employees = client.resource(employeeResource, { organization: 'acme' });
  for (const pageSize of [51, 100, 10_000]) {
    await assert.rejects(employees.list({ pageSize }), error => error instanceof RangeError
      && error.message === `pageSize ${pageSize} exceeds the maximum of 50 that the Employee resource allows`);
    assert.equal(calls.length, 0, 'a rejected page size must not reach the transport');
  }
  // At the limit the request goes out unchanged: nothing is clamped and nothing is rewritten.
  await employees.list({ pageSize: 50 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.get('pageSize'), '50');
  await employees.list({ pageSize: 1 });
  assert.equal(calls[1].url.searchParams.get('pageSize'), '1');
});

test('an omitted pageSize is checked at the client default, and is still not sent', async () => {
  const { client, calls } = setup();
  const narrow = { ...organizationResource, maxPageSize: 40 };
  await assert.rejects(client.resource(narrow).list(), error => error instanceof RangeError && /pageSize 50 exceeds the maximum of 40/.test(error.message) && /pageSize was omitted/.test(error.message));
  assert.equal(calls.length, 0);
  // A limit at or above the default leaves an omitted pageSize omitted, keeping the wire unchanged.
  await client.resource(organizationResource).list();
  await client.resource(organizationResource).list({ page: 2 });
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(call.url.searchParams.get('pageSize'), null);
});

test('an invalid page or pageSize is reported by the query builder, not by the limit check', async () => {
  const { client, calls } = setup();
  const narrow = client.resource({ ...organizationResource, maxPageSize: 40 });
  await assert.rejects(narrow.list({ pageSize: 0 }), /pageSize must be a positive integer/);
  await assert.rejects(narrow.list({ pageSize: 1.5 }), /pageSize must be a positive integer/);
  await assert.rejects(client.resource(organizationResource).list({ page: 0 }), /page must be a positive integer/);
  assert.equal(calls.length, 0);
});

test('a descriptor without maxPageSize validates no page limit', async () => {
  const { client, calls } = setup();
  await client.resource(serviceResource).list({ pageSize: 10_000 });
  assert.equal(calls[0].url.searchParams.get('pageSize'), '10000');
});

test('string paths keep their previous behaviour, including the full operation surface', async () => {
  const { client, calls } = setup();
  const legacy = client.resource('organizations/[organization]/employees', { organization: 'acme' });
  assert.deepEqual(Object.keys(legacy), ['list', 'get', 'create', 'update', 'remove']);
  await legacy.list({ pageSize: 10_000 });
  await legacy.create({ name: 'one' });
  await legacy.update('one', { name: 'two' });
  await legacy.remove('one');
  assert.deepEqual(calls.map(call => call.init.method), ['GET', 'POST', 'PUT', 'DELETE']);
  assert.equal(calls[0].url.searchParams.get('pageSize'), '10000');
  // A string path still ignores a scope name the path does not use, as it always has.
  await client.resource('organizations', { organization: 'acme' }).list();
  assert.equal(calls[4].url.pathname, '/api/organizations');
});
