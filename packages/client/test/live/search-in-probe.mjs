// Diagnostic probe: destructive, only use an isolated disposable Auth database.
import assert from 'node:assert/strict';
const base = process.env.APIZED_TEST_URL;
if (!base || new URL(base).hostname !== '127.0.0.1' || process.env.APIZED_TEST_DISPOSABLE !== 'yes') throw Error('Disposable localhost target required');
const login = await fetch(new URL('/tokens', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'administrator@localhost', password: 'changeme' }) });
assert.equal(login.status, 200);
const { jwt } = await login.json();
const headers = { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' };
const prefix = `probe${Date.now()}`;
const ids = [];
try {
  for (const suffix of ['A', 'B', 'C']) {
    const response = await fetch(new URL('/roles', base), { method: 'POST', headers, body: JSON.stringify({ name: prefix + suffix }) });
    assert.equal(response.status, 200);
    ids.push((await response.json()).id);
  }
  const terms = [
    ['single-in', `name<>${prefix}A`],
    ['multi-in', `name<>${prefix}A,${prefix}B`],
    ['single-nin', `name<!>${prefix}A`],
    ['multi-nin', `name<!>${prefix}A,${prefix}B`],
    ['repeated-in', [`name<>${prefix}A`, `name<>${prefix}B`]],
  ];
  for (const [label, search] of terms) {
    const url = new URL('/roles', base);
    for (const value of Array.isArray(search) ? search : [search]) url.searchParams.append('search', value);
    const response = await fetch(url, { headers });
    const body = await response.json();
    const matched = body.content?.filter(item => item.name?.startsWith(prefix)).map(item => item.name.slice(-1)).sort();
    console.log(JSON.stringify({ label, status: response.status, matched, errors: body.errors }));
  }
} finally {
  for (const id of ids) await fetch(new URL(`/roles/${id}`, base), { method: 'DELETE', headers });
}
