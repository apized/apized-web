import type {
  NormalizedContract,
  NormalizedField,
  NormalizedModel,
  NormalizedOperation,
  NormalizedQuery,
} from './contract.js';
import { ContractValidationError } from './errors.js';

/** Accumulates generated lines so emission order stays readable and reviewable. */
class Lines {
  private readonly lines: string[] = [];

  push(...text: string[]): this {
    this.lines.push(...text);
    return this;
  }

  blank(): this {
    if (this.lines.length > 0 && this.lines[this.lines.length - 1] !== '') this.lines.push('');
    return this;
  }

  toString(): string {
    // A single trailing newline keeps the file stable through editors and `git diff`.
    return `${this.lines.join('\n').replace(/\n+$/, '')}\n`;
  }
}

const SCALARS: Record<string, string> = {
  string: 'string',
  uuid: 'string',
  timestamp: 'string',
  number: 'number',
  boolean: 'boolean',
  enum: 'string',
  object: 'Record<string, unknown>',
  unknown: 'unknown',
};

/** Picks the indefinite article for a model name, for generated doc comments. */
function article(name: string, sentenceStart = false): string {
  const chosen = /^[aeiou]/i.test(name) ? 'an' : 'a';
  return sentenceStart ? `${chosen[0].toUpperCase()}${chosen.slice(1)}` : chosen;
}

function camelCase(name: string): string {
  return `${name[0].toLowerCase()}${name.slice(1)}`;
}

function quote(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/[\u0000-\u001f\u007f]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `'${escaped}'`;
}

function list(values: readonly string[]): string {
  return values.map(quote).join(' | ');
}

function escapeCharacterClass(characters: string): string {
  return characters.replace(/[\\\]^[-]/g, character => `\\${character}`);
}

/**
 * The regular expression the generated guards validate a property path segment with.
 *
 * Emitted as a module constant so every helper applies one rule, and so malformed segments that a
 * template literal type cannot describe (empty, stray dots, wildcards) are rejected at runtime.
 */
const PROPERTY_SEGMENT = '/^[A-Za-z_$][A-Za-z0-9_$]*$/';

function needsPropertySegment(query: NormalizedQuery): boolean {
  return (query.search?.nested ?? false) || (query.sort?.nested ?? false) || (query.fields?.nested ?? false);
}

/**
 * Neutralises a contract value before it is interpolated into a generated comment.
 *
 * Contract strings reach `/** ... *\/` doc comments, so a value containing a comment terminator
 * would close the comment and turn the rest of the value into code. Validation restricts the values
 * that reach comment positions; this is the second layer, and it holds even when a caller hands
 * `generate` a contract that never went through validation.
 */
function commentSafe(value: string): string {
  return value
    .replace(/\*\//g, '*\\/')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Characters that terminate or confuse a search term.
 *
 * There is deliberately no `valuePattern` in the artifact: the parser finds an operator anywhere in
 * a term and splits on the separator, so the only reliable rule is "no separator, no operator
 * character". This derives that set from the grammar instead of hard-coding it.
 */
function searchUnsafeCharacters(query: NormalizedQuery): string {
  const characters = new Set<string>();
  if (query.search) {
    for (const character of query.search.separator) characters.add(character);
    for (const operator of query.search.operators) for (const character of operator) characters.add(character);
  }
  return [...characters].sort().join('');
}

function kindsOf(models: readonly NormalizedModel[]): string[] {
  const kinds = new Set<string>();
  for (const model of models) for (const operation of model.operations) kinds.add(operation.kind);
  return [...kinds].sort();
}

function localRelationTargets(models: readonly NormalizedModel[]): Set<string> {
  const targets = new Set<string>();
  for (const model of models) {
    for (const field of model.fields) {
      if (field.relation?.local) targets.add(field.relation.target);
    }
  }
  return targets;
}

function searchableFields(model: NormalizedModel): NormalizedField[] {
  return model.fields.filter(field => field.searchable);
}

function sortableFields(model: NormalizedModel): NormalizedField[] {
  return model.fields.filter(field => field.sortable);
}

function selectableFields(model: NormalizedModel): NormalizedField[] {
  // A selectable property is one that appears in the response; a relation additionally has to be
  // marked expandable. Nothing here implies filterability.
  return model.fields.filter(field => field.readable && (field.type !== 'relation' || field.expandable));
}

/** Fields that may be the first segment of a nested path. Only a relation is a traversal head. */
function relationFields(model: NormalizedModel): NormalizedField[] {
  return model.fields.filter(field => field.relation !== undefined);
}

/** Fields a `field.*` selection wildcard may be written for. */
function expandableFields(model: NormalizedModel): NormalizedField[] {
  return model.fields.filter(field => field.readable && field.expandable);
}

function isToMany(field: NormalizedField): boolean {
  return field.relation?.kind === 'oneToMany' || field.relation?.kind === 'manyToMany';
}

/** Maps a field type to the TypeScript type used in a response body. */
function responseType(field: NormalizedField, models: ReadonlySet<string>): string {
  const relation = field.relation;
  if (field.type === 'relation' && relation) {
    // A federated target is described outside this contract; do not invent a schema for it.
    const target = relation.local ? `${relation.target}Response` : 'unknown';
    return isToMany(field) ? `Array<${target}>` : target;
  }
  return scalarType(field, models);
}

/** Maps a field type to the TypeScript type used in a create or update body. */
function payloadType(field: NormalizedField, models: ReadonlySet<string> = new Set()): string {
  const relation = field.relation;
  if (field.type === 'relation' && relation) {
    const target = relation.local ? `${relation.target}Ref` : 'unknown';
    return isToMany(field) ? `Array<${target}>` : target;
  }
  // A collection of related records is written the same way a single relation is: a Ref the caller
  // may satisfy with an id. Leaving it as an object type told callers nothing about the shape.
  if (field.type === 'array' && field.itemsRef && models.has(field.itemsRef)) return `Array<${field.itemsRef}Ref>`;
  return scalarType(field, models);
}

function scalarType(field: NormalizedField, models: ReadonlySet<string> = new Set()): string {
  if (field.type === 'enum' && field.values?.length) return field.values.map(quote).join(' | ');
  if (field.type === 'array') {
    // Only name another model when that model is actually generated: the document can point at a
    // nested schema that has no route, and naming it would reference a type that does not exist.
    if (field.itemsRef && models.has(field.itemsRef)) return `Array<${field.itemsRef}Response>`;
    return `Array<${field.items ? SCALARS[field.items] : 'unknown'}>`;
  }
  if (field.type === 'relation') return 'unknown';
  return SCALARS[field.type] ?? 'unknown';
}

function property(name: string, type: string, optional: boolean): string {
  return `${name}${optional ? '?' : ''}: ${type};`;
}

/**
 * Response properties.
 *
 * A field is present only when it is readable, and it is required only when it is the `id`
 * identifier or carries `version: true`. Everything else stays optional: the artifact cannot express
 * nullability, and `requiredByDeclaredConstraint` describes creation rather than response presence.
 */
function responseProperties(model: NormalizedModel, models: ReadonlySet<string>): string[] {
  return model.fields
    .filter(field => field.readable)
    .map(field => property(field.name, responseType(field, models), field.name !== 'id' && !field.version));
}

/** Create bodies carry only writable fields, and only the declared ones are required. */
function createProperties(model: NormalizedModel, models: ReadonlySet<string>): string[] {
  return model.fields
    .filter(field => field.writable)
    .map(field => property(field.name, payloadType(field, models), !field.requiredOnCreate));
}

/**
 * Update bodies carry writable fields plus the version token, which an update has to submit.
 * Every property is optional unless the artifact declares `requiredOnUpdate`.
 */
function updateProperties(model: NormalizedModel, models: ReadonlySet<string>): string[] {
  return model.fields
    .filter(field => field.writable || field.version)
    // The version token is a precondition rather than payload: it stays optional even when the
    // artifact flags it, and a non-writable version still appears here because an update submits it.
    .map(field => property(field.name, payloadType(field, models), field.version || !field.requiredOnUpdate));
}

function hasOperation(model: NormalizedModel, kind: string): boolean {
  return model.operations.some(operation => operation.kind === kind);
}

function refType(model: NormalizedModel): string {
  const response = `${model.name}Response`;
  const id = model.fields.find(field => field.name === 'id' && field.type !== 'relation');
  if (!id) return response;
  const idType = scalarType(id);
  return idType === 'unknown' ? response : `${response} | { id: ${idType} }`;
}

function route(operation: NormalizedOperation): string {
  const overridden = operation.overridden ? `, overridden: true` : '';
  return `    { kind: ${quote(operation.kind)}, method: ${quote(operation.method)}${overridden} },`;
}

function emitOperationKind(lines: Lines, model: NormalizedModel): void {
  const kinds = model.operations.map(operation => operation.kind);
  lines.push(
    `/** Operations the server exposes for ${model.name}. */`,
    `export type ${model.name}OperationKind = ${kinds.length > 0 ? list(kinds) : 'never'};`,
    '',
  );
}

function emitResourceDescriptor(lines: Lines, model: NormalizedModel): void {
  const optional = model.maxPageSize === undefined ? [] : [`  maxPageSize: ${model.maxPageSize},`];
  lines.push(
    `/** Runtime description of the ${model.name} resource, for driving @apized/client. */`,
    `export const ${camelCase(model.name)}Resource = {`,
    `  name: ${quote(model.name)},`,
    `  path: ${quote(model.path)},`,
    ...(model.operations.length > 0 ? [`  operations: [`, ...model.operations.map(route), `  ],`] : [`  operations: [],`]),
    `  scopes: [${model.scopes.map(quote).join(', ')}],`,
    ...optional,
    `} as const satisfies ResourceDescriptor;`,
    '',
  );
}

function emitFederatedRelations(lines: Lines, model: NormalizedModel): void {
  const federated = model.fields.filter(field => field.relation && !field.relation.local);
  if (federated.length === 0) return;
  lines.push(
    `/** Relations on ${model.name} whose target is described outside this contract. */`,
    `export const ${camelCase(model.name)}FederatedRelations = [`,
  );
  for (const field of federated) {
    const federation = field.relation?.federation;
    lines.push(
      `  { field: ${quote(field.name)}, kind: ${quote(field.relation?.kind ?? '')}, target: ${quote(field.relation?.target ?? '')}, api: ${quote(federation?.api ?? '')}, type: ${quote(federation?.type ?? '')}, uri: ${quote(federation?.uri ?? '')} },`,
    );
  }
  lines.push(`] as const;`, '');
}

function emitRelationFieldName(lines: Lines, model: NormalizedModel): void {
  lines.push(
    `/** Field names ${model.name} can traverse in a nested path. Only a relation is a traversal head. */`,
    `export type ${model.name}RelationField = ${list(relationFields(model).map(field => field.name))};`,
    '',
  );
}

function emitSearch(lines: Lines, model: NormalizedModel, query: NormalizedQuery): void {
  const search = query.search;
  if (!search) return;
  const fields = searchableFields(model);
  if (fields.length === 0) return;

  const names = fields.map(field => field.name);
  // A scalar is never a traversal head, so only relation fields widen the type.
  const heads = relationFields(model).map(field => field.name);
  const nestedLanguage = search.nested && heads.length > 0;
  const nested = nestedLanguage ? ` | \`\${${model.name}RelationField}.\${string}\`` : '';
  const unsafe = searchUnsafeCharacters(query);
  const prefix = model.name;
  const fn = camelCase(model.name);
  const param = commentSafe(search.param);

  lines.push(
    `/** Property paths the server accepts in the \`${param}\` parameter for ${model.name}. */`,
    `export type ${prefix}SearchField = ${list(names)}${nested};`,
    `export interface ${prefix}SearchTerm {`,
    `  readonly field: ${prefix}SearchField;`,
    `  readonly operator: SearchOperator;`,
    `  readonly value: string | number | boolean;`,
    `}`,
    `/**`,
    ` * Builds search terms for ${model.name}, rejecting anything the contract does not allow.`,
    nestedLanguage
      ? ` * A nested path starts at a relation field. The type admits any string after the dot, and the`
      : ` * Nested paths are not representable: the contract declares query.search.nested "unsupported".`,
    nestedLanguage
      ? ` * guard additionally rejects malformed segments, so a value can typecheck and still be refused.`
      : ` * The guard accepts only the flat declared field names, matching the type.`,
    ...(nestedLanguage
      ? [
          ` * @apized/client refuses dotted search paths unless nested paths are enabled for that grammar:`,
          ` * pass \`nestedPaths: { search: true }\` to the client, or to a single list call.`,
        ]
      : []),
    ` */`,
    `export function ${fn}Search(...terms: ${prefix}SearchTerm[]): ${prefix}SearchTerm[] {`,
    `  const fields: readonly string[] = [${names.map(quote).join(', ')}];`,
    ...(nestedLanguage ? [`  const heads: readonly string[] = [${heads.map(quote).join(', ')}];`] : []),
    `  const unsafe = new RegExp(${quote(`[${escapeCharacterClass(unsafe)}]`)});`,
    `  return terms.map(term => {`,
    ...(nestedLanguage
      ? [
          `    const path = String(term.field).split('.');`,
          `    if (!path.every(segment => propertySegment.test(segment))) throw new TypeError(\`Invalid search path for ${model.name}: \${String(term.field)}\`);`,
          `    if (path.length === 1 ? !fields.includes(path[0]) : !heads.includes(path[0])) throw new TypeError(\`Unsupported search field for ${model.name}: \${String(term.field)}\`);`,
        ]
      : [`    if (!fields.includes(term.field)) throw new TypeError(\`Unsupported search field for ${model.name}: \${String(term.field)}\`);`]),
    `    if (!searchOperators.includes(term.operator)) throw new TypeError(\`Unsupported search operator: \${String(term.operator)}\`);`,
    `    if (typeof term.value !== 'string' && typeof term.value !== 'number' && typeof term.value !== 'boolean') throw new TypeError(\`Invalid search value for ${model.name}.\${term.field}\`);`,
    `    if (typeof term.value === 'number' && !Number.isFinite(term.value)) throw new TypeError(\`Invalid search value for ${model.name}.\${term.field}\`);`,
    `    const text = String(term.value);`,
    `    if (!text || unsafe.test(text)) throw new TypeError(\`Invalid search value for ${model.name}.\${term.field}: the server splits terms on \${searchSeparator} and reads operator characters anywhere in a term\`);`,
    `    return term;`,
    `  });`,
    `}`,
    '',
  );
}

function emitSort(lines: Lines, model: NormalizedModel, query: NormalizedQuery): void {
  const sort = query.sort;
  if (!sort) return;
  const fields = sortableFields(model);
  if (fields.length === 0) return;

  const names = fields.map(field => field.name);
  // A scalar is never a traversal head, so only relation fields widen the type.
  const heads = relationFields(model).map(field => field.name);
  const nestedLanguage = sort.nested && heads.length > 0;
  const nested = nestedLanguage ? ` | \`\${${model.name}RelationField}.\${string}\`` : '';
  const prefix = model.name;
  const fn = camelCase(model.name);
  const param = commentSafe(sort.param);
  const ascending = commentSafe(sort.ascending);
  const descending = commentSafe(sort.descending);

  lines.push(
    `/** Property paths the server accepts in the \`${param}\` parameter for ${model.name}. */`,
    `export type ${prefix}SortField = ${list(names)}${nested};`,
    `export interface ${prefix}SortTerm {`,
    `  readonly field: ${prefix}SortField;`,
    `  readonly direction: 'asc' | 'desc';`,
    `}`,
    `/**`,
    ` * Builds sort terms for ${model.name}. \`asc\` maps to \`${ascending}\` and \`desc\` to \`${descending}\` on the wire.`,
    nestedLanguage
      ? ` * A nested path starts at a relation field. The type admits any string after the dot, and the`
      : ` * Nested paths are not representable: the contract declares query.sort.nested "unsupported".`,
    nestedLanguage
      ? ` * guard additionally rejects malformed segments, so a value can typecheck and still be refused.`
      : ` * The guard accepts only the flat declared field names, matching the type.`,
    ...(nestedLanguage
      ? [
          ` * @apized/client refuses dotted sort paths unless nested paths are enabled for that grammar:`,
          ` * pass \`nestedPaths: { sort: true }\` to the client, or to a single list call.`,
        ]
      : []),
    ` */`,
    `export function ${fn}Sort(...terms: ${prefix}SortTerm[]): ${prefix}SortTerm[] {`,
    `  const fields: readonly string[] = [${names.map(quote).join(', ')}];`,
    ...(nestedLanguage ? [`  const heads: readonly string[] = [${heads.map(quote).join(', ')}];`] : []),
    `  return terms.map(term => {`,
    ...(nestedLanguage
      ? [
          `    const path = String(term.field).split('.');`,
          `    if (!path.every(segment => propertySegment.test(segment))) throw new TypeError(\`Invalid sort path for ${model.name}: \${String(term.field)}\`);`,
          `    if (path.length === 1 ? !fields.includes(path[0]) : !heads.includes(path[0])) throw new TypeError(\`Unsupported sort field for ${model.name}: \${String(term.field)}\`);`,
        ]
      : [`    if (!fields.includes(term.field)) throw new TypeError(\`Unsupported sort field for ${model.name}: \${String(term.field)}\`);`]),
    `    if (term.direction !== 'asc' && term.direction !== 'desc') throw new TypeError(\`Unsupported sort direction for ${model.name}: \${String(term.direction)}\`);`,
    `    return term;`,
    `  });`,
    `}`,
    '',
  );
}

function emitSelect(lines: Lines, model: NormalizedModel, query: NormalizedQuery): void {
  const selection = query.fields;
  if (!selection) return;
  const fields = selectableFields(model);
  if (fields.length === 0) return;
  const names = fields.map(field => field.name);
  // A wildcard selects everything below an expandable field; no other field can carry one.
  const wildcards = expandableFields(model).map(field => field.name);
  const nested = selection.nested && wildcards.length > 0 ? wildcards.map(name => ` | '${name}.*'`).join('') : '';
  const prefix = model.name;
  const fn = camelCase(model.name);
  const param = commentSafe(selection.param);

  lines.push(
    `/** Selections the server accepts in the \`${param}\` parameter for ${model.name}. */`,
    `export type ${prefix}Selectable = ${list(names)} | '*'${nested};`,
  );
  if (selection.nested) {
    lines.push(
      `/**`,
      ` * Serializes a \`${param}\` selection for ${model.name}.`,
      ` * A wildcard is expressible only for an expandable field. The guard additionally rejects`,
      ` * malformed segments, so a value can typecheck and still be refused.`,
      ` */`,
      `export function ${fn}Select(...fields: ${prefix}Selectable[]): string {`,
      `  if (fields.length === 0) throw new TypeError('Select at least one field for ${model.name}');`,
      `  const selectable: readonly string[] = [${names.map(quote).join(', ')}];`,
      `  const wildcards: readonly string[] = [${wildcards.map(quote).join(', ')}];`,
      `  for (const field of fields) {`,
      `    const path = String(field).split('.');`,
      `    if (path[0] === '*') {`,
      `      if (path.length !== 1) throw new TypeError(\`Unsupported nested selection for ${model.name}: \${String(field)}\`);`,
      `      continue;`,
      `    }`,
      `    if (!path.every(segment => propertySegment.test(segment) || segment === '*')) throw new TypeError(\`Invalid selection path for ${model.name}: \${String(field)}\`);`,
      `    if (!selectable.includes(path[0])) throw new TypeError(\`Unsupported selection for ${model.name}: \${String(field)}\`);`,
      `    if (path.length > 1 && (path.length !== 2 || path[1] !== '*' || !wildcards.includes(path[0]))) throw new TypeError(\`Unsupported nested selection for ${model.name}: \${String(field)}\`);`,
      `  }`,
      `  return fields.join(fieldSeparator);`,
      `}`,
      '',
    );
  } else {
    lines.push(
      `/**`,
      ` * Serializes a \`${param}\` selection for ${model.name}.`,
      ` * Nested selection is not representable: the contract declares query.fields.nested "unsupported".`,
      ` */`,
      `export function ${fn}Select(...fields: ${prefix}Selectable[]): string {`,
      `  if (fields.length === 0) throw new TypeError('Select at least one field for ${model.name}');`,
      `  const selectable: readonly string[] = [${names.map(quote).join(', ')}, '*'];`,
      `  for (const field of fields) {`,
      `    if (!selectable.includes(field)) throw new TypeError(\`Unsupported selection for ${model.name}: \${String(field)}\`);`,
      `  }`,
      `  return fields.join(fieldSeparator);`,
      `}`,
      '',
    );
  }
}

function emitModel(lines: Lines, model: NormalizedModel, contract: NormalizedContract, targets: ReadonlySet<string>, modelNames: ReadonlySet<string>): void {
  const query = contract.query;
  lines.push(`// ${model.name} (${commentSafe(model.path)})`, '');

  // The generated model set, so an array can name another model only when one is emitted for it.
  const response = responseProperties(model, modelNames);
  const hasVersionToken = model.fields.some(field => field.version);
  lines.push(
    `/**`,
    ` * ${article(model.name, true)} ${model.name} as the server returns it.`,
    // Only claim a version token when one was actually flagged. A source that cannot express it, such
    // as an OpenAPI document, leaves every field optional, and the comment must not promise otherwise.
    hasVersionToken
      ? ` * Only the id and the version token are required; everything else is optional because the`
      : ` * Only the id is required; everything else is optional because the`,
    ` * artifact cannot express nullability or guarantee that a property is present.`,
    ` */`,
    `export interface ${model.name}Response {`,
    ...(response.length > 0 ? response.map(text => `  ${text}`) : ['  // the contract marks no field readable']),
    `}`,
    '',
  );

  // A create or update body only exists when the server exposes that operation: emitting one for a
  // read-only resource would invite a request the server rejects.
  if (hasOperation(model, 'create')) {
    const create = createProperties(model, modelNames);
    lines.push(
      `/** The body accepted when creating ${article(model.name)} ${model.name}. */`,
      `export interface ${model.name}Create {`,
      ...(create.length > 0 ? create.map(text => `  ${text}`) : ['  // the contract marks no field writable']),
      `}`,
      '',
    );
  }
  if (hasOperation(model, 'update')) {
    const update = updateProperties(model, modelNames);
    lines.push(
      `/**`,
      ` * The body accepted when updating ${article(model.name)} ${model.name}.`,
      ` * Every writable property is optional unless the contract declares requiredOnUpdate.`,
      ` */`,
      `export interface ${model.name}Update {`,
      ...(update.length > 0 ? update.map(text => `  ${text}`) : ['  // the contract marks no field writable']),
      `}`,
      '',
    );
  }

  emitOperationKind(lines, model);

  const needsRelations = ((query.search?.nested ?? false) && searchableFields(model).length > 0)
    || ((query.sort?.nested ?? false) && sortableFields(model).length > 0);
  if (needsRelations && relationFields(model).length > 0) emitRelationFieldName(lines, model);

  emitSearch(lines, model, query);
  emitSort(lines, model, query);
  emitSelect(lines, model, query);
  emitFederatedRelations(lines, model);
  emitResourceDescriptor(lines, model);

  if (targets.has(model.name) || modelNames.has(model.name) && referencedByArray(contract, model.name)) {
    lines.push(
      `/** How a relation to ${model.name} may be sent on create or update. */`,
      `export type ${model.name}Ref = ${refType(model)};`,
      '',
    );
  }
}

/** Whether any model holds an array of this model, which makes it writable as a Ref. */
function referencedByArray(contract: NormalizedContract, name: string): boolean {
  return contract.models.some(model => model.fields.some(field => field.itemsRef === name));
}

function emitQueryConstants(lines: Lines, contract: NormalizedContract): void {
  const { search, sort, fields, paging } = contract.query;
  if (!search && !sort && !fields && !paging) return;

  lines.push('// Query grammar implemented by the server that emitted this contract.', '');

  if (search) {
    lines.push(
      `export const searchParam = ${quote(search.param)} as const;`,
      `export const searchSeparator = ${quote(search.separator)} as const;`,
      `export const searchOperators = [${search.operators.map(quote).join(', ')}] as const;`,
      `export type SearchOperator = (typeof searchOperators)[number];`,
      `/** Characters that terminate a term or are read as an operator, so they cannot appear in a value. */`,
      `export const searchUnsafeCharacters = ${quote(searchUnsafeCharacters(contract.query))} as const;`,
      '',
    );
  }
  if (sort) {
    lines.push(
      `export const sortParam = ${quote(sort.param)} as const;`,
      `export const sortSeparator = ${quote(sort.separator)} as const;`,
      `export const sortAscendingMarker = ${quote(sort.ascending)} as const;`,
      `export const sortDescendingMarker = ${quote(sort.descending)} as const;`,
      '',
    );
  }
  if (fields) {
    lines.push(
      `export const fieldSelectionParam = ${quote(fields.param)} as const;`,
      `export const fieldSeparator = ${quote(fields.separator)} as const;`,
      '',
    );
  }
  if (needsPropertySegment(contract.query)) {
    lines.push(
      `/** One segment of a property path, as @apized/client accepts it. */`,
      `export const propertySegment = ${PROPERTY_SEGMENT};`,
      '',
    );
  }
  if (paging) {
    lines.push(
      `export const pageParam = ${quote(paging.pageParam)} as const;`,
      `export const pageSizeParam = ${quote(paging.pageSizeParam)} as const;`,
      `/** The first page index on the wire. The generated handlers convert it to their zero-based index. */`,
      `export const pageIndexBase = ${paging.indexBase} as const;`,
      `export const defaultPageSize = ${paging.defaultPageSize} as const;`,
      ...(paging.maxPageSize === undefined ? [] : [`export const maxPageSize = ${paging.maxPageSize} as const;`]),
      '',
    );
  }
}

function emitErrorTypes(lines: Lines, contract: NormalizedContract): void {
  const errors = contract.errors;
  if (!errors) return;
  // The value is documentation only: field names are not defined by this contract, so an emitted
  // interface would be invented and consumers would start parsing it.
  lines.push(
    `/**`,
    ` * The artifact declares its error shape '${commentSafe(errors.shape)}'.`,
    ` * Recorded only: v1 leaves the effective shape unspecified and no error body is generated, because`,
    ` * the processor cannot see application exception mapping, filters or proxies. Do not parse errors`,
    ` * from this value.`,
    ` */`,
    `export const errorShape = ${quote(errors.shape)} as const;`,
    '',
  );
}

function emitPagingGuards(lines: Lines, contract: NormalizedContract): void {
  const paging = contract.query.paging;
  const hasModelLimit = contract.models.some(model => model.maxPageSize !== undefined);
  if (!paging && !hasModelLimit) return;

  if (paging) {
    lines.push(
      `/** Rejects a page below the first index the wire accepts, so page 0 is never sent. */`,
      `export function checkPage(page: number): number {`,
      `  if (!Number.isSafeInteger(page) || page < pageIndexBase) throw new RangeError(\`page must be an integer of at least \${pageIndexBase}, received \${String(page)}\`);`,
      `  return page;`,
      `}`,
      '',
    );
  }
  lines.push(
    `/** Rejects a page size the server would reject, using the limit the descriptor carries. */`,
    `export function checkPageSize(descriptor: Pick<ResourceDescriptor, 'maxPageSize'>, pageSize: number): number {`,
    `  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new RangeError(\`pageSize must be a positive integer, received \${String(pageSize)}\`);`,
    `  if (descriptor.maxPageSize !== undefined && pageSize > descriptor.maxPageSize) throw new RangeError(\`pageSize \${pageSize} exceeds the maximum of \${descriptor.maxPageSize} that the server allows\`);`,
    `  return pageSize;`,
    `}`,
    '',
  );
}

function emitAggregates(lines: Lines, contract: NormalizedContract): void {
  const models = contract.models;
  const typeOf = (model: NormalizedModel) => {
    // `never` states that the operation does not exist, instead of pretending an empty body works.
    const create = hasOperation(model, 'create') ? `${model.name}Create` : 'never';
    const update = hasOperation(model, 'update') ? `${model.name}Update` : 'never';
    return `  ${model.name}: { response: ${model.name}Response; create: ${create}; update: ${update} };`;
  };
  lines.push(
    `/** Every model in the contract, keyed by name. */`,
    ...(models.length === 0
      ? [`export const resources = {} as const;`]
      : [`export const resources = {`, ...models.map(model => `  ${model.name}: ${camelCase(model.name)}Resource,`), `} as const;`]),
    '',
    `export type ResourceName = keyof typeof resources;`,
    '',
    ...(models.length === 0
      ? [`export type ModelTypes = {};`]
      : [`export type ModelTypes = {`, ...models.map(typeOf), `};`]),
    '',
    `export type ResponseOf<Name extends ResourceName> = ModelTypes[Name]['response'];`,
    `export type CreateOf<Name extends ResourceName> = ModelTypes[Name]['create'];`,
    `export type UpdateOf<Name extends ResourceName> = ModelTypes[Name]['update'];`,
  );
}

/** Collects every top-level identifier the file emits, so a contract cannot generate a collision. */
function assertNoCollisions(contract: NormalizedContract): void {
  const seen = new Map<string, string>();
  const claim = (name: string, source: string) => {
    const existing = seen.get(name);
    if (existing) {
      throw new ContractValidationError(
        'malformed',
        'models',
        `generated identifier "${name}" is claimed by both ${existing} and ${source}; rename one of the models`,
      );
    }
    seen.set(name, source);
  };

  const globals = [
    'ResourceOperationKind', 'ResourceRoute', 'ResourceDescriptor', 'resources', 'ResourceName',
    'ModelTypes', 'ResponseOf', 'CreateOf', 'UpdateOf', 'checkPage', 'checkPageSize',
    'contractVersion', 'contractMajor', 'sourceApizedVersion', 'sourceEngine', 'errorShape',
    'searchParam',
    'searchSeparator', 'searchOperators', 'SearchOperator', 'searchUnsafeCharacters', 'sortParam',
    'sortSeparator', 'sortAscendingMarker', 'sortDescendingMarker', 'fieldSelectionParam',
    'fieldSeparator', 'propertySegment', 'pageParam', 'pageSizeParam', 'pageIndexBase', 'defaultPageSize',
    'maxPageSize',
  ];
  for (const name of globals) claim(name, 'the shared contract surface');

  for (const model of contract.models) {
    const source = `model "${model.name}"`;
    const suffixes = ['Response', 'OperationKind'];
    if (hasOperation(model, 'create')) suffixes.push('Create');
    if (hasOperation(model, 'update')) suffixes.push('Update');
    for (const suffix of suffixes) claim(`${model.name}${suffix}`, source);
    for (const suffix of ['Resource', 'Search', 'Sort', 'Select', 'FederatedRelations']) {
      claim(`${camelCase(model.name)}${suffix}`, source);
    }
  }
}

/**
 * Generates TypeScript source from a validated contract.
 *
 * Pure and deterministic: the same contract always produces byte-identical output, with no
 * timestamp, no absolute path and every collection sorted.
 */
export function generate(contract: NormalizedContract): string {
  assertNoCollisions(contract);

  const lines = new Lines();
  const kinds = kindsOf(contract.models);
  const targets = localRelationTargets(contract.models);

  lines.push(
    `// Generated by @apized/codegen from an Apized contract artifact (contractVersion '${commentSafe(contract.contractVersion)}').`,
    `// Do not edit: regenerate with \`apized-codegen --url <server> --out <this file>\` (or --contract/--openapi).`,
    '',
    `/** The contract version this file was generated from. */`,
    `export const contractVersion = ${quote(contract.contractVersion)} as const;`,
    `export const contractMajor = ${contract.major} as const;`,
  );
  if (contract.generator?.apizedVersion) {
    lines.push(`/** The Apized version that emitted the contract. */`, `export const sourceApizedVersion = ${quote(contract.generator.apizedVersion)} as const;`);
  }
  if (contract.generator?.engine) {
    lines.push(`/** The engine that emitted the contract. */`, `export const sourceEngine = ${quote(contract.generator.engine)} as const;`);
  }
  lines.blank();

  lines.push(
    `export type ResourceOperationKind = ${kinds.length > 0 ? list(kinds) : 'never'};`,
    '',
    `/** A route the generator emits: the operation kind and the verb it is served with. */`,
    `export interface ResourceRoute {`,
    `  readonly kind: ResourceOperationKind;`,
    `  readonly method: string;`,
    `  /** An extension replaced the implementation. This is not a distinct route. */`,
    `  readonly overridden?: boolean;`,
    `}`,
    '',
    `export interface ResourceDescriptor {`,
    `  readonly name: string;`,
    `  readonly path: string;`,
    `  readonly operations: readonly ResourceRoute[];`,
    `  readonly scopes: readonly string[];`,
    `  /** The page size the server accepts for this resource, when the contract states one. */`,
    `  readonly maxPageSize?: number;`,
    `}`,
    '',
  );

  emitQueryConstants(lines, contract);
  emitErrorTypes(lines, contract);
  emitPagingGuards(lines, contract);

  const modelNames = new Set(contract.models.map(model => model.name));
  for (const model of contract.models) emitModel(lines, model, contract, targets, modelNames);

  emitAggregates(lines, contract);

  return lines.toString();
}
