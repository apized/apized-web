/**
 * Focused checks on what the generator emits from individual capability statements.
 *
 * The golden files prove stability; these prove the derivation rules, including the branches no
 * checked-in fixture exercises.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSource } from '../dist/index.js';

const QUERY = {
  search: { param: 'search', separator: ',', operators: ['=', '~='], nested: 'unsupported' },
  sort: { param: 'sort', ascending: '>', descending: '<', separator: ',', nested: 'unsupported' },
  fields: { param: 'fields', separator: ',', nested: 'unsupported' },
  paging: { pageParam: 'page', pageSizeParam: 'pageSize', indexBase: 1, defaultPageSize: 50, maxPageSize: 100 },
};

function contract(models, query = QUERY) {
  return { contractVersion: '1.0', query, errors: { shape: 'unspecified' }, models };
}

function model(name, fields, overrides = {}) {
  return {
    name,
    path: name.toLowerCase(),
    controller: true,
    operations: [
      { kind: 'list', method: 'GET' },
      { kind: 'get', method: 'GET' },
      { kind: 'create', method: 'POST' },
      { kind: 'update', method: 'PUT' },
    ],
    scopes: [],
    fields,
    ...overrides,
  };
}

test('a response type requires only the identifier and the version token', () => {
  const output = generateSource(contract([
    model('Widget', [
      { name: 'id', type: 'uuid', readable: true, writable: false },
      { name: 'label', type: 'string', requiredByDeclaredConstraint: true },
      { name: 'version', type: 'number', version: true, readable: true, writable: true },
      { name: 'identifier', type: 'string' },
      { name: 'note', type: 'string' },
    ]),
  ]));
  assert.match(output, /\n {2}id: string;/, 'the identifier is always present in a response');
  assert.match(output, /\n {2}version: number;/, 'the version token is always present in a response');
  assert.match(output, /\n {2}label\?: string;/, 'requiredByDeclaredConstraint describes creation, not response presence');
  assert.match(output, /\n {2}identifier\?: string;/, 'only the field named id is treated as the identifier');
  assert.match(output, /\n {2}note\?: string;/);
  // The same field stays non-optional where the constraint does describe the body.
  assert.match(output, /export interface WidgetCreate \{\n {2}identifier\?: string;\n {2}label: string;/);
});

test('a field that is neither readable nor writable appears in no generated type', () => {
  const output = generateSource(contract([
    model('Thing', [
      { name: 'id', type: 'uuid', readable: true, writable: false },
      { name: 'name', type: 'string' },
      { name: 'internalHash', type: 'string', readable: false, writable: false },
    ]),
  ]));
  assert.doesNotMatch(output, /internalHash/, 'an unreadable, unwritable field must not leak into any type');
});

test('a fully readable model still yields a response type, and an empty body type is labelled', () => {
  const output = generateSource(contract([
    model('Audit', [{ name: 'id', type: 'uuid', readable: true, writable: false }]),
  ]));
  assert.match(output, /export interface AuditCreate \{\n  \/\/ the contract marks no field writable\n\}/);
  assert.match(output, /export interface AuditUpdate \{\n  \/\/ the contract marks no field writable\n\}/);

  const unreadable = generateSource(contract([
    model('Secret', [{ name: 'token', type: 'string', readable: false, writable: true }]),
  ]));
  assert.match(unreadable, /export interface SecretResponse \{\n  \/\/ the contract marks no field readable\n\}/);
});

test('helpers only exist when both the grammar and a capable field exist', () => {
  const noCapabilities = generateSource(contract([
    model('Plain', [{ name: 'id', type: 'uuid', readable: true, writable: false }]),
  ]));
  assert.doesNotMatch(noCapabilities, /SearchField|SortField/, 'a field with no capability emits no filter helper');
  // Selection is derived from readability alone, so it exists even without a capability flag.
  assert.match(noCapabilities, /export type PlainSelectable = 'id' \| '\*';/);
  // The grammar itself is still published: it is what the server implements, regardless of fields.
  assert.match(noCapabilities, /export const searchParam = 'search' as const;/);
  assert.match(noCapabilities, /export type SearchOperator = \(typeof searchOperators\)\[number\];/);

  const searchableOnly = generateSource(contract([
    model('Half', [{ name: 'name', type: 'string', searchable: true }]),
  ]));
  assert.match(searchableOnly, /export type HalfSearchField = 'name';/);
  assert.doesNotMatch(searchableOnly, /HalfSortField/, 'searchable does not imply sortable');
});

test('no query.fields grammar means no selection helper at all', () => {
  const output = generateSource(contract(
    [model('Thing', [{ name: 'name', type: 'string' }], {
      operations: [{ kind: 'list', method: 'GET' }],
    })],
    { search: QUERY.search, paging: QUERY.paging },
  ));
  assert.doesNotMatch(output, /Selectable|select\(/);

  const withSelection = generateSource(contract(
    [model('Thing', [{ name: 'name', type: 'string', searchable: true }])],
    { search: QUERY.search, paging: QUERY.paging },
  ));
  assert.match(withSelection, /export function thingSearch/);
  assert.doesNotMatch(withSelection, /thingSelect/);
});

test('a model without a create or update route gets no body type', () => {
  const output = generateSource(contract([
    model('Report', [{ name: 'id', type: 'uuid', readable: true, writable: false }], {
      operations: [{ kind: 'list', method: 'GET' }, { kind: 'get', method: 'GET' }],
    }),
  ]));
  assert.doesNotMatch(output, /interface ReportCreate|interface ReportUpdate/);
  assert.match(output, /Report: \{ response: ReportResponse; create: never; update: never \};/);
});

test('an overridden operation stays one route with its generated verb', () => {
  const output = generateSource(contract([
    model('Thing', [{ name: 'name', type: 'string' }], {
      operations: [
        { kind: 'list', method: 'GET' },
        { kind: 'update', method: 'PUT', overridden: true },
      ],
    }),
  ]));
  assert.match(output, /export type ThingOperationKind = 'list' \| 'update';/);
  assert.match(output, /\{ kind: 'update', method: 'PUT', overridden: true \},/);
  assert.equal(output.match(/\{ kind: /g).length, 2, 'an overridden implementation is not a second route');
});

test('scalar types map to the smallest honest TypeScript type', () => {
  const output = generateSource(contract([
    model('Shape', [
      { name: 'untypedEnum', type: 'enum' },
      { name: 'typedEnum', type: 'enum', values: ['b', 'a'] },
      { name: 'list', type: 'array' },
      { name: 'strings', type: 'array', items: 'string' },
      { name: 'blob', type: 'object' },
      { name: 'mystery', type: 'unknown' },
      { name: 'stamp', type: 'timestamp', format: 'date-time', readable: true, writable: false },
      { name: 'flag', type: 'boolean' },
      { name: 'amount', type: 'number' },
      { name: 'key', type: 'uuid', readable: true, writable: false },
    ]),
  ]));
  assert.match(output, /untypedEnum\?: string;/, 'an enum without members widens to string');
  assert.match(output, /typedEnum\?: 'a' \| 'b';/, 'enum members are emitted as a sorted union');
  assert.match(output, /list\?: Array<unknown>;/);
  assert.match(output, /strings\?: Array<string>;/);
  assert.match(output, /blob\?: Record<string, unknown>;/);
  assert.match(output, /mystery\?: unknown;/);
  assert.match(output, /stamp\?: string;/, 'a timestamp is an ISO string');
  assert.match(output, /flag\?: boolean;/);
  assert.match(output, /amount\?: number;/);
  assert.match(output, /key\?: string;/, 'a uuid is a string');
});

test('a federated relation is unknown and keeps its descriptor, never a model reference', () => {
  const output = generateSource(contract([
    model('Order', [
      { name: 'buyer', type: 'relation', relation: {
        kind: 'manyToOne',
        target: 'Customer',
        local: false,
        federation: { api: 'customers', type: 'Customer', uri: 'https://customers.test/customers' },
      } },
    ]),
  ]));
  assert.match(output, /buyer\?: unknown;/);
  assert.match(output, /export const orderFederatedRelations = \[\n  \{ field: 'buyer', kind: 'manyToOne', target: 'Customer', api: 'customers', type: 'Customer', uri: 'https:\/\/customers\.test\/customers' \},\n\] as const;/);
  assert.doesNotMatch(output, /CustomerRef|CustomerResponse/, 'no schema may be invented for a federated target');
});

test('to-many relations become arrays in responses and payloads', () => {
  const output = generateSource(contract([
    model('Team', [
      { name: 'id', type: 'uuid', readable: true, writable: false },
      { name: 'members', type: 'relation', expandable: true, relation: { kind: 'manyToMany', target: 'Member', local: true } },
    ]),
    model('Member', [
      { name: 'id', type: 'uuid', readable: true, writable: false },
      { name: 'name', type: 'string' },
    ]),
  ]));
  assert.match(output, /members\?: Array<MemberResponse>;/);
  assert.match(output, /members\?: Array<MemberRef>;/);
  assert.match(output, /export type MemberRef = MemberResponse \| \{ id: string \};/);
});
