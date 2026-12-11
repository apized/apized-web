/**
 * Executes the generated modules, not just their types.
 *
 * A type that promises something the emitted guard refuses is the defect this file exists to catch:
 * the generated fixture is compiled to ESM and imported, then every helper is called.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

function compileToEsm() {
  let compiler;
  try {
    compiler = require.resolve('typescript/bin/tsc');
  } catch (cause) {
    throw new Error(`Cannot resolve typescript/bin/tsc, so the generated helpers cannot be executed: ${cause.message}`);
  }
  const outDir = mkdtempSync(join(tmpdir(), 'apized-codegen-runtime-'));
  const files = ['minimal', 'full', 'nested', 'empty'].map(name => join(fixtures, `${name}.generated.ts`));
  const result = spawnSync(
    process.execPath,
    [
      compiler,
      '--target', 'ES2022',
      '--module', 'ESNext',
      '--moduleResolution', 'bundler',
      '--strict',
      '--outDir', outDir,
      ...files,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `compiling the generated fixtures failed:\n${result.stdout}${result.stderr}`);
  // The emitted files are plain `.js` in a directory with no package metadata, so declare the module
  // type before importing them.
  writeFileSync(join(outDir, 'package.json'), `${JSON.stringify({ type: 'module' }, null, 2)}\n`);
  return outDir;
}

const outDir = compileToEsm();
after(() => rmSync(outDir, { recursive: true, force: true }));

const load = async name => import(pathToFileURL(join(outDir, `${name}.generated.js`)).href);
const nested = await load('nested');
const full = await load('full');
const minimal = await load('minimal');
const empty = await load('empty');

/** Asserts that the call throws a TypeError, and returns the message for inspection. */
function rejects(run, pattern) {
  let thrown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, 'expected the call to throw');
  assert.ok(thrown instanceof TypeError, `expected a TypeError, received ${thrown.constructor.name}: ${thrown.message}`);
  assert.match(thrown.message, pattern);
  return thrown;
}

// --- nested: "supported" means the guard accepts what the type accepts ------------

test('a nested search term is accepted and returned unchanged', () => {
  const term = { field: 'assignee.email', operator: '=', value: 'ada@example.test' };
  const [returned] = nested.ticketSearch(term);
  assert.deepEqual(returned, term, 'the helper must return the term it accepted');

  // Several terms in one call, mixing flat and nested, keep their order.
  const terms = nested.ticketSearch(
    { field: 'subject', operator: '=', value: 'Broken' },
    { field: 'assignee.email', operator: '~=', value: 'ada' },
  );
  assert.deepEqual(terms.map(entry => entry.field), ['subject', 'assignee.email']);

  // A deeper path stays expressible: `${FieldName}.${string}` admits any number of segments,
  // which is the same language @apized/client accepts for a property path.
  const deep = nested.ticketSearch({ field: 'assignee.manager.email', operator: '=', value: 'x' });
  assert.equal(deep[0].field, 'assignee.manager.email');
});

test('a nested sort term is accepted and returned unchanged', () => {
  const term = { field: 'assignee.email', direction: 'desc' };
  const [returned] = nested.ticketSort(term);
  assert.deepEqual(returned, term);
  assert.equal(nested.ticketSort({ field: 'subject', direction: 'asc' })[0].field, 'subject');
});

test('nested paths reject empty segments, stray dots and unknown heads', () => {
  for (const field of ['.subject', 'subject.', 'assignee..email', 'assignee.email.', '.assignee.email', '*', '*.name', 'subject.*']) {
    rejects(() => nested.ticketSearch({ field, operator: '=', value: 'x' }), /Invalid search path for Ticket/);
    rejects(() => nested.ticketSort({ field, direction: 'asc' }), /Invalid sort path for Ticket/);
  }
  // An identifier-shaped but undeclared head is refused; the head must be a declared property.
  rejects(() => nested.ticketSearch({ field: 'unknown.email', operator: '=', value: 'x' }), /Unsupported search field for Ticket/);
  rejects(() => nested.ticketSort({ field: 'unknown.email', direction: 'asc' }), /Unsupported sort field for Ticket/);
  // A flat path must still be a searchable/sortable field, not merely declared.
  rejects(() => nested.ticketSearch({ field: 'assignee', operator: '=', value: 'x' }), /Unsupported search field for Ticket/);
  rejects(() => nested.ticketSort({ field: 'version', direction: 'asc' }), /Unsupported sort field for Ticket/);

  // A scalar is never a traversal head, so its sub-paths are refused as well as untyped.
  rejects(() => nested.ticketSearch({ field: 'subject.first', operator: '=', value: 'x' }), /Unsupported search field for Ticket/);
  rejects(() => nested.ticketSort({ field: 'subject.first', direction: 'asc' }), /Unsupported sort field for Ticket/);

  // Person declares no relation, so no nested path exists for it at all.
  rejects(() => nested.personSearch({ field: 'id.name', operator: '=', value: 'x' }), /Unsupported search field for Person/);
  rejects(() => nested.personSort({ field: 'id.email', direction: 'asc' }), /Unsupported sort field for Person/);
});

test('nested selection accepts exactly field, field.* and the wildcard', () => {
  assert.equal(nested.ticketSelect('subject'), 'subject');
  assert.equal(nested.ticketSelect('assignee.*'), 'assignee.*');
  assert.equal(nested.ticketSelect('assignee.*', '*', 'subject'), 'assignee.*|*|subject');
  assert.equal(nested.ticketSelect('*'), '*');

  for (const field of ['assignee.email', 'assignee.', '.assignee', 'assignee..id', '*.*', 'unknown', 'unknown.*']) {
    rejects(() => nested.ticketSelect(field), /selection .*for Ticket/);
  }
  // A wildcard is only expressible for an expandable field: `subject` is a scalar.
  rejects(() => nested.ticketSelect('subject.*'), /Unsupported nested selection for Ticket/);
  rejects(() => nested.ticketSelect(), /Select at least one field for Ticket/);
});

// --- flat fixtures: the unsupported side must stay narrow ------------------------

test('a dotted field is still refused when the contract says nested is unsupported', () => {
  rejects(() => full.employeeSearch({ field: 'organization.name', operator: '=', value: 'Acme' }), /Unsupported search field for Employee/);
  rejects(() => full.employeeSort({ field: 'organization.name', direction: 'asc' }), /Unsupported sort field for Employee/);
  rejects(() => minimal.noteSearch({ field: 'body.category', operator: '=', value: 'x' }), /Unsupported search field for Note/);

  // The flat language keeps working.
  assert.equal(full.employeeSearch({ field: 'name', operator: '=', value: 'Ada' })[0].field, 'name');
  assert.equal(full.employeeSort({ field: 'salary', direction: 'desc' })[0].field, 'salary');
  assert.equal(minimal.noteSearch({ field: 'title', operator: '~=', value: 'notes' })[0].field, 'title');
});

test('flat selection refuses nesting, and only offers selectable properties', () => {
  assert.equal(full.employeeSelect('name', 'organization.*'), 'name,organization.*');
  assert.equal(full.employeeSelect('*'), '*');
  rejects(() => full.employeeSelect('skills.*'), /selection .*for Employee/);
  rejects(() => full.employeeSelect('name.first'), /selection .*for Employee/);
  rejects(() => full.employeeSelect('salary.*'), /Unsupported nested selection for Employee/);
  rejects(() => full.employeeSelect('metadata.*'), /Unsupported nested selection for Employee/);
  assert.equal(full.employeeSelect('manager.*', 'organization.*'), 'manager.*,organization.*');
});

test('search values are rejected on the characters the grammar cannot carry', () => {
  rejects(() => minimal.noteSearch({ field: 'title', operator: '=', value: 'a,b' }), /Invalid search value for Note/);
  rejects(() => minimal.noteSearch({ field: 'title', operator: '=', value: 'a=b' }), /Invalid search value for Note/);
  rejects(() => minimal.noteSearch({ field: 'title', operator: '=', value: '' }), /Invalid search value for Note/);
  rejects(() => minimal.noteSearch({ field: 'title', operator: '~', value: 'x' }), /Unsupported search operator/);
  // The nested grammar has its own separator and operator set.
  rejects(() => nested.ticketSearch({ field: 'subject', operator: '=', value: 'a|b' }), /Invalid search value for Ticket/);
  assert.equal(nested.ticketSearch({ field: 'subject', operator: '=', value: 'a,b' })[0].value, 'a,b');
});

// --- paging and descriptors ------------------------------------------------------

test('paging helpers refuse page 0 and honour the per-resource maximum', () => {
  assert.equal(full.checkPage(1), 1);
  assert.equal(full.checkPage(7), 7);
  assert.throws(() => full.checkPage(0), RangeError);
  assert.throws(() => full.checkPage(-1), RangeError);
  assert.throws(() => full.checkPage(1.5), RangeError);

  assert.equal(full.checkPageSize(full.resources.Employee, 50), 50);
  assert.throws(() => full.checkPageSize(full.resources.Employee, 51), RangeError);
  assert.throws(() => full.checkPageSize(full.resources.Employee, 0), RangeError);
  assert.equal(full.pageIndexBase, 1);
  assert.equal(full.defaultPageSize, 50);
});

test('a contract with no models still yields a usable module', () => {
  assert.deepEqual(empty.resources, {});
  assert.equal(empty.resourceName, undefined);
  assert.equal(empty.errorShape, 'unspecified');
  assert.equal(empty.checkPage(1), 1);
  assert.throws(() => empty.checkPage(0), RangeError);
});

test('resource descriptors carry the served path, routes and scopes', () => {
  assert.equal(full.employeeResource.path, 'organizations/[organization]/employees');
  assert.equal(full.employeeResource.maxPageSize, 50);
  assert.deepEqual(full.employeeResource.scopes, ['organization']);
  assert.deepEqual(
    full.employeeResource.operations.map(route => `${route.kind}:${route.method}`),
    ['create:POST', 'get:GET', 'list:GET', 'remove:DELETE', 'update:PUT'],
  );
  assert.equal(full.employeeResource.operations.find(route => route.kind === 'update').overridden, true);
  assert.deepEqual(full.skillResource.operations, [], 'a non-controller model is served no routes');
});
