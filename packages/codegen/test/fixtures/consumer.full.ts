/**
 * Compile-time proof that the types generated from `full.contract.json` are usable and that they
 * make unsupported capabilities unrepresentable.
 *
 * Typechecked by `test/types.test.mjs`. Every `@ts-expect-error` marks a program that must not
 * compile: if the generated types ever allow one, TypeScript reports an unused suppression and the
 * test fails.
 */
import {
  checkPage,
  checkPageSize,
  employeeFederatedRelations,
  employeeResource,
  employeeSearch,
  employeeSelect,
  employeeSort,
  resources,
  type CreateOf,
  type EmployeeCreate,
  type EmployeeResponse,
  type EmployeeSearchTerm,
  type EmployeeUpdate,
  type ResponseOf,
  type UpdateOf,
} from './full.generated.js';

// --- Response, create and update keep the readable / writable / required / version distinctions. ---

const response: EmployeeResponse = {
  id: 'e-1',
  name: 'Ada',
  hiredAt: '2024-01-01T00:00:00Z',
  version: 3,
  organization: { id: 'o-1', name: 'Acme', version: 1 },
};
// Only the identifier and the version token are required in a response; everything else is optional,
// because the artifact cannot express nullability or guarantee presence.
const identifier: string = response.id;
const version: number = response.version;
const responseName: string | undefined = response.name;
const onlyRequired: EmployeeResponse = { id: 'e-2', version: 1 };

// @ts-expect-error the identifier is required in a response type.
const responseWithoutId: EmployeeResponse = { version: 1 };

// A federated target is described outside this contract, so its value is `unknown`.
const federated: unknown = response.authSubject;

// `id` is readable but not writable, so it is absent from the create body.
const create: EmployeeCreate = { name: 'Ada', organization: { id: 'o-1' } };
const update: EmployeeUpdate = { name: 'Ada', organization: { id: 'o-1' }, version: 4 };

// @ts-expect-error `id` is not writable and is never sent on create.
const createWithId: EmployeeCreate = { id: 'e-1', name: 'Ada', organization: { id: 'o-1' } };

// @ts-expect-error `name` carries a declared required constraint, so create cannot omit it.
const createWithoutName: EmployeeCreate = { organization: { id: 'o-1' } };

// Create-required does not imply update-required: `name` is optional on update.
const updateWithoutName: EmployeeUpdate = { organization: { id: 'o-1' } };

// @ts-expect-error `organization` declares requiredOnUpdate, so update cannot omit it.
const updateWithoutOrganization: EmployeeUpdate = { version: 2 };

// The version token is always part of the update body.
const updateWithVersion: UpdateOf<'Employee'> = { organization: { id: 'o-1' }, version: 5 };

// @ts-expect-error the server generates no create route for Skill, so its create body is `never`.
const skillCreate: CreateOf<'Skill'> = {};

// --- Query helpers expose only what the contract states. ---

const search: EmployeeSearchTerm[] = employeeSearch({ field: 'name', operator: '=', value: 'Ada' });
const sorted = employeeSort({ field: 'salary', direction: 'desc' });
const selection: string = employeeSelect('name', 'organization.*');

// ... because query.search.nested is "unsupported", a dotted path cannot be written:
// @ts-expect-error nested search is not expressible.
employeeSearch({ field: 'organization.name', operator: '=', value: 'Acme' });

// ... because query.sort.nested is "unsupported", the same holds for sorting:
// @ts-expect-error nested sort is not expressible.
employeeSort({ field: 'organization.name', direction: 'asc' });

// `id` is not searchable and `tags` is not sortable: capabilities are per field, never inferred.
// @ts-expect-error `id` is not marked searchable.
employeeSearch({ field: 'id', operator: '=', value: 'e-1' });

// @ts-expect-error `tags` is not marked sortable.
employeeSort({ field: 'tags', direction: 'asc' });

// @ts-expect-error `~` is not one of the operators the search grammar implements.
employeeSearch({ field: 'name', operator: '~', value: 'Ada' });

// `skills` is a relation that is not expandable, so it cannot be selected.
// @ts-expect-error non-expandable relations are not selectable.
employeeSelect('skills.*');

// A wildcard is only expressible for an expandable field, never for a scalar.
// @ts-expect-error `salary` is not expandable.
employeeSelect('salary.*');

// @ts-expect-error `metadata` is not expandable.
employeeSelect('metadata.*');

// --- Resource descriptors carry what @apized/client needs at runtime. ---

const path: 'organizations/[organization]/employees' = employeeResource.path;
const scopes: readonly ['organization'] = employeeResource.scopes;
const maxPageSize: 50 = employeeResource.maxPageSize;
const hasUpdate: boolean = employeeResource.operations.some(route => route.kind === 'update' && route.overridden === true);
const federatedField: 'authSubject' = employeeFederatedRelations[0].field;
const federationUri: 'https://auth.example.test/subjects' = employeeFederatedRelations[0].uri;

const descriptor = resources.Employee;
const pageSize: number = checkPageSize(descriptor, 25);
const page: number = checkPage(1);

// --- A generated search term is assignable to the shape @apized/client accepts. ---

interface ClientSearchTerm {
  field: string;
  operator: '=' | '!=' | '~=' | '>' | '>=' | '<' | '<=' | '<>' | '<!>';
  value: string | number | boolean;
}
const clientReady: ClientSearchTerm[] = search;

// --- The model map gives generic callers per-model accessors. ---

type Employee = ResponseOf<'Employee'>;
const employees: Employee[] = [response];
const sortFields: string[] = sorted.map(term => term.field);

export {
  clientReady,
  create,
  identifier,
  onlyRequired,
  responseWithoutId,
  version,
  createWithId,
  createWithoutName,
  employees,
  federated,
  federatedField,
  federationUri,
  hasUpdate,
  maxPageSize,
  page,
  pageSize,
  path,
  responseName,
  scopes,
  selection,
  skillCreate,
  sortFields,
  update,
  updateWithVersion,
  updateWithoutName,
  updateWithoutOrganization,
};
