# Design: consuming generated resource descriptors

Status: **implemented** in `@apized/client` and `@apized/react`. See `docs/apized-contract.md` and
section 9 of `docs/package-roadmap.md` for why this matters.

Implementation notes that differ from the proposal, or that the proposal left open:

- The client overloads lead with the model type parameter (`resource<T = unknown, D extends
  ResourceDescriptor>`) so `client.resource<Employee>(descriptor, scope)` still types the results.
  The cost is that an explicit type argument widens `D`, losing the operation and scope restrictions
  at that call site. Inference — which is the normal call — keeps them exact. Prefer
  `resource(descriptor).list<Employee>()` when both matter.
- `maxPageSize` violations reject the returned promise rather than throwing synchronously, matching
  every other query-validation error in this client (bad page, search value, sort field). The check
  still runs before any transport call, so nothing is sent.
- The request verb comes from the descriptor's `method`, validated against the allowed set. The
  canonical kind-to-verb pairing is enforced by contract validation, not by the client.
- `useApizedCreate`, `useApizedUpdate` and `useApizedRemove` still take a path string or
  `{ path, scope }`. Descriptor support for mutations is deliberately not implemented yet; the
  client-side surface already restricts which of those operations are callable.
- A runtime guard checks descriptor shape and requires the scope object's own keys to match the
  declared tuple exactly, because excess-property checking only protects fresh object literals.

## Problem

`@apized/codegen` emits, per model, a descriptor typed `as const satisfies ResourceDescriptor`:

```ts
export const employeeResource = {
  name: 'Employee',
  path: 'organizations/[organization]/employees',
  operations: [{ kind: 'create', method: 'POST' }, /* … */],
  scopes: ['organization'],
  maxPageSize: 50,
} as const satisfies ResourceDescriptor;
```

Nothing consumes it. A caller generates the types and then writes the path and scope by hand:

```ts
client.resource('organizations/[organization]/employees', { organization })
```

which is the duplication the contract artifact was built to remove. Worse, it is unchecked: the path,
the scope name and the available operations can all drift from the generated contract without a
compile error.

## Proposed API

### Client

`resource()` accepts a descriptor instead of a string, and requires exactly the scope values the
descriptor declares:

```ts
const employees = client.resource(employeeResource, { organization });
await employees.list({ page: 1 });
```

- Scope values are keyed by the descriptor's `scopes` tuple, so a missing or misspelled scope is a
  type error and an extra key is rejected.
- A descriptor with no scopes takes no second argument.
- `maxPageSize` is enforced client-side before the request, so an over-large `pageSize` fails with a
  clear local error instead of a server 400.

### Operations

The returned object exposes only the operations the descriptor declares:

```ts
employeeResource.operations // includes 'create'
serviceResource.operations  // ['list', 'get'] only
serviceResource.create(...) // compile error
```

Today a caller can call `create` on a read-only resource and discover at runtime that the route does
not exist. Deriving the surface from `operations` turns that into a compile error. The three
non-controller models already generate `never` create/update types, so this is consistent with what
codegen already promises.

### React

`useApizedList(key, descriptor, options)` and `useApizedGet(key, descriptor, id, options)` accept a
descriptor and include its path and scopes in the query key automatically, so a scope change
invalidates the query without the caller restating it.

## Compatibility

Existing string paths keep working unchanged. A string path carries no capability information, so it
exposes every operation and validates no page limit — exactly today's behaviour. This is additive;
nothing is removed or tightened.

## Open questions

1. **Where do scope values come from?** Options: a second argument as above (explicit, verbose, type
   safe), a callback `() => ({ organization })` (defers evaluation, helps when scope arrives later),
   or a client-level default scope resolver (concise, hides a data dependency). The second argument is
   the least magical and is proposed first.
2. **Should `maxPageSize` throw or clamp?** Throwing is honest and testable; clamping silently changes
   what the caller asked for. Proposed: throw.
3. **Does the operation restriction belong on the descriptor-typed object only?** A caller who needs
   an escape hatch can still use a string path. Proposed: keep string paths unrestricted.
4. **Descriptors as runtime values.** They are plain objects, so they cross module boundaries and can
   be listed. Confirm no generated field is sensitive — they carry route shape only, never tokens or
   credentials.

## Non-goals

- Runtime discovery: the client never fetches a contract at runtime.
- Authorization: `operations` describes what routes exist, not what the current user may do.
- Deriving search/sort capability at the call site: that stays in the generated helpers, which are
  already type-constrained by the contract's grammar.
