import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { DEFAULT_PAGE_SIZE } from '@apized/client';
import { DEFAULT_PAGE_SIZE as REACT_DEFAULT_PAGE_SIZE, useApizedListState } from '../dist/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('headless list controls preserve independent state and reset pagination', async () => {
  let state;
  function View() { state = useApizedListState({ pageSize: 5 }); return null; }
  let root;
  await act(async () => { root = create(React.createElement(View)); });
  assert.equal(state.page, 1);
  assert.equal(state.pageSize, 5);
  await act(async () => state.setPage(4));
  await act(async () => state.setSearch([{ field: 'name', operator: '~=', value: 'a' }]));
  assert.equal(state.page, 1);
  await act(async () => state.setPage(2));
  await act(async () => state.setSort([{ field: 'name', direction: 'asc' }]));
  assert.equal(state.page, 1);
  assert.equal(state.search[0].value, 'a');
  await act(async () => state.setPage(3));
  await act(async () => state.setPageSize(10));
  assert.equal(state.page, 1);
  assert.equal(state.pageSize, 10);
  assert.equal(state.sort[0].field, 'name');
  await act(async () => root.unmount());
});

test('the seeded page size is the generated default the client also assumes', async () => {
  // Both values mirror the same generated binding: the controller templates bind an omitted
  // `pageSize` to 50. Asserting the equality keeps the seeded control state and the client's
  // maxPageSize comparison from drifting apart as separate constants.
  assert.equal(REACT_DEFAULT_PAGE_SIZE, DEFAULT_PAGE_SIZE);
  let state;
  function View() { state = useApizedListState(); return null; }
  let root;
  await act(async () => { root = create(React.createElement(View)); });
  assert.equal(state.pageSize, DEFAULT_PAGE_SIZE);
  await act(async () => root.unmount());
});
