import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedListController } from '../dist/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test('controller follows controls, resets pagination, and keys field and resource changes', async () => {
  const calls = [];
  const client = createClient({ baseUrl: 'https://example.test', fetch: async url => {
    calls.push(url.toString());
    return Response.json({ content: [{ path: url.pathname }], page: Number(url.searchParams.get('page')), pageSize: 5, total: 1, totalPages: 1 });
  } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let controller;
  function View({ resource, fields, fixedSearch }) {
    controller = useApizedListController({ key: ['service', 'tenant'], resource, initial: { pageSize: 5 }, fixedSearch, options: { fields } });
    return null;
  }
  const tree = props => React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(ApizedProvider, { client }, React.createElement(View, props)));
  let root;
  await act(async () => { root = create(tree({ resource: 'items', fields: ['id'] })); await tick(); });
  await act(async () => { await tick(); });
  assert.equal(controller.query.data.content[0].path, '/items');
  await act(async () => { controller.state.setPage(3); await tick(); });
  assert.equal(new URL(calls.at(-1)).searchParams.get('page'), '3');
  await act(async () => { controller.state.setSearch([{ field: 'name', operator: '~=', value: 'abc' }]); await tick(); });
  assert.equal(controller.state.page, 1);
  assert.equal(new URL(calls.at(-1)).searchParams.get('search'), 'name~=abc');
  await act(async () => { root.update(tree({ resource: 'other', fields: ['name'], fixedSearch: [{ field: 'status', operator: '=', value: 'active' }] })); await tick(); });
  assert.equal(new URL(calls.at(-1)).pathname, '/other');
  assert.equal(new URL(calls.at(-1)).searchParams.get('fields'), 'name');
  assert.equal(new URL(calls.at(-1)).searchParams.get('search'), 'status=active,name~=abc');
  await act(async () => { controller.state.setSearch([]); await tick(); });
  assert.equal(new URL(calls.at(-1)).searchParams.get('search'), 'status=active');
  await act(async () => { root.update(tree({ resource: 'other', fields: ['name'], fixedSearch: [{ field: 'status', operator: '=', value: 'inactive' }] })); await tick(); });
  assert.equal(new URL(calls.at(-1)).searchParams.get('search'), 'status=inactive');
  await act(async () => root.unmount());
});

test('disabled controller waits until enabled', async () => {
  let calls = 0;
  const client = createClient({ baseUrl: 'https://example.test', fetch: async () => { calls++; return Response.json({ content: [], page: 1, pageSize: 50, total: 0, totalPages: 0 }); } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function View({ enabled }) { useApizedListController({ key: ['service'], resource: 'items', enabled }); return null; }
  const tree = enabled => React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(ApizedProvider, { client }, React.createElement(View, { enabled })));
  let root;
  await act(async () => { root = create(tree(false)); await tick(); });
  assert.equal(calls, 0);
  await act(async () => { root.update(tree(true)); await tick(); });
  assert.equal(calls, 1);
  await act(async () => root.unmount());
});
