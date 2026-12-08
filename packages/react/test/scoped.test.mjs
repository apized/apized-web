import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedList, useApizedGet, useApizedCreate, useApizedUpdate, useApizedRemove } from '../dist/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const wait = () => new Promise(resolve => setTimeout(resolve, 10));

test('scoped queries follow scoped keys and mutations resolve the same path', async () => {
  const requests = [];
  const client = createClient({ baseUrl: 'https://example.test', fetch: async (url, init) => { requests.push([url.pathname, init.method]); return Response.json(init.method === 'GET' && !url.pathname.endsWith('/one') ? { content: [] } : { id: 'one' }); } });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let createRole, updateRole, removeRole;
  function App({ org }) {
    const path = { path: 'organizations/[org]/roles', scope: { org } };
    useApizedList(['roles', org], path);
    useApizedGet(['role', org, 'one'], path, 'one');
    createRole = useApizedCreate(path);
    updateRole = useApizedUpdate(path);
    removeRole = useApizedRemove(path);
    return null;
  }
  const tree = org => React.createElement(QueryClientProvider, { client: cache }, React.createElement(ApizedProvider, { client }, React.createElement(App, { org })));
  let root;
  await act(async () => { root = create(tree('a')); await wait(); });
  await act(async () => { root.update(tree('b')); await wait(); });
  await act(async () => { await createRole.mutateAsync({ name: 'new' }); await updateRole.mutateAsync({ id: 'one', body: { name: 'new' } }); await removeRole.mutateAsync('one'); });
  assert(requests.some(([path, method]) => path === '/organizations/a/roles' && method === 'GET'));
  assert(requests.some(([path, method]) => path === '/organizations/b/roles/one' && method === 'GET'));
  assert.deepEqual(requests.filter(([, method]) => method !== 'GET'), [['/organizations/b/roles', 'POST'], ['/organizations/b/roles/one', 'PUT'], ['/organizations/b/roles/one', 'DELETE']]);
  await act(async () => root.unmount());
  cache.clear();
});

test('missing scope on a mutation fails without making a request', async () => {
  let calls = 0, mutation;
  const client = createClient({ baseUrl: 'https://example.test', fetch: async () => { calls++; return Response.json({}); } });
  const cache = new QueryClient();
  function App() { mutation = useApizedCreate({ path: 'organizations/[org]/roles', scope: {} }); return null; }
  let root;
  await act(async () => { root = create(React.createElement(QueryClientProvider, { client: cache }, React.createElement(ApizedProvider, { client }, React.createElement(App)))); });
  await act(async () => { await assert.rejects(mutation.mutateAsync({}), /Missing scope/); });
  assert.equal(calls, 0);
  await act(async () => root.unmount());
  cache.clear();
});
