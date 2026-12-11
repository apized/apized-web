import { createClient, type Page, type EndpointOptions } from '@apized/client';
import { ApizedProvider, useApizedGet, useApizedList, useApizedCreate, useApizedUpdate, type ApizedClient } from '@apized/react';
import { createElement } from 'react';

type Item = { id: string; name: string };
const client: ApizedClient = createClient({ baseUrl: 'https://example.test/' });
const result: Promise<Page<Item>> = client.resource<Item>('items').list();
const endpoint = client.endpoint('organizations/[organization]/actions', { organization: 'one' });
const items: Promise<Item[]> = endpoint.request<Item[]>('GET', { query: { active: true } });
const empty: Promise<void> = endpoint.request('POST', { response: 'none' });
const dynamicOptions: EndpointOptions = { response: Math.random() > 0.5 ? 'json' : 'none' };
// Options whose mode is only known at runtime must widen: the caller cannot know whether a body,
// no body, text or binary comes back.
const dynamic: Promise<Item[] | void | string | Blob | ArrayBuffer> = endpoint.request<Item[]>('GET', dynamicOptions);
const asText: Promise<string> = endpoint.request('GET', { response: 'text' });
const asBlob: Promise<Blob> = endpoint.request('GET', { response: 'blob' });
const asBuffer: Promise<ArrayBuffer> = endpoint.request('GET', { response: 'arrayBuffer' });
void asText; void asBlob; void asBuffer;
void items; void empty; void dynamic;
// @ts-expect-error a no-content response is not an array
const invalid: Promise<Item[]> = endpoint.request<Item[]>('GET', dynamicOptions);
void invalid;
function ItemView() {
  const query = useApizedGet<Item, Pick<Item, 'id'>>(['item', '1'], 'items', '1', { fields: ['id'] });
  const list = useApizedList<Item, Pick<Item, 'id'>>(['items'], 'items', { fields: ['id'] });
  const create = useApizedCreate<Item, { name: string }, Pick<Item, 'id'>>('items', { fields: ['id'] });
  const update = useApizedUpdate<Item, Pick<Item, 'id'>>('items', { fields: ['id'] });
  // @ts-expect-error name was not selected
  query.data?.name;
  // @ts-expect-error name was not selected
  list.data?.content[0].name;
  // @ts-expect-error name was not selected in mutation response
  create.data?.name;
  // @ts-expect-error name was not selected in update response
  update.data?.name;
  return createElement('span', null, query.data?.id);
}
createElement(ApizedProvider, { client, children: createElement(ItemView) });
void result;
// @ts-expect-error page must be numeric
client.resource<Item>('items').list({ page: '1' });
// @ts-expect-error an Apized provider requires a client
createElement(ApizedProvider, { children: null });
export {};
