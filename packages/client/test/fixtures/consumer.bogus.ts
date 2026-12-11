/**
 * Negative control: this fixture must NOT compile.
 *
 * It is the same call that `consumer.ts` proves is valid, carrying a suppression directive. If the
 * typecheck harness accepted a file merely because tsc exited, or if the client's types quietly
 * stopped rejecting anything, this file would pass. It must fail with an unused-directive error,
 * which is what makes every suppression in `consumer.ts` meaningful.
 */
import { createClient } from '../../dist/index.js';
import { employeeResource } from './descriptors.js';

const client = createClient({ baseUrl: 'https://example.test/api' });

// @ts-expect-error this call is valid, so this suppression is unused and must be an error
client.resource(employeeResource, { organization: 'acme' });
