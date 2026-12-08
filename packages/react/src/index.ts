export { useApizedListController } from './list-controller.js';
export type { ApizedListController, ApizedListControllerOptions } from './list-controller.js';

import { createContext, createElement, useContext, useState, type ReactNode } from 'react';
import { useMutation, useQuery, type QueryKey } from '@tanstack/react-query';
import type { createClient, ListOptions, RequestOptions, SearchTerm, SortTerm } from '@apized/client';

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
    pageSize: initial.pageSize ?? 50,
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

function resolveResource<T>(client: ApizedClient, resource: ResourcePath) {
  return typeof resource === 'string'
    ? client.resource<T>(resource)
    : client.resource<T>(resource.path, resource.scope);
}

// Applications own keys, including tenant, identity, service, and query options.
// Keys must partition unrelated services and credentials to prevent cache collisions.
export function useApizedList<T, Result = T>(key: QueryKey, path: ResourcePath, options?: Omit<ListOptions, 'signal'>, enabled = true) {
  const client = useApizedClient();
  return useQuery({ queryKey: key, enabled, queryFn: ({ signal }) => resolveResource<T>(client, path).list<Result>({ ...options, signal }) });
}

export function useApizedGet<T, Result = T>(key: QueryKey, path: ResourcePath, id: string | undefined, options?: Omit<RequestOptions, 'signal'>, enabled = true) {
  const client = useApizedClient();
  return useQuery({ queryKey: key, enabled: enabled && id !== undefined && id !== '', queryFn: ({ signal }) => {
    if (!id) throw new Error('An id is required to fetch a resource');
    return resolveResource<T>(client, path).get<Result>(id, { ...options, signal });
  } });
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
