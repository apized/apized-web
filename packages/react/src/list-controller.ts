import type { ListOptions, Page } from '@apized/client';
import type { QueryKey, UseQueryResult } from '@tanstack/react-query';
import { useApizedList, useApizedListState, type ListState, type ResourcePath } from './index.js';

export interface ApizedListControllerOptions {
  /** Non-secret prefix partitioned by service, tenant, identity and response-affecting headers. */
  key: QueryKey;
  /** Scope values become part of the query key and must not contain secrets. */
  resource: ResourcePath;
  /** Filters always applied in addition to the user-controlled search terms. */
  fixedSearch?: ListState['search'];
  /** Initial values only; later changes do not replace the controls' state. */
  initial?: Partial<ListState>;
  options?: Omit<ListOptions, 'signal' | keyof ListState>;
  enabled?: boolean;
}

export interface ApizedListController<Result> {
  state: ReturnType<typeof useApizedListState>;
  query: UseQueryResult<Page<Result>, Error>;
}

/** Headless controls and query. The caller's key must isolate services and credentials. */
export function useApizedListController<T, Result = T>({ key, resource, initial, fixedSearch = [], options, enabled }: ApizedListControllerOptions): ApizedListController<Result> {
  const state = useApizedListState(initial);
  const { page, pageSize, search, sort } = state;
  const combinedSearch = [...fixedSearch, ...search];
  const query = useApizedList<T, Result>([...key, { resource, page, pageSize, search: combinedSearch, sort, fields: options?.fields }], resource, { ...options, page, pageSize, search: combinedSearch, sort }, enabled);
  return { state, query };
}
