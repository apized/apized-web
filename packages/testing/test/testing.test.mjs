import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@apized/client';
import {
  apizedErrorReply, fakePage, fakeTransport, isMutation, jsonReply, micronautErrorReply,
  noContentReply, withLocationOrigin,
} from '../dist/index.js';

test('records the path, verb and body the client actually sent', async () => {
  const transport = fakeTransport([jsonReply(fakePage([{ id: '1' }]))]);
  const client = createClient({ baseUrl: 'https://example.test/api/', fetch: transport.fetch });
  await client.resource('organizations/[organization]/employees', { organization: 'acme' }).list({ page: 2 });
  assert.equal(transport.requests.length, 1);
  assert.equal(transport.lastPath, '/api/organizations/acme/employees?page=2');
  assert.equal(transport.last.method, 'GET');
  assert.equal(transport.last.headers['content-type'], undefined);
});

test('records the credential mode and the abort signal, not just the request line', async () => {
  // A cookie-authorised application asserts on credentials, and a cancellable one on the signal;
  // neither is derivable from the path, so the fake has to record them.
  const transport = fakeTransport([jsonReply(fakePage([]))]);
  const controller = new AbortController();
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch, credentials: 'include' });
  await client.resource('items').list({ signal: controller.signal });
  assert.equal(transport.last.credentials, 'include');
  assert.equal(transport.last.signal, controller.signal);
});

test('a request without credentials or a signal records neither', async () => {
  const transport = fakeTransport([jsonReply(fakePage([]))]);
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch });
  await client.resource('items').list();
  assert.equal(transport.last.credentials, undefined);
  assert.equal(transport.last.signal, undefined);
});

test('records a JSON body as a value, not a string', async () => {
  const transport = fakeTransport([jsonReply({ id: '1' })]);
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch });
  await client.resource('items').create({ name: 'ada' });
  assert.deepEqual(transport.last.body, { name: 'ada' });
  assert.equal(transport.last.method, 'POST');
});

test('replies are consumed in order and reused after the queue empties', async () => {
  const transport = fakeTransport([jsonReply({ n: 1 }), jsonReply({ n: 2 })]);
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch });
  assert.deepEqual(await client.resource('items').get('1'), { n: 1 });
  assert.deepEqual(await client.resource('items').get('2'), { n: 2 });
  assert.deepEqual(await client.resource('items').get('3'), { n: 2 }, 'the last reply is reused, cloned');
});

test('strict mode refuses more requests than replies', async () => {
  const transport = fakeTransport([jsonReply({})], { strict: true });
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch });
  await client.resource('items').get('1');
  await assert.rejects(client.resource('items').get('2'), /more requests than/);
});

test('error replies reach the client and survive normalisation', async () => {
  const transport = fakeTransport([apizedErrorReply(422, 'Name is required', 'name')]);
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch });
  await assert.rejects(client.resource('items').create({}), error => error.status === 422);

  const micronaut = fakeTransport([micronautErrorReply(401, 'Not allowed')]);
  await assert.rejects(createClient({ baseUrl: 'https://example.test', fetch: micronaut.fetch }).resource('items').list(), error => error.status === 401);
});

test('no-content and page builders cover the two shapes the handlers return', async () => {
  const transport = fakeTransport([noContentReply()]);
  const client = createClient({ baseUrl: 'https://example.test', fetch: transport.fetch });
  assert.equal(await client.resource('items').remove('1'), undefined);
  assert.deepEqual(fakePage([{ id: '1' }], { total: 9 }), { content: [{ id: '1' }], page: 1, pageSize: 50, totalPages: 1, total: 9 });
});

test('a relative base URL works once a location origin is provided, and is removed afterwards', async () => {
  const restore = withLocationOrigin('https://app.test');
  try {
    const transport = fakeTransport([jsonReply(fakePage([]))]);
    const client = createClient({ baseUrl: 'api/', fetch: transport.fetch });
    await client.resource('items').list();
    assert.equal(transport.last.url, 'https://app.test/api/items');
  } finally {
    restore();
  }
  assert.equal(globalThis.location, undefined, 'the shim is removed, so it cannot leak between tests');
});

test('isMutation is explicit about the always-present method', () => {
  assert.equal(isMutation({ method: 'GET' }), false);
  assert.equal(isMutation({ method: 'POST' }), true);
  assert.equal(isMutation(undefined), false);
  assert.equal(isMutation({}), false);
});
