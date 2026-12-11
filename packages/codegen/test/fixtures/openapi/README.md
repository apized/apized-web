# Live OpenAPI snapshot

`advert.openapi.yml` is a verbatim snapshot of a running Apized application's own OpenAPI document:

```
https://advertising-server.coimbra.studio/swagger/laas-advert-api-0.0.1.yml
```

fetched from the `swagger-ui` bootstrap on that host (`/swagger-ui/` → `url: contextPath +
'/swagger/<name>.yml'`). It is checked in unchanged as evidence of what a live server exposes, not as
a fixture we control — treat differences from a future fetch as informative, not as drift to fix.

What it actually contains (21 paths, 31 operations, 61 schemas):

- generate CRUD routes and their verbs, including nested paths such as `/adverts/{advertId}/viewings`
- `sort`, `search`, `page` and `pageSize` query parameters, with `default: 1` and `default: 50`
- `SearchOperation` as an enum (`eq`, `ne`, `like`, `gt`, `gte`, `lt`, `lte`, `in`, `nin`) and
  `SearchTerm` / `SortTerm` object schemas
- entity schemas composed with `allOf` over `BaseModel`, with `readOnly: true` on `id`, formats
  (`uuid`, `date-time`), `maxLength` and descriptions

What it does **not** contain, and a generator must therefore not invent:

- which fields are searchable or sortable
- whether nested search or sort is supported
- scope placeholders or a per-model page cap
- any statement that an operation is an implementation override rather than a distinct route
