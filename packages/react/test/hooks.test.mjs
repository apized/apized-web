import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedGet, useApizedList, useApizedCreate, useApizedUpdate, useApizedRemove } from '../dist/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
function render(client, Component, props = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  const tree = (p) => React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(ApizedProvider, { client }, React.createElement(Component, p)));
  return { tree, queryClient, props };
}

test('list hooks fetch and forward query cancellation on unmount', async () => {
  let captured;
  const client = createClient({ baseUrl: 'https://example.test', fetch: (_url, init) => { captured = init.signal; return new Promise(() => {}); } });
  let state;
  const Component = () => { state = useApizedList(['items', 1], 'items', { page: 1 }); return null; };
  const { tree } = render(client, Component);
  let root;
  await act(async () => { root = create(tree({})); await tick(); });
  assert.equal(state.isPending, true);
  assert.equal(captured.aborted, false);
  await act(async () => { root.unmount(); });
  assert.equal(captured.aborted, true);
});

test('get isolates stale requests when the key and id change', async () => {
  const pending = new Map();
  const client = createClient({ baseUrl: 'https://example.test', fetch: url => new Promise(resolve => pending.set(url.pathname, resolve)) });
  let state;
  const Component = ({ id }) => { state = useApizedGet(['item', id], 'items', id); return null; };
  const { tree } = render(client, Component);
  let root;
  await act(async () => { root = create(tree({ id: 'a' })); await tick(); });
  await act(async () => { root.update(tree({ id: 'b' })); await tick(); });
  await act(async () => { pending.get('/items/b')(Response.json({ id: 'b' })); await tick(); });
  await act(async () => { pending.get('/items/a')(Response.json({ id: 'a' })); await tick(); });
  assert.equal(state.data.id, 'b');
  await act(async () => root.unmount());
});


test('detail query remains disabled until its id is available', async () => {
  const calls = [];
  const client = createClient({ baseUrl: 'https://example.test', fetch: async url => { calls.push(url.pathname); return Response.json({ id: 'one' }); } });
  let state;
  const Component = ({ id }) => { state = useApizedGet(['item', id], 'items', id); return null; };
  const { tree } = render(client, Component);
  let root;
  await act(async () => { root = create(tree({ id: undefined })); await tick(); });
  assert.deepEqual(calls, []);
  await act(async () => { root.update(tree({ id: 'one' })); await tick(); });
  await act(async () => { await tick(); });
  assert.deepEqual(calls, ['/items/one']);
  assert.equal(state.data.id, 'one');
  await act(async () => root.unmount());
});

test('mutations never inherit retry defaults that can duplicate writes', async () => {
  const calls = [];
  const client = createClient({ baseUrl: 'https://example.test', fetch: async (_url, init) => { calls.push(init.method); throw new Error('connection lost'); } });
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: 2, retryDelay: 0 } } });
  let createMutation, updateMutation, removeMutation;
  const Component = () => {
    createMutation = useApizedCreate('items');
    updateMutation = useApizedUpdate('items');
    removeMutation = useApizedRemove('items');
    return null;
  };
  let root;
  await act(async () => { root = create(React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(ApizedProvider, { client }, React.createElement(Component)))); });
  await act(async () => {
    await assert.rejects(createMutation.mutateAsync({ name: 'one' }), /connection lost/);
    await assert.rejects(updateMutation.mutateAsync({ id: '1', body: { name: 'two' } }), /connection lost/);
    await assert.rejects(removeMutation.mutateAsync('1'), /connection lost/);
  });
  assert.deepEqual(calls, ['POST', 'PUT', 'DELETE']);
  await act(async () => root.unmount());
});

test('mutation request options pass response fields, headers and signals to the client', async () => {
  const requests = [];
  const client = createClient({ baseUrl: 'https://example.test', fetch: async (url, init) => { requests.push({ url, init }); return Response.json({ id: 'one' }); } });
  const controller = new AbortController();
  let createMutation, updateMutation, removeMutation;
  const options = { fields: ['id'], headers: { 'X-Reason': 'audit' }, signal: controller.signal };
  const Component = () => {
    createMutation = useApizedCreate('items', options);
    updateMutation = useApizedUpdate('items', options);
    removeMutation = useApizedRemove('items', options);
    return null;
  };
  const { tree } = render(client, Component);
  let root;
  await act(async () => { root = create(tree({})); });
  await act(async () => {
    await createMutation.mutateAsync({ name: 'one' });
    await updateMutation.mutateAsync({ id: 'one', body: { name: 'two' } });
    await removeMutation.mutateAsync('one');
  });
  assert.deepEqual(requests.map(({ init }) => init.method), ['POST', 'PUT', 'DELETE']);
  for (const { url, init } of requests) {
    assert.equal(url.searchParams.get('fields'), 'id');
    assert.equal(init.headers.get('x-reason'), 'audit');
    assert.equal(init.signal, controller.signal);
  }
  await act(async () => root.unmount());
});

test('writes happen only on explicit mutation and propagate errors', async () => {
  let calls = 0;
  const client = createClient({ baseUrl: 'https://example.test', fetch: async () => { calls++; return Response.json({ errors: [] }, { status: 403 }); } });
  let mutation;
  const Component = () => { mutation = useApizedUpdate('items'); return null; };
  const { tree } = render(client, Component);
  let root;
  await act(async () => { root = create(tree({})); await tick(); });
  assert.equal(calls, 0);
  await act(async () => { await assert.rejects(mutation.mutateAsync({ id: '1', body: { name: 'changed' } }), error => error.status === 403); await tick(); });
  assert.equal(calls, 1);
  await act(async () => root.unmount());
});
