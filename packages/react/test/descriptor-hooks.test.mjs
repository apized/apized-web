import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedGet, useApizedList } from '../dist/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const tick = () => new Promise(resolve => setTimeout(resolve, 10));

/** The shape `@apized/codegen` emits, as a runtime value. */
const employeeResource = {
  name: 'Employee',
  path: 'organizations/[organization]/employees',
  operations: [{ kind: 'get', method: 'GET' }, { kind: 'list', method: 'GET' }],
  scopes: ['organization'],
  maxPageSize: 50,
};
const organizationResource = { name: 'Organization', path: 'organizations', operations: [{ kind: 'list', method: 'GET' }], scopes: [] };
const skillResource = { name: 'Skill', path: 'skills', operations: [], scopes: [] };

function setup(payload = { content: [] }) {
  const calls = [];
  const client = createClient({
    baseUrl: 'https://example.test/api',
    fetch: async (url, init) => { calls.push({ url, init }); return Response.json(payload); },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const render = Component => (props = {}) => React.createElement(
    QueryClientProvider,
    { client: queryClient },
    React.createElement(ApizedProvider, { client }, React.createElement(Component, props)),
  );
  return { client, calls, queryClient, render };
}

test('a descriptor list query resolves its path and puts path and scope values in the key', async () => {
  const { calls, queryClient, render } = setup();
  let state;
  const Component = () => { state = useApizedList(['employees'], employeeResource, { organization: 'acme' }, { page: 2, pageSize: 20 }); return null; };
  let root;
  await act(async () => { root = create(render(Component)()); await tick(); });
  assert.equal(state.status, 'success');
  assert.equal(calls[0].url.pathname, '/api/organizations/acme/employees');
  assert.equal(calls[0].url.searchParams.get('page'), '2');
  assert.equal(calls[0].url.searchParams.get('pageSize'), '20');
  const [entry] = queryClient.getQueryCache().getAll();
  assert.deepEqual(entry.queryKey, ['employees', 'organizations/[organization]/employees', ['acme']]);
  await act(async () => root.unmount());
});

test('changing a scope value invalidates the query even when the caller key is unchanged', async () => {
  const { calls, queryClient, render } = setup();
  const Component = ({ organization }) => { useApizedList(['employees'], employeeResource, { organization }); return null; };
  let root;
  await act(async () => { root = create(render(Component)({ organization: 'acme' })); await tick(); });
  await act(async () => { root.update(render(Component)({ organization: 'apollo' })); await tick(); });
  // Two requests from one unchanged caller key: the scope value alone made them different queries.
  // The superseded query is collected immediately because gcTime is 0 here, so the live key is the
  // one that matters.
  assert.deepEqual(calls.map(call => call.url.pathname), ['/api/organizations/acme/employees', '/api/organizations/apollo/employees']);
  assert.deepEqual(queryClient.getQueryCache().getAll().map(entry => entry.queryKey), [
    ['employees', 'organizations/[organization]/employees', ['apollo']],
  ]);
  await act(async () => root.unmount());
});

test('an unscoped descriptor takes its options directly', async () => {
  const { calls, queryClient, render } = setup();
  let state;
  const Component = () => { state = useApizedList(['organizations'], organizationResource, { page: 3 }, false); return null; };
  let root;
  await act(async () => { root = create(render(Component)()); await tick(); });
  assert.deepEqual(calls, []);
  assert.equal(state.fetchStatus, 'idle');
  await act(async () => { root.update(render(() => { state = useApizedList(['organizations'], organizationResource, { page: 3 }, true); return null; })()); await tick(); });
  assert.equal(calls[0].url.pathname, '/api/organizations');
  assert.equal(calls[0].url.searchParams.get('page'), '3');
  assert.deepEqual(queryClient.getQueryCache().getAll()[0].queryKey, ['organizations', 'organizations', []]);
  await act(async () => root.unmount());
});

test('a descriptor get query isolates its scope, path and id', async () => {
  const { calls, queryClient, render } = setup({ id: 'one' });
  let state;
  const Component = ({ id }) => { state = useApizedGet(['employee', id], employeeResource, id, { organization: 'acme' }); return null; };
  let root;
  await act(async () => { root = create(render(Component)({ id: 'one' })); await tick(); });
  assert.equal(state.data.id, 'one');
  assert.deepEqual(calls.map(call => call.url.pathname), ['/api/organizations/acme/employees/one']);
  assert.deepEqual(queryClient.getQueryCache().getAll()[0].queryKey, ['employee', 'one', 'organizations/[organization]/employees', ['acme']]);
  await act(async () => { root.update(render(Component)({ id: undefined })); await tick(); });
  assert.equal(calls.length, 1);
  await act(async () => root.unmount());
});

test('a descriptor that declares no list route fails clearly instead of requesting', async () => {
  const { calls, render } = setup();
  let state;
  const Component = () => { state = useApizedList(['skills'], skillResource); return null; };
  let root;
  await act(async () => { root = create(render(Component)()); await tick(); });
  await act(async () => { await tick(); });
  assert.equal(state.status, 'error');
  assert.match(state.error.message, /The Skill resource descriptor declares no list operation/);
  assert.deepEqual(calls, []);
  await act(async () => root.unmount());
});

test('an argument that looks like a scope is refused where query options belong', async () => {
  const { calls, render } = setup();
  // A descriptor whose `scopes` was widened to `string[]` cannot be split at compile time, so the
  // runtime reads its declared scopes. A scope-like argument in the options position must not be
  // silently ignored.
  const widened = { name: 'Organization', path: 'organizations', operations: [{ kind: 'list', method: 'GET' }], scopes: [] };
  let state;
  const Component = () => { state = useApizedList(['organizations'], widened, { organization: 'acme' }); return null; };
  let root;
  await act(async () => { root = create(render(Component)()); await tick(); });
  await act(async () => { await tick(); });
  assert.equal(state.status, 'error');
  assert.match(state.error.message, /declares no scopes, so the third argument is query options; received scope-like keys: organization/);
  assert.deepEqual(calls, []);
  await act(async () => root.unmount());
});

test('the descriptor page limit still applies through the hook', async () => {
  const { calls, render } = setup();
  let state;
  const Component = () => { state = useApizedList(['employees'], employeeResource, { organization: 'acme' }, { pageSize: 500 }); return null; };
  let root;
  await act(async () => { root = create(render(Component)()); await tick(); });
  await act(async () => { await tick(); });
  assert.equal(state.status, 'error');
  assert.ok(state.error instanceof RangeError);
  assert.match(state.error.message, /pageSize 500 exceeds the maximum of 50/);
  assert.deepEqual(calls, []);
  await act(async () => root.unmount());
});
