/**
 * Compiles against the *built* client types. Every suppression comment below must mark a real
 * error: the compiler reports an unused suppression directive as an error, so a green run proves
 * each one is genuine rather than vacuous. `consumer.bogus.ts` proves the opposite direction — a
 * suppression on a valid line must fail the build.
 */
import { createClient, type Page, type ResourceSurface } from '../../dist/index.js';
import { auditResource, employeeResource, organizationResource, serviceResource, skillResource } from './descriptors.js';

interface Employee { id: string; name?: string }

const client = createClient({ baseUrl: 'https://example.test/api' });

// ── a scoped descriptor needs exactly its scope values ───────────────────────────────────────────
const employees = client.resource(employeeResource, { organization: 'acme' });
const employeesPage: Promise<Page<Employee>> = employees.list<Employee>({ page: 2 });
const one: Promise<Employee> = employees.get<Employee>('1');
const created: Promise<Employee> = employees.create<Employee>({ name: 'ada' });
const updated: Promise<Employee> = employees.update<Employee>('1', {});
const removed: Promise<void> = employees.remove('1');
export const uses = [employeesPage, one, created, updated, removed];

// @ts-expect-error a scope value is required
client.resource(employeeResource, {});
// @ts-expect-error a misspelled scope key is not the declared one
client.resource(employeeResource, { organisation: 'acme' });
// @ts-expect-error an extra scope key is rejected
client.resource(employeeResource, { organization: 'acme', extra: 'x' });
// @ts-expect-error scope values are strings
client.resource(employeeResource, { organization: 42 });
// @ts-expect-error the scope object cannot be skipped
client.resource(employeeResource);

const audit = client.resource(auditResource, { organization: 'acme', project: 'apollo' });
const auditPage: Promise<Page<unknown>> = audit.list();
export const auditUses = auditPage;
// @ts-expect-error both declared scopes are required
client.resource(auditResource, { organization: 'acme' });
// @ts-expect-error a declared scope cannot be replaced by a different key
client.resource(auditResource, { organization: 'acme', programme: 'apollo' });

// An object *variable* carrying the required key plus an extra one compiles, because excess-property
// checking only applies to fresh literals. That is exactly why the runtime guard exists:
// `descriptors.test.mjs` proves a variable carrying an extra key is rejected at the call, and one
// carrying exactly the right keys passes.
const widenedScope: { organization: string; extra: string } = { organization: 'acme', extra: 'x' };
client.resource(employeeResource, widenedScope);
// A `Record<string, string>` is *not* accepted: it does not guarantee the required key exists, so the
// mapped scope type rejects it. Writing `Record<string, string>` here typechecked nothing.
// @ts-expect-error a Record does not guarantee the required scope key
client.resource(employeeResource, { organization: 'acme', extra: 'x' } as Record<string, string>);

// ── an unscoped descriptor takes no second argument ──────────────────────────────────────────────
const organizations = client.resource(organizationResource);
const organizationsPage: Promise<Page<unknown>> = organizations.list({ pageSize: 100 });
export const organizationUses = organizationsPage;
// @ts-expect-error the descriptor declares no scopes
client.resource(organizationResource, { organization: 'acme' });
// @ts-expect-error an empty scope object is still a second argument
client.resource(organizationResource, {});

// ── only declared operations are callable ────────────────────────────────────────────────────────
const service = client.resource(serviceResource);
const servicePage: Promise<Page<unknown>> = service.list();
const serviceOne: Promise<unknown> = service.get('1');
export const serviceUses = [servicePage, serviceOne];
// @ts-expect-error the Service contract declares no create route
service.create({});
// @ts-expect-error the Service contract declares no update route
service.update('1', {});
// @ts-expect-error the Service contract declares no remove route
service.remove('1');

const skills = client.resource(skillResource);
export const descriptorOfSkills = skills.descriptor;
// @ts-expect-error the Skill contract declares no routes at all
skills.list();
// @ts-expect-error the Skill contract declares no routes at all
skills.get('1');

// ── string paths keep today's unrestricted behaviour ─────────────────────────────────────────────
const legacy = client.resource('organizations/[organization]/employees', { organization: 'acme' });
const legacyPage: Promise<Page<Employee>> = legacy.list<Employee>();
const legacyCreated: Promise<Employee> = legacy.create<Employee>({ name: 'ada' });
const legacyUpdated: Promise<Employee> = legacy.update<Employee>('1', { name: 'ada' });
const legacyRemoved: Promise<void> = legacy.remove('1');
export const legacyUses = [legacyPage, legacyCreated, legacyUpdated, legacyRemoved];
const legacyTyped = client.resource<Employee>('employees');
export const legacyTypedPage: Promise<Page<Employee>> = legacyTyped.list();

// A string path validates no page limit, so an over-large size is not a type error there.
legacy.list({ pageSize: 10_000 });

// An explicit model type argument binds `T` only, so the descriptor widens to the general type: the
// call still works, and the surface can no longer restrict operations. Inference is what keeps the
// restrictions, which is why every rejection above omits type arguments.
const explicitlyTyped = client.resource<Employee>(employeeResource, { organization: 'acme' });
export const explicitTypedPage: Promise<Page<Employee>> = explicitlyTyped.list();
export const explicitTypedOne: Promise<Employee> = explicitlyTyped.get('one');

// ── the surface type is usable for annotating a typed variable ───────────────────────────────────
const typed: ResourceSurface<typeof employeeResource, Employee> = client.resource(employeeResource, { organization: 'acme' });
export const typedPage: Promise<Page<Employee>> = typed.list();
// @ts-expect-error a resource exposes only its declared operations, not invented ones
typed.destroy('one');

// A widened descriptor still works; it just cannot say which operations exist.
declare const widened: import('../../dist/index.js').ResourceDescriptor;
const anyOperation = client.resource(widened, { organization: 'acme' });
export const widenedUses = [anyOperation.list(), anyOperation.create({ name: 'ada' })];
