import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../dist/index.js';

// Node has no global location; install one for the duration of a browser-style check.
async function withOrigin(origin, run) {
  const had = Object.hasOwn(globalThis, 'location');
  const previous = globalThis.location;
  globalThis.location = { origin };
  try {
    return await run();
  } finally {
    if (had) globalThis.location = previous;
    else delete globalThis.location;
  }
}

function capture(baseUrl) {
  const calls = [];
  const client = createClient({ baseUrl, fetch: async url => { calls.push(url); return Response.json({ id: 'one' }); } });
  return { client, calls };
}

test('resolves relative base URLs against the browser location origin', async () => {
  for (const [baseUrl, expected] of [
    ['api/', 'https://app.test/api/items/one'],
    ['/api/', 'https://app.test/api/items/one'],
    ['api', 'https://app.test/api/items/one'],
    ['./api', 'https://app.test/api/items/one'],
    ['/v2/api/', 'https://app.test/v2/api/items/one'],
  ]) {
    await withOrigin('https://app.test', async () => {
      const { client, calls } = capture(baseUrl);
      await client.resource('items').get('one');
      assert.equal(calls[0].href, expected, `${baseUrl} should resolve against the location origin`);
    });
  }
});

test('keeps absolute base URLs unchanged when a location exists', async () => {
  await withOrigin('https://app.test', async () => {
    const { client, calls } = capture('https://api.example.com/base');
    await client.resource('items').get('one');
    assert.equal(calls[0].href, 'https://api.example.com/base/items/one');
  });
});

test('requires a location origin for relative base URLs', async () => {
  assert.equal(globalThis.location, undefined);
  for (const baseUrl of ['api/', '/api/', 'api']) {
    assert.throws(() => createClient({ baseUrl }), error => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /location\.origin/);
      return true;
    }, `${baseUrl} should fail without a location`);
  }
  for (const origin of ['', 'null', undefined, 42]) {
    await withOrigin(origin, () => assert.throws(() => createClient({ baseUrl: 'api/' }), TypeError));
  }
});

test('keeps base URL validation for relative values', async () => {
  await withOrigin('https://app.test', () => {
    // The URL parser strips leading control/space characters and normalizes "\" to "/", so these
    // all resolve to another host and must be rejected like the literal "//" form.
    for (const baseUrl of [
      '//other.test/api',
      '//user:pass@other.test/api',
      '\\\\other.test/api',
      '/\\other.test/api',
      ' ///other.test/api',
      '\t//other.test/api',
      '\n//other.test/api',
      '/\t/other.test/api',
    ]) {
      assert.throws(() => createClient({ baseUrl }), /protocol-relative/, `${JSON.stringify(baseUrl)} must be rejected`);
    }
    assert.throws(() => createClient({ baseUrl: 'api/?tenant=one' }), /query or fragment/);
    assert.throws(() => createClient({ baseUrl: 'api/#top' }), /query or fragment/);
    assert.throws(() => createClient({ baseUrl: '' }), /baseUrl is required/);
  });
});
