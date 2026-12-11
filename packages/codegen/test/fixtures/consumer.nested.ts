/**
 * Compile-time proof that nested search, sort and selection become expressible when the contract
 * declares them "supported" — the generator reflects the grammar instead of hard-coding a
 * restriction.
 *
 * Typechecked by `test/types.test.mjs`.
 */
import {
  personSearch,
  ticketSelect,
  ticketSearch,
  ticketSort,
  type CreateOf,
  type TicketResponse,
  type UpdateOf,
} from './nested.generated.js';

const response: TicketResponse = { id: 't-1', subject: 'Broken', version: 1 };

const nestedSearch = ticketSearch({ field: 'assignee.email', operator: '=', value: 'ada@example.test' });
const deepSearch = personSearch({ field: 'id.name', operator: '~=', value: 'ada' });
const nestedSort = ticketSort({ field: 'assignee.email', direction: 'desc' });
const nestedSelection: string = ticketSelect('assignee.*', '*', 'subject');

// The head of a nested path must still be a property of the model.
// @ts-expect-error `unknown` is not a property of Ticket.
ticketSearch({ field: 'unknown.email', operator: '=', value: 'x' });

// @ts-expect-error a bare non-searchable property is not a search field.
ticketSearch({ field: 'version', operator: '=', value: '1' });

// Person exposes only list and get in this contract, and Ticket has no update route.
// @ts-expect-error no update route, so the update body is `never`.
const ticketUpdate: UpdateOf<'Ticket'> = {};

// @ts-expect-error no create route, so the create body is `never`.
const personCreate: CreateOf<'Person'> = {};

export { deepSearch, nestedSearch, nestedSelection, nestedSort, personCreate, response, ticketUpdate };
