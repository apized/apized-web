import { createContext, createElement, useContext, type ReactNode } from 'react';
import { useMutation, useQuery, type QueryKey } from '@tanstack/react-query';
import type { createClient, ListOptions, RequestOptions } from '@apized/client';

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

// Applications own keys, including tenant, identity, service, and query options.
// Keys must partition unrelated services and credentials to prevent cache collisions.
export function useApizedList<T, Result = T>(key: QueryKey, path: string, options?: Omit<ListOptions, 'signal'>, enabled = true) {
  const client = useApizedClient();
  return useQuery({ queryKey: key, enabled, queryFn: ({ signal }) => client.resource<T>(path).list<Result>({ ...options, signal }) });
}

export function useApizedGet<T, Result = T>(key: QueryKey, path: string, id: string | undefined, options?: Omit<RequestOptions, 'signal'>, enabled = true) {
  const client = useApizedClient();
  return useQuery({ queryKey: key, enabled: enabled && id !== undefined && id !== '', queryFn: ({ signal }) => {
    if (!id) throw new Error('An id is required to fetch a resource');
    return client.resource<T>(path).get<Result>(id, { ...options, signal });
  } });
}

// Mutations are explicit. Cache invalidation and concurrent-write policy belong to the caller.
export function useApizedCreate<T, Body = Partial<T>, Result = T>(path: string, options?: RequestOptions) {
  const client = useApizedClient();
  return useMutation({ retry: false, mutationFn: (body: Body) => client.resource<T>(path).create<Result>(body, options) });
}

export function useApizedUpdate<T, Result = T>(path: string, options?: RequestOptions) {
  const client = useApizedClient();
  return useMutation({ retry: false, mutationFn: ({ id, body }: { id: string; body: Partial<T> }) => client.resource<T>(path).update<Result>(id, body, options) });
}

export function useApizedRemove<T>(path: string, options?: RequestOptions) {
  const client = useApizedClient();
  return useMutation({ retry: false, mutationFn: (id: string) => client.resource<T>(path).remove(id, options) });
}
