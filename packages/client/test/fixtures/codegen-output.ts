/**
 * Consumes the real `@apized/codegen` golden fixture — not a hand-written copy of its shape — so the
 * client's promise "accept a `as const satisfies ResourceDescriptor` descriptor without a cast" is
 * checked against what codegen actually emits, including its own `ResourceDescriptor` interface.
 *
 * This is the contract between the two packages: if the emitted descriptor shape drifts, this file
 * stops compiling.
 */
import { createClient, type Page } from '../../dist/index.js';
import { employeeResource, organizationResource, skillResource } from '../../../codegen/test/fixtures/full.generated.js';

const client = createClient({ baseUrl: 'https://example.test/api' });

// A scoped descriptor from generated output, used with no cast and no manual path or scope name.
const employees = client.resource(employeeResource, { organization: 'acme' });
const page: Promise<Page<unknown>> = employees.list();
const created: Promise<unknown> = employees.create({ name: 'ada' });
const updated: Promise<unknown> = employees.update('one', { name: 'ada' });
const removed: Promise<void> = employees.remove('one');
const fetched: Promise<unknown> = employees.get('one');
export const scopedUses = [page, created, updated, removed, fetched];

// A generated descriptor with an empty scopes tuple takes no scope argument.
const organizations = client.resource(organizationResource);
export const unscopedPage: Promise<Page<unknown>> = organizations.list();

// A generated descriptor for a model with no routes exposes no callable operation.
export const noRoutes = client.resource(skillResource).descriptor;
// @ts-expect-error the generated Skill descriptor declares no routes at all
client.resource(skillResource).list();
// @ts-expect-error the generated Employee descriptor requires its declared scope
client.resource(employeeResource);
