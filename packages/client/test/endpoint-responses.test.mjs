import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, DEFAULT_PAGE_SIZE } from '../dist/index.js';

const respond = (body, init = {}) => createClient({ baseUrl: 'https://example.test', fetch: async () => new Response(body, init) });

test('a custom endpoint can return text, blob and array buffer bodies', async () => {
  const text = await respond('hello', { headers: { 'content-type': 'text/plain' } }).endpoint('files/read').request('GET', { response: 'text' });
  assert.equal(text, 'hello');

  const blob = await respond('binary').endpoint('files/logo').request('GET', { response: 'blob' });
  assert.equal(blob instanceof Blob, true);
  assert.equal(await blob.text(), 'binary');

  const buffer = await respond('bytes').endpoint('files/raw').request('GET', { response: 'arrayBuffer' });
  assert.equal(buffer instanceof ArrayBuffer, true);
  assert.equal(new TextDecoder().decode(buffer), 'bytes');
});

test('a raw response is never parsed as JSON and never rejected for not being JSON', async () => {
  // The distinction that kept infinity on raw fetch: a PNG is not JSON, and asking for a blob must not
  // produce a ResponseError.
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const blob = await createClient({ baseUrl: 'https://example.test', fetch: async () => new Response(png, { headers: { 'content-type': 'image/png' } }) })
    .endpoint('logo').request('GET', { response: 'blob' });
  assert.equal(blob.size, 4);
});

test('error statuses still fail for raw response modes, with the body attached', async () => {
  await assert.rejects(
    createClient({ baseUrl: 'https://example.test', fetch: async () => new Response('missing', { status: 404 }) }).endpoint('files').request('GET', { response: 'text' }),
    error => error.status === 404 && error.body === 'missing',
  );
});

test('the json and none modes are unchanged', async () => {
  const json = await respond(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } }).endpoint('things').request('GET');
  assert.deepEqual(json, { ok: true });
  const none = await respond(null, { status: 204 }).endpoint('things').request('DELETE', { response: 'none' });
  assert.equal(none, undefined);
});

test('the shared page size is exported so callers stop hardcoding it', () => {
  assert.equal(DEFAULT_PAGE_SIZE, 50);
});
