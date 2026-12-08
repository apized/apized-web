import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../dist/index.js';

function setup() {
  const urls = [];
  const client = createClient({ baseUrl: 'https://example.test/api', fetch: async url => { urls.push(url); return Response.json({ content: [] }); } });
  return { client, urls };
}

test('scoped segments are encoded independently and repeated placeholders resolve', async () => {
  const { client, urls } = setup();
  await client.resource('/organizations/[org]/users/[user]/audit/[org]', { org: 'a/b ?#%', user: 'ü' }).list();
  assert.equal(urls[0].origin, 'https://example.test');
  assert.equal(urls[0].pathname, '/api/organizations/a%2Fb%20%3F%23%25/users/%C3%BC/audit/a%2Fb%20%3F%23%25');
});

test('invalid and missing scope is rejected before transport', () => {
  const { client, urls } = setup();
  for (const value of ['', '.', '..', undefined, 0]) assert.throws(() => client.resource('orgs/[org]/users', { org: value }), TypeError);
  assert.throws(() => client.resource('orgs/[org]/users'), /Missing scope/);
  assert.throws(() => client.resource('orgs/[org]/users', Object.create({ org: 'inherited' })), /Missing scope/);
  for (const path of ['orgs/[bad-name]', 'orgs/x[org]', 'orgs/../users', '//example.test']) assert.throws(() => client.resource(path, { org: 'a' }), TypeError);
  assert.equal(urls.length, 0);
});

test('scope values cannot change authority or traverse path', async () => {
  const { client, urls } = setup();
  await client.resource('orgs/[org]/users', { org: '../admin' }).list();
  assert.equal(urls[0].href, 'https://example.test/api/orgs/..%2Fadmin/users');
});
