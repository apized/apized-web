/**
 * The normalized contract the generator works against.
 *
 * These types are the validated view of the artifact described in `docs/apized-contract.md` (v1).
 * Nothing here is inferred: a capability is only `true` when the artifact states it, and an absent
 * optional block stays absent so generation can omit the corresponding helper entirely rather than
 * emitting a permissive one.
 */

export const FIELD_TYPES = [
  'string',
  'number',
  'boolean',
  'uuid',
  'timestamp',
  'enum',
  'array',
  'object',
  'relation',
  'unknown',
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

/** Item types allowed inside an `array` field. Not recursive: the artifact does not describe arrays
 * of arrays, of enums or of relations. */
export const ARRAY_ITEM_TYPES = ['string', 'number', 'boolean', 'uuid', 'timestamp', 'object', 'unknown'] as const;

export type ArrayItemType = (typeof ARRAY_ITEM_TYPES)[number];

/** The JPA association kind, which the artifact keeps because ownership matters for writes. */
export const RELATION_KINDS = ['oneToOne', 'manyToOne', 'oneToMany', 'manyToMany'] as const;

export type RelationKind = (typeof RELATION_KINDS)[number];

/** Operation kinds the artifact defines. Custom non-CRUD endpoints are out of contract in v1. */
export const OPERATION_KINDS = ['list', 'get', 'create', 'update', 'remove'] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];

/** The HTTP verb each generated operation kind is served with. */
export const OPERATION_METHODS: Record<OperationKind, string> = {
  list: 'GET',
  get: 'GET',
  create: 'POST',
  update: 'PUT',
  remove: 'DELETE',
};

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Search operators `@apized/client` can serialize. A contract operator outside this set cannot be
 * passed through the client, so it is treated as an inconsistency rather than silently emitted. */
export const SEARCH_OPERATORS = ['=', '!=', '~=', '>', '>=', '<', '<=', '<>', '<!>'] as const;

export interface NormalizedFederation {
  api: string;
  type: string;
  uri: string;
}

export interface NormalizedRelation {
  kind: RelationKind;
  target: string;
  /** `false` means the target is not a model in this contract and must not get an invented schema. */
  local: boolean;
  federation?: NormalizedFederation;
}

export interface NormalizedField {
  name: string;
  type: FieldType;
  format?: string;
  /** `true` only when the artifact states a recognised Bean Validation constraint. */
  requiredByDeclaredConstraint: boolean;
  /** Resolved: explicit `requiredOnCreate`, else `requiredByDeclaredConstraint`. */
  requiredOnCreate: boolean;
  /** Resolved: explicit `requiredOnUpdate`, never inherited from the create requirement. */
  requiredOnUpdate: boolean;
  readable: boolean;
  writable: boolean;
  version: boolean;
  searchable: boolean;
  sortable: boolean;
  expandable: boolean;
  /** Present only for `enum` fields that declare their members (additive, not in v1). */
  values?: string[];
  /** Present only for `array` fields that declare their item type. */
  items?: ArrayItemType;
  /**
   * Present when an array holds another model rather than scalars, for example a user's roles.
   * Optional and additive: without it an array of objects degrades to `Record<string, unknown>[]`,
   * which throws away the target the document declared.
   */
  itemsRef?: string;
  relation?: NormalizedRelation;
}

/** A route descriptor, not a bare name: the artifact states the generated verb per operation. */
export interface NormalizedOperation {
  kind: OperationKind;
  method: string;
  /** An extension replaced the implementation; it is not a distinct route. */
  overridden: boolean;
}

export interface NormalizedModel {
  name: string;
  /** The actually served path (`path[0]` of the derived candidates). */
  path: string;
  /** Remaining derived candidates. Never routable, so never emitted as a route. */
  declaredPaths: string[];
  controller: boolean;
  operations: NormalizedOperation[];
  scopes: string[];
  maxPageSize?: number;
  fields: NormalizedField[];
}

export interface NormalizedSearchGrammar {
  param: string;
  separator: string;
  operators: string[];
  nested: boolean;
}

export interface NormalizedSortGrammar {
  param: string;
  separator: string;
  ascending: string;
  descending: string;
  nested: boolean;
}

export interface NormalizedFieldSelectionGrammar {
  param: string;
  separator: string;
  nested: boolean;
}

export interface NormalizedPagingGrammar {
  pageParam: string;
  pageSizeParam: string;
  indexBase: number;
  defaultPageSize: number;
  /** Absent when the source states no grammar-wide cap. */
  maxPageSize?: number;
}

export interface NormalizedQuery {
  search?: NormalizedSearchGrammar;
  sort?: NormalizedSortGrammar;
  fields?: NormalizedFieldSelectionGrammar;
  paging?: NormalizedPagingGrammar;
}

export interface NormalizedErrors {
  /** `unspecified` in v1: documentation, never a parsing guarantee. */
  shape: string;
}

export interface NormalizedGenerator {
  apizedVersion?: string;
  engine?: string;
}

export interface NormalizedContract {
  contractVersion: string;
  major: number;
  generator?: NormalizedGenerator;
  query: NormalizedQuery;
  errors?: NormalizedErrors;
  models: NormalizedModel[];
}
