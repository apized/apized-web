export { useApizedListController } from './list-controller.js';
export type { ApizedListController, ApizedListControllerOptions } from './list-controller.js';

import { createContext, createElement, useContext, useState, type ReactNode } from 'react';
import { useMutation, useQuery, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import type { createClient, ListOptions, Page, RequestOptions, ResourceDescriptor, ResourceOperationKind, SearchTerm, SortTerm, ResourceScopes } from '@apized/client';

export type ApizedClient = ReturnType<typeof createClient>;
const ClientContext = createContext<ApizedClient | null>(null);

export function ApizedProvider({ client, children }: { client: ApizedClient; children: ReactNode }) {
  return createElement(ClientContext.Provider, { value: client }, children);
}

export function useApizedClient(): ApizedClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error('ApizedProvider is required');
  return client;
}

/**
 * The page size the list controls start with when a caller gives none.
 *
 * This is the same generated binding `@apized/client` folds into `DEFAULT_PAGE_SIZE`: both server
 * engines bind an omitted `pageSize` to 50. The number is stated once per package; a test asserts the
 * two agree so the seeded control state and the client's page-limit check cannot drift apart.
 */
export const DEFAULT_PAGE_SIZE = 50;

export interface ListState {
  page: number;
  pageSize: number;
  search: SearchTerm[];
  sort: SortTerm[];
}

/** Headless list controls; inputs are initial values, not controlled props. */
export function useApizedListState(initial: Partial<ListState> = {}) {
  const [state, setState] = useState<ListState>(() => ({
    page: initial.page ?? 1,
    pageSize: initial.pageSize ?? DEFAULT_PAGE_SIZE,
    search: initial.search ?? [],
    sort: initial.sort ?? [],
  }));
  return {
    ...state,
    setPage: (page: number) => setState(current => ({ ...current, page })),
    setPageSize: (pageSize: number) => setState(current => ({ ...current, page: 1, pageSize })),
    setSearch: (search: SearchTerm[]) => setState(current => ({ ...current, page: 1, search })),
    setSort: (sort: SortTerm[]) => setState(current => ({ ...current, page: 1, sort })),
  };
}

export type ResourcePath = string | { path: string; scope: Record<string, string> };

/** A list query's options: the abort signal belongs to the query, not to the caller. */
type ListQueryOptions = Omit<ListOptions, 'signal'>;
/** A detail query's options, for the same reason. */
type GetQueryOptions = Omit<RequestOptions, 'signal'>;

/**
 * A descriptor is usable by a hook only when it declares that hook's operation, so
 * `useApizedList` on a contract with no list route is a compile error rather than a 404. `never` is
 * the parameter type in that case, which is why the diagnostic reads "not assignable to never".
 */
export type DescriptorWith<D extends ResourceDescriptor, K extends ResourceOperationKind> =
  Extract<D['operations'][number]['kind'], K> extends never ? never : D;

/**
 * A descriptor's trailing arguments: no scope object when it declares no scopes, otherwise exactly
 * its declared scope values followed by the options and the enabled flag.
 *
 * A widened `readonly string[]` cannot name its scope keys and cannot even say whether it has any,
 * so it accepts either order; the hook then reads the descriptor's declared scopes at runtime. That
 * branch is also what an explicitly typed call gets (`useApizedList<Employee>(…)` binds the model
 * type, and TypeScript cannot infer the descriptor alongside it), which is why it must stay usable.
 */
type DescriptorTrailingArguments<D extends ResourceDescriptor, O> = D['scopes'] extends readonly []
  ? [options?: O, enabled?: boolean]
  : string[] extends D['scopes']
    ? [options?: O, enabled?: boolean] | [scope: ResourceScopes<D>, options?: O, enabled?: boolean]
    : [scope: ResourceScopes<D>, options?: O, enabled?: boolean];

export type DescriptorListArguments<D extends ResourceDescriptor> = DescriptorTrailingArguments<D, ListQueryOptions>;
export type DescriptorGetArguments<D extends ResourceDescriptor> = DescriptorTrailingArguments<D, GetQueryOptions>;

function isDescriptor(resource: ResourcePath | ResourceDescriptor): resource is ResourceDescriptor {
  return typeof resource === 'object' && resource !== null && 'operations' in resource && 'scopes' in resource;
}

/** The option keys a list or detail query accepts; anything else in that position is not options. */
const queryOptionKeys: readonly string[] = ['fields', 'headers', 'page', 'pageSize', 'search', 'sort', 'nestedPaths'];

/** An argument that carries keys options never use, which is how a stray scope object looks. */
function isScopeLike(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every(key => !queryOptionKeys.includes(key));
}

/**
 * Splits the variadic arguments a descriptor hook receives. A descriptor with no scopes takes the
 * options first; one with scopes takes its scope object first. The branch follows the descriptor's
 * declared scopes, not the shape of the argument, so a scope object is never read as options.
 */
function descriptorArguments(descriptor: ResourceDescriptor, rest: readonly unknown[]) {
  const scoped = descriptor.scopes.length > 0;
  // A descriptor whose `scopes` was widened to `string[]` cannot say at compile time whether it
  // takes a scope object, so the runtime decides by the declared tuple length. Refuse an argument
  // that looks like a scope where options belong rather than silently ignoring it — as a failed
  // query, because a hook must never throw during render.
  const misuse = !scoped && isScopeLike(rest[0])
    ? new TypeError(`The ${descriptor.name} resource descriptor declares no scopes, so the third argument is query options; received scope-like keys: ${Object.keys(rest[0] as object).join(', ')}`)
    : undefined;
  return {
    scope: (scoped ? rest[0] : undefined) as Record<string, string> | undefined,
    options: (scoped ? rest[1] : rest[0]) as (ListQueryOptions & GetQueryOptions) | undefined,
    enabled: (scoped ? rest[2] : rest[1]) as boolean | undefined,
    misuse,
  };
}

/**
 * A descriptor's path and scope values are part of the key, so changing a scope value is a different
 * query and invalidates the cached page. The values are ordered by the descriptor's own `scopes`
 * tuple, which keeps the key deterministic regardless of object key order at the call site.
 */
function descriptorQueryKey(key: QueryKey, descriptor: ResourceDescriptor, scope?: Record<string, string>): QueryKey {
  const base = Array.isArray(key) ? key : [key];
  return [...base, descriptor.path, descriptor.scopes.map(name => (scope && Object.hasOwn(scope, name) ? String(scope[name]) : null))];
}

function descriptorResource(client: ApizedClient, descriptor: ResourceDescriptor, scope?: Record<string, string>) {
  return scope === undefined ? client.resource(descriptor) : client.resource(descriptor, scope);
}

function resolveResource<T>(client: ApizedClient, resource: ResourcePath) {
  return typeof resource === 'string'
    ? client.resource<T>(resource)
    : client.resource<T>(resource.path, resource.scope);
}

/** Reads one operation off a descriptor surface, failing clearly when it was never declared. */
function operation<F>(surface: object, kind: ResourceOperationKind, name: string): F {
  const fn = (surface as Record<string, unknown>)[kind];
  if (typeof fn !== 'function') throw new TypeError(`The ${name} resource descriptor declares no ${kind} operation`);
  return fn as F;
}

// Applications own keys, including tenant, identity, service, and query options.
// Keys must partition unrelated services and credentials to prevent cache collisions.
export function useApizedList<T, Result = T>(key: QueryKey, path: ResourcePath, options?: ListQueryOptions, enabled?: boolean): UseQueryResult<Page<Result>>;
export function useApizedList<T = unknown, Result = T, D extends ResourceDescriptor = ResourceDescriptor>(key: QueryKey, descriptor: DescriptorWith<D, 'list'>, ...rest: DescriptorListArguments<D>): UseQueryResult<Page<Result>>;
export function useApizedList<T, Result = T>(key: QueryKey, path: ResourcePath | ResourceDescriptor, ...rest: unknown[]): UseQueryResult<Page<Result>> {
  const client = useApizedClient();
  if (!isDescriptor(path)) {
    const [options, enabled] = rest as [ListQueryOptions | undefined, boolean | undefined];
    return useQuery({ queryKey: key, enabled: enabled ?? true, queryFn: ({ signal }) => resolveResource<T>(client, path).list<Result>({ ...options, signal }) });
  }
  const { scope, options, enabled, misuse } = descriptorArguments(path, rest);
  return useQuery({
    queryKey: descriptorQueryKey(key, path, scope),
    enabled: enabled ?? true,
    queryFn: ({ signal }) => {
      if (misuse) return Promise.reject(misuse);
      return operation<(options?: ListOptions) => Promise<Page<Result>>>(descriptorResource(client, path, scope), 'list', path.name)({ ...options, signal });
    },
  });
}

export function useApizedGet<T, Result = T>(key: QueryKey, path: ResourcePath, id: string | undefined, options?: GetQueryOptions, enabled?: boolean): UseQueryResult<Result>;
export function useApizedGet<T = unknown, Result = T, D extends ResourceDescriptor = ResourceDescriptor>(key: QueryKey, descriptor: DescriptorWith<D, 'get'>, id: string | undefined, ...rest: DescriptorGetArguments<D>): UseQueryResult<Result>;
export function useApizedGet<T, Result = T>(key: QueryKey, path: ResourcePath | ResourceDescriptor, id: string | undefined, ...rest: unknown[]): UseQueryResult<Result> {
  const client = useApizedClient();
  const ready = id !== undefined && id !== '';
  if (!isDescriptor(path)) {
    const [options, enabled] = rest as [GetQueryOptions | undefined, boolean | undefined];
    return useQuery({ queryKey: key, enabled: (enabled ?? true) && ready, queryFn: ({ signal }) => {
      if (!id) throw new Error('An id is required to fetch a resource');
      return resolveResource<T>(client, path).get<Result>(id, { ...options, signal });
    } });
  }
  const { scope, options, enabled, misuse } = descriptorArguments(path, rest);
  return useQuery({
    queryKey: descriptorQueryKey(key, path, scope),
    enabled: (enabled ?? true) && ready,
    queryFn: ({ signal }) => {
      if (misuse) return Promise.reject(misuse);
      if (!id) throw new Error('An id is required to fetch a resource');
      return operation<(id: string, options?: RequestOptions) => Promise<Result>>(descriptorResource(client, path, scope), 'get', path.name)(id, { ...options, signal });
    },
  });
}

// Mutations are explicit. Cache invalidation and concurrent-write policy belong to the caller.
export function useApizedCreate<T, Body = Partial<T>, Result = T>(path: ResourcePath, options?: RequestOptions) {
  const client = useApizedClient();
  return useMutation({ retry: false, mutationFn: (body: Body) => resolveResource<T>(client, path).create<Result>(body, options) });
}

export function useApizedUpdate<T, Result = T>(path: ResourcePath, options?: RequestOptions) {
  const client = useApizedClient();
  return useMutation({ retry: false, mutationFn: ({ id, body }: { id: string; body: Partial<T> }) => resolveResource<T>(client, path).update<Result>(id, body, options) });
}

export function useApizedRemove<T>(path: ResourcePath, options?: RequestOptions) {
  const client = useApizedClient();
  return useMutation({ retry: false, mutationFn: (id: string) => resolveResource<T>(client, path).remove(id, options) });
}
