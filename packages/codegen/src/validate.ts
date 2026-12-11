import {
  ARRAY_ITEM_TYPES,
  FIELD_TYPES,
  HTTP_METHODS,
  OPERATION_KINDS,
  OPERATION_METHODS,
  RELATION_KINDS,
  SEARCH_OPERATORS,
  type ArrayItemType,
  type FieldType,
  type NormalizedContract,
  type NormalizedErrors,
  type NormalizedFederation,
  type NormalizedField,
  type NormalizedFieldSelectionGrammar,
  type NormalizedGenerator,
  type NormalizedModel,
  type NormalizedOperation,
  type NormalizedPagingGrammar,
  type NormalizedQuery,
  type NormalizedRelation,
  type NormalizedSearchGrammar,
  type NormalizedSortGrammar,
  type OperationKind,
  type RelationKind,
} from './contract.js';
import { ContractValidationError, UnsupportedContractVersionError, type ContractErrorCode } from './errors.js';

/** The contract major this generator implements. A contract with any other major is rejected. */
export const SUPPORTED_CONTRACT_MAJOR = 1;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const SEMVER_LIKE = /^v?(\d+)(?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?(?:[-+][0-9A-Za-z.-]+)?$/;
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/;
/** A query parameter name. Restricted because the value is rendered into generated comments. */
const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** An order marker such as `>` or `<`. Never whitespace, never a comment terminator. */
const MARKER = /^[A-Za-z0-9<>+^=!~:._-]{1,8}$/;
/** A dialect name such as `unspecified`, `apized` or `rfc7807`. */
const SHAPE_NAME = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const PATH_PLACEHOLDER = /^\[([A-Za-z_][A-Za-z0-9_]*)\]$/;

function fail(code: ContractErrorCode, path: string, detail: string): never {
  throw new ContractValidationError(code, path, detail);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `an array of ${value.length} item(s)`;
  switch (typeof value) {
    case 'undefined':
      return 'nothing';
    case 'string':
      return 'a string';
    case 'number':
      return Number.isNaN(value) ? 'NaN' : 'a number';
    case 'boolean':
      return 'a boolean';
    case 'object':
      return 'an object';
    default:
      return `a ${typeof value}`;
  }
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('malformed', path, `expected an object, received ${describe(value)}`);
  }
  return value as Record<string, unknown>;
}

function required(record: Record<string, unknown>, key: string, path: string): unknown {
  if (!Object.hasOwn(record, key) || record[key] === undefined) {
    fail('missing', path === '$' ? key : `${path}.${key}`, `required property "${key}" is missing`);
  }
  return record[key];
}

function asString(value: unknown, path: string, description = 'a non-empty string'): string {
  if (typeof value !== 'string') fail('malformed', path, `expected ${description}, received ${describe(value)}`);
  if (value.length === 0) fail('malformed', path, `expected ${description}, received an empty string`);
  return value;
}

function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail('malformed', path, `expected true or false, received ${describe(value)}`);
  return value;
}

/**
 * Reads an optional flag.
 *
 * An absent flag means "the artifact made no statement". Only `readable` and `writable` have a
 * meaningful absent default (a field with no serialization annotation is serialized both ways);
 * every capability flag defaults to false, so absence never grants a capability.
 */
function optionalBoolean(record: Record<string, unknown>, key: string, path: string, absent = false): boolean {
  if (!Object.hasOwn(record, key) || record[key] === undefined) return absent;
  return asBoolean(record[key], `${path}.${key}`);
}

function asInteger(value: unknown, path: string, { min }: { min: number }): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    fail('malformed', path, `expected an integer, received ${describe(value)}`);
  }
  if (value < min) fail('malformed', path, `expected an integer of at least ${min}, received ${value}`);
  return value;
}

function optionalString(record: Record<string, unknown>, key: string, path: string): string | undefined {
  if (!Object.hasOwn(record, key) || record[key] === undefined) return undefined;
  return asString(record[key], `${path}.${key}`);
}

function asStringArray(value: unknown, path: string, { pattern, description }: { pattern?: RegExp; description?: string } = {}): string[] {
  if (!Array.isArray(value)) fail('malformed', path, `expected an array of strings, received ${describe(value)}`);
  return value.map((item, index) => {
    const itemPath = `${path}[${index}]`;
    const text = asString(item, itemPath);
    if (pattern && !pattern.test(text)) {
      fail('malformed', itemPath, `expected ${description ?? 'a matching string'}, received "${text}"`);
    }
    return text;
  });
}

function unique(values: readonly string[], path: string, what: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) fail('malformed', path, `duplicate ${what} "${value}"`);
    seen.add(value);
  }
}

function parseVersion(value: unknown): { contractVersion: string; major: number } {
  if (value === undefined) {
    fail('missing', 'contractVersion', 'required property "contractVersion" is missing; a generator cannot guess which contract shape it is reading');
  }
  const contractVersion = asString(value, 'contractVersion');
  const match = SEMVER_LIKE.exec(contractVersion.trim());
  if (!match) {
    fail('malformed', 'contractVersion', `expected a semantic version string such as "1.0", received "${contractVersion}"`);
  }
  const major = Number(match[1]);
  if (major !== SUPPORTED_CONTRACT_MAJOR) {
    throw new UnsupportedContractVersionError(
      contractVersion,
      SUPPORTED_CONTRACT_MAJOR,
      `contractVersion "${contractVersion}" has major version ${major}, but @apized/codegen implements major version ${SUPPORTED_CONTRACT_MAJOR}. Upgrade @apized/codegen, or emit a version ${SUPPORTED_CONTRACT_MAJOR}.x contract.`,
    );
  }
  return { contractVersion, major };
}

function parseGenerator(value: unknown): NormalizedGenerator | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value, 'generator');
  const generator: NormalizedGenerator = {};
  const apizedVersion = optionalString(record, 'apizedVersion', 'generator');
  if (apizedVersion !== undefined) generator.apizedVersion = apizedVersion;
  const engine = optionalString(record, 'engine', 'generator');
  if (engine !== undefined) generator.engine = engine;
  return Object.keys(generator).length > 0 ? generator : undefined;
}

function asToken(value: unknown, path: string, pattern: RegExp, description: string): string {
  const token = asString(value, path);
  if (!pattern.test(token)) fail('malformed', path, `expected ${description}, received "${token}"`);
  return token;
}

function parseFieldType(value: unknown, path: string): FieldType {
  const type = asString(value, path);
  if (!(FIELD_TYPES as readonly string[]).includes(type)) {
    fail('malformed', path, `unknown field type "${type}"; expected one of ${FIELD_TYPES.join(', ')}`);
  }
  return type as FieldType;
}

function parseNestedMode(record: Record<string, unknown>, key: string, path: string): boolean {
  const value = required(record, key, path);
  if (value === 'supported') return true;
  if (value === 'unsupported') return false;
  fail(
    'malformed',
    `${path}.${key}`,
    `expected "supported" or "unsupported", received ${typeof value === 'string' ? `"${value}"` : describe(value)}; nested access must be stated explicitly because guessing it emits queries the server mishandles`,
  );
}

function parseSearch(value: unknown): NormalizedSearchGrammar | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value, 'query.search');
  const operators = asStringArray(required(record, 'operators', 'query.search'), 'query.search.operators');
  if (operators.length === 0) {
    fail('malformed', 'query.search.operators', 'expected at least one operator, received an empty array');
  }
  unique(operators, 'query.search.operators', 'operator');
  for (const operator of operators) {
    if (!(SEARCH_OPERATORS as readonly string[]).includes(operator)) {
      fail(
        'inconsistent',
        'query.search.operators',
        `operator "${operator}" is not one @apized/client can serialize; supported operators are ${SEARCH_OPERATORS.join(' ')}`,
      );
    }
  }
  return {
    param: asToken(required(record, 'param', 'query.search'), 'query.search.param', PARAM_NAME, 'a query parameter name'),
    separator: asString(required(record, 'separator', 'query.search'), 'query.search.separator'),
    operators,
    nested: parseNestedMode(record, 'nested', 'query.search'),
  };
}

function parseSort(value: unknown): NormalizedSortGrammar | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value, 'query.sort');
  return {
    param: asToken(required(record, 'param', 'query.sort'), 'query.sort.param', PARAM_NAME, 'a query parameter name'),
    separator: asString(required(record, 'separator', 'query.sort'), 'query.sort.separator'),
    ascending: asToken(required(record, 'ascending', 'query.sort'), 'query.sort.ascending', MARKER, 'a short order marker such as ">"'),
    descending: asToken(required(record, 'descending', 'query.sort'), 'query.sort.descending', MARKER, 'a short order marker such as "<"'),
    nested: parseNestedMode(record, 'nested', 'query.sort'),
  };
}

function parseFieldSelection(value: unknown): NormalizedFieldSelectionGrammar | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value, 'query.fields');
  return {
    param: asToken(required(record, 'param', 'query.fields'), 'query.fields.param', PARAM_NAME, 'a query parameter name'),
    separator: asString(required(record, 'separator', 'query.fields'), 'query.fields.separator'),
    nested: parseNestedMode(record, 'nested', 'query.fields'),
  };
}

function parsePaging(value: unknown): NormalizedPagingGrammar | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value, 'query.paging');
  const paging: NormalizedPagingGrammar = {
    pageParam: asString(required(record, 'pageParam', 'query.paging'), 'query.paging.pageParam'),
    pageSizeParam: asString(required(record, 'pageSizeParam', 'query.paging'), 'query.paging.pageSizeParam'),
    indexBase: asInteger(required(record, 'indexBase', 'query.paging'), 'query.paging.indexBase', { min: 1 }),
    defaultPageSize: asInteger(required(record, 'defaultPageSize', 'query.paging'), 'query.paging.defaultPageSize', { min: 1 }),
  };
  // A grammar-wide cap is optional: a source that states none is unbounded, and inventing a number
  // would put a fabricated limit in front of every caller.
  if (Object.hasOwn(record, 'maxPageSize') && record.maxPageSize !== undefined) {
    paging.maxPageSize = asInteger(record.maxPageSize, 'query.paging.maxPageSize', { min: 1 });
    if (paging.defaultPageSize > paging.maxPageSize) {
      fail(
        'inconsistent',
        'query.paging.defaultPageSize',
        `defaultPageSize ${paging.defaultPageSize} exceeds maxPageSize ${paging.maxPageSize}`,
      );
    }
  }
  return paging;
}

function parseQuery(value: unknown): NormalizedQuery {
  if (value === undefined) {
    fail(
      'missing',
      'query',
      'the artifact does not describe the query grammar; without it a generator could only emit query helpers the server may not implement',
    );
  }
  const record = asObject(value, 'query');
  const query: NormalizedQuery = {};
  const search = parseSearch(record.search);
  if (search) query.search = search;
  const sort = parseSort(record.sort);
  if (sort) query.sort = sort;
  const fields = parseFieldSelection(record.fields);
  if (fields) query.fields = fields;
  const paging = parsePaging(record.paging);
  if (paging) query.paging = paging;
  if (Object.keys(query).length === 0) {
    fail('missing', 'query', 'query declares none of search, sort, fields or paging; at least one grammar block is required');
  }
  return query;
}

function parseErrors(value: unknown): NormalizedErrors | undefined {
  if (value === undefined) return undefined;
  const record = asObject(value, 'errors');
  // v1 declares "unspecified". A later artifact may name a concrete dialect; either way the value is
  // documentation, so an unknown name is recorded rather than rejected.
  const shape = asToken(required(record, 'shape', 'errors'), 'errors.shape', SHAPE_NAME, 'a dialect name such as "unspecified"');
  return { shape };
}

function parseRelation(
  value: unknown,
  path: string,
  modelNames: ReadonlySet<string>,
): NormalizedRelation {
  const record = asObject(value, path);
  const kind = asString(required(record, 'kind', path), `${path}.kind`);
  if (!(RELATION_KINDS as readonly string[]).includes(kind)) {
    fail('malformed', `${path}.kind`, `unknown relation kind "${kind}"; expected one of ${RELATION_KINDS.join(', ')}`);
  }
  const target = asString(required(record, 'target', path), `${path}.target`);
  const local = Object.hasOwn(record, 'local') && record.local !== undefined
    ? asBoolean(record.local, `${path}.local`)
    : modelNames.has(target);
  if (local && !modelNames.has(target)) {
    fail(
      'inconsistent',
      `${path}.target`,
      `relation target "${target}" is marked local but is not a model declared in this contract (known models: ${[...modelNames].sort().join(', ')})`,
    );
  }
  const relation: NormalizedRelation = { kind: kind as RelationKind, target, local };
  if (!local) {
    const federation = asObject(required(record, 'federation', path), `${path}.federation`);
    const descriptor: NormalizedFederation = {
      api: asString(required(federation, 'api', `${path}.federation`), `${path}.federation.api`),
      type: asString(required(federation, 'type', `${path}.federation`), `${path}.federation.type`),
      uri: asString(required(federation, 'uri', `${path}.federation`), `${path}.federation.uri`),
    };
    relation.federation = descriptor;
  }
  return relation;
}

function parseField(value: unknown, path: string, modelNames: ReadonlySet<string>): NormalizedField {
  const record = asObject(value, path);
  const name = asString(required(record, 'name', path), `${path}.name`);
  if (!IDENTIFIER.test(name)) {
    fail('malformed', `${path}.name`, `expected a TypeScript identifier, received "${name}"; wire names that are not identifiers are not supported`);
  }
  const type = parseFieldType(required(record, 'type', path), `${path}.type`);
  const requiredByDeclaredConstraint = optionalBoolean(record, 'requiredByDeclaredConstraint', path);
  const field: NormalizedField = {
    name,
    type,
    requiredByDeclaredConstraint,
    requiredOnCreate: Object.hasOwn(record, 'requiredOnCreate') && record.requiredOnCreate !== undefined
      ? asBoolean(record.requiredOnCreate, `${path}.requiredOnCreate`)
      : requiredByDeclaredConstraint,
    // A create requirement never implies an update requirement: an update accepts a partial body.
    requiredOnUpdate: optionalBoolean(record, 'requiredOnUpdate', path),
    readable: optionalBoolean(record, 'readable', path, true),
    writable: optionalBoolean(record, 'writable', path, true),
    version: optionalBoolean(record, 'version', path),
    searchable: optionalBoolean(record, 'searchable', path),
    sortable: optionalBoolean(record, 'sortable', path),
    expandable: optionalBoolean(record, 'expandable', path),
  };
  const format = optionalString(record, 'format', path);
  if (format !== undefined) field.format = format;

  if (Object.hasOwn(record, 'values') && record.values !== undefined) {
    if (type !== 'enum') fail('malformed', `${path}.values`, `"values" is only meaningful for enum fields, but "${name}" is "${type}"`);
    const values = asStringArray(record.values, `${path}.values`);
    if (values.length === 0) fail('malformed', `${path}.values`, 'expected at least one enum member, received an empty array');
    unique(values, `${path}.values`, 'enum member');
    field.values = values;
  }

  if (Object.hasOwn(record, 'items') && record.items !== undefined) {
    if (type !== 'array') fail('malformed', `${path}.items`, `"items" is only meaningful for array fields, but "${name}" is "${type}"`);
    const items = asString(record.items, `${path}.items`);
    if (!(ARRAY_ITEM_TYPES as readonly string[]).includes(items)) {
      fail('malformed', `${path}.items`, `unsupported array item type "${items}"; expected one of ${ARRAY_ITEM_TYPES.join(', ')}`);
    }
    field.items = items as ArrayItemType;
  }
  if (Object.hasOwn(record, 'itemsRef') && record.itemsRef !== undefined) {
    if (type !== 'array') fail('malformed', `${path}.itemsRef`, `"itemsRef" is only meaningful for array fields, but "${name}" is "${type}"`);
    const reference = asString(record.itemsRef, `${path}.itemsRef`);
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(reference)) {
      fail('malformed', `${path}.itemsRef`, `"${reference}" is not a model name, so the array item type cannot be generated`);
    }
    field.itemsRef = reference;
  }

  if (Object.hasOwn(record, 'relation') && record.relation !== undefined) {
    if (type !== 'relation') fail('malformed', `${path}.relation`, `"relation" is only meaningful for relation fields, but "${name}" is "${type}"`);
    field.relation = parseRelation(record.relation, `${path}.relation`, modelNames);
  } else if (type === 'relation') {
    fail('missing', `${path}.relation`, `relation field "${name}" must declare { "kind", "target", "local" }`);
  }

  return field;
}

function parseOperation(value: unknown, path: string): NormalizedOperation {
  if (typeof value === 'string') {
    fail(
      'malformed',
      path,
      `expected a route descriptor such as { "kind": "${value}", "method": "GET" }, received the bare name "${value}"; the artifact states the generated method per operation`,
    );
  }
  const record = asObject(value, path);
  const kind = asString(required(record, 'kind', path), `${path}.kind`);
  if (!(OPERATION_KINDS as readonly string[]).includes(kind)) {
    fail(
      'malformed',
      `${path}.kind`,
      `unknown operation kind "${kind}"; expected one of ${OPERATION_KINDS.join(', ')}. Custom non-CRUD endpoints are out of contract in v1`,
    );
  }
  const method = asString(required(record, 'method', path), `${path}.method`).toUpperCase();
  if (!(HTTP_METHODS as readonly string[]).includes(method)) {
    fail('malformed', `${path}.method`, `unsupported HTTP method "${method}"; expected one of ${HTTP_METHODS.join(', ')}`);
  }
  const expected = OPERATION_METHODS[kind as OperationKind];
  if (method !== expected) {
    fail(
      'inconsistent',
      `${path}.method`,
      `operation "${kind}" is served with ${expected}, but the artifact states ${method}; an extension overrides the implementation, not the route`,
    );
  }
  return { kind: kind as OperationKind, method, overridden: optionalBoolean(record, 'overridden', path) };
}

function parsePath(value: unknown, path: string, scopes: readonly string[]): string {
  const resourcePath = asString(value, path, 'a relative resource path without a leading slash');
  if (resourcePath.startsWith('/')) fail('malformed', path, `expected a relative path, received "${resourcePath}" with a leading slash`);
  if (resourcePath.endsWith('/')) fail('malformed', path, `expected a path without a trailing slash, received "${resourcePath}"`);
  if (resourcePath.includes('//')) fail('malformed', path, `expected a path without empty segments, received "${resourcePath}"`);
  if (/[?#\\]/.test(resourcePath)) fail('malformed', path, `expected a path without query, fragment or backslashes, received "${resourcePath}"`);
  for (const segment of resourcePath.split('/')) {
    if (segment === '.' || segment === '..') fail('malformed', path, `expected a path without "." or ".." segments, received "${resourcePath}"`);
    const placeholder = PATH_PLACEHOLDER.exec(segment);
    if (placeholder) {
      if (!scopes.includes(placeholder[1])) {
        fail(
          'inconsistent',
          path,
          `path placeholder "${segment}" is not declared in scopes (${scopes.length ? scopes.join(', ') : 'no scopes declared'}); @apized/client substitutes only declared scope parameters`,
        );
      }
      continue;
    }
    if (!PATH_SEGMENT.test(segment)) fail('malformed', path, `invalid path segment "${segment}" in "${resourcePath}"`);
  }
  return resourcePath;
}

function parseModel(
  value: unknown,
  path: string,
  modelNames: ReadonlySet<string>,
  paging: NormalizedPagingGrammar | undefined,
): NormalizedModel {
  const record = asObject(value, path);
  const name = asString(required(record, 'name', path), `${path}.name`);
  if (!IDENTIFIER.test(name)) fail('malformed', `${path}.name`, `expected a TypeScript identifier, received "${name}"`);

  const scopes = Object.hasOwn(record, 'scopes') && record.scopes !== undefined
    ? asStringArray(record.scopes, `${path}.scopes`, { pattern: IDENTIFIER, description: 'a scope parameter name' })
    : [];
  unique(scopes, `${path}.scopes`, 'scope');

  const operationsValue = required(record, 'operations', path);
  if (!Array.isArray(operationsValue)) {
    fail('malformed', `${path}.operations`, `expected an array of route descriptors, received ${describe(operationsValue)}`);
  }
  const operations = operationsValue.map((operation, index) => parseOperation(operation, `${path}.operations[${index}]`));
  unique(operations.map(operation => operation.kind), `${path}.operations`, 'operation');

  // `controller` states whether routes were generated. Absence is derived from the route list rather
  // than assumed, and a contradiction is refused.
  const controller = Object.hasOwn(record, 'controller') && record.controller !== undefined
    ? asBoolean(record.controller, `${path}.controller`)
    : operations.length > 0;
  if (!controller && operations.length > 0) {
    fail(
      'inconsistent',
      `${path}.controller`,
      `model "${name}" is not a controller but declares ${operations.length} operation(s); a service- or repository-only model is served no routes`,
    );
  }
  if (controller && operations.length === 0) {
    fail(
      'inconsistent',
      `${path}.operations`,
      `model "${name}" is a controller but declares no operations; a controller without routes cannot be generated`,
    );
  }

  const fieldsValue = required(record, 'fields', path);
  if (!Array.isArray(fieldsValue)) fail('malformed', `${path}.fields`, `expected an array of fields, received ${describe(fieldsValue)}`);
  if (fieldsValue.length === 0) fail('malformed', `${path}.fields`, `model "${name}" declares no fields`);
  const fields = fieldsValue.map((field, index) => parseField(field, `${path}.fields[${index}]`, modelNames));
  unique(fields.map(field => field.name), `${path}.fields`, 'field');
  if (fields.filter(field => field.version).length > 1) {
    fail('inconsistent', `${path}.fields`, 'a model may declare at most one version field');
  }

  const servedPath = parsePath(required(record, 'path', path), `${path}.path`, scopes);
  const declaredPaths = Object.hasOwn(record, 'declaredPaths') && record.declaredPaths !== undefined
    ? asStringArray(record.declaredPaths, `${path}.declaredPaths`).map((candidate, index) =>
        parsePath(candidate, `${path}.declaredPaths[${index}]`, scopes),
      )
    : [servedPath];
  unique(declaredPaths, `${path}.declaredPaths`, 'declared path');

  const model: NormalizedModel = { name, path: servedPath, declaredPaths, controller, operations, scopes, fields };

  if (Object.hasOwn(record, 'maxPageSize') && record.maxPageSize !== undefined) {
    model.maxPageSize = asInteger(record.maxPageSize, `${path}.maxPageSize`, { min: 1 });
    if (paging?.maxPageSize !== undefined && model.maxPageSize > paging.maxPageSize) {
      fail(
        'inconsistent',
        `${path}.maxPageSize`,
        `model "${name}" allows ${model.maxPageSize} items per page, above the grammar maximum of ${paging.maxPageSize}`,
      );
    }
    if (paging && model.maxPageSize < paging.defaultPageSize) {
      fail(
        'inconsistent',
        `${path}.maxPageSize`,
        `model "${name}" allows ${model.maxPageSize} items per page, below the grammar default of ${paging.defaultPageSize}; a request that omits pageSize would be refused`,
      );
    }
  }

  return model;
}

/**
 * Validates an unknown value as an Apized contract artifact and returns the normalized view.
 *
 * Accepts the same `contractVersion` major and ignores unknown properties. Anything that would force
 * the generator to guess — a missing version, an unstated `nested` mode, a searchable field with no
 * search grammar — is rejected rather than defaulted.
 */
export function validateContract(input: unknown): NormalizedContract {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    fail('missing-contract', '$', `expected a contract object, received ${describe(input)}`);
  }
  const record = input as Record<string, unknown>;
  const { contractVersion, major } = parseVersion(record.contractVersion);

  const query = parseQuery(record.query);
  const sourceGenerator = parseGenerator(record.generator);
  const errors = parseErrors(record.errors);

  const modelsValue = required(record, 'models', '$');
  if (!Array.isArray(modelsValue)) fail('malformed', 'models', `expected an array of models, received ${describe(modelsValue)}`);
  // An empty array is valid: an application may expose no @Apized models.

  const modelNames = new Set<string>();
  modelsValue.forEach((model, index) => {
    const modelRecord = asObject(model, `models[${index}]`);
    const name = asString(required(modelRecord, 'name', `models[${index}]`), `models[${index}].name`);
    if (modelNames.has(name)) fail('malformed', `models[${index}].name`, `duplicate model name "${name}"`);
    modelNames.add(name);
  });

  const models = modelsValue.map((model, index) => parseModel(model, `models[${index}]`, modelNames, query.paging));

  for (const [index, model] of models.entries()) {
    for (const [fieldIndex, field] of model.fields.entries()) {
      const path = `models[${index}].fields[${fieldIndex}]`;
      if (field.searchable && !query.search) {
        fail(
          'inconsistent',
          path,
          `field "${field.name}" is searchable but the contract declares no query.search grammar; remove the flag or state the grammar the server implements`,
        );
      }
      if (field.sortable && !query.sort) {
        fail(
          'inconsistent',
          path,
          `field "${field.name}" is sortable but the contract declares no query.sort grammar; remove the flag or state the grammar the server implements`,
        );
      }
      if (field.expandable && !query.fields) {
        fail(
          'inconsistent',
          path,
          `field "${field.name}" is expandable but the contract declares no query.fields grammar; selection cannot be expressed without it`,
        );
      }
    }
  }

  const servedPaths = new Map<string, string>();
  for (const [index, model] of models.entries()) {
    const existing = servedPaths.get(model.path);
    if (existing) {
      fail(
        'inconsistent',
        `models[${index}].path`,
        `model "${model.name}" serves the same path "${model.path}" as "${existing}"; a route can only be generated once`,
      );
    }
    servedPaths.set(model.path, model.name);
  }

  const contract: NormalizedContract = { contractVersion, major, query, models };
  if (sourceGenerator) contract.generator = sourceGenerator;
  if (errors) contract.errors = errors;
  return sortContract(contract);
}

/** Sorts every collection so generated output is stable regardless of artifact ordering. */
function sortContract(contract: NormalizedContract): NormalizedContract {
  const sorted = (values: readonly string[]) => [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const byName = (left: { name: string }, right: { name: string }) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  const byKind = (left: { kind: string }, right: { kind: string }) => (left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0);
  const query: NormalizedQuery = { ...contract.query };
  if (query.search) query.search = { ...query.search, operators: sorted(query.search.operators) };
  return {
    ...contract,
    query,
    models: [...contract.models]
      .sort(byName)
      .map(model => ({
        ...model,
        declaredPaths: sorted(model.declaredPaths),
        operations: [...model.operations].sort(byKind),
        scopes: sorted(model.scopes),
        fields: [...model.fields]
          .sort(byName)
          .map(field => (field.values ? { ...field, values: sorted(field.values) } : field)),
      })),
  };
}
