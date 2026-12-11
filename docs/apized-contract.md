# Apized contract artifact

> **Scope correction.** The supported input is whatever machine-readable spec a **running server
> already exposes** — OpenAPI produced by the application's own engine processor. Changing the Apized
> server to emit a richer artifact is explicitly **out of scope**: the `apized` repository is not to be
> modified for this. This document is retained as the target shape a generator would prefer, and as
> the list of facts OpenAPI does *not* provide (query grammar, per-field capabilities, page limits),
> which a generator must therefore treat as unsupported or configure explicitly rather than invent.

A machine-readable description of an Apized application's **generated API surface**, consumed by
client code generators.

This exists because Apized publishes no contract. OpenAPI served by a Micronaut application comes
from that application adding the Micronaut processor; it describes controller signatures but not
Apized's query grammar, scopes, page limits or capability restrictions.

Status: **proposed interface, not implemented.** `@apized/codegen` is built against golden fixtures
until the emitter exists. The shape below incorporates a feasibility review of the 2.0.6 processors
and corrects an earlier draft that over-promised what the processor can know.

## Scope: what this describes

It describes **generated Apized surfaces only** — the models reached through `@Apized` processing and
the routes the generator actually emits. It is not a description of the deployed HTTP API.

Out of contract by design: non-Apized application controllers, custom exception handlers, filters and
reverse proxies; security policy; the application's context path or base URL; custom binders and
serializers; runtime configuration.

## Placement

```
META-INF/apized/contract.json
```

Written once per compilation, when `roundEnv.processingOver()` is true, via
`Filer.createResource(CLASS_OUTPUT, "", "META-INF/apized/contract.json")`. Not once per model, and
never from inside the existing per-model stream callback: the Filer permits one resource creation per
path per compilation, and a per-model write would publish an incomplete first round.

The processor already uses `Filer`, `Writer` and `StandardLocation`, so no new runtime dependency is
needed. Do not add Jackson or serde to emit one deterministic JSON resource.

Absence is normal — older versions simply have no artifact. Consumers must fail with a clear message
rather than guessing.

## Versioning

- `contractVersion` is a semver string, independent of the Apized version.
- Consumers accept the same **major**, ignore unknown properties, and error on a different major.
- Additive fields do not bump the major. Removing, renaming or reinterpreting a field does.
- Compile-time generation with golden-file tests per engine; never produced at runtime.

## Shape

```jsonc
{
  "contractVersion": "1.0",
  "generator": { "apizedVersion": "2.0.6", "engine": "micronaut" },
  "query": { "...": "see below" },
  "errors": { "shape": "unspecified" },
  "models": [
    {
      "name": "Employee",
      "path": "employees",
      "declaredPaths": ["employees"],
      "controller": true,
      "operations": [
        { "kind": "list", "method": "GET" },
        { "kind": "get", "method": "GET" },
        { "kind": "create", "method": "POST" },
        { "kind": "update", "method": "PUT", "overridden": true },
        { "kind": "remove", "method": "DELETE" }
      ],
      "scopes": ["organization"],
      "maxPageSize": 100,
      "fields": [
        { "name": "id", "type": "uuid", "readable": true, "writable": false },
        { "name": "name", "type": "string", "requiredByDeclaredConstraint": true, "searchable": false, "sortable": false, "expandable": false },
        { "name": "version", "type": "number", "version": true, "readable": true, "writable": true },
        { "name": "organization", "type": "relation", "readable": true, "writable": true,
          "relation": { "kind": "manyToOne", "target": "Organization", "local": true } }
      ]
    }
  ]
}
```

### `path` versus `declaredPaths`

`getPaths` can derive several candidate paths when a model declares multiple scopes, but the
controller template renders only the first. Emit `path` as the **actually served** mapping —
`path[0]` — and put the remaining derived candidates in `declaredPaths`, explicitly non-routable.
Never publish unroutable alternatives as routes.

### `operations`

An operation is a **route descriptor**, not a bare name: `{ kind, method, overridden? }`, where `kind`
is one of `list`, `get`, `create`, `update`, `remove`. `method` is the generated HTTP verb.

`overridden: true` means the application supplied an `@Apized.Extension.Action` that replaces the
implementation of a standard `kind`. It does **not** mean a new endpoint, and it must not be rendered
as a distinct custom route.

Custom non-CRUD endpoints are **out of contract in v1**. The current processor knows extension Java
method names but generates no independent custom path or verb, and the controller template does not
render extension controller methods at all. Describing them requires a future explicit annotation
carrying route metadata.

Only models with `Layer.CONTROLLER` have routes: emit `controller: false` with an empty `operations`
list for service- or repository-only models.

### `query`

```jsonc
{
  "search": { "param": "search", "separator": ",", "operators": ["=","!=","~=",">",">=","<","<=","<>","<!>"], "nested": "unsupported" },
  "sort":   { "param": "sort", "ascending": ">", "descending": "<", "separator": ",", "nested": "unsupported" },
  "fields": { "param": "fields", "separator": ",", "nested": "supported" },
  "paging": { "pageParam": "page", "pageSizeParam": "pageSize", "indexBase": 1, "defaultPageSize": 50, "maxPageSize": 100 }
}
```

When `nested` is `"supported"`, the **first** segment of a search or sort path must be a field that
declares a `relation`; a scalar field is never a traversal head. Selection wildcards (`field.*`,
`*`) likewise apply only to fields flagged `expandable`. Widen nothing on the strength of a scalar's
presence. A generated runtime guard may still reject malformed path segments that TypeScript template
literals cannot describe, so generated documentation must not claim the types and runtime accept
exactly the same strings.

`nested` means **dotted top-level list predicate and sort paths** specifically. It is distinct from
the nested object trees the serializer accepts when expanding relations, which this field does not
describe. It must be `"unsupported"` for search and sort until the server fixes the traversal bugs
recorded in `docs/package-roadmap.md`: both engines reset a dotted path to `root`, take an `INNER`
join and keep only the second segment, so a deeper path may filter the wrong property and an unknown
first property silently drops the predicate.

`indexBase` and `defaultPageSize` must reflect what the templates actually emit, not a convention.
Verified in source across both engines: generated list handlers bind an omitted `page` as **1** and an
omitted `pageSize` as **50** (`micronaut-core/src/main/resources/templates/Controller.ft:69`,
`spring-core/src/main/resources/templates/Controller.ft:66`), with no engine difference. The
repositories then convert the external 1-based index to their framework's zero-based index
(`Pageable.from(page - 1, …)`, `PageRequest.of(page - 1, …)`) and echo the **external** page number
back in the response. So the wire format is 1-based end to end, and a client must never send 0.

An earlier report of page 0 with size 10 came from an application that omits falsy parameters, so its
zero was never transmitted and the server default applied. The golden fixtures remain the authority. There is deliberately **no `valuePattern`**: the parser locates an operator anywhere in a
term and splits on commas, so no reliable general value grammar can be published.

### Field semantics

| Property | Meaning |
| --- | --- |
| `name` | Wire property name. |
| `type` | `string`, `number`, `boolean`, `uuid`, `timestamp`, `enum`, `array`, `object`, `relation`, `unknown`. |
| `format` | Optional refinement, e.g. `date-time`. |
| `requiredByDeclaredConstraint` | Only that a recognised Bean Validation constraint (`@NotNull`, `@NotBlank`, …) is declared. Not a runtime guarantee: `BaseModel.validate()` is overridable. |
| `requiredOnCreate` / `requiredOnUpdate` | Optional explicit refinement. Create-required does not imply update-required, because update accepts partial bodies. |
| `readable` / `writable` | Derived from static serialization annotations such as `@JsonProperty(access = READ_ONLY)` and `@JsonIgnore`. `@JsonIgnore` alone means absent from the response, not necessarily unwritable — so do not merge the three concepts into one `readOnly` flag. |
| `version` | Set only by detecting JPA `@Version`. Never inferred from the field name or type. Note `BaseModel.version` is `@Version` but not Jackson read-only, so the client must be told explicitly when to submit it. |
| `searchable` / `sortable` | Query capability, default **false**. See opt-in rule below. |
| `expandable` | Structurally selectable via `fields`. Never implies filterability, authorization, or that the value is present. |
| `relation` | `{ kind, target, local }` plus `federation: { api, type, uri }` when federated. |

Enum and array fields need their members, which the first draft omitted:

- `enum` fields must carry `values: string[]`. Without it the generated type is `string`, and no
  members are invented.
- `array` fields may carry `items` (`string`, `number`, `boolean`, `uuid`, `timestamp`, `object`,
  `unknown`). Without it the generated type is `unknown[]`.

Defaults, so that absent means "unknown" rather than "assume the permissive case":

- Absent `readable` or `writable` means **true** — a field with no serialization annotation is
  serialized both ways.
- Every **capability** flag (`searchable`, `sortable`, `expandable`) defaults to **false**. Absence
  never grants a capability.
- Absent `controller` is derived from whether operations are declared. `controller: false` with
  operations, and `controller: true` with none, are both inconsistent and must be refused.
- Absent `relation.local` is derived from whether the target is a declared model. `local: true` with
  an undeclared target, or `local: false` without a federation descriptor, must be refused.
- `method` must match the canonical verb for its `kind` (list/get `GET`, create `POST`, update
  `PUT`, remove `DELETE`); a conflicting pair is an inconsistent contract.

Response optionality is deliberately narrow. A generated response type marks a field required only
when it is the identifier (`id`) or carries `version: true`. Everything else is optional, because the
artifact cannot express nullability and claiming presence would invent a guarantee. `requiredByDeclaredConstraint`
describes creation, not response presence. For updates, a field is required only when
`requiredOnUpdate: true` is declared, and otherwise every field is optional.

A `version` field flagged `version: true` but not `writable` is excluded from the create body and
included in the update body: it is server-assigned on creation and submitted as a precondition on
update.

A writable relation field is typed as the target's response type or a minimal `{ id }` reference;
federated targets stay `unknown` plus the federation descriptor rather than a fabricated schema.

`relation.kind` is the JPA association kind — `oneToOne`, `manyToOne`, `oneToMany`, `manyToMany` —
not a lossy `one`/`many`, because ownership matters for writes. A federated target is an arbitrary
string that may not be a local model: emit `local: false` with the federation descriptor and do not
invent a schema for it.

Type mapping must be normative and finite: map Java `TypeMirror` to the listed contract types,
including primitives, wrappers, `String`, `UUID`, temporal types, enums, arrays, collections, maps
and Jackson JSON types. Emit `unknown` rather than a Java fully-qualified name.

**Inherited fields are required.** The existing relationship scans use `getEnclosedElements()`, which
excludes `BaseModel` fields. Descriptor extraction must walk the superclass chain up to `BaseModel`
and define shadowing order, or the artifact will omit `id`, the audit fields and `version` — the very
fields a generated client needs.

**Searchable/sortable are opt-in.** No annotation or configuration declares them today, and the
repository accepts arbitrary field strings. Emit `false` for every field unless a new explicit
annotation or configuration says otherwise. Do not mark `createdAt` sortable merely because it is the
default sort: an implementation default is not a published capability.

### `errors`

`"shape"` is `"unspecified"` in v1. Record the value; do **not** emit an error body type for it.
Field names such as `errors[].message` are not defined by this contract, so generating a DTO would
invent an interface consumers would start parsing. The processor cannot inspect effective runtime exception mapping,
and applications can register their own handlers, filters or proxies. Declare a concrete shape only
after a versioned, framework-owned error DTO exists; until then any emitted value is documentation,
not a guarantee, and a client must not rely on it for parsing.

## Consumer requirements

Validation must also refuse inconsistencies that span models or exceed a limit: two models
declaring the same served `path`, and a model whose `maxPageSize` is below the grammar's
`defaultPageSize`. An empty `models` array is valid — an application may expose no `@Apized` models.

A conforming generator:

1. Rejects an unsupported `contractVersion` major; ignores unknown properties.
2. Derives response, create and update types from the field flags — omitting non-`writable` fields
   from create and update, making create fields required only when declared, making every update
   field optional, and including `version` when it is flagged.
3. Emits resource descriptors carrying `path`, `operations`, `scopes` and `maxPageSize`.
4. Builds query capability from `query` and per-field flags only. When `nested` is `"unsupported"`,
   a nested predicate or sort must be **inexpressible in the generated types**, not merely rejected
   at runtime.
5. Never derives a query builder from relationship metadata, and never treats `expandable` as
   filterable.
6. Treats generated output as reviewable source with deterministic ordering, not a hidden build step.

## Golden-file testing

Per engine and version, load the generated artifact from the test runtime classpath and compare it to
a checked-in fixture structurally (canonicalised JSON), not byte-for-byte pretty output, unless the
writer deliberately sorts models and fields. The fixtures — not this document — are the authority on
paging index base, default page size and operator tokens.
