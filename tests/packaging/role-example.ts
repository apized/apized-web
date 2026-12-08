import { createElement, useMemo } from 'react';
import { createClient, type ListOptions } from '@apized/client';
import { ApizedProvider, useApizedList } from '@apized/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type Role = { id: string; name: string; description?: string };

// identityEpoch must change on login, logout or account/tenant switch; never use a token.
function RoleList({ baseUrl, identityEpoch, page, search }: { baseUrl: string; identityEpoch: string; page: number; search: string }) {
  const options: ListOptions = {
    page, pageSize: 5,
    search: search ? [{ field: 'name', operator: '~=', value: search }] : [],
    sort: [{ field: 'createdAt', direction: 'desc' }],
  };
  const query = useApizedList<Role>(['auth', baseUrl, identityEpoch, 'roles', options], 'roles', options);
  if (query.isPending) return createElement('p', null, 'Loading');
  if (query.isError) return createElement('p', { role: 'alert' }, query.error.message);
  return createElement('ul', null, query.data.content.map(role => createElement('li', { key: role.id }, role.name)));
}

// Create a fresh QueryClient per authenticated scope so old cached data is not reused.
export function RoleApp({ baseUrl, identityEpoch }: { baseUrl: string; identityEpoch: string }) {
  const client = useMemo(() => createClient({ baseUrl, credentials: 'include' }), [baseUrl]);
  const cache = useMemo(() => new QueryClient(), [baseUrl, identityEpoch]);
  return createElement(QueryClientProvider, { client: cache },
    createElement(ApizedProvider, { client, children: createElement(RoleList, { baseUrl, identityEpoch, page: 1, search: '' }) }));
}
