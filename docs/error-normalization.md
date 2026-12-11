# Design: shared error normalization

Status: **implemented** in `@apized/client` as `apiProblem` plus the `onProblem` and `errorShape`
options. Ranks first on convergent duplication — three unrelated apps built the same bridge
independently.

## Problem

`@apized/client` throws `ApiError(status, body, response)` and leaves interpretation to the caller.
The server does not use one error shape: Apized returns `{ errors: [{ message, field? }] }` while
Micronaut returns `{ message }`. Every consumer therefore re-implements the same translation, and the
implementations diverge:

| App | Where | What it does |
| --- | --- | --- |
| `auth-web` | `src/api/Api.ts:93-98,123-143,270-282`, plus wrappers in `ApiKeys.ts:8-15` and `Passkeys.ts:93-100` | Maps `ApiError.body` back to a legacy `.errors` shape, joins messages, invokes callbacks |
| `vivi-web` | `src/api/Api.ts:39-41,95-146,249-261` | Five methods each handle string-or-Apized first message; always `response.json()`, so an empty or non-JSON 2xx rejects and status is lost |
| `infinity` | `src/subscription-api.ts:7-15`, overrides in `application-api.ts:33-37`, `dashboard-api.ts:39` | `RequestError` plus `errorMessage(status)`, with per-operation overrides |

Two of the three detect authorization failures by **matching substrings in the message text**. That is
the concrete harm: a wording change in the server silently changes client behaviour, and nothing
catches it.

## Proposed API

A normalizer plus an optional observer. Not a new error class — the existing `ApiError` stays the
thrown value so nothing that catches it changes.

```ts
export type ErrorShape = 'apized' | 'micronaut' | 'unspecified';

export interface ApiProblem {
  kind: 'http' | 'network' | 'aborted' | 'malformed';
  status: number;                       // HTTP status; 0 when no response was received
  message: string;                      // best-effort, never empty
  messages: string[];                   // every server message, in order
  fieldErrors: { field: string; message: string }[];
  cause?: unknown;
}

export function apiProblem(error: unknown, shape?: ErrorShape): ApiProblem;
```

```ts
createClient({ baseUrl, onProblem?: (problem: ApiProblem) => void });
```

`onProblem` observes every failure. It exists so an app can react to 401 or to a validation failure
**without parsing text** — the pattern two of the three apps were forced into.

## Rules

1. **Never invent policy.** A 401 does not mean "log out". Authorization failure handling stays in the
   application; the client reports status and shape only.
2. **Never throw from the normalizer.** `apiProblem()` accepts anything — an `ApiError`, a DOMException,
   a string, `undefined` — and always returns an `ApiProblem`.
3. **Never lose the status.** A body that cannot be read must not destroy the HTTP status; that is a
   bug already fixed once in this package and must not be reintroduced through normalization.
4. **Preserve the raw body.** `ApiError.body` continues to expose exactly what the server sent, so an
   app that wants the original shape is unaffected.
5. **Order preserved and de-duplicated only where identical.** `messages` keeps server order.
6. **No credentials or tokens in `ApiProblem`.** Only status, messages and field names.

## Shape detection

`shape` defaults to `'unspecified'`, which is what the contract artifact specifies for v1 because the
processor cannot know runtime exception mapping. Under `'unspecified'` the normalizer sniffs
deterministically, in this order:

1. `body.errors` is an array → Apized. Each entry contributes `message`, and `field` when present.
2. `body.message` is a string → Micronaut.
3. `body` is a string → use it when non-empty.
4. Otherwise → a generic message derived from the status.

Sniffing is a convenience, not a guarantee. When a contract eventually declares a concrete shape, pass
it explicitly and the sniffing is skipped.

## What this does not do

- It does not render or localize messages. Wording stays with the application.
- It does not map errors onto form fields automatically. It exposes `fieldErrors`; Formik or any other
  form library stays an application choice.
- It does not retry, and it does not decide that a failure is harmless.

## Open questions

1. **Should `onProblem` be able to suppress the throw?** Proposed no: observation only. Suppression
   invites error swallowing, which is how a failure becomes an empty screen.
2. **Should the normalizer be a separate entry point (`@apized/client/errors`) to keep the main bundle
   tiny?** It is a few hundred bytes; not worth a second entry point yet.
3. **Do the three apps get migrated in this repo?** No — they are separate repositories. This design
   ships the capability and documents the migration; adoption is a separate change per app.
