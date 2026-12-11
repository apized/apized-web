/**
 * Descriptors written exactly the way `@apized/codegen` emits them: an object literal with
 * `as const satisfies ResourceDescriptor`, so `scopes` and `operations` stay literal tuples.
 *
 * If a caller has to cast or widen one of these to use it with the client, the client's typing is
 * wrong — that is what this fixture is here to catch.
 */
import type { ResourceDescriptor } from '../../dist/index.js';

export const employeeResource = {
  name: 'Employee',
  path: 'organizations/[organization]/employees',
  operations: [
    { kind: 'create', method: 'POST' },
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
    { kind: 'remove', method: 'DELETE' },
    { kind: 'update', method: 'PUT', overridden: true },
  ],
  scopes: ['organization'],
  maxPageSize: 50,
} as const satisfies ResourceDescriptor;

export const organizationResource = {
  name: 'Organization',
  path: 'organizations',
  operations: [
    { kind: 'create', method: 'POST' },
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
    { kind: 'remove', method: 'DELETE' },
    { kind: 'update', method: 'PUT' },
  ],
  scopes: [],
  maxPageSize: 100,
} as const satisfies ResourceDescriptor;

/** A service-layer model: routes exist, but only reads. Generated contracts can produce this. */
export const serviceResource = {
  name: 'Service',
  path: 'services',
  operations: [
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
  ],
  scopes: [],
} as const satisfies ResourceDescriptor;

/** A repository-only model: no routes at all. */
export const skillResource = {
  name: 'Skill',
  path: 'skills',
  operations: [],
  scopes: [],
  maxPageSize: 75,
} as const satisfies ResourceDescriptor;

/** Two scopes, so the scope object is checked against a multi-name tuple. */
export const auditResource = {
  name: 'AuditEntry',
  path: 'organizations/[organization]/projects/[project]/audit',
  operations: [
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
  ],
  scopes: ['organization', 'project'],
  maxPageSize: 25,
} as const satisfies ResourceDescriptor;
