/**
 * OpenAPI input adapter.
 *
 * Reads the OpenAPI 3.x document a running Apized application already serves and translates it into
 * the contract artifact `validateContract` accepts, so the generator, its validation and its
 * guarantees are unchanged. Nothing here is read from Apized internals: every emitted value comes out
 * of the document, the mapping rules below are the whole of the interpretation, and anything the
 * document does not state is omitted rather than guessed.
 *
 * What the document cannot state, and which this adapter therefore never emits:
 *
 * - **Per-field query capability.** `searchable`, `sortable` and `expandable` stay `false`. The
 *   document describes a query *grammar* (the shape of a search or sort term) but never says which
 *   properties are accepted, so a `true` here would be fabrication.
 * - **Nested search and sort.** Both stay `unsupported`. The engines resolve a single relationship
 *   hop and can silently filter the wrong property, which is a fact about the server that OpenAPI has
 *   no way to express.
 * - **`query.fields`.** No selection grammar is emitted and no field is `expandable`, because the
 *   document has no vocabulary for "these properties may be selected".
 * - **Scopes.** No scope name is invented. The only scope-like statement OpenAPI can make is a
 *   required path parameter in the middle of a served route — `adverts/{advertId}/viewings` — and
 *   that becomes a declared scope parameter because it is the only vocabulary the contract has for a
 *   value the caller substitutes. A *trailing* parameter is the resource id: it is not a scope and is
 *   not part of `path`, because the client appends it.
 * - **`version`.** Never inferred, and never by name. OpenAPI has no way to say "this field is the
 *   `@Version` optimistic-lock token", and a field called `version` may be ordinary data, so it stays
 *   an ordinary writable field and appears in create and update bodies like any other. The
 *   consequence is deliberate and visible in the generated types: neither the response type nor the
 *   update type marks the token as required, because the document does not say which field it is, and
 *   a generated update therefore cannot force a caller to submit it as a precondition. Wiring that up
 *   needs a contract artifact that states it, not a guess made here.
 * - **`maxPageSize` per model.** Never emitted; the document declares no per-model page cap.
 * - **Nullability and error shape.** The contract models neither, so neither is claimed.
 */

import type { NormalizedContract } from './contract.js';
import { generate } from './generate.js';
import { validateContract } from './validate.js';

/**
 * The contract artifact as written, before validation.
 *
 * Deliberately typed loosely: `validateContract` is the only authority on the artifact's shape, and
 * the adapter must not become a second one.
 */
export type ContractArtifact = Record<string, unknown>;

/** A route the document contains that is not a model route, with the reason it was left alone. */
export interface SkippedRoute {
  path: string;
  reason: string;
}

/** Something the adapter read indirectly, stated so a reviewer can check the reading. */
export type AdapterNote = string;

export interface OpenApiAdaptation {
  /** The contract artifact, in the shape `validateContract` reads. */
  contract: ContractArtifact;
  /** Routes present in the document that were not adapted, each with a human-readable reason. */
  skipped: SkippedRoute[];
  /** How many paths the document declares, so a caller can report coverage rather than a raw count. */
  pathCount: number;
  /** Derivations that rely on a documented rule rather than on a literal value in the document. */
  notes: AdapterNote[];
}

/** Raised when the document cannot be adapted without guessing. */
export class OpenApiAdapterError extends Error {
  constructor(
    readonly location: string,
    readonly detail: string,
  ) {
    super(`Cannot adapt the OpenAPI document at ${location}: ${detail}`);
    this.name = 'OpenApiAdapterError';
  }
}

type JsonObject = Record<string, unknown>;

const CONTRACT_VERSION = '1.0';

/** `SearchOperation` member name to the operator `@apized/client` can serialize. */
const OPERATOR_WIRE: Readonly<Record<string, string>> = {
  eq: '=',
  ne: '!=',
  like: '~=',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  in: '<>',
  nin: '<!>',
};

/** The property name of the trailing path parameter that identifies a single resource. */
const ITEM_PARAMETER = 'id';

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace'] as const;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/;
const TEMPLATE_SEGMENT = /^\{([^{}]+)\}$/;

/** Every key a paginated entity collection carries. A body with a `content` array alone is not one. */
const PAGE_WRAPPER_KEYS = ['content', 'page', 'pageSize', 'total', 'totalPages'];

function fail(location: string, detail: string): never {
  throw new OpenApiAdapterError(location, detail);
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asObject(value: unknown, location: string): JsonObject {
  if (!isObject(value)) {
    fail(location, `expected an object, received ${Array.isArray(value) ? 'an array' : typeof value}`);
  }
  return value;
}

function asString(value: unknown, location: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    fail(location, `expected a non-empty string, received ${typeof value === 'string' ? 'an empty string' : typeof value}`);
  }
  return value;
}

function asInteger(value: unknown, location: string, { min }: { min: number }): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    fail(location, `expected an integer, received ${typeof value === 'number' ? String(value) : typeof value}`);
  }
  if (value < min) fail(location, `expected an integer of at least ${min}, received ${String(value)}`);
  return value;
}

/** Follows a local JSON pointer, which is the only reference form the adapter resolves. */
function resolvePointer(root: JsonObject, ref: string, location: string): unknown {
  if (!ref.startsWith('#/')) {
    fail(
      location,
      `only local references are supported, received "${ref}"; a remote reference would need network access the adapter does not have`,
    );
  }
  let current: unknown = root;
  for (const segment of ref.slice(2).split('/')) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isObject(current) || !Object.hasOwn(current, key)) {
      fail(location, `reference "${ref}" does not resolve; the document is inconsistent`);
    }
    current = (current as JsonObject)[key];
  }
  return current;
}

interface ResolvedSchema {
  /** The component name when the schema was reached through a `$ref`, else `undefined`. */
  name: string | undefined;
  schema: JsonObject;
}

/** Follows `$ref` chains to the schema object that carries the keywords. */
function resolveSchema(root: JsonObject, schema: JsonObject, location: string): ResolvedSchema {
  const seen = new Set<string>();
  let current = schema;
  let name: string | undefined;
  while (typeof current.$ref === 'string') {
    const ref = current.$ref;
    if (seen.has(ref)) fail(location, `circular reference "${ref}"`);
    seen.add(ref);
    name = ref.slice(ref.lastIndexOf('/') + 1);
    current = asObject(resolvePointer(root, ref, location), `${location} (${ref})`);
  }
  return { name, schema: current };
}

interface MergedSchema {
  /** Every property the composed schema declares, later composition levels winning over earlier ones. */
  properties: Map<string, JsonObject>;
  /** The union of every `required` list, wherever it appears in the composition. */
  required: Set<string>;
}

/**
 * Resolves `allOf` composition into one property map.
 *
 * The document composes entities as `{ type: object, required: [...], allOf: [ BaseModel, {...} ] }`:
 * the `required` list sits on the outer schema while the properties live in a branch, and the branch
 * re-declares `id` to shadow `BaseModel`'s. So branches are applied in order and the schema's own
 * keywords are applied last, while `required` is collected from every level — reading it from the
 * branches alone would drop every constraint the outer schema states.
 */
function mergeSchema(root: JsonObject, schema: JsonObject, location: string): MergedSchema {
  const merged: MergedSchema = { properties: new Map(), required: new Set() };
  collect(root, schema, location, merged, new Set());
  return merged;
}

function collect(root: JsonObject, schema: JsonObject, location: string, merged: MergedSchema, seen: Set<string>): void {
  const record = asObject(schema, location);

  const ref = record.$ref;
  if (typeof ref === 'string') {
    if (seen.has(ref)) fail(location, `circular reference "${ref}"`);
    seen.add(ref);
    const target = asObject(resolvePointer(root, ref, location), `${location} (${ref})`);
    collect(root, target, `${location} (${ref})`, merged, seen);
    // Composition may reach the same reference down two paths; only a real cycle is an error, so the
    // reference is released once its branch has been read.
    seen.delete(ref);
  }

  const branches = record.allOf;
  if (branches !== undefined) {
    if (!Array.isArray(branches)) fail(`${location}.allOf`, 'expected an array of schemas');
    for (const [index, branch] of branches.entries()) {
      collect(root, asObject(branch, `${location}.allOf[${index}]`), `${location}.allOf[${index}]`, merged, seen);
    }
  }

  const required = record.required;
  if (required !== undefined) {
    if (!Array.isArray(required)) fail(`${location}.required`, 'expected an array of property names');
    for (const name of required) merged.required.add(asString(name, `${location}.required`));
  }

  const properties = record.properties;
  if (properties !== undefined) {
    const declared = asObject(properties, `${location}.properties`);
    for (const [name, value] of Object.entries(declared)) {
      merged.properties.set(name, asObject(value, `${location}.properties.${name}`));
    }
  }
}

interface ContractFieldType {
  type: string;
  format?: string;
  values?: string[];
  items?: string;
  /** The model an array holds, when the document pointed at another component. */
  itemsRef?: string;
}

/**
 * Maps one property schema to the contract vocabulary.
 *
 * A schema name is never emitted as a type: a `$ref` is resolved to the shape behind it, and an
 * object — however it is named — becomes `object`. A format that already decided the type (`uuid`,
 * `date-time`) is not repeated as `format`, because the type states it.
 */
function mapType(root: JsonObject, schema: JsonObject, location: string, notes?: AdapterNote[]): ContractFieldType {
  const record = asObject(schema, location);

  // Picking one branch would be a guess about which shape the server sends.
  if (record.oneOf !== undefined || record.anyOf !== undefined) return { type: 'unknown' };

  if (typeof record.$ref === 'string') {
    const resolved = resolveSchema(root, record, location).schema;
    if (resolved.enum !== undefined) return mapEnum(resolved, location);
    if (resolved.allOf !== undefined) return { type: 'object' };
    if (resolved.type === 'array') return mapArray(root, resolved, location, notes);
    if (resolved.type === 'object' || resolved.properties !== undefined) return { type: 'object' };
    if (typeof resolved.type === 'string') return mapPrimitive(resolved);
    return { type: 'unknown' };
  }

  if (record.enum !== undefined) return mapEnum(record, location);
  if (record.type === 'array') return mapArray(root, record, location, notes);
  if (record.type === 'object' || record.properties !== undefined || record.additionalProperties !== undefined) {
    return { type: 'object' };
  }
  if (typeof record.type === 'string') return mapPrimitive(record);
  if (record.allOf !== undefined) return { type: 'object' };
  return { type: 'unknown' };
}

function mapPrimitive(record: JsonObject): ContractFieldType {
  const format = typeof record.format === 'string' ? record.format : undefined;
  switch (record.type) {
    case 'string':
      if (format === 'uuid') return { type: 'uuid' };
      if (format === 'date-time') return { type: 'timestamp' };
      // `date`, `email` and friends are refinements the contract does not model as types, so they
      // stay as `format` documentation instead of changing the type.
      return format === undefined ? { type: 'string' } : { type: 'string', format };
    case 'integer':
    case 'number':
      return format === undefined ? { type: 'number' } : { type: 'number', format };
    case 'boolean':
      return { type: 'boolean' };
    default:
      return { type: 'unknown' };
  }
}

/**
 * Maps an enum schema.
 *
 * The contract can only express a string enum, because generated code emits the members as a union of
 * string literals. Members are deduplicated: an enum is a set, and a repeated member would only make
 * the emitted union redundant. A member set that is not all strings is mapped to its primitive type
 * without members rather than coerced into strings.
 */
function mapEnum(record: JsonObject, location: string): ContractFieldType {
  const members = record.enum;
  if (!Array.isArray(members)) fail(`${location}.enum`, 'expected an array of members');
  if (members.length > 0 && members.every(member => typeof member === 'number')) return { type: 'number' };
  const values = [...new Set(members.filter((member): member is string => typeof member === 'string'))];
  if (values.length !== members.length) {
    fail(`${location}.enum`, 'the enum mixes string and non-string members, so it cannot be expressed as a string union');
  }
  return values.length === 0 ? { type: 'unknown' } : { type: 'enum', values };
}

/** Maps an array schema. `items` is omitted when the document does not describe the item type. */
function mapArray(root: JsonObject, record: JsonObject, location: string, notes?: AdapterNote[]): ContractFieldType {
  const items = record.items;
  if (items === undefined) return { type: 'array' };
  const itemSchema = asObject(items, `${location}.items`);
  // An array of another model keeps its target, so the generated type is `Array<RoleResponse>`
  // instead of `Array<Record<string, unknown>>`.
  if (typeof itemSchema.$ref === 'string') {
    const target = modelName(itemSchema.$ref.slice(itemSchema.$ref.lastIndexOf('/') + 1), `${location}.items`, notes);
    return { type: 'array', items: 'object', itemsRef: target };
  }
  const mapped = mapItemType(root, itemSchema, `${location}.items`);
  return mapped === undefined ? { type: 'array' } : { type: 'array', items: mapped };
}

/** Maps an array item into the narrower item vocabulary; `undefined` means "the document did not say". */
function mapItemType(root: JsonObject, schema: JsonObject, location: string): string | undefined {
  const record = asObject(schema, location);
  if (record.oneOf !== undefined || record.anyOf !== undefined) return 'unknown';
  if (typeof record.$ref === 'string') {
    const resolved = resolveSchema(root, record, location).schema;
    // An enum member is a string on the wire, and the item vocabulary has no enum entry.
    if (resolved.enum !== undefined) return 'string';
    return mapItemType(root, resolved, location);
  }
  if (record.enum !== undefined) return 'string';
  switch (record.type) {
    case 'string':
      if (record.format === 'uuid') return 'uuid';
      if (record.format === 'date-time') return 'timestamp';
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object':
      return 'object';
    case 'array':
      // Not expressible: the item vocabulary is deliberately not recursive.
      return 'unknown';
    default:
      return record.properties !== undefined ? 'object' : 'unknown';
  }
}

interface PathAnalysis {
  path: string;
  segments: string[];
  /** Operation objects keyed by lower-case method. */
  operations: Map<string, JsonObject>;
  /** Path-level parameters, which OpenAPI allows instead of repeating them per operation. */
  parameters: JsonObject[];
}

function readPaths(root: JsonObject): PathAnalysis[] {
  const paths = root.paths;
  if (paths === undefined) fail('paths', 'the document declares no paths, so there is no API surface to adapt');
  const declared = asObject(paths, 'paths');
  const analysed: PathAnalysis[] = [];
  for (const [path, value] of Object.entries(declared)) {
    const location = `paths["${path}"]`;
    const item = asObject(value, location);
    if (typeof item.$ref === 'string') {
      fail(location, 'a path item reference is not supported; inline the path item so its parameters stay readable');
    }
    if (!path.startsWith('/')) fail(location, `expected a path starting with "/", received "${path}"`);
    const operations = new Map<string, JsonObject>();
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (operation === undefined) continue;
      operations.set(method, asObject(operation, `${location}.${method}`));
    }
    const declaredParameters = item.parameters;
    if (declaredParameters !== undefined && !Array.isArray(declaredParameters)) {
      fail(`${location}.parameters`, 'expected an array of parameters');
    }
    analysed.push({
      path,
      segments: path.replace(/^\//, '').split('/'),
      operations,
      parameters: (declaredParameters ?? []).map((parameter, index) =>
        asObject(parameter, `${location}.parameters[${index}]`),
      ),
    });
  }
  return analysed;
}

/** Every parameter that applies to one operation, path-level parameters included. */
function operationParameters(path: PathAnalysis, operation: JsonObject, location: string): JsonObject[] {
  const own = operation.parameters;
  if (own !== undefined && !Array.isArray(own)) fail(`${location}.parameters`, 'expected an array of parameters');
  return [...path.parameters, ...(own ?? [])].map((parameter, index) =>
    asObject(parameter, `${location}.parameters[${index}]`),
  );
}

/** The JSON body schema of the first successful response, if the operation declares one. */
function responseSchema(operation: JsonObject, location: string): JsonObject | undefined {
  const responses = operation.responses;
  if (responses === undefined) return undefined;
  const declared = asObject(responses, `${location}.responses`);
  for (const status of Object.keys(declared).sort()) {
    if (!/^2\d\d$/.test(status)) continue;
    const response = asObject(declared[status], `${location}.responses.${status}`);
    const content = response.content;
    if (content === undefined) continue;
    const media = asObject(content, `${location}.responses.${status}.content`);
    const json = media['application/json'];
    if (json === undefined) continue;
    const body = asObject(json, `${location}.responses.${status}.content.application/json`);
    if (body.schema === undefined) continue;
    return asObject(body.schema, `${location}.responses.${status}.content.application/json.schema`);
  }
  return undefined;
}

/**
 * A paginated entity collection, recognised by its structure alone.
 *
 * This is what separates a generated list route from a custom GET that happens to sit at a literal
 * path: the marker is the envelope the document itself describes, not a schema name.
 */
function isPageWrapper(root: JsonObject, schema: JsonObject, location: string): boolean {
  const resolved = resolveSchema(root, schema, location).schema;
  const properties = resolved.properties;
  if (!isObject(properties)) return false;
  if (!PAGE_WRAPPER_KEYS.every(key => Object.hasOwn(properties, key))) return false;
  const content = properties.content;
  return isObject(content) && content.type === 'array' && content.items !== undefined;
}

interface EntitySchema {
  name: string;
  schema: JsonObject;
}

/**
 * Resolves the schema that describes the model itself.
 *
 * A page wrapper and a bare array are unwrapped, because a model's field list comes from the entity
 * rather than from the envelope it arrives in.
 */
/**
 * The JSON request body schema an operation declares, if any.
 *
 * This is the document's only statement about what a caller may send. A field that appears in a
 * response but in no request body is not writable through the generated client, even though
 * `readOnly` does not say so — that is how a route whose request body is narrower than its response
 * (a cancellation reason carried by a separate route, for example) keeps its generated bodies honest.
 */
function requestBodySchema(root: JsonObject, operation: JsonObject | undefined, location: string): JsonObject | undefined {
  if (operation === undefined) return undefined;
  const declared = operation.requestBody;
  if (declared === undefined) return undefined;
  const body = asObject(resolveSchema(root, asObject(declared, `${location}.requestBody`), `${location}.requestBody`).schema, `${location}.requestBody`);
  const content = body.content;
  if (content === undefined) return undefined;
  const media = asObject(content, `${location}.requestBody.content`);
  const json = media['application/json'];
  if (json === undefined) return undefined;
  const entry = asObject(json, `${location}.requestBody.content.application/json`);
  if (entry.schema === undefined) return undefined;
  return asObject(entry.schema, `${location}.requestBody.content.application/json.schema`);
}

function entityOf(root: JsonObject, schema: JsonObject, location: string): EntitySchema {
  const resolved = resolveSchema(root, schema, location);
  if (isPageWrapper(root, resolved.schema, location)) {
    const content = asObject(asObject(resolved.schema.properties, location).content, location);
    return entityOf(root, asObject(content.items, `${location}.content.items`), `${location}.content.items`);
  }
  if (resolved.schema.type === 'array') {
    const items = resolved.schema.items;
    if (items === undefined) fail(location, 'an array body declares no item schema, so the model cannot be resolved');
    return entityOf(root, asObject(items, `${location}.items`), `${location}.items`);
  }
  if (resolved.name === undefined) {
    fail(location, 'the model schema is inline rather than a component, so it has no stable name to generate from');
  }
  return { name: resolved.name, schema: resolved.schema };
}

/**
 * Normalises a component schema name into a model name.
 *
 * The only rewrite is dropping a trailing `Response`: the generator appends `Response` to the model
 * name itself, so a document that already says `ViewingRegistrationResponse` would otherwise generate
 * `ViewingRegistrationResponseResponse`.
 */
/**
 * Derives a usable model name from a schema name.
 *
 * Schema names are not always identifiers: a real application nests DTOs in a namespace, producing
 * names like `FinancialDtos.PaymentView`. Failing the whole document over that makes the tool useless
 * against a live server, so the last namespace segment is used and the derivation is reported. A name
 * that still cannot be an identifier stays a hard failure, because inventing one would hide a broken
 * document.
 */
function modelName(name: string, location: string, notes?: AdapterNote[]): string {
  const trimmed = name.endsWith('Response') && name.length > 'Response'.length ? name.slice(0, -'Response'.length) : name;
  if (IDENTIFIER.test(trimmed)) {
    // `Role_1` is what a document produces when it declares two schemas with the same simple name and
    // the paths happen to reference the suffixed one. It is valid, but it is almost always churn in the
    // server's schema naming rather than an intended contract name, and it silently renames every type
    // and descriptor the consumer imports.
    if (/_[0-9]+$/.test(trimmed)) {
      notes?.push(`${location}: model resolved to schema "${name}", which carries a numeric suffix. The document probably declares duplicate simple names; the generated types and descriptors will be renamed, so pin the document or stabilise the server's schema names before relying on them.`);
    }
    return trimmed;
  }
  const segments = trimmed.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  const candidate = segments.length > 0 ? segments[segments.length - 1] : '';
  if (!IDENTIFIER.test(candidate)) {
    fail(location, `"${trimmed}" is not a TypeScript identifier, so the contract cannot name a model after it`);
  }
  notes?.push(`${location}: schema name "${trimmed}" is namespaced, so the model is named "${candidate}".`);
  return candidate;
}

/** A literal-path route and the item route under it, which together describe one model. */
interface RouteGroup {
  segments: string[];
  collection?: PathAnalysis;
  item?: PathAnalysis;
}

function analyseRoutes(paths: PathAnalysis[]): { groups: RouteGroup[]; skipped: SkippedRoute[] } {
  const groups = new Map<string, RouteGroup>();
  const skipped: SkippedRoute[] = [];

  const group = (segments: string[]): RouteGroup => {
    const key = segments.join('/');
    let existing = groups.get(key);
    if (!existing) {
      existing = { segments };
      groups.set(key, existing);
    }
    return existing;
  };

  for (const analysis of paths) {
    const last = analysis.segments[analysis.segments.length - 1];
    const template = TEMPLATE_SEGMENT.exec(last);

    if (template) {
      if (template[1] !== ITEM_PARAMETER) {
        skipped.push({
          path: analysis.path,
          reason: `the trailing path parameter "{${template[1]}}" is not an item id, so this is a custom route rather than a generated item route`,
        });
        continue;
      }
      group(analysis.segments.slice(0, -1)).item = analysis;
      continue;
    }

    group(analysis.segments).collection = analysis;
  }

  return { groups: [...groups.values()].sort((left, right) => (left.segments.join('/') < right.segments.join('/') ? -1 : 1)), skipped };
}

type CollectionKind = 'list' | 'create';
type ItemKind = 'get' | 'update' | 'remove';

/** Maps the verbs on the collection route to operation kinds, reporting the ones the contract lacks. */
function collectionKinds(route: PathAnalysis | undefined, skipped: SkippedRoute[]): Map<CollectionKind, JsonObject> {
  const kinds = new Map<CollectionKind, JsonObject>();
  if (!route) return kinds;
  for (const [method, operation] of route.operations) {
    if (method === 'get') kinds.set('list', operation);
    else if (method === 'post') kinds.set('create', operation);
    else skipped.push({ path: route.path, reason: `${method.toUpperCase()} on a collection route is not one of the contract's operation kinds; ignored` });
  }
  return kinds;
}

/** Maps the verbs on the item route to operation kinds, reporting the ones the contract lacks. */
function itemKinds(route: PathAnalysis | undefined, skipped: SkippedRoute[]): Map<ItemKind, JsonObject> {
  const kinds = new Map<ItemKind, JsonObject>();
  if (!route) return kinds;
  for (const [method, operation] of route.operations) {
    if (method === 'get') kinds.set('get', operation);
    else if (method === 'put') kinds.set('update', operation);
    else if (method === 'delete') kinds.set('remove', operation);
    else skipped.push({ path: route.path, reason: `${method.toUpperCase()} on an item route is not one of the contract's operation kinds; ignored` });
  }
  return kinds;
}

interface GrammarCandidate {
  role: 'search' | 'sort' | 'index' | 'size';
  /** A stable description used to prove every route agrees on the same grammar. */
  signature: string;
  param: string;
  separator?: string;
  location: string;
  /** The resolved parameter schema, so defaults and bounds are readable once agreement is proven. */
  schema: JsonObject;
  /** `SearchOperation` or `SortDirection` members, for the search and sort roles. */
  members?: string[];
}

/**
 * Reads the separator an array parameter is serialized with.
 *
 * OpenAPI states the serialization explicitly: `style: form, explode: false` is a comma-separated
 * value, while the default `explode: true` is repeated parameters, which a single separator cannot
 * describe.
 */
function separatorOf(parameter: JsonObject, location: string): string {
  const style = typeof parameter.style === 'string' ? parameter.style : 'form';
  const explode = typeof parameter.explode === 'boolean' ? parameter.explode : style === 'form';
  if (style === 'spaceDelimited') return ' ';
  if (style === 'pipeDelimited') return '|';
  if (style !== 'form') {
    fail(location, `unsupported parameter style "${style}"; only form, spaceDelimited and pipeDelimited can be expressed as a separator`);
  }
  if (explode) {
    fail(
      location,
      'the parameter repeats itself once per value (explode defaults to true for style "form"), which the contract cannot express as a separator; set explode: false on the parameter',
    );
  }
  return ',';
}

/** The members of an enum schema, whether it is inline or behind a `$ref`. */
function enumMembers(root: JsonObject, schema: JsonObject, location: string): string[] {
  const resolved = resolveSchema(root, schema, location).schema;
  const members = resolved.enum;
  if (!Array.isArray(members) || members.length === 0) {
    fail(
      `${location}.enum`,
      'expected an enum so the wire vocabulary can be read from the document; without it the generated query helpers would have to guess',
    );
  }
  return members.map((member, index) => asString(member, `${location}.enum[${index}]`));
}

/**
 * Classifies one query parameter by the term schema it carries.
 *
 * Nothing here is matched on a hard-coded parameter name: a search parameter is recognised by
 * carrying a term with an `op`, a sort parameter by carrying a term with a `direction`, and paging by
 * carrying a plain integer.
 */
function classifyParameter(root: JsonObject, parameter: JsonObject, location: string): GrammarCandidate | undefined {
  const name = asString(parameter.name, `${location}.name`);
  const schema = asObject(parameter.schema ?? {}, `${location}.schema`);

  if (schema.type === 'array' && schema.items !== undefined) {
    const itemLocation = `${location}.schema.items`;
    const items = resolveSchema(root, asObject(schema.items, itemLocation), itemLocation).schema;
    const properties = items.properties;
    if (!isObject(properties)) return undefined;
    if (properties.op !== undefined) {
      const members = enumMembers(root, asObject(properties.op, `${itemLocation}.properties.op`), `${itemLocation}.properties.op`);
      const separator = separatorOf(parameter, location);
      return { role: 'search', signature: `${name}|${separator}|${members.join(',')}`, param: name, separator, location, schema, members };
    }
    if (properties.direction !== undefined) {
      const members = enumMembers(root, asObject(properties.direction, `${itemLocation}.properties.direction`), `${itemLocation}.properties.direction`);
      const separator = separatorOf(parameter, location);
      return { role: 'sort', signature: `${name}|${separator}|${members.join(',')}`, param: name, separator, location, schema, members };
    }
    return undefined;
  }

  if (schema.type === 'integer' || schema.type === 'number') {
    const role = /size|limit|perpage/i.test(name)
      ? 'size'
      : /^(page|pageindex|pagenumber)$/i.test(name) || /page$|index$/i.test(name)
        ? 'index'
        : undefined;
    if (role === undefined) return undefined;
    // The signature carries everything the paging grammar will state, so two routes that agree on the
    // name but differ on the default or the bound are refused rather than silently resolved to
    // whichever route happened to sort first.
    const shape = `${String(schema.default)}|${String(schema.maximum)}|${String(schema.format)}`;
    return { role, signature: `${name}|${shape}`, param: name, location, schema };
  }

  return undefined;
}

/** Chooses the one agreed candidate for a role, refusing a document whose routes disagree. */
function agree(candidates: GrammarCandidate[], role: GrammarCandidate['role']): GrammarCandidate | undefined {
  const matching = candidates.filter(candidate => candidate.role === role);
  const first = matching[0];
  if (first === undefined) return undefined;
  for (const other of matching) {
    if (other.signature !== first.signature) {
      fail(
        other.location,
        `this route declares the ${role} parameter as "${other.param}" (${other.signature}) but ${first.location} declares "${first.param}" (${first.signature}); the contract has one grammar block per role, so the application must serve one form`,
      );
    }
  }
  return first;
}

/**
 * Reads the page-size ceiling.
 *
 * A grammar-wide page cap is emitted only when the document states one via `maximum`. The live
 * document declares none, and the contract now treats an absent cap as unbounded, so the adapter
 * reports the absence instead of substituting a number — an invented ceiling would reject requests
 * the server would happily serve.
 */
function pageLimit(schema: JsonObject, location: string, notes: AdapterNote[]): number | undefined {
  const maximum = schema.maximum;
  if (maximum !== undefined) return asInteger(maximum, `${location}.schema.maximum`, { min: 1 });
  if (schema.exclusiveMaximum !== undefined) {
    fail(`${location}.schema.exclusiveMaximum`, "an exclusive maximum cannot be expressed as the contract's inclusive maxPageSize");
  }
  notes.push(
    'query.paging.maxPageSize is omitted: the document states no page cap, and the contract treats an absent cap as unbounded rather than inventing one.',
  );
  return undefined;
}

/**
 * Derives `query` from the parameters the document actually declares.
 *
 * Parameter names come from the document rather than from constants, the page index base and default
 * page size come from the schema defaults, and the operator vocabulary comes from the search-term
 * enum.
 */
function buildQuery(
  root: JsonObject,
  listRoutes: { route: PathAnalysis; operation: JsonObject }[],
  notes: AdapterNote[],
): JsonObject {
  const candidates: GrammarCandidate[] = [];
  for (const { route, operation } of listRoutes) {
    const location = `paths["${route.path}"].get`;
    for (const [index, parameter] of operationParameters(route, operation, location).entries()) {
      if (parameter.in !== 'query') continue;
      const candidate = classifyParameter(root, parameter, `${location}.parameters[${index}]`);
      if (candidate) candidates.push(candidate);
    }
  }

  const query: JsonObject = {};

  const search = agree(candidates, 'search');
  if (search) {
    const members = search.members ?? [];
    const operators = members.map(member => {
      const wire = OPERATOR_WIRE[member];
      if (wire === undefined) {
        fail(
          `${search.location}.schema.items.properties.op`,
          `the search-term enum declares the operator "${member}", which has no wire operator in the contract; refusing to guess one. Known operators: ${Object.keys(OPERATOR_WIRE).join(', ')}`,
        );
      }
      return wire;
    });
    query.search = { param: search.param, separator: search.separator, operators, nested: 'unsupported' };
    notes.push(`query.search.operators read from the search-term enum: ${members.map(member => `${member} to ${OPERATOR_WIRE[member]}`).join(', ')}`);
    notes.push('query.search.nested is "unsupported": the document cannot state nested support, and the engines resolve one hop only');
  }

  const sort = agree(candidates, 'sort');
  if (sort) {
    const members = sort.members ?? [];
    const ascending = members.find(member => /asc/i.test(member));
    const descending = members.find(member => /desc/i.test(member));
    if (members.length !== 2 || ascending === undefined || descending === undefined) {
      fail(
        `${sort.location}.schema.items.properties.direction`,
        `expected exactly two direction members with ascending and descending meanings, received ${members.join(', ') || 'none'}`,
      );
    }
    query.sort = { param: sort.param, separator: sort.separator, ascending, descending, nested: 'unsupported' };
    notes.push(`query.sort.ascending/descending read from the direction enum: ${ascending}/${descending}`);
    notes.push('query.sort.nested is "unsupported": the document cannot state nested support, and the engines resolve one hop only');
  }

  const index = agree(candidates, 'index');
  const size = agree(candidates, 'size');
  if (index || size) {
    if (!index || !size) {
      fail(
        (index ?? size)?.location ?? 'paths',
        `the document declares ${index ? 'a page index' : 'a page size'} parameter without ${index ? 'a page size' : 'a page index'}, so paging cannot be described`,
      );
    }
    const indexBase = asInteger(index.schema.default, `${index.location}.schema.default`, { min: 1 });
    const defaultPageSize = asInteger(size.schema.default, `${size.location}.schema.default`, { min: 1 });
    const maxPageSize = pageLimit(size.schema, size.location, notes);
    query.paging = { pageParam: index.param, pageSizeParam: size.param, indexBase, defaultPageSize, maxPageSize };
    notes.push(
      `query.paging index base ${indexBase} and default page size ${defaultPageSize} read from the "${index.param}" and "${size.param}" schema defaults`,
    );
  }

  if (Object.keys(query).length === 0) {
    fail('paths', 'no route declares a search, sort or paging parameter, so the query grammar cannot be described');
  }

  // `query.fields` is deliberately absent: the document has no vocabulary for a selection grammar, so
  // no field is expandable and no selection helper is generated, rather than emitting one that
  // silently narrows every response.
  return query;
}

/** Builds the served path and its scope parameters from the collection route's segments. */
function servedPath(segments: string[], location: string): { path: string; scopes: string[] } {
  const scopes: string[] = [];
  const rendered = segments.map(segment => {
    const template = TEMPLATE_SEGMENT.exec(segment);
    if (template) {
      const name = template[1];
      if (!IDENTIFIER.test(name)) {
        fail(location, `the path parameter "{${name}}" is not a TypeScript identifier, so it cannot be a scope parameter`);
      }
      if (!scopes.includes(name)) scopes.push(name);
      // The contract's placeholder form: a whole segment the client substitutes from its scope map.
      return `[${name}]`;
    }
    if (!PATH_SEGMENT.test(segment)) {
      fail(location, `the path segment "${segment}" cannot be expressed as a resource path`);
    }
    return segment;
  });
  return { path: rendered.join('/'), scopes };
}

/**
 * Whether a field can appear in a create or update body.
 *
 * `readOnly` remains authoritative. Otherwise a field is writable when at least one declared request
 * body accepts it, because the contract records one `writable` flag and create and update may differ.
 * When a route declares no request body at all, the document says nothing about sending data, so the
 * previous `readOnly`-only reading is kept and the gap is reported rather than silently narrowing every
 * field to read-only.
 */
function isWritable(name: string, schema: JsonObject, basis: WritabilityBasis | undefined, observations: WritabilityObservations): boolean {
  if (schema.readOnly === true) {
    if (basis && (basis.create?.has(name) || basis.update?.has(name))) observations.conflicts.push(name);
    return false;
  }
  if (!basis || (!basis.create && !basis.update)) return true;
  const inCreate = basis.create?.has(name) === true;
  const inUpdate = basis.update?.has(name) === true;
  if (inCreate && inUpdate) return true;
  if (inCreate || inUpdate) {
    if (basis.create && basis.update) observations.oneSided.push(name);
    return true;
  }
  observations.responseOnly.push(name);
  return false;
}

/** Collected per model so a wide response schema produces one note instead of one per field. */
interface WritabilityObservations {
  responseOnly: string[];
  oneSided: string[];
  conflicts: string[];
}

function reportWritability(basis: WritabilityBasis, observations: WritabilityObservations, notes: AdapterNote[]): void {
  if (observations.responseOnly.length > 0) {
    notes.push(`${basis.location}: ${observations.responseOnly.sort().join(', ')} appear only in responses and in no request body, so they are treated as read-only.`);
  }
  if (observations.oneSided.length > 0) {
    notes.push(`${basis.location}: ${observations.oneSided.sort().join(', ')} are accepted by only one of the create and update request bodies, so they are treated as writable.`);
  }
  if (observations.conflicts.length > 0) {
    notes.push(`${basis.location}: ${observations.conflicts.sort().join(', ')} are marked readOnly yet appear in a request body; treated as read-only.`);
  }
}

interface WritabilityBasis {
  /** Property names the create request body accepts, when the route declares one. */
  create?: Set<string>;
  /** Property names the update request body accepts, when the route declares one. */
  update?: Set<string>;
  /** `required` from the create request body, when one exists. */
  createRequired?: Set<string>;
  location: string;
}

function buildFields(root: JsonObject, entity: EntitySchema, location: string, basis?: WritabilityBasis, notes?: AdapterNote[]): JsonObject[] {
  const merged = mergeSchema(root, entity.schema, location);
  if (merged.properties.size === 0) {
    fail(location, `the schema for "${entity.name}" declares no properties, so the model would have no fields`);
  }

  const observations: WritabilityObservations = { responseOnly: [], oneSided: [], conflicts: [] };
  const fields: JsonObject[] = [];
  for (const [name, schema] of merged.properties) {
    const fieldLocation = `${location}.properties.${name}`;
    if (!IDENTIFIER.test(name)) {
      fail(fieldLocation, 'the property name is not a TypeScript identifier, so the contract cannot express it');
    }
    const mapped = mapType(root, schema, fieldLocation, notes);
    // `readOnly` is the only statement the document makes about write access, and it is read from the
    // property itself. A request body that omits a property is not a per-field statement the contract
    // can record, so it is not used here.
    const field: JsonObject = {
      name,
      type: mapped.type,
      requiredByDeclaredConstraint: basis?.createRequired?.has(name) ?? merged.required.has(name),
      readable: true,
      writable: isWritable(name, schema, basis, observations),
      // Never inferred, and never by name: OpenAPI cannot express "this is the `@Version` token", and a
      // field called `version` may be ordinary data. Claiming it would change which bodies the
      // generator emits — the token would appear in updates but leave create — so every model here
      // treats it as plain writable data and neither the response nor the update type requires it.
      version: false,
      // Capability flags stay false. The document describes the shape of a term, never which fields
      // are accepted, so any `true` here would be fabricated.
      searchable: false,
      sortable: false,
      expandable: false,
    };
    if (mapped.format !== undefined) field.format = mapped.format;
    if (mapped.values !== undefined) field.values = mapped.values;
    if (mapped.items !== undefined) field.items = mapped.items;
    if (mapped.itemsRef !== undefined) field.itemsRef = mapped.itemsRef;
    fields.push(field);
  }
  if (basis && notes) reportWritability(basis, observations, notes);
  return fields;
}

interface ModelDraft {
  name: string;
  path: string;
  scopes: string[];
  operations: { kind: string; method: string }[];
  entity: EntitySchema;
  location: string;
  basis?: WritabilityBasis;
}

/**
 * Adapts an already-parsed OpenAPI document.
 *
 * Pure: it reads the document and returns the artifact plus the routes it left alone and the
 * derivations a reviewer may want to check. It does not validate — `adaptOpenApi` does that through
 * the existing validator, which stays the only authority on whether an artifact is usable.
 */
export function adaptOpenApiDocument(document: unknown): OpenApiAdaptation {
  const root = asObject(document, 'document');
  if (typeof root.openapi !== 'string') {
    fail('openapi', 'expected an OpenAPI document with an "openapi" version string; an Apized contract artifact is read with --contract instead');
  }
  if (!root.openapi.startsWith('3.')) fail('openapi', `only OpenAPI 3.x is supported, received "${root.openapi}"`);

  const declaredPaths = readPaths(root);
  const { groups, skipped } = analyseRoutes(declaredPaths);
  const notes: AdapterNote[] = [];
  const drafts: ModelDraft[] = [];
  const listRoutes: { route: PathAnalysis; operation: JsonObject }[] = [];

  for (const group of groups) {
    const routePath = `/${group.segments.join('/')}`;
    const collection = collectionKinds(group.collection, skipped);
    const item = itemKinds(group.item, skipped);

    if (collection.size === 0 && item.size === 0) {
      skipped.push({ path: routePath, reason: 'the route declares no operation the contract can describe' });
      continue;
    }

    const listOperation = collection.get('list');
    const listLocation = `paths["${routePath}"].get`;
    const listSchema = listOperation === undefined ? undefined : responseSchema(listOperation, listLocation);

    // A custom GET can sit at a literal path too, so a group is only a model when it has an item route
    // or when its list response is the paginated envelope the document describes.
    if (item.size === 0 && (listSchema === undefined || !isPageWrapper(root, listSchema, listLocation))) {
      skipped.push({
        path: routePath,
        reason: 'the route has no item route and serves no paginated collection, so it is a custom endpoint rather than a generated model',
      });
      continue;
    }

    // The entity schema comes from the most specific route the document offers: a single-resource
    // read, then a create response, then the list body.
    const itemGet = item.get('get');
    const itemLocation = `paths["${routePath}/{${ITEM_PARAMETER}}"].get`;
    const createOperation = collection.get('create');
    const createLocation = `paths["${routePath}"].post`;
    const sources: { schema: JsonObject | undefined; location: string }[] = [
      { schema: itemGet === undefined ? undefined : responseSchema(itemGet, itemLocation), location: itemLocation },
      { schema: createOperation === undefined ? undefined : responseSchema(createOperation, createLocation), location: createLocation },
      { schema: listSchema, location: listLocation },
    ];
    const source = sources.find(candidate => candidate.schema !== undefined);
    if (source?.schema === undefined) {
      skipped.push({ path: routePath, reason: 'no response schema describes the entity, so the model has no fields to read' });
      continue;
    }
    const entity = entityOf(root, source.schema, source.location);
    const { path: served, scopes } = servedPath(group.segments, routePath);

    // What each operation accepts. A field absent from every request body is not writable, which is how
    // a response field carried by a separate custom route stays out of the generated bodies.
    const createBody = requestBodySchema(root, createOperation, createLocation);
    const updateBody = requestBodySchema(root, item.get('update'), `paths["${routePath}/{${ITEM_PARAMETER}}"].put`);
    const createProperties = createBody === undefined ? undefined : mergeSchema(root, createBody, createLocation).properties;
    const updateProperties = updateBody === undefined ? undefined : mergeSchema(root, updateBody, `paths["${routePath}/{${ITEM_PARAMETER}}"].put`).properties;
    if (createProperties === undefined && updateProperties === undefined) {
      notes.push(`${routePath}: no operation declares a request body, so write access falls back to the readOnly flags the document states.`);
    }
    const basis = createProperties === undefined && updateProperties === undefined
      ? undefined
      : {
        create: createProperties === undefined ? undefined : new Set(createProperties.keys()),
        update: updateProperties === undefined ? undefined : new Set(updateProperties.keys()),
        createRequired: createBody === undefined ? undefined : mergeSchema(root, createBody, createLocation).required,
        location: routePath,
      };

    const operations: { kind: string; method: string }[] = [];
    if (collection.has('list')) operations.push({ kind: 'list', method: 'GET' });
    if (collection.has('create')) operations.push({ kind: 'create', method: 'POST' });
    if (item.has('get')) operations.push({ kind: 'get', method: 'GET' });
    if (item.has('update')) operations.push({ kind: 'update', method: 'PUT' });
    if (item.has('remove')) operations.push({ kind: 'remove', method: 'DELETE' });

    drafts.push({
      name: modelName(entity.name, source.location, notes),
      path: served,
      scopes,
      operations,
      entity,
      location: source.location,
      basis,
    });

    if (listOperation !== undefined && group.collection !== undefined) {
      listRoutes.push({ route: group.collection, operation: listOperation });
    }
  }

  if (drafts.length === 0) {
    fail(
      'paths',
      'no route in the document describes a generated model; an OpenAPI snapshot of an Apized application normally exposes list, create, get, update and remove routes',
    );
  }

  const query = buildQuery(root, listRoutes, notes);

  const contract: ContractArtifact = {
    contractVersion: CONTRACT_VERSION,
    query,
    errors: { shape: 'unspecified' },
    models: drafts.map(draft => ({
      name: draft.name,
      path: draft.path,
      declaredPaths: [draft.path],
      controller: true,
      operations: draft.operations,
      scopes: draft.scopes,
      fields: buildFields(root, draft.entity, draft.location, draft.basis, notes),
    })),
  };

  return { contract, skipped, pathCount: declaredPaths.length, notes };
}

/** The contract artifact for an OpenAPI document, without validating it. */
export function openApiToContract(document: unknown): ContractArtifact {
  return adaptOpenApiDocument(document).contract;
}

/**
 * Adapts an OpenAPI document into the contract the generator consumes.
 *
 * The artifact goes through the existing `validateContract`, so the adapter cannot weaken or bypass a
 * guarantee the generator relies on: anything the mapping cannot express is refused by the same code
 * that refuses a hand-written artifact.
 */
export function adaptOpenApi(document: unknown): NormalizedContract {
  return validateContract(openApiToContract(document));
}

/** Adapts an OpenAPI document and generates TypeScript from it in one step. */
export function generateSourceFromOpenApi(document: unknown): string {
  return generate(adaptOpenApi(document));
}

/** The YAML parser shape the adapter accepts opportunistically. */
export interface OpenApiYamlParser {
  parse: (text: string) => unknown;
}

export interface OpenApiParseOptions {
  /**
   * A YAML parser to use when the text is not JSON. Defaults to `Bun.YAML` when the runtime provides
   * it. Passing one keeps the package free of a runtime dependency while letting a caller supply a
   * parser it already has.
   */
  yaml?: OpenApiYamlParser;
}

function defaultYamlParser(): OpenApiYamlParser | undefined {
  const candidate = (globalThis as { Bun?: { YAML?: OpenApiYamlParser } }).Bun?.YAML;
  return candidate && typeof candidate.parse === 'function' ? candidate : undefined;
}

/** The one-liner that converts a YAML snapshot to JSON without adding a dependency. */
export const YAML_CONVERSION_HINT =
  `bun -e 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.file("<spec>.yml").text()), null, 2))' > <spec>.json`;

/**
 * Parses an OpenAPI document from text.
 *
 * JSON is always supported. YAML is supported only when a parser is available, because the package
 * declares no runtime dependencies; the error names the one-liner that converts a YAML snapshot once.
 */
export function parseOpenApiText(text: string, options: OpenApiParseOptions = {}): unknown {
  const trimmed = text.trimStart();
  let jsonError: unknown;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch (cause) {
      jsonError = cause;
    }
  }
  const yaml = options.yaml ?? defaultYamlParser();
  if (!yaml) {
    const reason = jsonError === undefined ? 'the text is not JSON' : `the text is not valid JSON (${(jsonError as Error).message})`;
    throw new OpenApiAdapterError(
      'document',
      `${reason}, and no YAML parser is available in this runtime. Convert the snapshot once with \`${YAML_CONVERSION_HINT}\`, or pass a YAML parser to parseOpenApiText`,
    );
  }
  return yaml.parse(text);
}
