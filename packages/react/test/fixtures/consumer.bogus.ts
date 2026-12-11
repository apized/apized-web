/**
 * Negative control: this fixture must NOT compile.
 *
 * It is a valid hook call carrying a suppression directive. If the harness accepted a file merely
 * because it exists, or if the hooks stopped rejecting scope mistakes, this file would pass. It must
 * fail with an unused-directive error, which is what makes every suppression in `consumer.ts`
 * meaningful.
 */
import type { QueryKey } from '@tanstack/react-query';
import { useApizedList } from '../../dist/index.js';

const employeeResource = {
  name: 'Employee',
  path: 'organizations/[organization]/employees',
  operations: [{ kind: 'list', method: 'GET' }],
  scopes: ['organization'],
} as const;

declare const key: QueryKey;

// @ts-expect-error this call is valid, so this suppression is unused and must be an error
useApizedList(key, employeeResource, { organization: 'acme' });
