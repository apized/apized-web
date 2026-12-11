# Live OpenAPI snapshot

`advert.openapi.yml` is a verbatim snapshot of a running Apized application's own OpenAPI document:

```
https://advertising-server.coimbra.studio/swagger/laas-advert-api-0.0.1.yml
```

fetched from the `swagger-ui` bootstrap on that host (`/swagger-ui/` → `url: contextPath +
'/swagger/<name>.yml'`). It is checked in unchanged as evidence of what a live server exposes, not as
a fixture we control — treat differences from a future fetch as informative, not as drift to fix.

Two derived files sit beside it, both regenerable from it:

| File | What it is |
| --- | --- |
| `advert.openapi.json` | The same document as JSON. `@apized/codegen` declares no runtime dependencies, so the adapter reads JSON and YAML only when a parser happens to exist (`Bun.YAML` does). |
| `advert.generated.ts` | What the adapter produces from that JSON, checked in so the output is reviewable and a mapping change shows up as a diff. |

Regenerate both, in this order:

```sh
# 1. YAML to JSON, once, with no dependency added.
cd packages/codegen/test/fixtures/openapi
bun -e 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.file("advert.openapi.yml").text()), null, 2))' > advert.openapi.json

# 2. The generated output.
cd ../../../..
node packages/codegen/dist/cli.js --openapi packages/codegen/test/fixtures/openapi/advert.openapi.json \
  --out packages/codegen/test/fixtures/openapi/advert.generated.ts
```

## What the document contains

21 paths, 31 operations, 29 component schemas:

- generated CRUD routes and their verbs, including nested paths such as `/adverts/{advertId}/viewings`
- `sort`, `search`, `page` and `pageSize` query parameters, with `default: 1` and `default: 50`
- `SearchOperation` as an enum (`eq`, `ne`, `like`, `gt`, `gte`, `lt`, `lte`, `in`, `nin`) and
  `SearchTerm` / `SortTerm` object schemas
- entity schemas composed with `allOf` over `BaseModel`, with `readOnly: true` on `id`, formats
  (`uuid`, `date-time`), `maxLength` and descriptions
- hand-written custom endpoints beside the generated ones: `/public/**`, `…/cancellation`,
  `…/arrival`, `/viewing-registrations` and the two `sitemap.xml` routes

## What it does **not** contain, and what the adapter therefore never emits

- which fields are searchable or sortable — so `searchable`, `sortable` and `expandable` stay `false`
  and no search, sort or selection helper is generated
- whether nested search or sort is supported — both stay `"unsupported"`
- any selection (`fields`) grammar — `query.fields` is omitted entirely
- scope placeholders, or a per-model page cap — `scopes` is empty for every flat model and no model
  carries `maxPageSize`
- a page-size maximum — the grammar's `maxPageSize` is the bound of the parameter's declared `int32`
  format, because the contract requires a number and the document states none
- any statement that an operation is an implementation override rather than a distinct route — so
  `overridden` is never set
- an optimistic-locking marker for `BaseModel.version` — so `version: true` is never set, and never by
  name. The token stays ordinary writable data: it appears in create and update bodies like any other
  field, and neither the response type nor the update type marks it required. A field named `version`
  may be ordinary data, so a name-based guess would produce types that quietly mislead on every update.
  Wiring the precondition up needs a contract artifact that states it

Nine routes are therefore reported as skipped rather than turned into models: the seven custom
endpoints listed above plus the two nested `cancellation` actions. Run the CLI to see each path with
its reason.

## Writability comes from the request bodies

A field is writable only when a request body accepts it. `readOnly` remains authoritative, and a
route that declares no request body at all falls back to the `readOnly` flags with a reported note.

This is what keeps `/viewing-registrations` honest: its response carries `cancellationReason`,
`cancelledAt`, `status` and the audit fields, but `AuthenticatedViewingRegistrationRequest` and
`UpdateViewingRegistrationRequest` accept none of them, so the generated create and update bodies no
longer offer fields the server would ignore. Those fields stay readable.

Because the contract records a single `writable` flag, a field accepted by only one of the two bodies
stays writable and is reported in a note rather than being dropped from both.
