import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSource } from '../dist/index.js';

// Parse rather than pattern-match. An earlier version of this file asserted the output contained no
// "undefined", which failed on legitimate unions like `string | undefined` — a test failing for the
// wrong reason. Parsing checks the property we actually care about.
const ts = await import('typescript').then(module => module.default ?? module);

// Contracts emitted by real applications live in ../contracts. Hand-written fixtures under
// test/fixtures only prove the generator is self-consistent; an emitted artifact is the only thing
// that proves the generator and a server agree, so any file dropped in here is checked automatically.
const directory = fileURLToPath(new URL('../contracts/', import.meta.url));
const present = existsSync(directory)
  ? readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => join(entry.parentPath ?? entry.path, entry.name))
    .sort()
  : [];

test('emitted contracts validate and generate deterministically', async t => {
  if (present.length === 0) {
    t.diagnostic('No emitted contract found under packages/codegen/contracts; nothing to conform yet.');
    return;
  }
  for (const path of present) {
    await t.test(path.slice(directory.length), () => {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      const first = generateSource(raw);
      assert.ok(first.length > 0, 'generated output must not be empty');
      assert.equal(generateSource(raw), first, 'the same contract must always generate the same bytes');
      const parsed = ts.createSourceFile('generated.ts', first, ts.ScriptTarget.ESNext, true);
      assert.deepEqual(
        parsed.parseDiagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')),
        [],
        'generated output must parse as TypeScript',
      );
    });
  }
});
