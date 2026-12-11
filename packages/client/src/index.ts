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
export interface EndpointOptions { body?: unknown; query?: Record<string, string | number | boolean | readonly (string | number | boolean)[]>; headers?: HeadersInit; signal?: AbortSignal; response?: 'json' | 'none'; }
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
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown, public readonly response: Response, options?: ErrorOptions) {
    super(`Apized request failed (${status})`, options);
    this.name = 'ApiError';
  }
}

export class ResponseError extends Error {
  constructor(public readonly status: number, public readonly body: string, public readonly response: Response) {
    super(`Expected a JSON response from Apized (${status})`);
    this.name = 'ResponseError';
  }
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

    async function request<R>(method: string, id: string | undefined, body: unknown, options: ListOptions = {}, list = false, expectsBody = true, params?: EndpointOptions['query']): Promise<R> {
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
      const response = await transport(url, { method, headers, signal: options.signal, credentials: config.credentials, body: body === undefined ? undefined : JSON.stringify(body) });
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
      if (expectsBody && !validJson) throw new ResponseError(response.status, text, response);
      return (expectsBody ? parsed : undefined) as R;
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
  function resource<T>(path: string, scope?: Record<string, string>) {
    return target<T>(path, scope).resource;
  }
  function endpoint(path: string, scope?: Record<string, string>) {
    const { request } = target<unknown>(path, scope);
    function call<R>(method: string, options: EndpointOptions & { response: 'none' }): Promise<void>;
    function call<R>(method: string, options?: EndpointOptions & { response?: 'json' }): Promise<R>;
    function call<R>(method: string, options: EndpointOptions): Promise<R | void>;
    function call<R>(method: string, options: EndpointOptions = {}): Promise<R | void> {
      if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) throw new TypeError('Unsupported endpoint method');
      if (options.response !== undefined && options.response !== 'json' && options.response !== 'none') throw new TypeError('Unsupported response mode');
      return request<R>(method, undefined, options.body, options, false, options.response !== 'none', options.query);
    }
    return { request: call };
  }
  return { resource, endpoint };
}
