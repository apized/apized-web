// Destructive: run only against a disposable, isolated auth server and database.
import assert from 'node:assert/strict';
import { createClient, ApiError } from '../../dist/index.js';

const base = process.env.APIZED_TEST_URL;
if (!base || new URL(base).hostname !== '127.0.0.1' || process.env.APIZED_TEST_DISPOSABLE !== 'yes') {
  throw new Error('Requires APIZED_TEST_URL on 127.0.0.1 and APIZED_TEST_DISPOSABLE=yes');
}
const login = await fetch(new URL('/tokens', base), {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'administrator@localhost', password: 'changeme' }),
});
assert.equal(login.status, 200, 'disposable admin login');
const { jwt } = await login.json();
assert.ok(jwt);
const roles = createClient({ baseUrl: base, headers: () => ({ authorization: `Bearer ${jwt}` }) }).resource('roles');
const anonymous = createClient({ baseUrl: base, credentials: 'omit' }).resource('roles');
const name = `Web validation ${Date.now()}`;
const createdIds = [];
async function createRole(suffix) {
  const role = await roles.create({ name: `${name} ${suffix}`, description: 'original' });
  createdIds.push(role.id);
  return role;
}
try {
  const created = await createRole('A');
  const second = await createRole('B');
  assert.ok(created.id);
  assert.equal(created.name, `${name} A`);
  const fetched = await roles.get(created.id);
  assert.equal(fetched.description, 'original');
  const page = await roles.list({ page: 1, pageSize: 1, fields: ['id', 'name'], search: [{ field: 'name', operator: '~=', value: name }], sort: [{ field: 'name', direction: 'asc' }] });
  assert.equal(page.total, 2);
  assert.equal(page.totalPages, 2);
  assert.equal(page.page, 1);
  assert.equal(page.content[0].id, created.id);
  assert.equal(page.content[0].description, undefined);
  const next = await roles.list({ page: 2, pageSize: 1, search: [{ field: 'name', operator: '~=', value: name }], sort: [{ field: 'name', direction: 'asc' }] });
  assert.equal(next.content[0].id, second.id);
  const descending = await roles.list({ page: 1, pageSize: 1, search: [{ field: 'name', operator: '~=', value: name }], sort: [{ field: 'name', direction: 'desc' }] });
  assert.equal(descending.content[0].id, second.id);
  const exact = await roles.list({ search: [{ field: 'name', operator: '=', value: `${name} A` }] });
  assert.deepEqual(exact.content.map(role => role.id), [created.id]);
  const excluded = await roles.list({ search: [{ field: 'name', operator: '~=', value: name }, { field: 'name', operator: '!=', value: `${name} A` }] });
  assert.deepEqual(excluded.content.map(role => role.id), [second.id]);
  for (const [operator, boundary, expected] of [['>', `${name} A`, [second.id]], ['>=', `${name} B`, [second.id]], ['<', `${name} B`, [created.id]], ['<=', `${name} A`, [created.id]]]) {
    const result = await roles.list({ search: [{ field: 'name', operator: '~=', value: name }, { field: 'name', operator, value: boundary }] });
    assert.deepEqual(result.content.map(role => role.id), expected, `comparison ${operator}`);
  }
  const included = await roles.list({ search: [{ field: 'name', operator: '<>', value: `${name} A` }] });
  assert.deepEqual(included.content.map(role => role.id), [created.id]);
  const notIncluded = await roles.list({ search: [{ field: 'name', operator: '~=', value: name }, { field: 'name', operator: '<!>', value: `${name} A` }] });
  assert.deepEqual(notIncluded.content.map(role => role.id), [second.id]);
  await assert.rejects(roles.list({ search: [{ field: 'roles.name', operator: '=', value: name }] }), TypeError);
  const selected = await roles.get(created.id, { fields: ['id', 'name'] });
  assert.equal(selected.name, `${name} A`);
  assert.equal(selected.description, undefined);
  const updated = await roles.update(created.id, { description: 'updated', version: fetched.version });
  assert.equal(updated.description, 'updated');
  assert.equal((await roles.get(created.id)).name, `${name} A`);
  await assert.rejects(anonymous.update(created.id, { description: 'forbidden' }), error => error instanceof ApiError && error.status === 403);
  assert.equal((await roles.get(created.id)).description, 'updated');
  await roles.remove(created.id);
  createdIds.splice(createdIds.indexOf(created.id), 1);
  console.log('PASS: authenticated CRUD, filtering, two-page pagination, sorting, field selection and credential-free denial');
} finally {
  for (const id of createdIds) await roles.remove(id);
}
