import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@apized/client';
import { ApizedProvider, useApizedGet } from '@apized/react';

const client = createClient({ baseUrl: 'https://example.test/' });
const queryClient = new QueryClient();
function Item() {
  const query = useApizedGet<{ name: string }>(['item', 'one'], 'items', 'one');
  return <span>{query.data?.name}</span>;
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <ApizedProvider client={client}><Item /></ApizedProvider>
  </QueryClientProvider>
);
