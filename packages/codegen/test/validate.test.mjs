import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ContractValidationError,
  UnsupportedContractVersionError,
  SUPPORTED_CONTRACT_MAJOR,
  generateSource,
  validateContract,
} from '../dist/index.js';

const read = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const contract = name => JSON.parse(read(`${name}.contract.json`));

const base = () => contract('minimal');

function expectFailure(input, expected) {
  let thrown;
  try {
    generateSource(input);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, `expected generation to fail with ${JSON.stringify(expected)}`);
  assert.ok(thrown instanceof ContractValidationError, `expected a ContractValidationError, received ${thrown?.constructor?.name}`);
  assert.match(thrown.message, expected.message, 'the message must say what to fix');
  if (expected.code) assert.equal(thrown.code, expected.code);
  if (expected.path instanceof RegExp) assert.match(thrown.path, expected.path);
  else if (expected.path) assert.equal(thrown.path, expected.path);
  return thrown;
}

test('accepts the same major and rejects a different one', () => {
  for (const version of ['1.0', '1.9.9', '1.4.2-beta.1', '1', 'v1.2.3']) {
    const input = base();
    input.contractVersion = version;
    assert.doesNotThrow(() => validateContract(input), `contractVersion ${version} must be accepted`);
  }

  const future = base();
  future.contractVersion = '2.0';
  const thrown = expectFailure(future, { code: 'unsupported-version', path: 'contractVersion', message: /major version 2.*implements major version 1/ });
  assert.ok(thrown instanceof UnsupportedContractVersionError);
  assert.equal(thrown.contractVersion, '2.0');
  assert.equal(thrown.supportedMajor, SUPPORTED_CONTRACT_MAJOR);
});

test('rejects a missing or unparseable contractVersion', () => {
  const missing = base();
  delete missing.contractVersion;
  expectFailure(missing, { code: 'missing', path: 'contractVersion', message: /contractVersion.*missing/ });

  const unparseable = base();
  unparseable.contractVersion = 'one point oh';
  expectFailure(unparseable, { code: 'malformed', path: 'contractVersion', message: /semantic version/ });
});

test('rejects a value that is not a contract at all', () => {
  for (const value of [null, undefined, 42, 'contract', []]) {
    expectFailure(value, { code: 'missing-contract', path: '$', message: /expected a contract object/ });
  }
});

test('rejects missing required structure', () => {
  const noModels = base();
  delete noModels.models;
  expectFailure(noModels, { code: 'missing', path: 'models', message: /"models" is missing/ });

  const noQuery = base();
  delete noQuery.query;
  expectFailure(noQuery, { code: 'missing', path: 'query', message: /query grammar/ });

  const noPath = base();
  delete noPath.models[0].path;
  expectFailure(noPath, { code: 'missing', path: 'models[0].path', message: /"path" is missing/ });

  const noOperations = base();
  delete noOperations.models[0].operations;
  expectFailure(noOperations, { code: 'missing', path: 'models[0].operations', message: /"operations" is missing/ });

  const noFields = base();
  delete noFields.models[0].fields;
  expectFailure(noFields, { code: 'missing', path: 'models[0].fields', message: /"fields" is missing/ });
});

test('rejects a malformed field type and names the alternatives', () => {
  const input = base();
  input.models[0].fields[1].type = 'strin';
  const thrown = expectFailure(input, { code: 'malformed', path: 'models[0].fields[1].type', message: /unknown field type "strin"/ });
  assert.match(thrown.message, /string, number, boolean, uuid, timestamp, enum, array, object, relation, unknown/);

  const missing = base();
  delete missing.models[0].fields[1].type;
  expectFailure(missing, { code: 'missing', path: 'models[0].fields[1].type', message: /"type" is missing/ });
});

test('nested support must be stated explicitly', () => {
  for (const key of ['search', 'sort', 'fields']) {
    const input = contract('full');
    input.query[key].nested = 'maybe';
    expectFailure(input, { code: 'malformed', path: `query.${key}.nested`, message: /expected "supported" or "unsupported"/ });

    const absent = contract('full');
    delete absent.query[key].nested;
    expectFailure(absent, { code: 'missing', path: `query.${key}.nested`, message: /"nested" is missing/ });

    const boolean = contract('full');
    boolean.query[key].nested = true;
    expectFailure(boolean, { code: 'malformed', path: `query.${key}.nested`, message: /expected "supported" or "unsupported"/ });
  }
});

test('operations are route descriptors, and custom endpoints are out of contract', () => {
  const bareName = base();
  bareName.models[0].operations = ['list', 'get'];
  expectFailure(bareName, { code: 'malformed', path: 'models[0].operations[0]', message: /expected a route descriptor/ });

  const custom = base();
  custom.models[0].operations.push({ kind: 'archive', method: 'POST' });
  expectFailure(custom, { code: 'malformed', path: 'models[0].operations[5].kind', message: /Custom non-CRUD endpoints are out of contract in v1/ });

  const wrongMethod = base();
  wrongMethod.models[0].operations[0] = { kind: 'list', method: 'POST' };
  expectFailure(wrongMethod, { code: 'inconsistent', path: 'models[0].operations[0].method', message: /served with GET/ });

  const duplicate = base();
  duplicate.models[0].operations.push({ kind: 'list', method: 'GET' });
  expectFailure(duplicate, { code: 'malformed', path: 'models[0].operations', message: /duplicate operation "list"/ });
});

test('a model without generated routes declares no operations', () => {
  const serviceOnly = contract('full');
  const skill = serviceOnly.models.find(model => model.name === 'Skill');
  assert.equal(skill.controller, false);
  skill.operations = [{ kind: 'list', method: 'GET' }];
  expectFailure(serviceOnly, { code: 'inconsistent', path: 'models[2].controller', message: /not a controller but declares 1 operation/ });

  const noRoutes = base();
  noRoutes.models[0].operations = [];
  expectFailure(noRoutes, { code: 'inconsistent', path: 'models[0].operations', message: /controller but declares no operations/ });
});

test('relations must point at a declared model unless they are federated', () => {
  const dangling = contract('full');
  const employee = dangling.models.find(model => model.name === 'Employee');
  employee.fields.find(field => field.name === 'manager').relation.target = 'Contractor';
  expectFailure(dangling, { code: 'inconsistent', path: /relation\.target/, message: /not a model declared in this contract/ });

  const nonLocal = contract('full');
  const field = nonLocal.models.find(model => model.name === 'Employee').fields.find(entry => entry.name === 'authSubject');
  field.relation = { kind: 'oneToOne', target: 'Subject', local: false };
  expectFailure(nonLocal, { code: 'missing', path: /relation\.federation/, message: /"federation" is missing/ });

  const badKind = contract('full');
  badKind.models.find(model => model.name === 'Employee').fields.find(entry => entry.name === 'manager').relation.kind = 'one';
  expectFailure(badKind, { code: 'malformed', path: /relation\.kind/, message: /unknown relation kind "one"/ });
});

test('the wire is 1-based, and the grammar cannot claim otherwise', () => {
  const zeroBased = base();
  zeroBased.query.paging.indexBase = 0;
  expectFailure(zeroBased, {
    code: 'malformed',
    path: 'query.paging.indexBase',
    message: /at least 1/,
  });

  const badDefault = base();
  badDefault.query.paging.defaultPageSize = 500;
  expectFailure(badDefault, { code: 'inconsistent', path: 'query.paging.defaultPageSize', message: /exceeds maxPageSize/ });
});

test('a model page limit cannot exceed the grammar maximum', () => {
  const input = base();
  input.models[0].maxPageSize = 500;
  expectFailure(input, { code: 'inconsistent', path: 'models[0].maxPageSize', message: /above the grammar maximum of 100/ });
});

test('a capability flag without its grammar is refused instead of being dropped', () => {
  const searchable = contract('minimal');
  delete searchable.query.search;
  expectFailure(searchable, { code: 'inconsistent', path: 'models[0].fields[1]', message: /searchable but the contract declares no query\.search grammar/ });

  const sortable = contract('full');
  delete sortable.query.sort;
  expectFailure(sortable, { code: 'inconsistent', path: /fields\[\d+\]/, message: /sortable but the contract declares no query\.sort grammar/ });

  const expandable = contract('full');
  delete expandable.query.fields;
  expectFailure(expandable, { code: 'inconsistent', path: /fields\[\d+\]/, message: /expandable but the contract declares no query\.fields grammar/ });
});

test('unsupported search operators cannot be smuggled through the grammar', () => {
  const input = base();
  input.query.search.operators.push('~');
  expectFailure(input, { code: 'inconsistent', path: 'query.search.operators', message: /not one @apized\/client can serialize/ });
});

test('resource paths must be relative and use declared scopes', () => {
  const leading = base();
  leading.models[0].path = '/notes';
  expectFailure(leading, { code: 'malformed', path: 'models[0].path', message: /relative path/ });

  const query = base();
  query.models[0].path = 'notes?archived=false';
  expectFailure(query, { code: 'malformed', path: 'models[0].path', message: /query, fragment or backslashes/ });

  const undeclared = contract('full');
  undeclared.models.find(model => model.name === 'Employee').path = 'organizations/[tenant]/employees';
  expectFailure(undeclared, { code: 'inconsistent', path: /\.path/, message: /not declared in scopes/ });
});

test('field and model names must be usable as TypeScript identifiers', () => {
  const fieldName = base();
  fieldName.models[0].fields[1].name = 'given-name';
  expectFailure(fieldName, { code: 'malformed', path: 'models[0].fields[1].name', message: /TypeScript identifier/ });

  const duplicates = base();
  duplicates.models[0].fields[1].name = 'body';
  expectFailure(duplicates, { code: 'malformed', path: 'models[0].fields', message: /duplicate field "body"/ });

  const duplicateModels = base();
  duplicateModels.models.push(structuredClone(duplicateModels.models[0]));
  expectFailure(duplicateModels, { code: 'malformed', path: 'models[1].name', message: /duplicate model name "Note"/ });
});

test('field flags must be booleans, and enum members belong on enums', () => {
  const flag = base();
  flag.models[0].fields[1].searchable = 'yes';
  expectFailure(flag, { code: 'malformed', path: 'models[0].fields[1].searchable', message: /expected true or false/ });

  const values = base();
  values.models[0].fields[1].values = ['a', 'b'];
  expectFailure(values, { code: 'malformed', path: 'models[0].fields[1].values', message: /only meaningful for enum fields/ });

  const items = base();
  items.models[0].fields[1].items = 'string';
  expectFailure(items, { code: 'malformed', path: 'models[0].fields[1].items', message: /only meaningful for array fields/ });
});

test('errors.shape is recorded and no error body type is invented', () => {
  const unspecified = validateContract(base());
  assert.deepEqual(unspecified.errors, { shape: 'unspecified' });
  assert.doesNotMatch(generateSource(base()), /ErrorBody/);

  // A concrete-looking shape is recorded for documentation only: field names are not defined by the
  // contract, so an emitted DTO would be invented and consumers would start parsing it.
  const concrete = contract('full');
  concrete.errors = { shape: 'apized' };
  assert.match(generateSource(concrete), /export const errorShape = 'apized' as const;/);
  assert.doesNotMatch(generateSource(concrete), /ErrorBody|interface Apized|interface Micronaut/);

  const future = base();
  future.errors = { shape: 'rfc7807' };
  assert.match(generateSource(future), /export const errorShape = 'rfc7807' as const;/);

  const noShape = base();
  noShape.errors = {};
  expectFailure(noShape, { code: 'missing', path: 'errors.shape', message: /"shape" is missing/ });
});

test('an empty models array is valid', () => {
  const empty = base();
  empty.models = [];
  const normalized = validateContract(empty);
  assert.deepEqual(normalized.models, []);
  const output = generateSource(empty);
  assert.match(output, /export const resources = \{\} as const;/);
  assert.match(output, /export type ModelTypes = \{\};/);
  assert.match(output, /export type ResourceOperationKind = never;/);
});

test('two models may not serve the same path', () => {
  const input = contract('full');
  input.models.find(model => model.name === 'Skill').path = 'organizations';
  expectFailure(input, { code: 'inconsistent', path: /models\[\d+\]\.path/, message: /serves the same path "organizations"/ });
});

test('a model page limit may not sit below the grammar default', () => {
  const input = base();
  input.models[0].maxPageSize = 10;
  expectFailure(input, { code: 'inconsistent', path: 'models[0].maxPageSize', message: /below the grammar default of 50/ });
});

test('values rendered into comments are restricted to safe tokens', () => {
  const param = base();
  param.query.search.param = 'x */ export const pwned = 1; /*';
  expectFailure(param, { code: 'malformed', path: 'query.search.param', message: /query parameter name/ });

  const sortParam = contract('full');
  sortParam.query.sort.param = 'sort\n*/';
  expectFailure(sortParam, { code: 'malformed', path: 'query.sort.param', message: /query parameter name/ });

  const marker = contract('full');
  marker.query.sort.ascending = '> */ export const pwned = 1; /*';
  expectFailure(marker, { code: 'malformed', path: 'query.sort.ascending', message: /order marker/ });

  const selectionParam = contract('full');
  selectionParam.query.fields.param = 'fields */';
  expectFailure(selectionParam, { code: 'malformed', path: 'query.fields.param', message: /query parameter name/ });

  const shape = base();
  shape.errors = { shape: 'unspecified */ export const pwned = 1; /*' };
  expectFailure(shape, { code: 'malformed', path: 'errors.shape', message: /dialect name/ });
});
