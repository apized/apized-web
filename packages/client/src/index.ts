export interface Page<T> {
  content: T[];
  page: number;
  pageSize: number;
  totalPages: number;
  total: number;
}

export type SearchOperator = '=' | '!=' | '~=' | '>' | '>=' | '<' | '<=' | '<>' | '<!>';
export interface SearchTerm { field: string; operator: SearchOperator; value: string | number | boolean; }
export interface SortTerm { field: string; direction: 'asc' | 'desc'; }
export interface RequestOptions { fields?: string[]; headers?: HeadersInit; signal?: AbortSignal; }
/** Per-grammar permission to send dotted search or sort field paths. Absent means "use the client default". */
export interface NestedPaths { search?: boolean; sort?: boolean; }
export interface ListOptions extends RequestOptions { page?: number; pageSize?: number; search?: SearchTerm[]; sort?: SortTerm[]; nestedPaths?: NestedPaths; }
export interface EndpointOptions { body?: unknown; query?: Record<string, string | number | boolean | readonly (string | number | boolean)[]>; headers?: HeadersInit; signal?: AbortSignal; response?: 'json' | 'none' | 'text' | 'blob' | 'arrayBuffer'; }
export interface ClientOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  /**
   * Default permission for dotted search and sort field paths. Off by default because both inspected
   * engines only resolve one relationship hop and silently drop deeper predicates, so a dotted path
   * can filter the wrong property rather than failing. Enable per grammar only against a server
   * verified to implement it, such as one whose contract declares `nested: "supported"`. A request
   * may override either flag through `ListOptions.nestedPaths`.
   */
  nestedPaths?: NestedPaths;
  /**
   * Observe every failed request as a normalised problem. Observation only: the original error is
   * still thrown, because a hook that can swallow a failure turns it into a silently empty screen.
   */
  onProblem?: (problem: ApiProblem) => void;
  /**
   * How the server describes errors. `unspecified`, the default, sniffs the body deterministically.
   * Pass a concrete shape only when a server is known to always use it.
   */
  errorShape?: ErrorShape;
}

/** The route kinds an Apized controller can serve. A descriptor lists the ones this resource has. */
export type ResourceOperationKind = 'list' | 'get' | 'create' | 'update' | 'remove';
/**
 * A route the generator emits: the operation kind and the verb it is served with.
 * `overridden` means an extension replaced the implementation; it is not a distinct route.
 */
export interface ResourceRoute {
  readonly kind: ResourceOperationKind;
  readonly method: string;
  readonly overridden?: boolean;
}
/**
 * A generated resource descriptor: route shape only. It carries no credentials, no host and no
 * policy, so it is safe to import, log and pass across module boundaries. `@apized/codegen` emits
 * these as `as const satisfies ResourceDescriptor`, which keeps the `scopes` and `operations` tuples
 * literal so the types below can restrict the client surface exactly.
 */
export interface ResourceDescriptor {
  readonly name: string;
  readonly path: string;
  readonly operations: readonly ResourceRoute[];
  readonly scopes: readonly string[];
  /** The page size the server accepts for this resource, when the contract states one. */
  readonly maxPageSize?: number;
}
/** The scope values a descriptor requires, keyed by its own `scopes` tuple. */
export type ResourceScopes<D extends ResourceDescriptor> = { -readonly [K in D['scopes'][number]]: string };
/** The operation kinds a descriptor declares. `never` when it declares none. */
export type DescriptorOperationKind<D extends ResourceDescriptor> = D['operations'][number]['kind'];
/** Every operation a resource can serve. A descriptor exposes only the subset it declares. */
export interface ResourceOperations<T> {
  list: <R = T>(options?: ListOptions) => Promise<Page<R>>;
  get: <R = T>(id: string, options?: RequestOptions) => Promise<R>;
  create: <R = T>(body: unknown, options?: RequestOptions) => Promise<R>;
  update: <R = T>(id: string, body: Partial<T>, options?: RequestOptions) => Promise<R>;
  remove: (id: string, options?: RequestOptions) => Promise<void>;
}
/**
 * The callable surface of a descriptor-typed resource: only the declared operations, plus the
 * descriptor that produced them. A descriptor with no operations yields a surface with no methods,
 * so calling one is a compile error rather than a runtime 404.
 */
export type ResourceSurface<D extends ResourceDescriptor, T = unknown> =
  Pick<ResourceOperations<T>, Extract<DescriptorOperationKind<D>, ResourceOperationKind>> & { readonly descriptor: D };
/**
 * The scope argument a descriptor requires: none when it declares no scopes, otherwise exactly the
 * values its `scopes` tuple names, as an object literal.
 */
export type ResourceScopeArgument<D extends ResourceDescriptor> = D['scopes'] extends readonly []
  ? []
  : string[] extends D['scopes']
    // A widened `readonly string[]` cannot name its keys, so the runtime guard has the last word and
    // the argument stays optional. A generated tuple keeps it required and exact.
    ? [] | [scope: ResourceScopes<D>]
    : [scope: ResourceScopes<D>];

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown, public readonly response: Response, options?: ErrorOptions) {
    super(`Apized request failed (${status})`, options);
    this.name = 'ApiError';
  }
}

/**
 * A failure thrown by the transport itself: no response was received.
 *
 * It exists because the error a `fetch` implementation throws is not reliably distinguishable from an
 * unrelated programming error. A `TypeError` from anywhere used to be reported as a network failure,
 * which is how a WebAuthn argument error was once classified as "the request could not be completed".
 */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    // Keep whatever the transport said: "connection lost" is the diagnostic a caller needs, and the
    // message is local rather than server text, so there is nothing sensitive to hide.
    const detail = cause instanceof Error && cause.message ? cause.message : undefined;
    super(detail === undefined ? 'The request could not be completed' : `The request could not be completed: ${detail}`, { cause });
    this.name = 'NetworkError';
  }
}

export class ResponseError extends Error {
  constructor(public readonly status: number, public readonly body: string, public readonly response: Response) {
    super(`Expected a JSON response from Apized (${status})`);
    this.name = 'ResponseError';
  }
}

/** How a server describes a failed request. `unspecified` sniffs the body. */
export type ErrorShape = 'apized' | 'micronaut' | 'unspecified';

/**
 * A failure described once, so an application can react to a status or a field error without
 * matching substrings in a message. It deliberately carries no credentials, and no policy: a 401 is
 * reported as a 401, not as "log out".
 */
export interface ApiProblem {
  kind: 'http' | 'network' | 'aborted' | 'malformed' | 'unknown';
  /** HTTP status, or 0 when no response was received. */
  status: number;
  message: string;
  messages: string[];
  fieldErrors: { field: string; message: string }[];
  cause?: unknown;
}

function collectMessages(body: unknown, shape: ErrorShape): { messages: string[]; fieldErrors: { field: string; message: string }[] } {
  const messages: string[] = [];
  const fieldErrors: { field: string; message: string }[] = [];
  const add = (message: unknown, field?: unknown): void => {
    if (typeof message !== 'string' || !message.trim()) return;
    messages.push(message);
    if (typeof field === 'string' && field) fieldErrors.push({ field, message });
  };
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    // Apized first: it is the more specific shape, and a body carrying both is an Apized error.
    if (shape !== 'micronaut' && Array.isArray(record.errors)) {
      for (const entry of record.errors) {
        const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : undefined;
        add(item?.message, item?.field ?? item?.property);
      }
    }
    if (shape !== 'apized' && typeof record.message === 'string') add(record.message);
  } else if (typeof body === 'string') {
    add(body);
  }
  return { messages, fieldErrors };
}

/**
 * Describe anything a request can throw. Never throws: it accepts an ApiError, a transport failure,
 * an abort, or a value that is not an error at all, because a normaliser that can fail is worse than
 * none.
 */
export function apiProblem(error: unknown, shape: ErrorShape = 'unspecified'): ApiProblem {
  if (error instanceof ApiError) {
    const { messages, fieldErrors } = collectMessages(error.body, shape);
    return {
      kind: 'http',
      status: error.status,
      message: messages[0] ?? `Request failed (${error.status})`,
      messages: messages.length ? messages : [`Request failed (${error.status})`],
      fieldErrors,
      cause: error,
    };
  }
  if (error instanceof ResponseError) {
    return { kind: 'malformed', status: error.status, message: 'The server response could not be read as JSON', messages: [], fieldErrors: [], cause: error };
  }
  const named = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined;
  if (named === 'AbortError') {
    return { kind: 'aborted', status: 0, message: 'The request was cancelled', messages: [], fieldErrors: [], cause: error };
  }
  if (error instanceof NetworkError) {
    return { kind: 'network', status: 0, message: error.message, messages: [], fieldErrors: [], cause: error };
  }
  const fallback = typeof error === 'string' && error.trim() ? error : 'The request failed';
  return { kind: 'unknown', status: 0, message: fallback, messages: [], fieldErrors: [], cause: error };
}

function selectedField(value: string): string {
  if (!/^(?:\w+\.)*(?:\w+|\*)$/.test(value)) throw new TypeError(`Invalid selected field: ${value}`);
  return value;
}

function propertyPath(value: string): string {
  if (!/^\w+(?:\.\w+)*$/.test(value)) throw new TypeError(`Invalid property path: ${value}`);
  return value;
}

const searchOperators: readonly string[] = ['=', '!=', '~=', '>', '>=', '<', '<=', '<>', '<!>'];

function query(url: URL, options: ListOptions, list: boolean, nestedPaths: Required<NestedPaths>): void {
  if (options.fields?.length) url.searchParams.set('fields', options.fields.map(selectedField).join(','));
  if (!list) return;
  for (const key of ['page', 'pageSize'] as const) {
    const value = options[key];
    if (value !== undefined) {
      if (!Number.isInteger(value) || value < 1) throw new RangeError(`${key} must be a positive integer`);
      url.searchParams.set(key, String(value));
    }
  }
  if (options.search?.length) url.searchParams.set('search', options.search.map(term => {
    if (!searchOperators.includes(term.operator)) throw new TypeError(`Unsupported search operator: ${term.operator}`);
    if (!['string', 'number', 'boolean'].includes(typeof term.value) || (typeof term.value === 'number' && !Number.isFinite(term.value))) throw new TypeError('Invalid search value');
    const value = String(term.value);
    // The server splits on commas and identifies operators anywhere in the term.
    if (!value || /[,!=~<>]/.test(value)) throw new TypeError('Search values must be nonempty and cannot contain commas or operator characters');
    const field = propertyPath(term.field);
    if (field.includes('.') && !nestedPaths.search) throw new TypeError('Nested search is not supported until server behavior is verified');
    return `${field}${term.operator}${value}`;
  }).join(','));
  if (options.sort?.length) url.searchParams.set('sort', options.sort.map(term => {
    const field = propertyPath(term.field);
    if (field.includes('.') && !nestedPaths.sort) throw new TypeError('Nested sorting is not portable across Apized engines');
    if (term.direction !== 'asc' && term.direction !== 'desc') throw new TypeError('Invalid sort direction');
    return `${field}${term.direction === 'asc' ? '>' : '<'}`;
  }).join(','));
}

const absoluteUrl = /^[a-z][a-z\d+.-]*:/i;

/** Resolves an absolute base URL as-is and a relative one against the browser's location origin. */
function resolveBase(value: string): URL {
  if (!value) throw new TypeError('baseUrl is required');
  if (absoluteUrl.test(value)) return new URL(value);
  const origin = (globalThis as { location?: { origin?: unknown } }).location?.origin;
  if (typeof origin !== 'string' || !origin || origin === 'null') throw new TypeError('relative baseUrl requires globalThis.location.origin; use an absolute HTTP(S) baseUrl outside a browser');
  // Compare origins after parsing: the URL parser normalizes whitespace, backslashes and dot segments,
  // so a raw-string check for "//" would miss forms that still change host.
  const resolved = new URL(value, origin);
  if (resolved.origin !== new URL(origin).origin) throw new TypeError('baseUrl must not be protocol-relative');
  return resolved;
}

const operationKinds: readonly string[] = ['list', 'get', 'create', 'update', 'remove'];
const requestMethods: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/**
 * The page size a request asks for when the caller omits `pageSize`.
 *
 * This mirrors the server's generated binding: the controller templates bind an omitted `pageSize`
 * to 50 on both engines and echo that size back, so 50 is what an omission really requests. It is
 * never sent implicitly — it only decides whether an omitted value already exceeds a descriptor's
 * declared `maxPageSize`, which is the one case where a caller must state a smaller size instead of
 * inheriting a default the server would refuse.
 *
 * The number lives here once. Do not inline it at other call sites: the React list state seeds its
 * own default from the same generated binding, in its own single constant.
 */
export const DEFAULT_PAGE_SIZE = 50;

/** Rejects a malformed descriptor before any request, so a bad one fails here rather than as a 404. */
function assertDescriptor(descriptor: ResourceDescriptor): void {
  if (!descriptor || typeof descriptor !== 'object') throw new TypeError('A resource descriptor must be an object');
  const { name } = descriptor;
  if (typeof name !== 'string' || !name) throw new TypeError('A resource descriptor requires a nonempty name');
  if (typeof descriptor.path !== 'string' || !descriptor.path) throw new TypeError(`The ${name} resource descriptor requires a nonempty path`);
  if (!Array.isArray(descriptor.operations)) throw new TypeError(`The ${name} resource descriptor requires an operations array`);
  if (!Array.isArray(descriptor.scopes)) throw new TypeError(`The ${name} resource descriptor requires a scopes array`);
  const seen = new Set<string>();
  for (const route of descriptor.operations) {
    if (!route || typeof route !== 'object') throw new TypeError(`The ${name} resource descriptor has a malformed operation route`);
    if (!operationKinds.includes(route.kind)) throw new TypeError(`Unsupported operation kind for ${name}: ${String(route.kind)}`);
    if (seen.has(route.kind)) throw new TypeError(`The ${name} resource descriptor declares ${route.kind} more than once`);
    if (typeof route.method !== 'string' || !requestMethods.includes(route.method)) throw new TypeError(`Unsupported method for ${name}.${route.kind}: ${String(route.method)}`);
    if (route.overridden !== undefined && typeof route.overridden !== 'boolean') throw new TypeError(`The ${name}.${route.kind} route has a non-boolean overridden flag`);
    seen.add(route.kind);
  }
  for (const scope of descriptor.scopes) {
    if (typeof scope !== 'string' || !scope) throw new TypeError(`The ${name} resource descriptor has an invalid scope name: ${String(scope)}`);
  }
  if (descriptor.maxPageSize !== undefined && (!Number.isSafeInteger(descriptor.maxPageSize) || descriptor.maxPageSize < 1)) {
    throw new RangeError(`The ${name} resource descriptor declares an invalid maxPageSize: ${String(descriptor.maxPageSize)}`);
  }
}

/**
 * Requires exactly the scope values the descriptor declares. The types already enforce this for a
 * literal generated descriptor; this guard catches JavaScript callers and widened values, where an
 * extra key would otherwise be silently ignored and a missing one deferred to the server.
 */
function descriptorScope(descriptor: ResourceDescriptor, scope: Record<string, string> | undefined): Record<string, string> {
  const { name, scopes } = descriptor;
  const supplied = scope === undefined ? [] : Object.keys(scope);
  if (scopes.length === 0) {
    if (scope !== undefined) throw new TypeError(`The ${name} resource declares no scopes, so it takes no scope argument${supplied.length ? `; received: ${supplied.join(', ')}` : ''}`);
    return {};
  }
  if (scope === undefined) throw new TypeError(`Missing scope parameters for ${name}: ${scopes.join(', ')}`);
  const missing = scopes.filter(declared => !Object.hasOwn(scope, declared));
  if (missing.length) throw new TypeError(`Missing scope parameters for ${name}: ${missing.join(', ')}`);
  const declared: readonly string[] = scopes;
  const extra = supplied.filter(key => !declared.includes(key));
  if (extra.length) throw new TypeError(`Unexpected scope parameters for ${name}: ${extra.join(', ')}`);
  for (const key of scopes) {
    const value = scope[key];
    if (typeof value !== 'string' || !value || value === '.' || value === '..') throw new TypeError(`Invalid scope parameter: ${key}`);
  }
  return scope;
}

/**
 * Enforces a descriptor's `maxPageSize` before the request. It throws rather than clamping, because
 * silently sending a different page size than the caller asked for hides the mismatch. An omitted
 * `pageSize` is compared at the size the request would actually ask for, so a limit below the default
 * is reported here instead of by the server.
 */
function checkPageLimit(descriptor: ResourceDescriptor, options: ListOptions | undefined): void {
  const limit = descriptor.maxPageSize;
  if (limit === undefined) return;
  const omitted = options?.pageSize === undefined;
  const pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  // An invalid page size is reported by the query builder, which owns its own message.
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) return;
  if (pageSize > limit) {
    throw new RangeError(`pageSize ${pageSize} exceeds the maximum of ${limit} that the ${descriptor.name} resource allows${omitted ? `; pageSize was omitted, so the default of ${DEFAULT_PAGE_SIZE} would be requested` : ''}`);
  }
}

export function createClient(config: ClientOptions) {
  const base = resolveBase(config.baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new TypeError('baseUrl must be an HTTP(S) URL without credentials');
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  if (base.search || base.hash) throw new TypeError('baseUrl must not contain a query or fragment');
  const transport = config.fetch ?? globalThis.fetch;
  if (!transport) throw new TypeError('fetch is not available');

  function target<T>(path: string, scope: Record<string, string> = {}) {
    if (!path || path.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(path) || /[?#]/.test(path)) throw new TypeError('resource path must be a relative path without query or fragment');
    const segments = path.replace(/^\/+|\/+$/g, '').split('/');
    const encoded = segments.map(segment => {
      const placeholder = /^\[([a-zA-Z_][a-zA-Z0-9_]*)\]$/.exec(segment);
      if (placeholder) {
        const name = placeholder[1];
        if (!Object.hasOwn(scope, name)) throw new TypeError(`Missing scope parameter: ${name}`);
        const value = scope[name];
        if (typeof value !== 'string' || !value || value === '.' || value === '..') throw new TypeError(`Invalid scope parameter: ${name}`);
        return encodeURIComponent(value);
      }
      if (!segment || segment === '.' || segment === '..' || segment.includes('\\') || /%2f|%5c|%2e/i.test(segment) || /[\[\]]/.test(segment)) throw new TypeError('Invalid resource path');
      return encodeURIComponent(segment);
    });
    const root = new URL(encoded.join('/'), base);

    async function request<R>(method: string, id: string | undefined, body: unknown, options: ListOptions = {}, list = false, expectsBody: boolean | 'none' | 'json' | 'text' | 'blob' | 'arrayBuffer' = true, params?: EndpointOptions['query']): Promise<R> {
      const type: 'none' | 'json' | 'text' | 'blob' | 'arrayBuffer' = expectsBody === true ? 'json' : expectsBody === false ? 'none' : expectsBody;
      const url = new URL(root);
      if (id !== undefined) {
        if (!id || id === '.' || id === '..') throw new TypeError('Invalid resource id');
        url.pathname += `/${encodeURIComponent(id)}`;
      }
      query(url, options, list, {
        search: options.nestedPaths?.search ?? config.nestedPaths?.search ?? false,
        sort: options.nestedPaths?.sort ?? config.nestedPaths?.sort ?? false,
      });
      if (params) for (const [key, value] of Object.entries(params)) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (!['string', 'number', 'boolean'].includes(typeof item) || (typeof item === 'number' && !Number.isFinite(item))) throw new TypeError('Invalid query value');
          url.searchParams.append(key, String(item));
        }
      }
      const headers = new Headers(typeof config.headers === 'function' ? await config.headers() : config.headers);
      new Headers(options.headers).forEach((value, key) => headers.set(key, value));
      if (body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
      try {
        let response: Response;
        try {
          response = await transport(url, { method, headers, signal: options.signal, credentials: config.credentials, body: body === undefined ? undefined : JSON.stringify(body) });
        } catch (cause) {
          // Cancellation stays a cancellation; anything else the transport throws is a transport failure.
          if (options.signal?.aborted || (cause instanceof Error && cause.name === 'AbortError')) throw cause;
          throw new NetworkError(cause);
        }
        // A binary or plain-text response is read as what it is, never as JSON. `type` is the mode the
        // caller asked for: 'json' validates, 'none' discards, anything else returns the raw body.
        if (type !== 'none' && type !== 'json') {
          let body: unknown;
          try {
            if (type === 'blob') body = await response.blob();
            else if (type === 'arrayBuffer') body = await response.arrayBuffer();
            else body = await response.text();
          } catch (cause) {
            if (options.signal?.aborted || (cause instanceof Error && cause.name === 'AbortError')) throw cause;
            if (!response.ok) throw new ApiError(response.status, undefined, response, { cause });
            throw cause;
          }
          if (!response.ok) throw new ApiError(response.status, body, response);
          return body as R;
        }
        let text: string;
        try {
          text = await response.text();
        } catch (cause) {
          if (options.signal?.aborted || (cause instanceof Error && cause.name === 'AbortError')) throw cause;
          if (!response.ok) throw new ApiError(response.status, undefined, response, { cause });
          throw cause;
        }
        let parsed: unknown = undefined;
        let validJson = false;
        if (text) {
          try { parsed = JSON.parse(text); validJson = true; } catch { parsed = text; }
        }
        if (!response.ok) throw new ApiError(response.status, parsed, response);
        if (type !== 'none' && !validJson) throw new ResponseError(response.status, text, response);
        return (type === 'none' ? undefined : parsed) as R;
      } catch (error) {
        // Report without ever masking the original failure.
        if (config.onProblem) {
          try { config.onProblem(apiProblem(error, config.errorShape)); } catch { /* an observer must not change the outcome */ }
        }
        throw error;
      }
    }

    return {
      request,
      resource: {
        list: <R = T>(options?: ListOptions) => request<Page<R>>('GET', undefined, undefined, options, true),
        get: <R = T>(id: string, options?: RequestOptions) => request<R>('GET', id, undefined, options),
        create: <R = T>(body: unknown, options?: RequestOptions) => request<R>('POST', undefined, body, options),
        update: <R = T>(id: string, body: Partial<T>, options?: RequestOptions) => request<R>('PUT', id, body, options),
        remove: (id: string, options?: RequestOptions) => request<void>('DELETE', id, undefined, options, false, false),
      },
    };
  }
  function resource<T = unknown>(path: string, scope?: Record<string, string>): ResourceOperations<T>;
  // `T` leads both overloads so an explicit `client.resource<Employee>(…)` binds the model type the
  // same way for a path and for a descriptor. Naming `T` explicitly widens `D` to its constraint,
  // which is the one case where the operation and scope restrictions cannot be applied.
  function resource<T = unknown, D extends ResourceDescriptor = ResourceDescriptor>(descriptor: D, ...scope: ResourceScopeArgument<D>): ResourceSurface<D, T>;
  function resource(pathOrDescriptor: string | ResourceDescriptor, scope?: Record<string, string>): unknown {
    // A string path carries no capability information, so it keeps every operation and no page
    // limit: exactly the behaviour it had before descriptors existed.
    if (typeof pathOrDescriptor === 'string') return target(pathOrDescriptor, scope).resource;
    assertDescriptor(pathOrDescriptor);
    const { request } = target(pathOrDescriptor.path, descriptorScope(pathOrDescriptor, scope));
    const operations: Partial<ResourceOperations<unknown>> = {};
    for (const route of pathOrDescriptor.operations) {
      switch (route.kind) {
        case 'list': operations.list = async <R = unknown>(options?: ListOptions) => {
          // Async so the limit is reported the same way as every other query validation error: a
          // rejection before the request, never a silent clamp and never a server round trip.
          checkPageLimit(pathOrDescriptor, options);
          return request<Page<R>>(route.method, undefined, undefined, options, true);
        }; break;
        case 'get': operations.get = <R = unknown>(id: string, options?: RequestOptions) => request<R>(route.method, id, undefined, options); break;
        case 'create': operations.create = <R = unknown>(body: unknown, options?: RequestOptions) => request<R>(route.method, undefined, body, options); break;
        case 'update': operations.update = <R = unknown>(id: string, body: Partial<unknown>, options?: RequestOptions) => request<R>(route.method, id, body, options); break;
        case 'remove': operations.remove = (id: string, options?: RequestOptions) => request<void>(route.method, id, undefined, options, false, false); break;
      }
    }
    // The surface is built from the declared routes alone, so an undeclared operation is absent.
    return { descriptor: pathOrDescriptor, ...operations };
  }
  function endpoint(path: string, scope?: Record<string, string>) {
    const { request } = target<unknown>(path, scope);
    function call(method: string, options: EndpointOptions & { response: 'none' }): Promise<void>;
    function call(method: string, options: EndpointOptions & { response: 'text' }): Promise<string>;
    function call(method: string, options: EndpointOptions & { response: 'blob' }): Promise<Blob>;
    function call(method: string, options: EndpointOptions & { response: 'arrayBuffer' }): Promise<ArrayBuffer>;
    function call<R>(method: string, options?: EndpointOptions & { response?: 'json' }): Promise<R>;
    function call<R>(method: string, options: EndpointOptions): Promise<R | void | string | Blob | ArrayBuffer>;
    function call<R>(method: string, options: EndpointOptions = {}): Promise<R | void | string | Blob | ArrayBuffer> {
      if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) throw new TypeError('Unsupported endpoint method');
      if (options.response !== undefined && !['json', 'none', 'text', 'blob', 'arrayBuffer'].includes(options.response)) throw new TypeError('Unsupported response mode');
      return request<R>(method, undefined, options.body, options, false, options.response ?? 'json', options.query);
    }
    return { request: call };
  }
  return { resource, endpoint };
}
