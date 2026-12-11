# Apized contract artifact

A machine-readable description of an Apized application's API surface, emitted at **compile time**
by the Apized annotation processor, consumed by client code generators.

This exists because Apized publishes no contract today. OpenAPI served by a Micronaut application
comes from that application adding the Micronaut processor; it describes controller signatures but
not Apized's query grammar, scopes, page limits or capability restrictions. Generating a client
from it would produce types without a safe query builder.

Status: **proposed interface, not yet implemented.** The emitter does not exist in the `apized`
repository yet, and `@apized/codegen` is built against golden fixtures until it does.

## Placement

```
META-INF/apized/contract.json
```

Emitted by the annotation processor that already generates controllers, since it already sees
operations, scopes, `maxPageSize` and model elements. An application may serve it statically; the
packages never require that.

Absence of the artifact is normal: applications on older versions, or without the processor change,
simply do not have one. Consumers must fail with a clear message rather than guessing.

## Versioning

- `contractVersion` is an independent semantic version string, not the Apized version.
- Consumers accept the same **major** and ignore unknown properties. A different major is an error.
- Additive fields do not bump the major. Removing, renaming or reinterpreting a field does.
- The artifact is generated and golden-file tested at compile time; it is not produced at runtime.

## Shape

```jsonc
{
  "contractVersion": "1.0",
  "generator": { "apizedVersion": "2.0.6", "engine": "micronaut" },
  "query": { "...": "see below" },
  "errors": { "shape": "apized", "fieldErrors": "errors[].field" },
  "models": [
    {
      "name": "Employee",
      "path": "employees",                 // relative, no leading slash
      "operations": ["list", "get", "create", "update", "remove"],
      "scopes": ["organization"],          // placeholder names used in nested paths
      "maxPageSize": 100,
      "fields": [
        { "name": "id", "type": "uuid", "readOnly": true },
        { "name": "name", "type": "string", "required": true, "searchable": true, "sortable": true },
        { "name": "version", "type": "number", "version": true },
        { "name": "organization", "type": "relation", "relation": { "target": "Organization", "cardinality": "one" } }
      ]
    }
  ]
}
```

### `query`

Describes the grammar the **server actually implements**, so a generated query builder cannot
express something the server mishandles.

```jsonc
{
  "search": {
    "separator": ",",
    "param": "search",
    "operators": ["=", "!=", "~=", ">", ">=", "<", "<=", "<>", "<!>"],
    "valuePattern": "[^,!=~<>]+",
    "nested": "unsupported"
  },
  "sort": { "separator": ",", "param": "sort", "ascending": ">", "descending": "<", "nested": "unsupported" },
  "fields": { "separator": ",", "param": "fields", "nested": "supported" },
  "paging": { "pageParam": "page", "pageSizeParam": "pageSize", "indexBase": 0, "defaultPageSize": 10, "maxPageSize": 100 }
}
```

`nested` is `"supported"` or `"unsupported"`. It must be `"unsupported"` until the server fixes the
traversal bugs recorded in `docs/package-roadmap.md`: both engines reset a dotted path to `root`,
take an `INNER` join and keep only the second segment, so deeper paths may filter the wrong
property and unknown first properties silently drop the predicate.

### Field semantics

| Property | Meaning |
| --- | --- |
| `name` | Property name as it appears on the wire. |
| `type` | `string`, `number`, `boolean`, `uuid`, `timestamp`, `enum`, `array`, `object`, `relation`. |
| `format` | Optional refinement, e.g. `date-time`. |
| `required` | Required on create. Absent or false means optional. |
| `readOnly` | Server-assigned: never sent on create or update, always present in responses. |
| `version` | Optimistic concurrency token, sent on update. |
| `searchable`, `sortable` | Scalar query capability. Omitted means not supported. |
| `expandable` | This field may appear in `fields` selection. Never implies filterability. |
| `relation` | `{ target, cardinality: "one" \| "many", federated? }`. Presence never implies search or sort support. |

Capabilities are stated per field and default to **unsupported**. A generator must not infer
searchability from a field's type, from a relation, or from the presence of an index.

### Operations

`list`, `get`, `create`, `update`, `remove`, plus custom operation names. A custom operation carries
`"custom": true` and a `method`, because these are not CRUD and must not be generated as CRUD.

### Errors

`errors.shape` is `"apized"` (`{errors:[{message,field,...}]}`) or `"micronaut"`
(`{message, ...}`). This is what lets a shared error model normalize both dialects instead of every
app parsing strings.

## Consumer requirements

A conforming generator:

1. Rejects an unsupported `contractVersion` major, and ignores unknown properties.
2. Emits types from `models[].fields`, keeping `readOnly`, `required` and `version` distinctions
   rather than flattening every field into one optional shape.
3. Emits resource descriptors carrying `path`, `operations`, `scopes` and `maxPageSize`.
4. Builds query capabilities from `query` and per-field flags only. It must refuse to emit nested
   search or sort when `nested` is `"unsupported"`, even if the server would accept the string.
5. Never emits a query builder from relationship metadata alone.
6. Treats generated output as reviewable source, not a hidden build step.

## Golden-file testing

The emitter must ship checked-in fixtures per engine and version, and the generator must have tests
that fail when the artifact changes shape. A silent contract change that alters generated types is
exactly the drift this artifact exists to prevent.
