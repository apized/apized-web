import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedGet, useApizedList, useApizedCreate } from '@apized/react';

assert.match(React.version, /^19\./);
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://example.test' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const wait = () => new Promise(resolve => setTimeout(resolve, 20));
const calls = [];
let signal;
const client = createClient({ baseUrl: 'https://example.test', fetch: async (url, init) => {
  calls.push([url.pathname, init.method]);
  if (url.pathname === '/pending') {
    signal = init.signal;
    return new Promise(() => {});
  }
  return Response.json({ id: url.pathname.split('/').pop() });
} });
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
let mutation;
function App({ id, pending = false }) {
  const result = useApizedGet(['item', id], 'items', id);
  useApizedList(['pending'], 'pending', undefined, pending);
  mutation = useApizedCreate('items');
  return React.createElement('span', null, result.data?.id ?? 'loading');
}
const root = createRoot(document.getElementById('root'));
const tree = props => React.createElement(QueryClientProvider, { client: queryClient },
  React.createElement(ApizedProvider, { client }, React.createElement(App, props)));
try {
  await act(async () => { root.render(tree({})); });
  assert.deepEqual(calls, [], 'missing id must not fetch');
  await act(async () => { root.render(tree({ id: 'one', pending: true })); await wait(); });
  await act(async () => { await wait(); });
  assert.equal(document.querySelector('span').textContent, 'one');
  assert.equal(signal.aborted, false);
  assert.equal(calls.filter(([, method]) => method === 'POST').length, 0);
  await act(async () => { await mutation.mutateAsync({ name: 'new' }); });
  assert.equal(calls.filter(([, method]) => method === 'POST').length, 1);
  await act(async () => { root.unmount(); });
  assert.equal(signal.aborted, true, 'unmount must abort an active query');
  console.log('React 19 packed consumer lifecycle smoke passed.');
} finally {
  queryClient.clear();
  dom.window.close();
}
