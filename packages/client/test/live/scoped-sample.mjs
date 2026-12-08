// Destructive: only run against an isolated disposable sample and database.
import assert from 'node:assert/strict';
import { createClient } from '../../dist/index.js';
const base = process.env.APIZED_TEST_URL;
if (!base || new URL(base).hostname !== '127.0.0.1' || process.env.APIZED_TEST_DISPOSABLE !== 'yes') throw Error('Disposable localhost target required');
const client = createClient({ baseUrl: base });
const orgs = client.resource('organizations');
const organization = await orgs.create({ name: `Scope ${Date.now()}`, billing: { companyName: 'Test', vatNumber: 'PT123456789', address: { line1: 'Street', city: 'City', postalCode: '3000', country: 'PT' } } });
assert.ok(organization.id);
const departments = client.resource('organizations/[org]/departments', { org: organization.id });
const department = await departments.create({ name: 'Scope test' });
assert.ok(department.id);
assert.equal((await departments.get(department.id)).name, 'Scope test');
assert.ok((await departments.list()).content.some(item => item.id === department.id));
await departments.update(department.id, { name: 'Scope updated', version: department.version });
assert.equal((await departments.get(department.id)).name, 'Scope updated');
await departments.remove(department.id);
console.log('PASS: generated scoped create, read, list, update and delete');
