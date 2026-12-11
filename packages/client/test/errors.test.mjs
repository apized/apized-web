import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, apiProblem, ApiError, NetworkError, ResponseError } from '../dist/index.js';

const okPage = () => Response.json({ content: [], page: 1, pageSize: 50, totalPages: 0, total: 0 });
const failing = (body, status = 400, contentType = 'application/json') =>
  createClient({
    baseUrl: 'https://example.test',
    fetch: async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': contentType } }),
  });

test('describes an Apized error body, including field errors', () => {
  const error = new ApiError(422, { errors: [{ message: 'Name is required', field: 'name' }, { message: 'Invalid' }] }, new Response());
  const problem = apiProblem(error);
  assert.equal(problem.kind, 'http');
  assert.equal(problem.status, 422);
  assert.equal(problem.message, 'Name is required');
  assert.deepEqual(problem.messages, ['Name is required', 'Invalid']);
  assert.deepEqual(problem.fieldErrors, [{ field: 'name', message: 'Name is required' }]);
  assert.equal(problem.cause, error);
});

test('describes a Micronaut message body and a plain string body', () => {
  assert.equal(apiProblem(new ApiError(400, { message: 'Nope' }, new Response())).message, 'Nope');
  assert.equal(apiProblem(new ApiError(500, 'exploded', new Response())).message, 'exploded');
});

test('falls back to the status when the body carries no message', () => {
  for (const body of [undefined, {}, null, { errors: [] }, { message: '' }]) {
    const problem = apiProblem(new ApiError(418, body, new Response()));
    assert.equal(problem.message, 'Request failed (418)');
    assert.equal(problem.status, 418);
  }
});

test('a declared shape does not sniff the other dialect', () => {
  const both = { message: 'micronaut', errors: [{ message: 'apized' }] };
  assert.deepEqual(apiProblem(new ApiError(400, both, new Response()), 'apized').messages, ['apized']);
  assert.deepEqual(apiProblem(new ApiError(400, both, new Response()), 'micronaut').messages, ['micronaut']);
  assert.deepEqual(apiProblem(new ApiError(400, both, new Response())).messages, ['apized', 'micronaut']);
});

test('classifies transport failures, aborts and unreadable bodies', () => {
  assert.equal(apiProblem(new ResponseError(200, 'not json', new Response())).kind, 'malformed');
  const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
  assert.equal(apiProblem(abort).kind, 'aborted');
  // A bare TypeError is no longer network: only a failure the transport threw is.
  assert.equal(apiProblem(new TypeError('Failed to fetch')).kind, 'unknown');
  assert.equal(apiProblem(new NetworkError(new TypeError('Failed to fetch'))).kind, 'network');
  assert.equal(apiProblem('boom').kind, 'unknown');
  assert.equal(apiProblem(undefined).message, 'The request failed');
  for (const value of [undefined, null, 0, { weird: true }, new Error('x')]) {
    assert.doesNotThrow(() => apiProblem(value));
  }
});

test('onProblem observes the failure and the original error is still thrown', async () => {
  const seen = [];
  const client = createClient({
    baseUrl: 'https://example.test',
    onProblem: problem => seen.push(problem),
    fetch: async () => new Response(JSON.stringify({ errors: [{ message: 'Denied', field: 'role' }] }), { status: 403 }),
  });
  await assert.rejects(client.resource('items').list(), error => error instanceof ApiError && error.status === 403);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].status, 403);
  assert.equal(seen[0].message, 'Denied');
  assert.deepEqual(seen[0].fieldErrors, [{ field: 'role', message: 'Denied' }]);
  assert.equal(seen[0].kind, 'http');
});

test('a throwing observer cannot mask the original failure', async () => {
  const client = createClient({
    baseUrl: 'https://example.test',
    onProblem: () => { throw new Error('observer exploded'); },
    fetch: async () => new Response(JSON.stringify({ message: 'nope' }), { status: 401 }),
  });
  await assert.rejects(client.resource('items').list(), error => error instanceof ApiError && error.status === 401);
});

test('onProblem stays silent on success', async () => {
  const seen = [];
  const client = createClient({ baseUrl: 'https://example.test', onProblem: problem => seen.push(problem), fetch: async () => okPage() });
  await client.resource('items').list();
  assert.equal(seen.length, 0);
});

test('a failure the transport throws is a network problem, whatever its type', async () => {
  const client = createClient({ baseUrl: 'https://example.test', fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(client.resource('items').get('1'), error => error instanceof NetworkError);
  const problem = apiProblem(await client.resource('items').get('1').catch(error => error));
  assert.equal(problem.kind, 'network');
  assert.equal(problem.status, 0);
});

test('a TypeError from anywhere else is not reported as a network failure', () => {
  // The distinction that matters: a WebAuthn argument error and a dropped connection used to share a
  // classification, so a real bug looked like a connectivity problem.
  const programmingError = new TypeError('credentials.create: missing challenge');
  const problem = apiProblem(programmingError);
  assert.notEqual(problem.kind, 'network');
  assert.equal(problem.kind, 'unknown');
});

test('cancellation while the transport is in flight stays a cancellation', async () => {
  const controller = new AbortController();
  const client = createClient({
    baseUrl: 'https://example.test',
    fetch: async () => { controller.abort(); throw Object.assign(new Error('cancelled'), { name: 'AbortError' }); },
  });
  await assert.rejects(client.resource('items').get('1', { signal: controller.signal }), error => error.name === 'AbortError');
});
