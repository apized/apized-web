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
const deepSearch = ticketSearch({ field: 'assignee.manager.email', operator: '=', value: 'ada' });
const nestedSort = ticketSort({ field: 'assignee.email', direction: 'desc' });
const nestedSelection: string = ticketSelect('assignee.*', '*', 'subject');

// A nested head must be a relation: a scalar never widens the type.
// @ts-expect-error `subject` is a scalar, not a relation.
ticketSearch({ field: 'subject.first', operator: '=', value: 'x' });

// @ts-expect-error `subject` is a scalar, not a relation.
ticketSort({ field: 'subject.first', direction: 'asc' });

// Person declares no relation at all, so it cannot express a nested path.
// @ts-expect-error Person has no relation head.
personSearch({ field: 'id.name', operator: '~=', value: 'ada' });

// @ts-expect-error Person has no relation head.
personSort({ field: 'id.email', direction: 'asc' });

// @ts-expect-error a bare non-searchable property is not a search field.
ticketSearch({ field: 'version', operator: '=', value: '1' });

// A wildcard is only expressible for an expandable field.
// @ts-expect-error `subject` is not expandable.
ticketSelect('subject.*');

// Person exposes only list and get in this contract, and Ticket has no update route.
// @ts-expect-error no update route, so the update body is `never`.
const ticketUpdate: UpdateOf<'Ticket'> = {};

// @ts-expect-error no create route, so the create body is `never`.
const personCreate: CreateOf<'Person'> = {};

export { deepSearch, nestedSearch, nestedSelection, nestedSort, personCreate, response, ticketUpdate };
