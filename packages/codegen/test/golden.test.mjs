import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateSource, generate, validateContract } from '../dist/index.js';

const FIXTURES = ['minimal', 'full', 'nested', 'empty'];

const read = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const contract = name => JSON.parse(read(`${name}.contract.json`));
const golden = name => read(`${name}.generated.ts`);

const reverse = values => [...values].reverse();

function reordered(input) {
  const shuffled = structuredClone(input);
  shuffled.models = reverse(shuffled.models);
  for (const model of shuffled.models) {
    model.fields = reverse(model.fields);
    model.operations = reverse(model.operations);
    if (model.declaredPaths) model.declaredPaths = reverse(model.declaredPaths);
    model.scopes = reverse(model.scopes);
    for (const field of model.fields) {
      if (field.values) field.values = reverse(field.values);
    }
  }
  for (const block of Object.values(shuffled.query)) {
    if (block.operators) block.operators = reverse(block.operators);
  }
  return shuffled;
}

for (const name of FIXTURES) {
  test(`generated output matches the checked-in ${name} fixture`, () => {
    assert.equal(generateSource(contract(name)), golden(name));
  });

  test(`generating twice produces identical bytes (${name})`, () => {
    const first = generateSource(structuredClone(contract(name)));
    const second = generateSource(structuredClone(contract(name)));
    assert.equal(first, second);
    assert.equal(Buffer.from(first).equals(Buffer.from(second)), true);
  });

  test(`reordering the artifact does not change the output (${name})`, () => {
    assert.equal(generateSource(reordered(contract(name))), golden(name));
  });

  test(`output carries no timestamp and no absolute path (${name})`, () => {
    const output = golden(name);
    assert.doesNotMatch(output, /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, 'generated output must not embed a timestamp');
    assert.doesNotMatch(output, /(^|[\s'"(])\/(?:Users|home|private|tmp|var|srv)\//m, 'generated output must not embed an absolute path');
    assert.equal(output.includes(process.cwd()), false, 'generated output must not embed the working directory');
    assert.ok(output.endsWith('\n'), 'generated output must end with a newline');
  });
}

test('validateContract returns a normalized, sorted view without touching the input', () => {
  const input = contract('full');
  const snapshot = JSON.stringify(input);
  const normalized = validateContract(input);
  assert.equal(JSON.stringify(input), snapshot, 'validation must not mutate the artifact');
  assert.deepEqual(normalized.models.map(model => model.name), ['Employee', 'Organization', 'Skill']);
  assert.deepEqual(normalized.models[0].fields.map(field => field.name), [
    'authSubject', 'email', 'hiredAt', 'id', 'manager', 'metadata', 'name', 'organization', 'salary', 'skills', 'status', 'tags', 'version',
  ]);
  assert.deepEqual(normalized.models[0].operations.map(operation => operation.kind), [
    'create', 'get', 'list', 'remove', 'update',
  ]);
});

test('generate works from a contract that was already validated', () => {
  const normalized = validateContract(contract('full'));
  assert.equal(generate(normalized), golden('full'));
});

test('an unknown property at every level is ignored rather than rejected', () => {
  const input = contract('minimal');
  input.futureTopLevel = { anything: true };
  input.query.search.futureOperatorFlag = true;
  input.generator.future = 'value';
  input.models[0].futureModelProperty = ['x'];
  input.models[0].fields[0].futureFieldProperty = 42;
  input.models[0].operations[0].futureOperationProperty = null;
  assert.equal(generateSource(input), golden('minimal'));
});
