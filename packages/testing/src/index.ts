import type { Page } from '@apized/client';

/** One request the client made, as the fake transport saw it. */
export interface RecordedRequest {
  /** Path and query only, so assertions do not depend on the base URL or the host. */
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
  /** The credential mode the client sent, which a cookie-authorised request depends on. */
  credentials: RequestCredentials | undefined;
  /** The abort signal, so a test can assert a request is cancellable rather than just "sent". */
  signal: AbortSignal | undefined;
  /** The raw input, for a caller that needs the full URL. */
  url: string;
}

export interface FakeTransport {
  /** Pass this as the client's `fetch` option. */
  fetch: typeof fetch;
  /** Every request so far, in order. */
  requests: RecordedRequest[];
  /** The path of the last request, which is what most assertions want. */
  readonly lastPath: string;
  /** The last request, or `undefined` before anything was sent. */
  readonly last: RecordedRequest | undefined;
  reset(): void;
}

type Reply = Response | (() => Response | Promise<Response>);

const pathOf = (input: string | URL | Request): string => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  try {
    const parsed = new URL(url, 'http://fake.invalid');
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
};

const headersOf = (headers: HeadersInit | undefined): Record<string, string> => {
  const record: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => { record[key] = value; });
  return record;
};

/**
 * A transport that replays queued replies and records what the client sent.
 *
 * This is the seam three applications wrote by hand. It exists so a test can assert on paths and
 * verbs without a server, and so the same assertions do not have to be written again per package.
 *
 * Replies are consumed in order. When the queue empties the last reply is reused, unless `strict`,
 * which throws instead — a test that expected three requests should not silently pass with two.
 */
export function fakeTransport(replies: Reply[], options: { strict?: boolean } = {}): FakeTransport {
  const requests: RecordedRequest[] = [];
  let index = 0;
  const next = async (): Promise<Response> => {
    if (replies.length === 0) throw new Error('fakeTransport has no replies queued');
    const reply = replies[Math.min(index, replies.length - 1)];
    index++;
    // A queued Response is cloned on every reply and never handed out itself: its body can only be
    // read once, and the same instance has to stay pristine so it can be reused.
    if (typeof reply === 'function') return reply();
    return reply.clone();
  };
  return {
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : undefined;
      requests.push({
        path: pathOf(input),
        method: (init?.method ?? request?.method ?? 'GET').toUpperCase(),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
        headers: headersOf(init?.headers),
        credentials: init?.credentials,
        signal: init?.signal ?? undefined,
        url: typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      });
      if (options.strict && index >= replies.length) throw new Error(`fakeTransport received more requests than the ${replies.length} queued replies`);
      return next();
    },
    requests,
    get lastPath() { return requests.length > 0 ? requests[requests.length - 1].path : ''; },
    get last() { return requests[requests.length - 1]; },
    reset() { requests.length = 0; index = 0; },
  };
}

/** A JSON reply, for the common case. */
export const jsonReply = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An Apized error reply: `{ errors: [{ message, field? }] }`. */
export const apizedErrorReply = (status: number, message: string, field?: string): Response =>
  jsonReply({ errors: [{ message, ...(field === undefined ? {} : { field }) }] }, status);

/** A Micronaut error reply: `{ message }`. */
export const micronautErrorReply = (status: number, message: string): Response => jsonReply({ message }, status);

/** A no-content reply, for endpoints and deletes that send nothing back. */
export const noContentReply = (): Response => new Response(null, { status: 204 });

/** Builds a page body with the shape the generated handlers return. */
export function fakePage<T>(content: T[], overrides: Partial<Page<T>> = {}): Page<T> {
  return { content, page: 1, pageSize: 50, totalPages: 1, total: content.length, ...overrides };
}

/**
 * Some tests need a browser origin, because a relative base URL resolves against
 * `globalThis.location.origin` and the client throws without one.
 *
 * Returns a restore function. Only for tests: application code must never call this.
 */
export function withLocationOrigin(origin = 'http://localhost'): () => void {
  const holder = globalThis as { location?: { origin?: string } };
  const previous = holder.location;
  holder.location = { ...previous, origin };
  return () => {
    if (previous === undefined) delete holder.location;
    else holder.location = previous;
  };
}

/**
 * Whether a request init represents a write.
 *
 * The client always sets `method`, including `GET`, so a test that treated a present method as a
 * mutation broke on reads. This makes the intent explicit.
 */
export const isMutation = (init: { method?: string } | undefined): boolean => {
  const method = (init?.method ?? 'GET').toUpperCase();
  return method !== 'GET' && method !== 'HEAD';
};
