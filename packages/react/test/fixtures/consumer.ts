/**
 * Compiles against the *built* react hook types. Every suppression comment below marks a case the
 * design says must be rejected, and the compiler reports an unused one as an error, so a green run
 * proves each suppression is genuine. `consumer.bogus.ts` proves the opposite direction.
 */
import type { QueryKey } from '@tanstack/react-query';
import { useApizedGet, useApizedList } from '../../dist/index.js';

interface Employee { id: string }

const employeeResource = {
  name: 'Employee',
  path: 'organizations/[organization]/employees',
  operations: [
    { kind: 'get', method: 'GET' },
    { kind: 'list', method: 'GET' },
  ],
  scopes: ['organization'],
  maxPageSize: 50,
} as const;

const organizationResource = {
  name: 'Organization',
  path: 'organizations',
  operations: [{ kind: 'list', method: 'GET' }],
  scopes: [],
} as const;

const serviceResource = {
  name: 'Service',
  path: 'services',
  operations: [{ kind: 'get', method: 'GET' }],
  scopes: [],
} as const;

const skillResource = { name: 'Skill', path: 'skills', operations: [], scopes: [] } as const;

declare const key: QueryKey;

// ── a descriptor list query takes its scope values, then options, then enabled ───────────────────
const employees = useApizedList<Employee>(key, employeeResource, { organization: 'acme' }, { page: 2 }, true);
const employeesContent: Array<Employee> | undefined = employees.data?.content;
export const listUses = employeesContent;

// A scoped descriptor infers its scope keys, so no type arguments are needed to be exact.
const inferred = useApizedList(key, employeeResource, { organization: 'acme' });
export const inferredUses = inferred.data;
// @ts-expect-error a scope value is required
useApizedList(key, employeeResource);
// @ts-expect-error a scope value cannot be replaced by options
useApizedList(key, employeeResource, { page: 1 });
// @ts-expect-error a misspelled scope key is rejected
useApizedList(key, employeeResource, { organisation: 'acme' });
// @ts-expect-error an extra scope key is rejected
useApizedList(key, employeeResource, { organization: 'acme', extra: 'x' });
// @ts-expect-error scope values are strings
useApizedList(key, employeeResource, { organization: 42 });

// ── an unscoped descriptor takes its options directly ───────────────────────────────────────────
const organizations = useApizedList<Organization>(key, organizationResource, { page: 3 }, false);
export const organizationUses = organizations.data;
interface Organization { id: string }

// ── a hook requires the operation it performs ───────────────────────────────────────────────────
// @ts-expect-error the Service contract declares no list route
useApizedList(key, serviceResource);
// @ts-expect-error the Skill contract declares no routes at all
useApizedList(key, skillResource);
useApizedGet(key, serviceResource, 'one');
// @ts-expect-error the Organization contract declares no get route
useApizedGet(key, organizationResource, 'one');

// ── a descriptor get query carries scope values ─────────────────────────────────────────────────
const one = useApizedGet<Employee>(key, employeeResource, 'one', { organization: 'acme' }, { fields: ['id'] }, true);
const oneId: string | undefined = one.data?.id;
export const getUses = oneId;
// @ts-expect-error a scope value is required
useApizedGet(key, employeeResource, 'one');
// @ts-expect-error a misspelled scope key is rejected
useApizedGet(key, employeeResource, 'one', { organisation: 'acme' });
// An id is optional: the query stays disabled until one is available.
const disabled = useApizedGet<Employee>(key, employeeResource, undefined, { organization: 'acme' });
export const disabledUses = disabled.isPending;

// ── string paths and path objects keep their existing signatures ────────────────────────────────
const legacyList = useApizedList<Employee>(key, 'organizations/[organization]/employees', { page: 1 }, true);
export const legacyListUses = legacyList.data?.content;
const legacyObject = useApizedList<Employee>(key, { path: 'organizations/[organization]/employees', scope: { organization: 'acme' } }, { page: 1 });
export const legacyObjectUses = legacyObject.data?.content;
const legacyGet = useApizedGet<Employee>(key, 'employees', 'one', { fields: ['id'] }, true);
export const legacyGetUses = legacyGet.data?.id;
