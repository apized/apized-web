# Proposal: make nested search fail instead of answering a different question

Status: **proposal for the `apized` repository. Nothing there has been changed.** This document lives
in `apized-web` so it can be reviewed before any server code is touched.

## The defect

Both engines implement dotted search paths with the same loop. Verified in source, not inferred:

- Micronaut `micronaut/micronaut-core/src/main/java/org/apized/micronaut/server/mvc/RepositoryHelper.java:99-121`
- Spring `spring/spring-core/src/main/java/org/apized/spring/server/mvc/CriteriaHelper.java:81-103`

```java
String field = searchTerm.getField();
From from = root;
while (field.contains(".")) {
  List<String> split = List.of(searchTerm.getField().split("\\."));
  Optional<BeanProperty<Object, Object>> property = fieldClassIntrospection.getProperty(split.get(0));
  if (property.isEmpty()) continue termLoop;              // ← predicate silently dropped
  from = ((PersistentEntityFrom<?, ?>) root).join(split.get(0), Join.Type.INNER);
  field = split.get(1);                                   // ← everything after segment 2 discarded
  if (Model.class.isAssignableFrom(property.get().getType())) {
    fieldClassIntrospection = BeanIntrospection.getIntrospection(property.get().getType());
  } else break;
}
```

### Failure 1: `a.b.c` is evaluated as `a.b` (reproduced)

`field` is reassigned to `split.get(1)`, which never contains a dot, so the loop exits after one pass.
`a.b.c`, `a.b.c.d` and `a.b` are all identical queries. The caller asked for `c` on the entity related
through `a.b`; the server filters `b` on the entity related through `a`.

**Reproduced against a live Micronaut test context** (temporary probe, reverted):

```
one-hop  billing.companyName='Oganization A LTD'          => [Org A]
two-hop  billing.address.city='City A'                    => BadRequestException: Invalid relationship identifier 'City A'
two-hop  billing.address.line1='Org A line 1'             => BadRequestException: Invalid relationship identifier 'Org A line 1'
three-seg billing.companyName.doesNotExist='Oganization A LTD' => [Org A]
three-seg billing.companyName.doesNotExist='NOPE'              => []
```

So the outcome depends on what the truncated path lands on:

- **Truncation ends in a relation** — the relation's value is validated as an identifier, so the
  request fails loudly with `BadRequestException`. Annoying, but safe.
- **Truncation ends in a scalar** — no identifier validation fires, the extra segments are silently
  discarded, and the request **succeeds against a different filter**. `billing.companyName.doesNotExist`
  is answered as `billing.companyName`. That is the dangerous case: a 200 with rows the caller did not
  ask for.

### Why the truncation happens: three independent blockers

The `while` loop looks like it supports depth, and the commit that introduced it says so —
`eaac5c6` (2023-02-09, "Support metadata querying deeper than current model") changed
`if (field.contains("."))` to `while (field.contains("."))`. The body was never updated, so the loop
can never run twice:

1. **`split` is recomputed from the original string.** `List.of(searchTerm.getField().split("\\."))`
   re-splits the *whole* field on every pass instead of the remaining part, so `split.get(1)` is always
   the same segment and `field` never contains a dot again.
2. **`field = split.get(1)` discards the tail.** It keeps the second segment and throws away everything
   after it, instead of consuming the first segment and keeping the rest.
3. **`from = root.join(...)` always joins from the root.** Even if the loop iterated, each join would be
   a sibling of the first rather than nested under it, so joins would never chain.

Any one of these alone breaks depth; together they make the `while` decorative. The same three lines
appear in `CriteriaHelper.java`, so both engines share the defect, and the loop is unchanged from
`1.1.8` through `2.0.6` to `3.0.0` apart from `3.0.0` adding relationship-identifier validation
(`451ec65`), which is what turns one of the failure shapes into a clean `400`.

This also explains why one-hop nested search is real and tested: `a.b` reaches the loop once, where all
three bugs are invisible.

A corrected loop would consume the head and keep the tail, and join from the previous `from`:

```java
String remaining = searchTerm.getField();
From from = root;
BeanIntrospection<Object> target = introspection;
while (remaining.contains(".")) {
  int dot = remaining.indexOf('.');
  String head = remaining.substring(0, dot);
  remaining = remaining.substring(dot + 1);
  Optional<BeanProperty<Object, Object>> property = target.getProperty(head);
  if (property.isEmpty()) continue termLoop;   // skip stays intended
  from = from.join(head, Join.Type.INNER);
  target = BeanIntrospection.getIntrospection(property.get().getType());
}
String field = remaining;
```

### Not a failure: an unknown first segment skips the predicate

`if (property.isEmpty()) continue termLoop;` skips the term rather than erroring. **This is intended
behaviour, confirmed by the project owner, and is not proposed for change.** It is recorded here only
because it bounds what a client may assume: a filter on a relation that does not exist yields the
unfiltered set, so an application must not treat a nested search term as a guarantee that filtering
happened. Generated clients therefore must not emit nested paths unless a server explicitly opts in.

### Failure 3 (adjacent): nested sorting

Both engines pass a dotted sort field straight to the framework's `Sort` with no path resolver
(`RepositoryHelper.java:241-252`, `CriteriaHelper.java:181-192`). Whatever the framework does with an
unresolvable nested property — throw, ignore or mis-sort — is unspecified by Apized and differs per
engine. The same class of problem with no defined behaviour.

## Three different mechanisms, often confused

Deep paths appear to work because two of the three mechanisms genuinely do. Distinguishing them
matters, because the defect only affects the third.

| Mechanism | Depth | Where |
| --- | --- | --- |
| `fields` projection, dotted or nested | any depth | `ModelSerde` walks the encoder's current path and descends the `fields` map per segment, so `fields=legs.index,name` works |
| Nested `search`/`sort` trees for entities reached while serializing | per nested resource | The same walker descends `search` and `sort` maps by path |
| Dotted field string at the **top-level** `search` parameter | one relationship hop | The loop in this proposal |

So a request like `?fields=legs.index` is a projection and is depth-capable. A request like
`?search=legs.index>3` is a top-level dotted search and handles exactly one hop. They are not the same
feature, and "nested search works" from experience with the first does not imply anything about the
third.

Inventory of the surveyed applications: no application sends a top-level dotted search at all, and the
only dotted sort is a two-segment path. That makes this a latent API-shape defect rather than something
observed in production — which is the argument for fixing it cheaply now rather than urgently.

## Why it matters now

`@apized/client` rejects dotted search and sort paths by default precisely because of this, and
`@apized/codegen` makes them **inexpressible in generated types** when a contract says
`nested: "unsupported"`. That is a mitigation, not a fix: the server still accepts the request from any
other client, and still silently returns the wrong rows.

One-hop nested search *does* work and is genuinely useful (`status = "active"` on a related entity).
Today it cannot be offered, because the same syntax silently misfires one segment deeper.

## Proposed change

Two options. The first is small and removes the wrong-answer class; the second makes depth > 1 work.

### Option A (recommended): reject what cannot be answered correctly

- Any search field with **more than two** segments → `400 Bad Request` naming the field.
- A dotted **sort** field → `400` for the same reason, until sorting is given a resolver.

Nothing else changes. In particular an unknown first segment keeps skipping the predicate, because
that is intended and this proposal does not touch it.

Effect: `a.b` keeps working exactly as it does today. `a.b.c` starts failing loudly instead of
answering a different question. Bodies of the form `{"errors":[{"message": …}]}` fit the error shape
clients already parse.

Patch shape, in place of the loop above (Micronaut; Spring is the same code):

```java
String[] split = searchTerm.getField().split("\\.");
if (split.length > 2) {
  throw new BadRequestException("Search field '" + searchTerm.getField()
      + "' traverses more than one relation; only 'relation.property' is supported");
}
if (split.length == 2) {
  Optional<BeanProperty<Object, Object>> property = fieldClassIntrospection.getProperty(split[0]);
  // An unknown relation keeps its documented behaviour: the term is skipped, not rejected.
  if (property.isEmpty()) continue termLoop;
  from = ((PersistentEntityFrom<?, ?>) root).join(split[0], Join.Type.INNER);
  field = split[1];
  if (Model.class.isAssignableFrom(property.get().getType())) {
    fieldClassIntrospection = BeanIntrospection.getIntrospection(property.get().getType());
  } else break;
}
```

> Because some truncations throw and others silently mis-answer, a caller cannot detect the problem
> from the response. That asymmetry is the strongest argument for Option A over "document it".

### Option B (later): resolve arbitrary depth

Walk one join per relation segment, continuing `from` from the previous join rather than always from
`root`, and stop at the first non-relation. This makes `a.b.c` mean what it says. It needs a join depth
limit, a decision on `INNER` versus `LEFT` per hop, and query-complexity limits — a design task, not a
patch. Worth doing only if real consumers need depth beyond one.

## Behavioural notes for the release

- **`INNER` join semantics stay.** Rows whose relation is null are excluded from a nested search. That
  is existing behaviour and should be documented rather than silently changed.
- **Clients sending deep paths will start failing.** That is the point, but it is a behaviour change:
  it belongs in the changelog as a fix that can surface previously hidden mistakes. Our own client
  rejects these paths client-side, so our packages are unaffected either way.
- **Flat searches are untouched.** No change for `name=`, `createdAt>` and friends.
- Once Option A ships, `nested` can be marked `"supported"` for **one hop** in the contract artifact,
  and `@apized/client` can enable `nestedPaths` for consumers whose server declares it.

## Tests to add (per engine)

1. `status=active` on a related entity returns the filtered set — the case that must keep working.
2. `relation.sub.property` → 400 with the field named, and **no rows returned**.
3. A dotted sort field → 400.
4. A flat search on the same endpoint still works, proving the guard did not over-reach.
5. `doesNotExist.field` still returns the unfiltered set — a regression test pinning the documented
   behaviour so a later refactor does not silently change it either way.

Test 2 is the assertion that fails today; test 5 exists so the skip behaviour is protected rather than
left ambiguous. A sixth is worth adding for the reproduced asymmetry: a three-segment path whose middle
segment is scalar must not return rows (`billing.companyName.doesNotExist='…'` currently does).

## What this does not fix

- The SQL interpolation risk in the Micronaut/PostgreSQL JSON metadata search. Separate issue, higher
  severity, needs its own proposal.
- Anything about the artifacts we would like the server to emit. Per the scope decision, that is not
  on the table.

## Decision requested

Approve Option A as a defect fix limited to over-deep paths and dotted sorts (and I will prepare the
patch for your review), or defer it and keep the client-side mitigation. Option B should not start
without a consumer that needs depth beyond one.
