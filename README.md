# Apized web libraries

CI runs the workspace tests and packed-consumer, React 19, CRA and Vite compatibility checks on pull requests and pushes to `main`. Live-server tests are opt-in and are not part of CI.

## Publishing

Both packages are configured for GitHub Packages and use Changesets for synchronized versioning. Record package changes with `bun run release:changeset`; run `bun run release:version` to apply them and refresh `bun.lock`. Review and commit the resulting versions, internal dependencies and changelogs, then push a matching tag (for example `v0.1.1`) to run publishing. For a prerelease, enter Changesets prerelease mode with `bunx changeset pre enter beta` before adding changesets and versioning; use `bunx changeset pre exit` before the stable release. Prerelease tags use the `next` dist-tag and stable versions use `latest`. Manual workflow runs must target a matching tag. Publishing requires repository Actions permission to write packages. Versions are immutable in normal release practice. If publishing one package succeeds and the other fails, resolve the partial release manually before retrying; the workflow does not overwrite existing versions.

Consumers must configure `@apized:registry=https://npm.pkg.github.com` and authenticate with a token permitted to read the packages. GitHub Packages package visibility and access must be configured separately; do not commit credentials.

This workspace contains experimental `@apized/client` and `@apized/react` packages. Authentication, code generation, and UI components are not implemented.

## Development

Use Bun 1.3.11 and Node.js 22 or newer for development and release tooling. From this directory:

```sh
bun install --frozen-lockfile
bun run test
bun run test:package
bun run build
```

The packages are experimental; publication is configured but has not yet been verified. A live contract check passed against the local auth application using Apized Micronaut 2.0.6 and disposable PostgreSQL 16: authenticated role create, persisted read, exact/contains/not-equal and combined filtering, string comparisons (`>`, `>=`, `<`, `<=`), two-page pagination, ascending/descending sorting, response field selection, partial update and delete, plus a credential-free forbidden update with unchanged state. A Chromium check also exercised cookie and bearer reads across different localhost ports with the test server's CORS enabled. This is a narrow check, not a compatibility guarantee. Spring, other versions, comparison operators on non-string fields, real deployment cookie/CORS policies, relationships and consuming applications remain unverified.

`bun run test:package` builds and packs both packages, installs the resulting tarballs into a temporary consumer, and checks ESM imports and TypeScript declarations with NodeNext and legacy Node module resolution (used by auth-web). It also exercises a mocked Role-list-shaped request with cookie credentials, search and sorting. `bun run test:cra` and `bun run test:vite` separately build disposable CRA 5 and Vite 5 consumers using packed artifacts. These compatibility fixtures intentionally use npm and Node to check npm consumers and may require npm registry access. They do not prove application integration, production distribution, or browser behavior of those bundles.

The destructive live tests at `packages/client/test/live/auth-contract.mjs` and `packages/react/test/live/auth-hooks.mjs` require an isolated, loopback-only auth server with a disposable database and broker. They log in using the disposable auth server's initial administrator credentials and create/delete roles. Never run them against an existing or shared database. After building and starting the isolated server, run each script with `APIZED_TEST_URL=http://127.0.0.1:<port> APIZED_TEST_DISPOSABLE=yes node <script>`. The flag is an acknowledgement, not proof that the target is disposable.

## React adapter

`@apized/react` is an experimental thin adapter over TanStack Query v5 rather than a new cache implementation. It requires `react`, `@tanstack/react-query` and `@apized/client` as peers. Wrap your app in both TanStack's `QueryClientProvider` and `ApizedProvider`, passing an application-configured client to the latter. `useApizedList` and `useApizedGet` take an explicit TanStack query key, resource path and options; their results are normal TanStack query results. Detail queries are disabled while their ID is missing or empty. `useApizedCreate`, `useApizedUpdate`, and `useApizedRemove` return mutations which run only when invoked and accept optional client request options (headers, response fields and an abort signal).

React query and mutation hooks also accept scoped resources, for example `useApizedList(['roles', organizationId], { path: 'organizations/[organization]/roles', scope: { organization: organizationId } })`. Scope parameters must be included in the caller-supplied query key; the adapter does not add them automatically. The same scoped object works with detail and mutation hooks. Missing or invalid scope fails when the request is executed.

**Cache isolation is the application's responsibility:** keys must distinguish service/base URL, tenant, authenticated principal, resource path, ID and every response-affecting option. Do not put bearer tokens or secrets in keys. Clear or replace the QueryClient when identities change; a stable key alone does not detect changed credentials. Invalidate affected queries after mutations. Query cancellation uses TanStack's signal. Mutation retries are disabled even if the QueryClient has retry defaults, to avoid repeating potentially committed writes; automatic cache invalidation and auth handling are not supplied. Unit tests use React 18; `bun run test:react19` exercises packed packages with React 19.0.0 and a jsdom DOM root. A React 18 test-renderer check exercised create, list/refetch, update and delete through hooks against disposable Micronaut Auth 2.0.6; this is not a browser or real-screen test. Neither package is published.

`useApizedListController` combines list state and queries. Pass a non-secret key prefix that partitions service, tenant and identity, plus `resource`, optional `initial`, `fixedSearch`, `options` and `enabled`. It adds resource, scope, fields and list controls to the query key; never put tokens, passwords or sensitive values in scope or search. Fixed filters are a UX convenience, not an authorization boundary. Changing fixed filters does not automatically reset the page; the caller can reset it explicitly. HTTP headers that affect results must be represented by a non-secret key partition.

`useApizedListState` supplies headless page, page-size, search and sort state for list screens. Changing page size, search or sort resets the page to 1; pass its values into `useApizedList` and include them in the query key. Its argument is initial state only. It has no router, UI, authentication, fixed-filter or authorization behavior; the application owns those concerns. It does not validate field names or page bounds—client validation occurs when a request runs.

For selected response fields, hooks accept an explicit result type separate from the model type: for example, `useApizedGet<Product, Pick<Product, 'id'>>(..., { fields: ['id'] })` and `useApizedUpdate<Product, Pick<Product, 'id'>>('products', { fields: ['id'] })`. The caller must ensure the declared type matches the actual selection; types are not generated from the field strings.

A type-checked illustrative Role-list integration is in `tests/packaging/role-example.ts`. It shows provider setup, session-scoped caches and pagination/search keys; it is not the auth-web screen and has not been tested with a live server. Real applications must also handle changing input, mutation invalidation, auth events and their own error UX.

`@apized/client` and `@apized/react` provide ESM and CommonJS entry points for modern bundlers and tools such as CRA's Jest resolver. Loading both formats in one process creates separate module instances; avoid mixing import and require for identity-sensitive values such as React providers or error classes.

## Client

```ts
import { createClient } from '@apized/client';

const client = createClient({
  baseUrl: 'https://api.example.com/',
  headers: () => ({ Authorization: `Bearer ${getToken()}` }),
  // Set credentials explicitly if the application uses cookies.
});
const products = client.resource<{ id: string; name: string; version: number }>('products');
const page = await products.list({ page: 1, fields: ['id', 'name'] });
await products.update('product-id', { name: 'Updated', version: 1 });
```

Scoped paths can use whole-segment placeholders, for example `client.resource('organizations/[organization]/users', { organization: organizationId })`. Each required value must be a non-empty string and is URL-encoded as one segment; missing values and dot segments are rejected. Supply raw values, not pre-encoded values. This only constructs a URL: the application and server must enforce scope authorization, and intermediaries or servers may reject encoded slashes. Scoped CRUD was exercised with UUID scope values against a disposable Micronaut PostgreSQL sample using its locally resolved 2.0.0-SNAPSHOT, not 2.0.6; this does not establish authorization or support for other versions.

When using field selection, provide an explicit result type to `list<Result>()` or `get<Result>()` reflecting the fields actually requested. Updates send only the provided body; include the version where appropriate. HTTP errors throw `ApiError` with HTTP status and parsed JSON or text body. Successful reads and writes expecting a body throw `ResponseError` on empty or malformed JSON; DELETE accepts an empty body. Network and abort errors propagate unchanged. The caller owns authentication, CSRF/CORS policy and authorization UX; server authorization remains authoritative.

Search values must be nonempty and cannot contain commas or operator characters (`!`, `=`, `~`, `<`, `>`). The inspected server parser identifies operators anywhere in the term and splits on them, so URL encoding alone does not make these values safe. Single-value `<>` (in) and `<!>` (not in) are supported by the client and tested against Micronaut 2.0.6. In that server test, a comma-separated two-value form only applied the first value, so the client rejects comma-containing values; other engines and versions require independent verification. The client also rejects nested search pending end-to-end verification and accepts only root-level sort fields for portability. Field selection can still drill into relationships. The client cannot verify whether a root field exists or is a JSON/metadata field; configure application-owned allowlists where appropriate, and never rely on search as an authorization boundary. Do not send untrusted values to metadata/JSON search: the inspected 2.0.6 Micronaut PostgreSQL implementation potentially interpolates them into SQL, including for a root JSON field. Server-side fixes and adversarial tests are necessary.
