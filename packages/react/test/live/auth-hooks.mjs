// Destructive: only run against an isolated, disposable Auth server and database.
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient, ApiError } from '@apized/client';
import { ApizedProvider, useApizedList, useApizedCreate, useApizedUpdate, useApizedRemove } from '../../dist/index.js';

const base = process.env.APIZED_TEST_URL;
if (!base || new URL(base).hostname !== '127.0.0.1' || process.env.APIZED_TEST_DISPOSABLE !== 'yes') throw Error('Disposable localhost target required');
const login = await fetch(new URL('/tokens', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'administrator@localhost', password: 'changeme' }) });
assert.equal(login.status, 200);
const { jwt } = await login.json();
const client = createClient({ baseUrl: base, headers: () => ({ authorization: `Bearer ${jwt}` }) });
const anonymous = createClient({ baseUrl: base, credentials: 'omit' });
const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const name = `React validation ${Date.now()}`;
let list, createRole, updateRole, removeRole;
let root, id;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function App() {
  list = useApizedList(['roles', name], 'roles', { search: [{ field: 'name', operator: '=', value: name }] });
  createRole = useApizedCreate('roles');
  updateRole = useApizedUpdate('roles');
  removeRole = useApizedRemove('roles');
  return null;
}
const wait = () => new Promise(resolve => setTimeout(resolve, 20));
try {
  await act(async () => { root = create(React.createElement(QueryClientProvider, { client: cache }, React.createElement(ApizedProvider, { client }, React.createElement(App)))); await wait(); });
  await act(async () => { const result = await createRole.mutateAsync({ name, description: 'original' }); id = result.id; });
  assert.ok(id);
  await act(async () => { await list.refetch(); await wait(); });
  assert.equal(list.data.content[0].id, id);
  const persisted = await client.resource('roles').get(id);
  await act(async () => { await updateRole.mutateAsync({ id, body: { description: 'updated', version: persisted.version } }); });
  assert.equal((await client.resource('roles').get(id)).description, 'updated');
  await assert.rejects(anonymous.resource('roles').update(id, { description: 'forbidden' }), error => error instanceof ApiError && error.status === 403);
  assert.equal((await client.resource('roles').get(id)).description, 'updated');
  await act(async () => { await removeRole.mutateAsync(id); });
  id = undefined;
  console.log('PASS: React hooks create, list/refetch, update, credential-free denial, and delete against Auth');
} finally {
  if (id) await client.resource('roles').remove(id);
  if (root) await act(async () => root.unmount());
  cache.clear();
}
