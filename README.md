# Apized web libraries

CI runs the workspace tests and packed-consumer, React 19, CRA and Vite compatibility checks on pull requests and pushes to `main`. The release workflow runs the same checks against the release tag and only publishes after they pass. Live-server tests are opt-in and are not part of CI.

### Generation and drift

`apized-codegen --url <server> --out <file>` fetches the document a running application serves, following its Swagger UI bootstrap, and `--check` regenerates in memory and exits non-zero when the committed file differs. Put `--check` in CI so drift fails a build instead of surfacing as a mystery.

`--check` is only meaningful against a **stable** document. If a server renames schemas between releases, every bump will fail the check for a reason that is not an API change. A model that resolves to a numerically suffixed schema (`Role_1`) is reported, because that almost always means the document declares duplicate simple names and the paths happen to reference the suffixed one — which silently renames every generated type and descriptor the consumer imports. Pin the document, or stabilise the names, before relying on them.

## Testing helpers

`@apized/testing` carries the seam three applications each wrote by hand:

```ts
import { fakeTransport, jsonReply, fakePage, apizedErrorReply, withLocationOrigin } from '@apized/testing';

const transport = fakeTransport([jsonReply(fakePage([{ id: '1' }]))]);
const client = createClient({ baseUrl: 'https://example.test/api/', fetch: transport.fetch });
await client.resource('items').list({ page: 2 });

transport.lastPath;   // '/api/items?page=2' — path and query only, never the host
```

It records path, verb, parsed body and headers; consumes queued replies in order and reuses the last; offers `apizedErrorReply`, `micronautErrorReply` and `noContentReply`; and `withLocationOrigin` supplies a `location.origin` for tests that use a relative `baseUrl`, restoring it afterwards. `isMutation(init)` exists because the client always sets `method`, including `GET`, so treating a present method as a write is wrong.

## Publishing

Every non-private package under `packages/` is released together at the root version using the same `release@6.3.1` CLI and `patch`, `minor`, and `major` commands as auth-web: `bun run patch`, `bun run minor`, or `bun run major`. A workspace wrapper first synchronizes every package version, internal `@apized/*` dependencies, and `bun.lock`; the CLI then bumps the root version, commits all changes, creates an unprefixed version tag, pushes, and publishes a GitHub Release. Run only from a clean, synchronized checkout with GitHub release authentication configured. The tag triggers the npm publishing workflow, which publishes through npm trusted publishing and skips a package whose version already exists, so a partially published release can be retried. Verify both the GitHub Release and package workflow independently; the interactive CLI cannot complete in a non-interactive shell. Package versions are immutable; resolve partial package publication manually. This release path supports stable versions only.

The equivalent manual path, used when the CLI cannot authenticate, is to update the version in `package.json`, `packages/client/package.json`, `packages/react/package.json`, the React peer and dev dependency on `@apized/client`, and `bun.lock` (`bun install --lockfile-only`), then commit, create the unprefixed version tag and push it. The GitHub Release page is not created by this path.

Public npm packages can be installed with `npm install @apized/client @apized/react` (plus `@apized/codegen` for generation and `@apized/testing` for tests) (install React and TanStack Query separately as peers). The publishing workflow requires an npm trusted publisher for each package, configured for GitHub organization `apized`, repository `apized-web`, and workflow `publish.yml` with direct publishing allowed. The workflow must exist on GitHub before configuring that trust.

This workspace contains the experimental `@apized/client`, `@apized/react`, `@apized/codegen` and `@apized/testing` packages. Authentication and UI components are not implemented; `@apized/codegen` generates types from the OpenAPI document a running Apized application already serves, or from a contract artifact that an Apized processor does not emit yet, so it also runs against fixtures.

## Development

Use Bun 1.3.11 and Node.js 22 or newer for development and release tooling. From this directory:

```sh
bun install --frozen-lockfile
bun run test
bun run test:package
bun run build
```

The packages are experimental. Versions up to 0.1.14 are published on npm; a clean anonymous npm install and ESM import of both packages passed. Version 0.1.2 was also published to GitHub Packages after the tag-triggered checks passed. A live contract check passed against the local auth application using Apized Micronaut 2.0.6 and disposable PostgreSQL 16: authenticated role create, persisted read, exact/contains/not-equal and combined filtering, string comparisons (`>`, `>=`, `<`, `<=`), two-page pagination, ascending/descending sorting, response field selection, partial update and delete, plus a credential-free forbidden update with unchanged state. A Chromium check also exercised cookie and bearer reads across different localhost ports with the test server's CORS enabled; different ports are same-site, so that check says nothing about third-party-cookie behaviour. This is a narrow check, not a compatibility guarantee. Spring, other versions, comparison operators on non-string fields, browser-issued session cookies on a deployed origin, relationships and consuming applications remain unverified.

`bun run test:package` builds and packs both packages, installs the resulting tarballs into a temporary consumer, and checks ESM imports and TypeScript declarations with NodeNext and legacy Node module resolution (used by auth-web). It also exercises a mocked Role-list-shaped request with cookie credentials, search and sorting. `bun run test:cra` and `bun run test:vite` separately build disposable CRA 5 and Vite 5 consumers using packed artifacts. These compatibility fixtures intentionally use npm and Node to check npm consumers and may require npm registry access. They do not prove application integration, production distribution, or browser behavior of those bundles.

The destructive live tests at `packages/client/test/live/auth-contract.mjs` and `packages/react/test/live/auth-hooks.mjs` require an isolated, loopback-only auth server with a disposable database and broker. They log in using the disposable auth server's initial administrator credentials and create/delete roles. Never run them against an existing or shared database. After building and starting the isolated server, run each script with `APIZED_TEST_URL=http://127.0.0.1:<port> APIZED_TEST_DISPOSABLE=yes node <script>`. The flag is an acknowledgement, not proof that the target is disposable.

## React adapter

`@apized/react` is an experimental thin adapter over TanStack Query v5 rather than a new cache implementation. It requires `react`, `@tanstack/react-query` and `@apized/client` as peers. Wrap your app in both TanStack's `QueryClientProvider` and `ApizedProvider`, passing an application-configured client to the latter. `useApizedList` and `useApizedGet` take an explicit TanStack query key, resource path and options; their results are normal TanStack query results. Detail queries are disabled while their ID is missing or empty. `useApizedCreate`, `useApizedUpdate`, and `useApizedRemove` return mutations which run only when invoked and accept optional client request options (headers, response fields and an abort signal).

React query and mutation hooks also accept scoped resources, for example `useApizedList(['roles', organizationId], { path: 'organizations/[organization]/roles', scope: { organization: organizationId } })`. Scope parameters must be included in the caller-supplied query key; the adapter does not add them automatically. The same scoped object works with detail and mutation hooks. Missing or invalid scope fails when the request is executed.

**Cache isolation is the application's responsibility:** keys must distinguish service/base URL, tenant, authenticated principal, resource path, ID and every response-affecting option. Do not put bearer tokens or secrets in keys. Clear or replace the QueryClient when identities change; a stable key alone does not detect changed credentials. Invalidate affected queries after mutations. Query cancellation uses TanStack's signal. Mutation retries are disabled even if the QueryClient has retry defaults, to avoid repeating potentially committed writes; automatic cache invalidation and auth handling are not supplied. Unit tests use React 18; `bun run test:react19` exercises packed packages with React 19.0.0 and a jsdom DOM root. A React 18 test-renderer check exercised create, list/refetch, update and delete through hooks against disposable Micronaut Auth 2.0.6; this is not a browser or real-screen test.

`useApizedListController` combines list state and queries. Pass a non-secret key prefix that partitions service, tenant and identity, plus `resource`, optional `initial`, `fixedSearch`, `options` and `enabled`. It adds resource, scope, fields and list controls to the query key; never put tokens, passwords or sensitive values in scope or search. Fixed filters are a UX convenience, not an authorization boundary. Changing fixed filters does not automatically reset the page; the caller can reset it explicitly. HTTP headers that affect results must be represented by a non-secret key partition.

`useApizedListState` supplies headless page, page-size, search and sort state for list screens. Changing page size, search or sort resets the page to 1; pass its values into `useApizedList` and include them in the query key. Its argument is initial state only. It has no router, UI, authentication, fixed-filter or authorization behavior; the application owns those concerns. It does not validate field names or page bounds—client validation occurs when a request runs.

For selected response fields, hooks accept an explicit result type separate from the model type: for example, `useApizedGet<Product, Pick<Product, 'id'>>(..., { fields: ['id'] })` and `useApizedUpdate<Product, Pick<Product, 'id'>>('products', { fields: ['id'] })`. The caller must ensure the declared type matches the actual selection; types are not generated from the field strings.

A type-checked illustrative Role-list integration is in `tests/packaging/role-example.ts`. It shows provider setup, session-scoped caches and pagination/search keys; it is not the auth-web screen and has not been tested with a live server. Real applications must also handle changing input, mutation invalidation, auth events and their own error UX.

`@apized/client` and `@apized/react` provide ESM and CommonJS entry points for modern bundlers and tools such as CRA's Jest resolver. Loading both formats in one process creates separate module instances; avoid mixing import and require for identity-sensitive values such as React providers or error classes.

## Client

```ts
import { createClient } from '@apized/client';

// Bearer: the headers function runs on every request, so a rotated token is picked up.
const client = createClient({
  baseUrl: 'https://api.example.com/',
  headers: () => ({ Authorization: `Bearer ${getToken()}` }),
});

// Cookie: name the credential mode explicitly. Never set both on one client.
const cookieClient = createClient({ baseUrl: 'https://api.example.com/', credentials: 'include' });

const products = client.resource<{ id: string; name: string; version: number }>('products');
const page = await products.list({ page: 1, fields: ['id', 'name'] });
await products.update('product-id', { name: 'Updated', version: 1 });
```

`baseUrl` is either an absolute HTTP(S) URL or a path relative to the page origin, such as `/api/` or `api/`, both of which resolve against `globalThis.location.origin` rather than the current document path. Resolution happens in `createClient`, so an invalid or unresolvable base throws a `TypeError` synchronously at creation instead of rejecting a later request; a relative value where no location origin exists, such as Node, throws for that reason, so pass an absolute URL there. Absolute and relative values alike must not carry credentials, a query or fragment, or a protocol-relative `//host` form.

Scoped paths can use whole-segment placeholders, for example `client.resource('organizations/[organization]/users', { organization: organizationId })`. Each required value must be a non-empty string and is URL-encoded as one segment; missing values and dot segments are rejected. Supply raw values, not pre-encoded values. This only constructs a URL: the application and server must enforce scope authorization, and intermediaries or servers may reject encoded slashes. Scoped CRUD was exercised with UUID scope values against a disposable Micronaut PostgreSQL sample using its locally resolved 2.0.0-SNAPSHOT, not 2.0.6; this does not establish authorization or support for other versions.

For custom domain actions, `endpoint` uses the same relative paths and scoped placeholders without imposing a CRUD response shape:

```ts
type Report = { id: string; total: number };
const reports = await client.endpoint('organizations/[organization]/reports', { organization: organizationId })
  .request<Report[]>('GET', { query: { active: true, tag: ['monthly', 'sales'] } });
await client.endpoint('organizations/[organization]/rebuild', { organization: organizationId })
  .request('POST', { body: { force: true }, response: 'none' });
```

Methods are `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`. Query values are explicitly supplied strings, numbers, booleans, or arrays of these; arrays become repeated parameters. Request options also accept headers and an abort signal. Bodies are JSON-serialized. Responses default to JSON and the generic type is caller-supplied, not runtime validated. Use `response: 'none'` when no response body is needed; it returns `void`, including on a successful empty response. Dynamic `EndpointOptions` may return the declared type or `void`. Client credentials, rotating headers and error behavior are shared with CRUD. Custom endpoint behavior is tested with mock transport, not a live server.

A generated descriptor can be passed instead of a path, which removes the duplicated route and scope names and enforces what the contract declares:

```ts
import { employeeResource } from './generated';

const employees = client.resource(employeeResource, { organization: organizationId });
await employees.list({ page: 1 });
```

The scope keys must match the descriptor's declared scopes exactly, so a missing or misspelt scope is a type error and the runtime rejects extra keys. Only the operations the descriptor declares are callable: a contract with no create route makes `employees.create(...)` a compile error rather than a request that 404s. When the descriptor declares `maxPageSize`, exceeding it rejects before any request. A malformed descriptor is rejected up front. Passing a plain string path keeps the previous behaviour, including access to every operation and no page-limit check. `useApizedList` and `useApizedGet` accept a descriptor too and include its path and scope values in the query key, so changing a scope refetches. Mutations still take a path string.

When using field selection, provide an explicit result type to `list<Result>()` or `get<Result>()` reflecting the fields actually requested. Updates send only the provided body; include the version where appropriate. HTTP errors throw `ApiError` with HTTP status and parsed JSON or text body. Successful reads and writes expecting a body throw `ResponseError` on empty or malformed JSON; DELETE accepts an empty body. Network and abort errors propagate unchanged. The caller owns authentication, CSRF/CORS policy and authorization UX; server authorization remains authoritative.

Errors are described once, so an application can react to a status or a field error without matching substrings in a message. `apiProblem(error)` accepts anything a request can throw — an `ApiError`, an abort, a transport failure, even a non-error — and never throws itself:

```ts
import { apiProblem } from '@apized/client';

try {
  await employees.create({ name: '' });
} catch (error) {
  const problem = apiProblem(error);
  // { kind: 'http', status: 422, message, messages, fieldErrors: [{ field: 'name', message }] }
}
```

**Messages can contain what the caller sent.** Apized error bodies routinely quote the submitted value, so `problem.message` and `problem.messages` may include user input. Treat them as display text, not as values to log, forward or persist. `fieldErrors` carries property names plus the same quoted text.

Pass `onProblem` to `createClient` to observe every failure in one place. It observes only: the original error is still thrown, and an observer that throws cannot mask it. A 401 is reported as a 401 — deciding that it means "log out" stays the application's job, and note that a signed-out Apized caller usually gets `200` rather than `401` (see Authentication below). `kind` is `http`, `network`, `aborted`, `malformed` or `unknown`; `status` is 0 when no response arrived. A transport failure is wrapped in `NetworkError` with the original error on `cause`, and is classified `network` because of where it came from — not because of its type. A `TypeError` raised anywhere else is reported as `unknown`, so an argument bug is never mistaken for a connectivity problem. The body shape is sniffed deterministically (`errors[]` then `message`) unless `errorShape` declares a concrete dialect, in which case sniffing is skipped. `ApiError.body` still exposes exactly what the server sent.

Search values must be nonempty and cannot contain commas or operator characters (`!`, `=`, `~`, `<`, `>`). The inspected server parser identifies operators anywhere in the term and splits on them, so URL encoding alone does not make these values safe. Single-value `<>` (in) and `<!>` (not in) are supported by the client and tested against Micronaut 2.0.6. In that server test, a comma-separated two-value form only applied the first value, so the client rejects comma-containing values; other engines and versions require independent verification. By default the client rejects nested search and sort field paths, because both inspected engines resolve only one relationship hop and can silently drop deeper predicates — failing loudly is the only safe default when the failure mode is a wider result set rather than an error. Allow them per grammar with `nestedPaths: { search: true }` or `{ sort: true }` on the client, or override a single call through `ListOptions.nestedPaths`, and only against a server verified to implement that grammar; a contract artifact declaring `nested: "supported"` is the intended source of that decision. Path validation still applies. Field selection can still drill into relationships regardless. Field selection can still drill into relationships. The client cannot verify whether a root field exists or is a JSON/metadata field; configure application-owned allowlists where appropriate, and never rely on search as an authorization boundary. Do not send untrusted values to metadata/JSON search: the inspected 2.0.6 Micronaut PostgreSQL implementation potentially interpolates them into SQL, including for a root JSON field. Server-side fixes and adversarial tests are necessary.

### Authentication

Neither package supplies authentication: no token storage, no session state, no logout, no expiry handling, no retry with different credentials. `credentials` and `headers` are pass-through configuration, and the application decides what a failure means (see `onProblem` above). What follows is the Apized auth server's behaviour as of auth-server `1.1.14`, and the parts a consumer has to get right. It describes another service, so re-check it against the auth server's own documentation when its session handling changes. An older deployment can answer these paths differently rather than merely less well — a server with no `/tokens/self` route falls through to the token route and denies it with `403` — so establish the deployment's version before concluding the section is wrong.

**Credential mode is client-wide and has to be named.** `credentials: 'include'` is what makes a browser attach a session cookie to a cross-origin request; the value is forwarded verbatim to every `fetch`. Leaving it unset is not a neutral default: it is the browser default `same-origin`, so a cookie application whose API is on another origin sends no cookie and degrades silently to anonymous requests, with a `200` rather than an error to notice. `RequestOptions` carries fields, headers and a signal but no per-request `credentials`, so bearer and cookie sessions cannot coexist in one client — create two clients over the same `baseUrl` and partition the query keys by identity, as the cache-isolation rules above require.

**A stale `Authorization` header is worse than no header.** The auth server consults the session cookie only when no `Authorization` header is present, and any header — including an expired or malformed one — suppresses the cookie and makes the request anonymous. So a cookie client must never send `Authorization`, and a `headers` function that can return a remembered token must return nothing once that token is dead. The client cannot help here: it does not parse JWTs, does not know when a token expires, and never retries a request with a different credential. Where both modes are plausible, prefer two clients over a conditional header.

**Signed out is a body, not a status.** Apized resources answer an unauthenticated caller with `200` and `{ "username": "anonymous@<domain>", "permissions": [] }`, and a permission denial is `403` (verified in `packages/client/test/live/auth-contract.mjs`). Do not derive signed-in state from a missing `401` or from `response.ok`: check that `username` starts with `anonymous@`, or probe a permission. `401` is both narrower and wider than "you are not signed in": it means the caller's credential or a user-supplied code was rejected — no session on `/tokens/self`, a bad password on `POST /tokens`, an unverified email, or a bad verification or password-reset code. Two of those are easy to misread as a lost session: a correct password on an unverified account is `401`, and a wrong verification code is `401`, yet neither is a session problem. Never map `401` to "log out" without knowing which request produced it.

**Logout must clear the server cookie, and its failure is not a failure to log out.** Clearing local state alone leaves the server session live, so logout also sends `DELETE /tokens` with credentials. The auth server currently answers that call with `500` and a `NullPointerException` message when the request carries no credential at all, such as an already-expired cookie (tracked as INFINITY-8 server-side). Catch it, ignore it and clear local state regardless. Note that `client.endpoint('tokens').request('DELETE', { response: 'none' })` throws `ApiError` for any unsuccessful status including that `500`, because every non-OK response is an error by design; a logout that does not catch it reports a successfully signed-out user as a failed logout.

**The OAuth exchange is a navigation, not a request.** `GET`/`POST /tokens/oauth/{slug}` answer with HTML that runs `window.close();window.back();`, and the token arrives only in an `HttpOnly` `Set-Cookie` that JavaScript cannot read. Sending that call through `client.endpoint()` returns the HTML as a body and, with the default `response: 'json'`, throws `ResponseError` at status `200` — an error raised by a success. Perform the exchange as a top-level popup navigation and let the browser set the cookie; `credentials: 'include'` then governs the API calls that follow.

**"Supports cookies" is not "works cross-site".** When the API is on a different registrable domain from the page, the session cookie is a third-party cookie (`SameSite=None`): current Safari blocks those outright and Chrome restricts them, and no client configuration compensates. Same-origin API access, or a same-origin proxy in front of the auth service, is the durable arrangement; the cookie's `Domain` must also cover the page's host or the browser discards it. Only same-origin and same-site cookie sessions have been exercised here — the recorded Chromium check used different localhost ports, which is same-site by definition — so cross-site cookie behaviour is unverified. Separately, a server accepting a session cookie that was handed to it by hand does not show that a browser will store the cookie it was issued and return it with credentials: those are two links in one chain, and the browser-issued link is the one a cookie session actually depends on.

## Codegen

`@apized/codegen` generates reviewable TypeScript from a machine-readable description of an Apized application's API. It accepts two inputs and produces byte-identical output for the same input:

```sh
# The OpenAPI document a running application already serves.
node packages/codegen/dist/cli.js --openapi advert.openapi.json --out src/advert.ts

# A contract artifact that already has the normalised shape.
node packages/codegen/dist/cli.js --contract contract.json --out src/advert.ts
```

An OpenAPI document is adapted into a contract artifact and then put through exactly the same validation and generator, so the adapter cannot weaken a guarantee the generator relies on. Routes the contract cannot describe are reported on stderr with a reason — custom endpoints, non-CRUD verbs, and text/XML routes — rather than invented as models.

The package declares no runtime dependencies, so it reads JSON. A YAML spec, such as the snapshot a Micronaut swagger-ui bootstrap points at, converts once without adding a dependency:

```sh
bun -e 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.file("spec.yml").text()), null, 2))' > spec.json
```

`Bun.YAML` is used opportunistically when the CLI runs under Bun and is never required; under Node a YAML input fails with that one-liner in the message. `parseOpenApiText` also accepts a YAML parser from the caller.

What OpenAPI cannot state is not invented. Per-field search, sort and selection capability stays `false`, nested search and sort stay `"unsupported"`, no `fields` selection grammar is emitted, no scope is named, no per-model page cap is set, `BaseModel.version` is not treated as an optimistic-locking token, and `errors.shape` stays `"unspecified"`. A required path parameter in the middle of a served route — `adverts/{advertId}/viewings` — becomes a declared scope parameter, because a value the caller substitutes is the only thing a scope can express here; a trailing parameter is the resource id and never appears in the path. The grammar's `maxPageSize` is the bound implied by the page-size parameter's declared integer format when the document states no cap. `packages/codegen/test/fixtures/openapi/` documents these readings against the checked-in live snapshot.
