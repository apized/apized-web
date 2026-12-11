import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, ApiError, ResponseError } from '../dist/index.js';

const withResponse = (response) => createClient({ baseUrl: 'https://example.test/', fetch: async () => response }).resource('items');

test('requires JSON response bodies for reads and mutations', async () => {
  for (const response of [new Response(null, { status: 204 }), new Response('<html>proxy error</html>')]) {
    await assert.rejects(withResponse(response).get('id'), error => error instanceof ResponseError && error.status >= 200);
  }
  assert.equal(await withResponse(Response.json('value')).get('id'), 'value');
});

test('preserves JSON error bodies and propagates network failures', async () => {
  const resource = withResponse(Response.json({ errors: [{ message: 'denied' }] }, { status: 403 }));
  await assert.rejects(resource.get('id'), error => error instanceof ApiError && error.status === 403 && error.body.errors[0].message === 'denied');
  const failure = new Error('network');
  const disconnected = createClient({ baseUrl: 'https://example.test', fetch: async () => { throw failure; } }).resource('items');
  // A transport failure is wrapped so it is identifiable by provenance; the original error stays on
  // `cause`, which is what a caller needs to inspect it.
  await assert.rejects(disconnected.get('id'), error => error.name === 'NetworkError' && error.cause === failure);
});

test('preserves HTTP error context when reading the response body fails', async () => {
  const failure = new Error('body stream failed');
  const response = new Response(new ReadableStream({ start(controller) { controller.error(failure); } }), { status: 503 });
  await assert.rejects(withResponse(response).get('id'), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 503);
    assert.equal(error.body, undefined);
    assert.equal(error.response, response);
    assert.equal(error.cause, failure);
    return true;
  });
});

test('propagates cancellation while reading an HTTP error response', async () => {
  for (const reason of [new DOMException('Aborted', 'AbortError'), new Error('custom abort reason')]) {
    const controller = new AbortController();
    const response = new Response(new ReadableStream({ start(stream) { controller.abort(reason); stream.error(reason); } }), { status: 503 });
    await assert.rejects(withResponse(response).get('id', { signal: controller.signal }), error => error === reason);
  }
  const abort = new DOMException('Aborted', 'AbortError');
  const response = new Response(new ReadableStream({ start(stream) { stream.error(abort); } }), { status: 503 });
  await assert.rejects(withResponse(response).get('id'), error => error === abort);
});

test('propagates body read failures on successful responses', async () => {
  const failure = new Error('body stream failed');
  const response = new Response(new ReadableStream({ start(controller) { controller.error(failure); } }));
  await assert.rejects(withResponse(response).get('id'), error => error === failure);
});

test('forwards cancellation and lets request headers override rotating client headers', async () => {
  const controller = new AbortController();
  let captured;
  let token = 'first';
  const client = createClient({ baseUrl: 'https://example.test', headers: () => ({ authorization: token, 'x-default': 'yes' }), fetch: async (url, init) => { captured = init; return Response.json({}); } });
  token = 'second';
  await client.resource('items').get('id', { signal: controller.signal, headers: { authorization: 'override' } });
  assert.equal(captured.signal, controller.signal);
  assert.equal(captured.headers.get('authorization'), 'override');
  assert.equal(captured.headers.get('x-default'), 'yes');
});

test('rejects credentials and unsupported protocols in base URLs', () => {
  assert.throws(() => createClient({ baseUrl: 'https://user:pass@example.test' }), TypeError);
  assert.throws(() => createClient({ baseUrl: 'file:///tmp/test' }), TypeError);
});

 test('uses fresh credentials on each request', async () => {
  let token = 'first';
  const seen = [];
  const resource = createClient({ baseUrl: 'https://example.test', headers: () => ({ authorization: token }), fetch: async (_url, init) => { seen.push(init.headers.get('authorization')); return Response.json({}); } }).resource('items');
  await resource.get('1');
  token = 'second';
  await resource.get('1');
  assert.deepEqual(seen, ['first', 'second']);
});
