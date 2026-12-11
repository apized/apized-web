import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedCreate, useApizedList, useApizedRemove } from '../dist/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const calls = [];
const client = () => createClient({
  baseUrl: 'https://example.test',
  fetch: async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({ id: '1', name: 'x', content: [], page: 1, pageSize: 50, totalPages: 0, total: 0 });
  },
});

const employeeResource = {
  name: 'Employee', path: 'organizations/[organization]/employees',
  operations: [{ kind: 'list', method: 'GET' }, { kind: 'create', method: 'POST' }, { kind: 'remove', method: 'DELETE' }],
  scopes: ['organization'],
};

async function render(useHook) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const holder = {};
  function View() { holder.value = useHook(); return null; }
  let root;
  await act(async () => {
    root = create(React.createElement(QueryClientProvider, { client: queryClient },
      React.createElement(ApizedProvider, { client: client() }, React.createElement(View))));
  });
  return { holder, unmount: async () => act(async () => root.unmount()) };
}

test('useApizedCreate accepts a descriptor and posts to its path with the scope applied', async () => {
  calls.length = 0;
  const { holder, unmount } = await render(() => useApizedCreate(employeeResource, { organization: 'acme' }));
  await act(async () => { await holder.value.mutateAsync({ name: 'ada' }); });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /organizations\/acme\/employees$/);
  assert.equal(calls[0].method, 'POST');
  await unmount();
});

test('useApizedRemove accepts a descriptor and deletes the item', async () => {
  calls.length = 0;
  const { holder, unmount } = await render(() => useApizedRemove(employeeResource, { organization: 'acme' }));
  await act(async () => { await holder.value.mutateAsync('e-1'); });
  assert.match(calls[0].url, /organizations\/acme\/employees\/e-1$/);
  assert.equal(calls[0].method, 'DELETE');
  await unmount();
});

test('a descriptor with no scopes rejects a scope-shaped argument instead of ignoring it', async () => {
  const unscoped = { name: 'Skill', path: 'skills', operations: [{ kind: 'create', method: 'POST' }], scopes: [] };
  const { holder, unmount } = await render(() => useApizedCreate(unscoped, { organization: 'acme' }));
  await assert.rejects(async () => { await act(async () => { await holder.value.mutateAsync({ label: 'x' }); }); }, /declares no scopes/);
  await unmount();
});

test('fetchPage lets a caller supply its own request when a term cannot go through the client', async () => {
  calls.length = 0;
  const seen = [];
  const { holder, unmount } = await render(() => useApizedList(['legacy'], 'employees', {
    // The shape landlord needs: dotted search cannot be serialised by the client, so the caller
    // supplies the whole page request while the hook keeps the key and state.
    search: [{ field: 'organization.name', operator: '=', value: 'Acme' }],
    fetchPage: async options => {
      seen.push(options.search?.[0]?.field);
      return { content: [{ id: '1' }], page: 1, pageSize: 50, totalPages: 1, total: 1 };
    },
  }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.deepEqual(seen, ['organization.name']);
  assert.equal(holder.value.data.total, 1);
  assert.equal(calls.length, 0, 'the client is not called when the caller supplies fetchPage');
  await unmount();
});
