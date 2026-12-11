/**
 * Consumes the output generated from the *live* OpenAPI snapshot — `advert.generated.ts`, produced by
 * `adaptOpenApi` from a verbatim copy of what a running Apized application publishes.
 *
 * `codegen-output.ts` proves the contract path; this file proves the OpenAPI path, which is what an
 * application will actually use. Both are read-only imports: neither package's fixtures are modified.
 */
import { createClient, type Page } from '../../dist/index.js';
import { advertResource, type AdvertResponse } from '../../../codegen/test/fixtures/openapi/advert.generated.js';

const client = createClient({ baseUrl: 'https://example.test/api' });

// The live document declares no scope placeholders for a flat resource, so the tuple is empty and no
// second argument is accepted. The five generated operations are all callable.
const adverts = client.resource(advertResource);
const page: Promise<Page<AdvertResponse>> = adverts.list<AdvertResponse>();
const one: Promise<AdvertResponse> = adverts.get<AdvertResponse>('1');
const created: Promise<AdvertResponse> = adverts.create<AdvertResponse>({ title: 'x' });
const updated: Promise<AdvertResponse> = adverts.update<AdvertResponse>('1', { title: 'y' });
const removed: Promise<void> = adverts.remove('1');

export const liveUses = { page, one, created, updated, removed };
// The descriptor names the model and the served path, so a caller never restates either.
export const liveDescriptor = { name: advertResource.name, path: advertResource.path } as const;

// @ts-expect-error the descriptor declares no scopes, so it takes no scope argument
client.resource(advertResource, { organization: 'acme' });

// @ts-expect-error an operation the contract does not declare is not callable
adverts.archive('1');

const withModel = client.resource<AdvertResponse>(advertResource);
export const typedList: Promise<Page<AdvertResponse>> = withModel.list();
