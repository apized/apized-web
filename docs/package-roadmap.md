# Package roadmap

What the published packages should own next, based on read-only surveys of two independent
Apized consumers (`auth-web` and `vivi-web`) and one Apized server (`vivi-server`, Java).

The ordering rule is **convergent duplication**: a capability ranks higher when two unrelated
codebases each wrote it by hand. Novelty is not evidence. A capability found in only one app is
marked as such and needs a second data point before it earns a package.

## Evidence base

| Source | Type | What it contributed |
| --- | --- | --- |
| `auth-web` | React + Apized 2.0.6, migrated to the packages | Adapter code that survived migration, error/UX contract, auth-server flows |
| `vivi-web` | React + Apized 1.1.8, not yet a package consumer | ~450 lines of hand-written wire layer, ~313 lines of mirrored models, checkout flows |
| `vivi-server` | Java, Micronaut, Apized 1.1.8 | OpenAPI served because the *application* adds the Micronaut processor — not an Apized contract |
| `apized` server | Java, 3.0.1-SNAPSHOT | Source-level answer on what Apized itself emits |

Both app surveys were static and read-only. No runtime or browser verification was performed, and
**version parity is unproven**: the packages have only been exercised against 2.0.6, while
`vivi-web`/`vivi-server` run 1.1.8.

## 1. Error normalization (both apps, highest convergence)

Both consumers independently hand-wrote the same translation because Apized and Micronaut do not
agree on an error shape:

- `auth-web`: adapters at `src/api/Api.ts:93-98,123-143,270-282`, plus near-duplicate wrappers in
  `src/api/ApiKeys.ts:8-15` and `src/api/Passkeys.ts:93-100` (~55 lines), consumed by three forms.
- `vivi-web`: `src/api/Api.ts:39-41,95-146,249-261` (~50 lines across five methods) handling
  Micronaut `{message}` versus Apized `{errors:[{message}]}`.
- `infinity` (`infinity-v2/web`): `RequestError` plus `errorMessage(status)` in
  `src/subscription-api.ts:7-15`, with per-operation overrides in `application-api.ts:33-37` and
  `dashboard-api.ts:39`.

Three unrelated apps, the same bridge built three times. This is the strongest signal in the estate. Ship a typed error model: status, structured field errors,
message extraction, and separate transport failures (network, empty body, malformed JSON) that can
be distinguished without inspecting strings.

Constraints learned from the surveys: do not treat every 401 as a logout, do not parse message
substrings to detect authorization failures (both apps do this today and it is fragile), and leave
i18n and snackbar policy to the app.

**Target:** `@apized/client` (error model), optional thin mapping helpers in `@apized/react`.
Do not create a form-errors package until a second app is confirmed to map server field paths.

## 2. Mutation lifecycle and duplicate-submit guard (both apps)

Neither app has a shared notion of an in-flight write:

- `auth-web`: mutations run in effects and do not return promises; forms have no in-flight guard
  (`UserForm.tsx:48-78,120-122`, `LoginModal.tsx:33-41,123-125`).
- `vivi-web`: repeated loading/disabled boilerplate across at least four flows
  (`StripeCheckout.tsx`, `BraintreeCheckout.tsx`, `pages/Main.tsx`, `SearchPage.tsx`).

Ship an imperative mutation helper with pending/error/settled state, a single-flight guard, and
guaranteed cleanup. Explicitly **do not** auto-retry writes, and do not present a disabled button as
server-side idempotency.

**Target:** `@apized/react`.

## 3. Invalidation and race safety (both apps, different mechanisms)

Both apps invented cross-view notification, and neither is a cache:

- `auth-web`: dispatches a global user-refetch event on a message substring.
- `vivi-web`: `lib/EventBus.ts:16-49` over `BroadcastChannel`, used by trip-changed and
  favourites-modified listeners; no listener found in `auth-web` for its dispatch.

Ship a documented invalidation contract over the existing TanStack Query cache, and make
stale-response suppression explicit rather than incidental. Cross-tab delivery matters: `vivi-web`
uses `BroadcastChannel`, so an in-memory-only mechanism must not silently replace it.

**Target:** `@apized/react`.

## 4. Generated contracts (both apps propose it; generation is narrower than it looks)

Both apps hand-maintain server contracts, and both show drift risk:

- `auth-web`: `Config.ts`, `models/Auth.ts`, `Base.ts`, `Search.ts` (~85 lines) mirror endpoints and
  entities; `ApizedAuditEntry` is declared inconsistently (`by` in `Api.ts:18-27`, `author` in
  `Base.ts:15-25`) — actual drift, in one app.
- `vivi-web`: `models/Vivi.ts` (~313 lines, ~30 model types + ~20 enums) and 17 endpoint
  declarations; overlapping but deliberately distinct types (`Favourite`, `ViviLocation`,
  `SearchLocation`) that must not be conflated.

**Apized does not own a published contract, and will not be changed to provide one.** The supported
input is the OpenAPI document a running application already exposes through its engine's processor.
Generating from it yields types and route signatures; it does not yield query grammar, per-field
capabilities or page limits, so a generator must mark those unsupported or accept them as explicit
configuration. Do not propose server-side work for this.

**Apized does not own a published contract.** This corrects an earlier assumption in this document:
`vivi-server` serving OpenAPI reflects that application adding the Micronaut OpenAPI annotation
processor and a static-resource mapping, not an Apized feature. The Apized cores depend only on
`swagger-annotations` and annotate generated controllers with operation ids, tags and security —
they specify no request/response/query schemas and ship no generator. There is no
`/openapi`, `/swagger.json` or runtime metadata endpoint, and no per-model JSON Schema.

What exists is therefore inferable but unpublished: `@Apized` carries enabled operations, scopes and
`maxPageSize`; `BaseModel` declares read-only timestamps plus a JPA `@Version`; validation is
model-local; serialization filters fields dynamically at runtime. None of it is exposed as a
versioned artifact, so codegen cannot assume cross-2.x stability.

Two options, in order of cost:

1. **Zero server change:** generate from the consumer's own OpenAPI processor output. This yields
   types and route signatures, and depends on each application's processor and model annotations.
   It does **not** yield searchable/sortable field lists, immutable/update semantics, or safe nested
   query builders.
2. **Recommended: a compile-time contract artifact emitted by the existing Apized annotation
   processor** (e.g. `META-INF/apized/contract.json`), independently versioned. The processor already
   sees operations, scopes, `maxPageSize` and model elements while generating bindings, so it can
   emit routes, operations, scalar and relation fields with cardinality and federated flags,
   validation and read/write annotations, standard `BaseModel` fields, and the query grammar — with
   capabilities stated conservatively: scalar search/sort only, nested search/sort explicitly
   unsupported, and response-expandable fields listed separately from filterable ones. Golden-file
   tests at compile time.

**Target:** new `@apized/openapi-codegen` consuming whichever contract exists, generic over OpenAPI
with conservative Apized extensions. Do not ship a query builder derived from relationship metadata
alone.

**Done, without a new package.** `@apized/codegen` now accepts the OpenAPI document directly
(`--openapi`, or `adaptOpenApi`/`generateSourceFromOpenApi`), adapting it into the same normalized
contract the generator already consumed, so the generator and its validation are unchanged and no
second package was needed. Capabilities the document cannot state stay unsupported rather than
configured: `searchable`/`sortable`/`expandable` are always `false`, nested search and sort are
always `"unsupported"`, no selection grammar is emitted, and no scope or per-model page cap is
invented. Routes that are not generated CRUD routes are reported with a reason instead of being
modelled. The reading of one live snapshot is documented in
`packages/codegen/test/fixtures/openapi/README.md`.

## 5. Wire-compatibility matrix and test fakes (prerequisite, not a feature)

Version parity between 1.1.8 and 2.0.6 is asserted nowhere. The specific wire assumptions to compare:
field projection including nested paths, search operators and separators, escaping, `page=0`
handling, default `pageSize`, `{content,total,totalPages}` shape, error payload/status/content-type,
partial `PUT` semantics, nested route scoping, and cookie versus bearer credentials.

`vivi-web` has no `src` test files, and `vivi-server`'s mocks are JVM-only and cannot be replaced by
an npm package.

Duplicated JS fakes now exist, so `@apized/testing` has evidence rather than speculation:
`infinity-v2/web` drives seven API modules through injected fake transports across seven test files
(~356 lines), asserting emitted paths and error mapping — for example `organization-api.test.ts:10-29`.
That app already injects `type Transport = (input, init?) => Promise<Response>`
(`subscription-api.ts:5`), which is the seam the client's `fetch` option provides. A typed fake,
fixture builders and a contract-derived wire matrix would replace that boilerplate and is the natural
home for the version matrix below.

**Target:** a documented compatibility matrix in this repo plus `@apized/testing`.

## 6. Auth package (single data point — do not ship yet)

`auth-web` proposes `@apized/auth` for the id-less `/tokens` session contract (load, login, logout,
refetch, scoped expiring tokens), backed by ~28 lines of provider plus several call sites.

`vivi-web` argues against it: no login, refresh or session manager; it persists an anonymous UUID as
a bearer token, with a hardcoded fallback when `crypto.randomUUID` is unavailable.

One app with a real auth-server contract is not enough to justify a package, and the `vivi-web`
pattern must not be packaged as a secure token provider. Revisit when a second consumer of the same
auth server appears.

## 7. Async reference lookup (single data point)

`auth-web` has two autocomplete widgets (`FormikField.tsx`, `AsyncBubbleField.tsx`, ~120 lines) with
no debounce and no stale-result guard, plus an async `useMemo` hazard.

`vivi-web`'s only comparable code is Google Places enrichment with its own debounce, which is a
domain integration rather than an API lookup. Hold this until a second API-backed lookup appears.

## 8. List page and search UI: already shipped headless, forked three times app-side

This pattern is the clearest duplication in the estate, and the package already covers its headless
half — but no application uses it.

`@apized/react` exports `useApizedListState` (page, pageSize, search, sort, resetting the page on any
control change) and `useApizedListController` (list state bound to a query key). That is roughly 30
lines of controller plus a small state hook.

Three applications each hand-rolled their own arrangement instead:

| | auth-web | landlord-web | vivi-web | lass-web, tenant-web |
| --- | --- | --- | --- | --- |
| List page | `ApizedListPage.tsx` 232 | `ApizedListPage.tsx` 260 | per-page list components | none — inline |
| Table/paging UI | `ModelTable.tsx` 140 | `ModelTable.tsx` 248 | page-local | inline |
| Search UI | `SearchBar` 78, `Bubble` 94, `BubbleField` 55, `AsyncBubbleField` 121, `Types` 55 | `SearchBar` 81, `Bubble` 101, `BubbleField` 39, `AsyncBubbleField` 93, `Types` 53 | — | — |
| Stack size | ~775 lines | ~875 lines | own `ApiHooks.ts` 126 | `App.tsx` alone is 2225 lines |
| Who issues the request | injected query hook | the page itself | own hook | the page itself |
| URL state | search in URL | search in URL, page/size/sort local | none | public app: `q` and `type` only |
| Stale-response guard | none | none | none | partial — one view has `isMounted`, one does not |
| Error display | present, ignored by the page | present, ignored — renders an empty table | absent in one panel | present, with retry |

Provenance is now reasonably clear. `landlord-web/tsconfig.app.json` maps the alias
`"apized/*": ["./src/lib/*"]`, and pages import `apized/components/ApizedListPage.tsx` and
`apized/components/search/Types.ts`. That file tree **is** a vendored copy of an apized-named library,
with matching decomposition (`ApizedListPage` → `SearchBar` → `Bubble` → `BubbleField` /
`AsyncBubbleField`, sharing `SearchEntry` / `SearchTerm`). Copy direction still cannot be proven from
source available to the surveys, but "shared ancestor" is no longer a guess.

Two things make this worse rather than better:

- **The same app contains a second copy.** `landlord-web/src/lead/EnquiriesPage.tsx` (440 lines)
  reimplements query definition, filter terms, paging and load/error/empty states without reusing
  `ApizedListPage` or `ModelTable`.
- **The generic component is the worst-behaved one.** It ignores the `error` it fetches, has no
  stale-response guard, and does not reset the page when filters change. The bespoke lists around it
  — `EnquiriesPage`, `OperationsPage`, tenant `Payments` — all show errors with retry. Sharing went in
  the wrong direction: the abstraction is less correct than the code it replaced.

`lass-web` and `tenant-web` share no naming or structure with the vendored family; their list logic
is hand-rolled inline with different vocabulary (`LoadState`, `StateNotice`).

`vivi-web` is a fourth shape again: eleven resource-specific list components (six settings lists,
`FavouritesMenu`, `LocationSearch`, `SuggestionPage`, `OrderPage`, `RailCards`), all MUI, all
first-page only. There is no generic list page, no user-controlled next/previous paging and no
user-selectable server sorting anywhere in the app — only `LocationSearch` drives a real API text
search (debounced 300 ms over a hard-coded `name` field, with no stale guard, so an earlier response
can overwrite a later one). Its lists do not map API errors either; `RailCards` stays stuck on
loading when the request rejects.

This also settles the paging-numbering conflict. `vivi-web` defaults to `page=0, pageSize=10` but its
client omits the parameter when the value is falsy, so `page=0` was never transmitted and the server
default governed. Nothing observed contradicts the 1-based index confirmed by the live 2.0.6 test;
the client's `page >= 1` validation is correct and `vivi-web`'s numbering is a latent off-by-one that
never reached the wire because it never paginates.

**Recommendation:** do not extract `ApizedListPage` into a package. The app-side half is a UI shell
bound to MUI in one app and Radix/shadcn in another, plus router-specific URL handling; packaging it
would force a UI framework on every consumer.

What is worth packaging is the framework-agnostic part that all four variants get wrong or rebuild:
the search-term contract (`SearchEntry` / `SearchTerm` and bubble-to-query mapping), list state with
page reset, stale-result suppression, and an explicit error-surfacing contract. Most of that already
exists as `useApizedListState` / `useApizedListController`; migration notes for the two forks matter
more than new code. URL sync stays optional and router-specific.

Treat `EnquiriesPage` as evidence in its own right: an app reimplemented this pattern rather than
adopt the shared component sitting next to it, which suggests the shared component's ergonomics are
the problem, not just its behaviour.

Line counts are `wc -l` over whole files and include imports, types and unused branches, so they
overstate the reusable core.

## 9. Descriptor consumption: the packages do not compose yet

`@apized/codegen` emits a `ResourceDescriptor` per model carrying `path`, `operations`, `scopes` and
`maxPageSize`, plus typed query helpers. Nothing in `@apized/client` or `@apized/react` accepts one.
A caller therefore generates types and then still hand-writes the path and scope:

```ts
client.resource('organizations/[organization]/employees', { organization })
```

retyping exactly what the descriptor already knows. That is the drift the contract artifact exists to
remove, reintroduced one line later in application code.

Accepting a descriptor in `resource()` and `useApizedList()` would:

- remove the path and scope duplication that lets generated types and real requests diverge;
- let the client enforce `maxPageSize` from the contract instead of discovering the limit as a 400;
- make `operations` actionable, so calling `create` on a model with no create route becomes a type
  error rather than a runtime failure;
- turn codegen from a standalone generator into the backbone the other two packages consume.

This ranks above any new package because it makes work already shipped pay off. Until it exists,
generated output is inert at runtime — the types are useful, the descriptors are not.

**Target:** `@apized/client` and `@apized/react`, accepting either a path string or a descriptor.

## 10. Sample size: four consumers

The surveys cover `auth-web`, `lass-web`, `landlord-web`, `tenant-web`, `vivi-web` and
`infinity-v2/web`, plus two servers. That is still a convenience sample, not the estate.

`infinity-v2/web` is a confirmed sixth consumer and the healthiest of them: seven hand-written API
modules, a `createXApi(transport = fetch)` seam, cookie auth with `credentials: "same-origin"` and no
`/tokens` calls, relative paths behind a Vite proxy, `AbortSignal` threaded through every call, and
real tests. It has no base-URL config, no retry and no caching. Two details worth keeping: it issues
Micronaut query parameters verbatim (`?page=&pageSize=10&sort=name%3E`), which independently confirms
the wire format this repo already implements; and its relative paths are exactly the case the
client's relative `baseUrl` support exists for.

Negative data point, equally useful: the legacy `infinity-web` (Express + gulp) is **not** an Apized
consumer. Its only matches are an unrelated push-notification key and a generic request header.
Recording it stops that app being counted as evidence later.

Establish, for each candidate surface, whether it calls an Apized API at all before treating any
capability as validated. A negative answer is a useful result: it prevents designing packages around
apps that would never adopt them.

## Settled: an unknown relation deliberately skips the predicate

Skipping a search term whose first segment is not a relation is **intended server behaviour**, confirmed
by the project owner. It is not a defect and must not be "fixed" or proposed again.

The consequence bounds what these packages may assume: a nested filter is not a guarantee that
filtering happened, because the server can answer with the unfiltered set. That is why
`@apized/client` rejects dotted paths by default and `@apized/codegen` makes them inexpressible unless a
contract declares `nested: "supported"`. Both stay as they are.

Only over-deep paths (more than one relation hop, silently evaluated as the first two segments) and
dotted sort fields remain open, described in `docs/apized-nested-query-proposal.md`.

## Deliberately out of scope

Rejected by the surveys, or rejected here as wrong to package:

- 401-to-logout policy, authorization assumptions and privilege policy — app and server concerns.
- Storage or reveal of one-time API-key secrets; WebAuthn ceremony code.
- Payment intent/idempotency logic, Stripe/Braintree confirmation, fare and journey domain rules.
- Sensitive third-party provider adapters (OUP, Pixies, Google) and SOAP booking.
- UI frameworks: no requirement on MUI, Formik or a specific router.
- A bespoke cache: integrate with TanStack Query rather than shipping a competing one.
- Hardcoded fallback tokens or default credentials of any kind.

## Known open items

- Nested search remains unsupported on purpose, and the mechanism is now confirmed in source. Both
  engines reset every dotted traversal to `root`, perform an `INNER` join, and retain only
  `split[1]`, so a path deeper than one relationship is silently dropped and may filter the wrong
  property; an unknown first property silently skips the predicate; nested sorts are passed to the
  engine without a path resolver; relationship equality has UUID-specific semantics; and
  `INNER` joins exclude rows with no related record. No source documentation defines the intended
  semantics. This needs a server fix, not client validation loosening, and generated clients must
  not emit nested queries from relationship metadata. Both apps keep legacy transport for it.
- `vivi-server`'s `RecaptchaController.java` appears to contain a hardcoded credential. Raised with
  the repository owner separately; it is not a package concern.
