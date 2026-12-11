/**
 * The OpenAPI adapter, checked against the live snapshot.
 *
 * `advert.openapi.yml` is the evidence: a verbatim snapshot of what a running Apized application
 * serves. `advert.openapi.json` is the same document converted once, because the package declares no
 * runtime dependencies and JSON needs none. `advert.generated.ts` is what the adapter produces from
 * it, checked in so a reviewer can read the output and a diff shows when the mapping changes.
 *
 * Every case here goes through the shipped entry points, never around them: the adapter output is
 * validated by the same `validateContract` a hand-written artifact goes through.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OpenApiAdapterError,
  adaptOpenApi,
  adaptOpenApiDocument,
  generateSource,
  generateSourceFromOpenApi,
  openApiToContract,
  parseOpenApiText,
  validateContract,
} from '../dist/index.js';

const require = createRequire(import.meta.url);
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtures = join(packageRoot, 'test', 'fixtures', 'openapi');
const cli = join(packageRoot, 'dist', 'cli.js');

const document = () => JSON.parse(readFileSync(join(fixtures, 'advert.openapi.json'), 'utf8'));
/**
 * A hand-written probe, not a snapshot. The live document is evidence and must not be edited, so every
 * case that needs a deliberately broken or unmappable input derives from this instead.
 */
const synthetic = () => JSON.parse(readFileSync(join(fixtures, 'synthetic.openapi.json'), 'utf8'));
const golden = () => readFileSync(join(fixtures, 'advert.generated.ts'), 'utf8');
const contract = () => adaptOpenApi(document());

const model = (adapted, name) => {
  const found = adapted.models.find(candidate => candidate.name === name);
  assert.ok(found, `expected a model named ${name}, got ${adapted.models.map(candidate => candidate.name).join(', ')}`);
  return found;
};

const field = (adapted, modelName, fieldName) => {
  const found = model(adapted, modelName).fields.find(candidate => candidate.name === fieldName);
  assert.ok(found, `expected ${modelName}.${fieldName} to exist`);
  return found;
};

const ADVERT_BASE_COLUMNS = ['createdAt', 'createdBy', 'lastUpdatedAt', 'lastUpdatedBy'];

test('the live snapshot adapts into a contract, through the existing validation', () => {
  const adapted = contract();

  // The adapter returns the normalized view, which only `validateContract` produces: models sorted by
  // name and fields sorted by name. Its presence is the proof that validation ran rather than being
  // assumed.
  assert.deepEqual(adapted.models.map(candidate => candidate.name), [
    'Advert',
    'Enquiry',
    'PublicAdvert',
    'PublicArea',
    'TenantRegistration',
    'Viewing',
    'ViewingRegistration',
  ]);
  for (const candidate of adapted.models) {
    assert.deepEqual([...candidate.fields.map(entry => entry.name)].sort(), candidate.fields.map(entry => entry.name));
  }

  // Adapting twice, and validating the artifact directly, produce the same contract.
  assert.deepEqual(validateContract(openApiToContract(document())), adapted);
  assert.equal(adapted.contractVersion, '1.0');
  assert.equal(adapted.major, 1);
});

test('generation from the live snapshot matches the checked-in output', () => {
  const generated = generateSourceFromOpenApi(document());
  assert.equal(generated, golden());
  assert.equal(generateSource(openApiToContract(document())), generated, 'the CLI contract path must produce the same bytes');
  assert.ok(generated.endsWith('\n'));
});

test('reordering the document does not change the output', () => {
  const shuffled = document();
  shuffled.paths = Object.fromEntries(Object.entries(shuffled.paths).reverse());
  for (const pathItem of Object.values(shuffled.paths)) {
    for (const operation of Object.values(pathItem)) {
      if (operation.parameters) operation.parameters = [...operation.parameters].reverse();
    }
  }
  for (const schema of Object.values(shuffled.components.schemas)) {
    if (schema.properties) schema.properties = Object.fromEntries(Object.entries(schema.properties).reverse());
  }
  assert.equal(generateSourceFromOpenApi(shuffled), golden());
});

test('allOf resolves the composed BaseModel fields and the redeclared id wins', () => {
  const adapted = contract();
  const advert = model(adapted, 'Advert');

  // Inherited fields are present, not silently dropped.
  for (const name of ADVERT_BASE_COLUMNS) {
    assert.ok(advert.fields.some(entry => entry.name === name), `Advert must inherit ${name} from BaseModel`);
    assert.equal(field(adapted, 'Advert', name).writable, false, `${name} is readOnly in BaseModel`);
  }
  assert.equal(field(adapted, 'Advert', 'createdAt').type, 'timestamp');
  assert.equal(field(adapted, 'Advert', 'metadata').type, 'object');

  // `id` is declared by BaseModel and again by Advert's own branch; the later declaration wins and it
  // stays read-only either way.
  const id = field(adapted, 'Advert', 'id');
  assert.equal(id.type, 'uuid');
  assert.equal(id.readable, true);
  assert.equal(id.writable, false);
  assert.equal(advert.fields.filter(entry => entry.name === 'id').length, 1, 'a shadowed property must appear once');

  // A field named `version` is not evidence of optimistic locking, and the document says nothing, so
  // the flag stays off while the field itself remains writable data.
  const version = field(adapted, 'Advert', 'version');
  assert.equal(version.type, 'number');
  assert.equal(version.format, 'int64');
  assert.equal(version.version, false);
  assert.equal(version.writable, true);
});

test('the version token stays ordinary data, and the generated types say so', () => {
  const generated = golden();
  const response = generated.slice(generated.indexOf('export interface AdvertResponse'), generated.indexOf('/** The body accepted when creating an Advert.'));
  const update = generated.slice(generated.indexOf('export interface AdvertUpdate'), generated.indexOf('/** Operations the server exposes for Advert. */'));

  // `version: true` would add the token to updates while withholding it from create, and it would make
  // the response property required. OpenAPI cannot say which field is the `@Version` token, so none of
  // that happens: the token is ordinary data on both sides and a generated update cannot force a
  // caller to submit it as a precondition.
  assert.match(response, /^ {2}version\?: number;$/m);
  assert.match(update, /^ {2}version\?: number;$/m);
  assert.doesNotMatch(response, /^ {2}version: number;$/m);

  // Nothing in the adapter is name-driven: no field may be flagged as a version token.
  for (const candidate of contract().models) {
    for (const entry of candidate.fields) {
      assert.equal(entry.version, false, `${candidate.name}.${entry.name} must not be guessed to be an optimistic-lock token`);
    }
  }
});

test('readOnly decides writability; nothing else is read into it', () => {
  const adapted = contract();
  const advert = model(adapted, 'Advert');

  const writable = advert.fields.filter(entry => entry.writable).map(entry => entry.name);
  const readOnly = advert.fields.filter(entry => !entry.writable).map(entry => entry.name);
  assert.deepEqual(readOnly.sort(), ['createdAt', 'createdBy', 'id', 'lastUpdatedAt', 'lastUpdatedBy']);
  for (const name of readOnly) assert.equal(field(adapted, 'Advert', name).readable, true, 'a read-only field is still readable');

  // The generated bodies follow the flags: the id never reaches a create body.
  const response = golden().slice(golden().indexOf('export interface AdvertResponse'), golden().indexOf('/** The body accepted when creating an Advert.'));
  const created = golden().slice(golden().indexOf('export interface AdvertCreate'), golden().indexOf('export interface AdvertUpdate'));
  assert.match(response, /^ {2}id: string;$/m);
  assert.doesNotMatch(created, /^ {2}id[?]?:/m);
  for (const name of writable) assert.match(created, new RegExp(`^ {2}${name}\\??:`, 'm'), `${name} is writable, so a create body must offer it`);
});

test('required is collected from the outer schema and from every allOf branch', () => {
  const adapted = contract();

  // Viewing states `required` on the outer schema while its properties live in a branch, so reading
  // the branches alone would drop every constraint.
  for (const name of ['capacity', 'end', 'registrationDeadline', 'start', 'status']) {
    assert.equal(field(adapted, 'Viewing', name).requiredByDeclaredConstraint, true, `Viewing.${name} is required by the schema`);
  }
  assert.equal(field(adapted, 'Viewing', 'privateInstructions').requiredByDeclaredConstraint, false);
  // An inherited BaseModel field is not required by Viewing, so composition did not over-claim.
  assert.equal(field(adapted, 'Viewing', 'metadata').requiredByDeclaredConstraint, false);
  assert.equal(field(adapted, 'Viewing', 'start').requiredOnCreate, true);
  assert.equal(field(adapted, 'Viewing', 'start').requiredOnUpdate, false, 'a create requirement never implies an update requirement');

  // Advert declares no `required` list at all, so nothing is claimed there.
  assert.equal(model(adapted, 'Advert').fields.filter(entry => entry.requiredByDeclaredConstraint).length, 0);
  assert.equal(field(adapted, 'Enquiry', 'email').requiredByDeclaredConstraint, true);
  assert.equal(field(adapted, 'Enquiry', 'phone').requiredByDeclaredConstraint, false);
});

test('enum fields carry their members and a schema name is never used as a type', () => {
  const adapted = contract();

  const status = field(adapted, 'Viewing', 'status');
  assert.equal(status.type, 'enum');
  assert.deepEqual(status.values, ['CANCELLED', 'CLOSED', 'COMPLETED', 'DRAFT', 'FULL', 'OPEN']);

  assert.deepEqual(field(adapted, 'ViewingRegistration', 'status').values, [
    'ATTENDED',
    'CANCELLED_BY_LANDLORD',
    'CANCELLED_BY_TENANT',
    'CONFIRMED',
    'NOT_SUITABLE',
    'NO_SHOW',
    'SUITABLE',
    'WAITLISTED',
  ]);

  // A `$ref` to an object schema becomes `object`; the component name never leaks into a type.
  assert.equal(field(adapted, 'PublicAdvert', 'area').type, 'object');
  for (const candidate of adapted.models) {
    for (const entry of candidate.fields) {
      assert.ok(
        ['string', 'number', 'boolean', 'uuid', 'timestamp', 'enum', 'array', 'object', 'unknown'].includes(entry.type),
        `${candidate.name}.${entry.name} must use the contract vocabulary, not "${entry.type}"`,
      );
    }
  }
});

test('a dotted component name never becomes a generated type', () => {
  const generated = golden();
  // `PublicAdvert.PublicAreaSummary` and `PublicAdvert.PublicMedia` are real component names in the
  // snapshot. They are referenced shapes, not types: emitting one would produce an identifier that is
  // not even valid TypeScript.
  for (const name of ['PublicAdvert.PublicAreaSummary', 'PublicAdvert.PublicMedia', 'PublicAreaSummary']) {
    assert.equal(generated.includes(name), false, `${name} must not appear anywhere in the generated output`);
  }
  assert.match(generated, /^ {2}area\?: Record<string, unknown>;$/m, 'the referenced shape becomes an object');

  // Nothing else dotted leaked in either: a generated type name is a single identifier.
  for (const match of generated.matchAll(/^(?:export (?:interface|type) )(\w+)/gm)) {
    assert.match(match[1], /^[A-Za-z_$][A-Za-z0-9_$]*$/, `generated type "${match[1]}" is not a plain identifier`);
  }
});

test('array items are mapped into the item vocabulary', () => {
  const adapted = contract();

  const media = field(adapted, 'PublicAdvert', 'media');
  assert.equal(media.type, 'array');
  assert.equal(media.items, 'object', 'an array of a named component is an array of objects');

  const questions = field(adapted, 'PublicArea', 'questionsEn');
  assert.equal(questions.type, 'array');
  assert.equal(questions.items, 'string');
});

test('formats refine the type instead of replacing it', () => {
  const adapted = contract();
  // `uuid` and `date-time` decide the type, so they are not repeated as `format`.
  assert.equal(field(adapted, 'Advert', 'property').type, 'uuid');
  assert.equal(field(adapted, 'Advert', 'property').format, undefined);
  assert.equal(field(adapted, 'Advert', 'createdAt').type, 'timestamp');
  assert.equal(field(adapted, 'Advert', 'createdAt').format, undefined);
  // Other formats are documentation the contract keeps.
  assert.equal(field(adapted, 'Enquiry', 'email').format, 'email');
  assert.equal(field(adapted, 'Advert', 'availableFrom').format, 'date');
});

test('the query grammar is read from the document, not from constants', () => {
  const adapted = contract();

  assert.deepEqual(adapted.query.search, {
    param: 'search',
    separator: ',',
    operators: ['!=', '<', '<!>', '<=', '<>', '=', '>', '>=', '~='],
    nested: false,
  });
  assert.deepEqual(adapted.query.sort, {
    param: 'sort',
    separator: ',',
    ascending: 'asc',
    descending: 'desc',
    nested: false,
  });
  // No selection grammar exists in the document, so none is claimed.
  assert.equal(adapted.query.fields, undefined);
});

test('paging defaults and the page cap come from the document', () => {
  const adapted = contract();
  const paging = adapted.query.paging;

  assert.equal(paging.pageParam, 'page');
  assert.equal(paging.pageSizeParam, 'pageSize');
  assert.equal(paging.indexBase, 1, 'the index base is the schema default, not an assumption');
  assert.equal(paging.defaultPageSize, 50, 'the default page size is the schema default, not an assumption');
  // The document states no page cap, so none is emitted. An absent cap means unbounded; inventing the
  // parameter's integer-format bound would reject page sizes the server would happily serve.
  assert.equal(paging.maxPageSize, undefined);
  assert.ok(
    adaptOpenApiDocument(document()).notes.some(note => note.includes('maxPageSize is omitted')),
    'the absence of a page cap is reported rather than silently dropped',
  );

  // No per-model cap is invented either.
  for (const candidate of adapted.models) assert.equal(candidate.maxPageSize, undefined);
});

test('writability is narrowed by the declared request bodies', () => {
  const adapted = contract();
  const viewingRegistration = model(adapted, 'ViewingRegistration');
  const field = name => viewingRegistration.fields.find(candidate => candidate.name === name);

  // The response carries fields the request bodies do not accept. A generated create or update body that
  // offered them would invite writes the server ignores or rejects.
  for (const name of ['cancellationReason', 'cancelledAt', 'status', 'createdAt', 'updatedAt']) {
    const candidate = field(name);
    assert.equal(candidate.readable, true, `${name} is still readable`);
    assert.equal(candidate.writable, false, `${name} appears in no request body, so it is not writable`);
  }
  assert.equal(field('partySize').writable, true);
  assert.equal(field('partySize').requiredByDeclaredConstraint, true, 'required comes from the create body');

  // Models whose request body is the entity itself stay exact.
  const advert = model(adapted, 'Advert');
  assert.equal(advert.fields.find(candidate => candidate.name === 'title').writable, true);
  assert.equal(advert.fields.find(candidate => candidate.name === 'id').writable, false);

  const notes = adaptOpenApiDocument(document()).notes;
  assert.ok(
    notes.some(note => note.includes('appear only in responses and in no request body')),
    'the narrowed fields are reported rather than silently dropped',
  );
});

test('a route with no request body keeps the readOnly reading and says so', () => {
  const notes = adaptOpenApiDocument(document()).notes;
  assert.ok(
    notes.some(note => note.includes('no operation declares a request body')),
    'falling back to readOnly is reported, not silent',
  );
});

test('a namespaced schema name yields a usable model name instead of failing', () => {
  // A real application nests its DTOs, so a schema is named `FinancialDtos.PaymentView`. Failing the
  // whole document over that made the tool unusable against a live server.
  const document = {
    openapi: '3.0.1',
    info: { title: 'Namespaced', version: '0.0.1' },
    paths: {
      '/payments': {
        get: {
          parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50 } },
          ],
          responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/FinancialDtos.PaymentViewPage' } } } } },
        },
        post: {
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/FinancialDtos.PaymentView' } } } },
          responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/FinancialDtos.PaymentView' } } } } },
        },
      },
      '/payments/{id}': {
        get: {
          responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/FinancialDtos.PaymentView' } } } } },
        },
      },
    },
    components: {
      schemas: {
        'FinancialDtos.PaymentView': { type: 'object', properties: { id: { type: 'string', format: 'uuid', readOnly: true }, amount: { type: 'number' } } },
        'FinancialDtos.PaymentViewPage': {
          type: 'object',
          properties: {
            content: { type: 'array', items: { $ref: '#/components/schemas/FinancialDtos.PaymentView' } },
            page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' },
          },
        },
      },
    },
  };

  const contract = adaptOpenApi(document);
  const names = contract.models.map(model => model.name);
  assert.ok(names.includes('PaymentView'), `expected a PaymentView model, got ${names.join(', ')}`);
  assert.ok(
    adaptOpenApiDocument(document).notes.some(note => note.includes('namespaced') && note.includes('PaymentView')),
    'the rename is reported rather than silent',
  );
  const generated = generateSourceFromOpenApi(document);
  assert.match(generated, /export interface PaymentViewResponse/);
  assert.doesNotMatch(generated, /FinancialDtos/, 'the namespaced name never reaches the output');
});

test('an array of another model keeps its target instead of degrading to an object', () => {
  const ref = name => `#/components/schemas/${name}`;
  const json = schema => ({ content: { 'application/json': { schema } } });
  const document = {
    openapi: '3.0.1',
    info: { title: 'Arrays', version: '0.0.1' },
    paths: {
      '/users': {
        get: {
          parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50 } },
          ],
          responses: { 200: json({ $ref: ref('Page_User_') }) },
        },
        post: {
          requestBody: json({ $ref: ref('User') }),
          responses: { 200: json({ $ref: ref('User') }) },
        },
      },
      '/users/{id}': { get: { responses: { 200: json({ $ref: ref('User') }) } } },
      '/roles': {
        get: {
          parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50 } },
          ],
          responses: { 200: json({ $ref: ref('Page_Role_') }) },
        },
      },
      '/roles/{id}': { get: { responses: { 200: json({ $ref: ref('Role') }) } } },
    },
    components: {
      schemas: {
        User: { type: 'object', properties: { id: { type: 'string', format: 'uuid', readOnly: true }, roles: { type: 'array', items: { $ref: ref('Role') } } } },
        Role: { type: 'object', properties: { id: { type: 'string', format: 'uuid', readOnly: true }, name: { type: 'string' } } },
        Page_User_: { type: 'object', properties: { content: { type: 'array', items: { $ref: ref('User') } }, page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } } },
        Page_Role_: { type: 'object', properties: { content: { type: 'array', items: { $ref: ref('Role') } }, page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } } },
      },
    },
  };

  const generated = generateSourceFromOpenApi(document);
  assert.match(generated, /roles\?: Array<RoleResponse>;/, 'an array of a generated model keeps its target');
  // The write side has to say something too, or a caller is told nothing about a body it must build.
  assert.match(generated, /export type RoleRef = RoleResponse \| \{ id: string \};/, 'an array-only target still gets a Ref');
  assert.match(generated, /roles\?: Array<RoleRef>;/, 'a collection in a create or update body is a Ref array');
  // A nested schema with no route cannot be named, so it must fall back rather than reference a type
  // that is never emitted — the live advert document does exactly this with PublicAdvert.media.
  assert.doesNotMatch(generated, /ResponseResponse/);
});

test('a numeric schema suffix is reported, because it silently renames what consumers import', () => {
  const ref = name => `#/components/schemas/${name}`;
  const json = schema => ({ content: { 'application/json': { schema } } });
  // A real document grew `Role` and `Role_1` and pointed its paths at the suffixed one, which renamed
  // every generated type and descriptor without any API change.
  const document = {
    openapi: '3.0.1',
    info: { title: 'Duplicates', version: '0.0.1' },
    paths: {
      '/roles': {
        get: {
          parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50 } },
          ],
          responses: { 200: json({ $ref: ref('Page_Role_') }) },
        },
      },
      '/roles/{id}': { get: { responses: { 200: json({ $ref: ref('Role_1') }) } } },
    },
    components: {
      schemas: {
        Role: { type: 'object', properties: { id: { type: 'string', format: 'uuid', readOnly: true } } },
        Role_1: { type: 'object', properties: { id: { type: 'string', format: 'uuid', readOnly: true }, name: { type: 'string' } } },
        Page_Role_: { type: 'object', properties: { content: { type: 'array', items: { $ref: ref('Role_1') } }, page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } } },
      },
    },
  };

  const adapted = adaptOpenApiDocument(document);
  assert.ok(
    adapted.notes.some(note => note.includes('numeric suffix') && note.includes('Role_1')),
    `expected a numeric-suffix note, got: ${adapted.notes.join(' | ')}`,
  );
  // Reported, not silently corrected: the document said Role_1, so Role_1 is what is generated.
  assert.ok(adapted.contract.models.some(model => model.name === 'Role_1'));
});

test('capabilities are never claimed and no query helper is generated', () => {
  const adapted = contract();
  for (const candidate of adapted.models) {
    for (const entry of candidate.fields) {
      assert.equal(entry.searchable, false, `${candidate.name}.${entry.name} cannot be shown to be searchable`);
      assert.equal(entry.sortable, false, `${candidate.name}.${entry.name} cannot be shown to be sortable`);
      assert.equal(entry.expandable, false, `${candidate.name}.${entry.name} cannot be shown to be expandable`);
    }
  }
  const generated = golden();
  assert.doesNotMatch(generated, /SearchField =/, 'no model may gain a search helper the document does not support');
  assert.doesNotMatch(generated, /SortField =/);
  assert.doesNotMatch(generated, /Selectable =/);
  assert.doesNotMatch(generated, /function \w+Search\(/);
});

test('the collection route becomes the path and the item id never appears in it', () => {
  const adapted = contract();

  const advert = model(adapted, 'Advert');
  assert.equal(advert.path, 'adverts');
  assert.deepEqual(advert.declaredPaths, ['adverts']);
  assert.deepEqual(advert.scopes, []);
  assert.deepEqual(advert.operations.map(operation => operation.kind), ['create', 'get', 'list', 'remove', 'update']);
  assert.deepEqual(advert.operations.map(operation => operation.method).sort(), ['DELETE', 'GET', 'GET', 'POST', 'PUT']);

  // A parent path parameter is the only scope-like statement the document makes, and it is kept as a
  // scope parameter because that is the only way the client can substitute it.
  const viewing = model(adapted, 'Viewing');
  assert.equal(viewing.path, 'adverts/[advertId]/viewings');
  assert.deepEqual(viewing.scopes, ['advertId']);
  assert.deepEqual(viewing.operations.map(operation => operation.kind), ['create', 'get', 'list', 'update']);

  const registration = model(adapted, 'TenantRegistration');
  assert.equal(registration.path, 'adverts/[advertId]/viewings/[viewingId]/tenantRegistrations');
  assert.deepEqual(registration.scopes, ['advertId', 'viewingId']);
  assert.deepEqual(registration.operations.map(operation => operation.kind), ['get', 'list', 'update']);

  // A flat resource keeps an empty scope list rather than gaining an invented one.
  assert.deepEqual(model(adapted, 'ViewingRegistration').scopes, []);
  assert.equal(model(adapted, 'ViewingRegistration').path, 'viewing-registrations');
});

test('custom routes are reported rather than turned into models', () => {
  const { contract: artifact, skipped } = adaptOpenApiDocument(document());
  const reported = skipped.map(entry => entry.path);

  for (const path of [
    '/public/adverts/{slug}',
    '/public/adverts/pages/{locale}/{slug}',
    '/public/adverts/sitemap.xml',
    '/public/areas/sitemap.xml',
    '/public/adverts/{slug}/enquiries',
    '/public/adverts/{slug}/viewings',
    '/viewing-registrations/{id}/arrival',
    '/adverts/{advertId}/viewings/{viewingId}/cancellation',
    '/adverts/{advertId}/viewings/{viewingId}/tenantRegistrations/{registrationId}/cancellation',
  ]) {
    assert.ok(reported.includes(path), `${path} is a custom route and must be reported as skipped`);
  }
  for (const entry of skipped) assert.ok(entry.reason.length > 0, 'a skipped route must say why');

  const names = artifact.models.map(entry => entry.name);
  for (const absent of ['PublicViewingSession', 'ArrivalDetails', 'PublicEnquiryReceipt', 'PublicEnquiryRequest', 'SearchTerm', 'SortTerm', 'Page_Advert_']) {
    assert.equal(names.includes(absent), false, `${absent} is not a generated model`);
  }
  assert.equal(artifact.errors.shape, 'unspecified');
  assert.equal(artifact.generator, undefined, 'the document states no Apized version or engine, so none is claimed');
});

test('an operator name with no wire operator fails loudly', () => {
  // Synthetic probe, not the snapshot: the live document's enum maps completely, so this refusal can
  // only be exercised by an input that is deliberately wrong.
  const mutated = synthetic();
  mutated.components.schemas.SearchOperation.enum = [...mutated.components.schemas.SearchOperation.enum, 'regex'];
  assert.throws(
    () => adaptOpenApi(mutated),
    (error) => {
      assert.ok(error instanceof OpenApiAdapterError);
      assert.match(error.message, /declares the operator "regex"/);
      assert.match(error.message, /refusing to guess/);
      return true;
    },
  );
});

test('a missing page default fails loudly instead of assuming one', () => {
  const mutated = synthetic();
  for (const path of ['/widgets', '/gadgets']) {
    delete mutated.paths[path].get.parameters.find(parameter => parameter.name === 'page').schema.default;
  }
  assert.throws(
    () => adaptOpenApi(mutated),
    (error) => {
      assert.ok(error instanceof OpenApiAdapterError);
      assert.match(error.message, /schema\.default/);
      return true;
    },
  );
});

test('routes that disagree about the paging defaults are refused', () => {
  const mutated = synthetic();
  mutated.paths['/gadgets'].get.parameters.find(parameter => parameter.name === 'pageSize').schema.default = 100;
  assert.throws(() => adaptOpenApi(mutated), /the contract has one grammar block per role/);
});

test('routes that disagree about a query parameter are refused', () => {
  const mutated = synthetic();
  mutated.paths['/gadgets'].get.parameters.find(parameter => parameter.name === 'search').name = 'q';
  assert.throws(
    () => adaptOpenApi(mutated),
    (error) => {
      assert.ok(error instanceof OpenApiAdapterError);
      assert.match(error.message, /declares the search parameter as/);
      assert.match(error.message, /the contract has one grammar block per role/);
      return true;
    },
  );
});

test('the synthetic probe adapts, so the refusal cases above are failing for the reason claimed', () => {
  const adapted = adaptOpenApi(synthetic());
  assert.deepEqual(adapted.models.map(candidate => candidate.name), ['Gadget', 'Widget']);
  assert.equal(adapted.query.paging.defaultPageSize, 20, 'the probe declares its own defaults');
  // A POST action under an item path stays a custom route even in a minimal document.
  assert.deepEqual(adaptOpenApiDocument(synthetic()).skipped.map(entry => entry.path), ['/widgets/{id}/sparkle']);
});

test('a document with no usable model route is the one case that fails outright', () => {
  const emptied = synthetic();
  emptied.paths = {};
  assert.throws(() => adaptOpenApi(emptied), /no route in the document describes a generated model/);
});

test('text input reads JSON always, and YAML only with a parser', () => {
  assert.deepEqual(parseOpenApiText('{"openapi":"3.0.1"}'), { openapi: '3.0.1' });

  assert.throws(
    () => parseOpenApiText('openapi: 3.0.1\n'),
    (error) => {
      assert.ok(error instanceof OpenApiAdapterError);
      assert.match(error.message, /no YAML parser is available/);
      assert.match(error.message, /bun -e/, 'the error must name the dependency-free conversion');
      return true;
    },
  );

  // An opportunistic parser keeps the package dependency-free while still accepting YAML.
  const parsed = parseOpenApiText('openapi: 3.0.1\n', { yaml: { parse: () => ({ openapi: '3.0.1', paths: {} }) } });
  assert.deepEqual(parsed, { openapi: '3.0.1', paths: {} });
});

test('a contract artifact is not accepted as an OpenAPI document', () => {
  assert.throws(() => adaptOpenApi({ contractVersion: '1.0', models: [] }), /expected an OpenAPI document/);
});

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: packageRoot });
}

test('the CLI generates from an OpenAPI document and reports what it left out', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'apized-openapi-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  const result = runCli(['--openapi', join(fixtures, 'advert.openapi.json'), '--stdout']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, golden());
  assert.match(result.stderr, /Skipped \/public\/adverts\/\{slug\}:/);
  assert.match(result.stderr, /Note: query\.paging index base 1 and default page size 50/);

  const out = join(directory, 'advert.ts');
  const write = runCli(['--openapi', join(fixtures, 'advert.openapi.json'), '--out', out]);
  assert.equal(write.status, 0, write.stderr);
  assert.equal(write.stdout, '');
  assert.equal(readFileSync(out, 'utf8'), golden());
});

test('the CLI refuses both inputs at once, and reports a YAML snapshot it cannot parse', () => {
  const both = runCli(['--contract', join(packageRoot, 'test/fixtures/minimal.contract.json'), '--openapi', join(fixtures, 'advert.openapi.json'), '--stdout']);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /exactly one of --contract, --openapi or --url/);

  // YAML is the format a Micronaut application actually serves, so the CLI carries a parser rather
  // than making every caller convert it first. Reading the snapshot directly must match the JSON
  // conversion exactly.
  const yaml = runCli(['--openapi', join(fixtures, 'advert.openapi.yml'), '--stdout']);
  assert.equal(yaml.status, 0, yaml.stderr);
  assert.equal(yaml.stdout, golden());
});

test('the generated OpenAPI output compiles as strict TypeScript', () => {
  let compiler;
  try {
    compiler = require.resolve('typescript/bin/tsc');
  } catch (cause) {
    throw new Error(`Cannot resolve typescript/bin/tsc, so the generated types cannot be typechecked: ${cause.message}`);
  }
  const result = spawnSync(
    process.execPath,
    [compiler, '--noEmit', '--strict', '--exactOptionalPropertyTypes', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', join(fixtures, 'advert.generated.ts')],
    { encoding: 'utf8', cwd: packageRoot },
  );
  assert.equal(result.status, 0, `expected the generated types to compile:\n${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.trim(), '', 'no compiler warnings are expected');
});
