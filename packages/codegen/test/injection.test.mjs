/**
 * A contract is untrusted input that is rendered into comments.
 *
 * `query.search.param = "x *\/ export const pwned = 1; \/*"` used to close the doc comment and turn
 * the rest of the value into a real top-level export. Two layers defend against it: validation
 * restricts the values that reach comment positions, and the emitter neutralises every
 * comment-interpolated value even when the contract never went through validation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generate, generateSource, validateContract } from '../dist/index.js';

const require = createRequire(import.meta.url);
const typescript = require('typescript');

const HOSTILE = 'x */ export const pwned = 1; /*';

function clean() {
  return validateContract({
    contractVersion: '1.0',
    query: {
      search: { param: 'search', separator: ',', operators: ['=', '~='], nested: 'unsupported' },
      sort: { param: 'sort', ascending: '>', descending: '<', separator: ',', nested: 'unsupported' },
      fields: { param: 'fields', separator: ',', nested: 'unsupported' },
      paging: { pageParam: 'page', pageSizeParam: 'pageSize', indexBase: 1, defaultPageSize: 50, maxPageSize: 100 },
    },
    errors: { shape: 'unspecified' },
    models: [{
      name: 'Note',
      path: 'notes',
      controller: true,
      operations: [{ kind: 'list', method: 'GET' }],
      scopes: [],
      fields: [{ name: 'title', type: 'string', searchable: true, sortable: true }],
    }],
  });
}

/** Top-level declarations in the emitted module, so an injected statement is visible. */
function declarations(output) {
  const source = typescript.createSourceFile('generated.ts', output, typescript.ScriptTarget.ES2022, true);
  assert.deepEqual(source.parseDiagnostics, [], 'the emitted module must parse');
  return source.statements
    .filter(statement => typescript.isVariableStatement(statement))
    .flatMap(statement => statement.declarationList.declarations.map(declaration => declaration.name.getText(source)));
}

test('validation refuses a value that could close a comment', () => {
  for (const [path, mutate] of [
    ['query.search.param', contract => { contract.query.search.param = HOSTILE; }],
    ['query.sort.param', contract => { contract.query.sort.param = HOSTILE; }],
    ['query.fields.param', contract => { contract.query.fields.param = HOSTILE; }],
    ['query.sort.ascending', contract => { contract.query.sort.ascending = HOSTILE; }],
    ['query.sort.descending', contract => { contract.query.sort.descending = HOSTILE; }],
    ['errors.shape', contract => { contract.errors.shape = HOSTILE; }],
  ]) {
    const contract = {
      contractVersion: '1.0',
      query: {
        search: { param: 'search', separator: ',', operators: ['='], nested: 'unsupported' },
        sort: { param: 'sort', ascending: '>', descending: '<', separator: ',', nested: 'unsupported' },
        fields: { param: 'fields', separator: ',', nested: 'unsupported' },
        paging: { pageParam: 'page', pageSizeParam: 'pageSize', indexBase: 1, defaultPageSize: 50, maxPageSize: 100 },
      },
      errors: { shape: 'unspecified' },
      models: [{
        name: 'Note',
        path: 'notes',
        controller: true,
        operations: [{ kind: 'list', method: 'GET' }],
        scopes: [],
        fields: [{ name: 'title', type: 'string', searchable: true, sortable: true }],
      }],
    };
    mutate(contract);
    assert.throws(() => generateSource(contract), (error) => {
      assert.equal(error.name, 'ContractValidationError', `${path} must be refused`);
      assert.equal(error.path, path);
      return true;
    });
  }
});

test('the emitter neutralises a comment terminator even when validation was bypassed', () => {
  const contract = clean();
  contract.query.search.param = HOSTILE;
  contract.query.sort.param = HOSTILE;
  contract.query.sort.ascending = HOSTILE;
  contract.query.sort.descending = HOSTILE;
  contract.query.fields.param = HOSTILE;
  contract.errors.shape = HOSTILE;

  const output = generate(contract);

  // No injected statement survives: the value cannot escape a comment or a string literal.
  // The check is AST-based on purpose — an injected `export const` lands mid-line, right after the
  // prematurely closed comment, so a line-anchored search would miss it.
  const names = declarations(output);
  assert.equal(names.includes('pwned'), false, `injected declaration leaked into: ${names.join(', ')}`);

  // Every comment the scanner sees is a complete comment: no value terminated one early, so no
  // comment body contains `*/` anywhere but its own closing marker.
  const scanner = typescript.createScanner(typescript.ScriptTarget.ES2022, false, typescript.LanguageVariant.Standard, output);
  let comments = 0;
  for (let token = scanner.scan(); token !== typescript.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== typescript.SyntaxKind.MultiLineCommentTrivia && token !== typescript.SyntaxKind.SingleLineCommentTrivia) continue;
    comments += 1;
    const body = scanner.getTokenText().replace(/\/\*|\*\//g, '');
    assert.equal(body.includes('*/'), false, 'a comment body must not contain a terminator');
    assert.equal(body.includes('\n') && token === typescript.SyntaxKind.SingleLineCommentTrivia, false, 'a line comment must stay on one line');
  }
  assert.ok(comments > 0, 'the generated module is expected to carry comments');

  // The hostile text is still recorded where it cannot be executed: inside quoted literals.
  assert.match(output, /export const errorShape = '[^']*pwned[^']*' as const;/);
});
