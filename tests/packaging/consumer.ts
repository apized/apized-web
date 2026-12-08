import { createClient, type Page } from '@apized/client';
import { ApizedProvider, useApizedGet, useApizedList, useApizedCreate, useApizedUpdate, type ApizedClient } from '@apized/react';
import { createElement } from 'react';

type Item = { id: string; name: string };
const client: ApizedClient = createClient({ baseUrl: 'https://example.test/' });
const result: Promise<Page<Item>> = client.resource<Item>('items').list();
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
