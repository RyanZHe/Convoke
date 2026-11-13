import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConversationSort, sortConversations, CONVERSATION_SORT_MODES, conversationSortLabel } from '../public/conversation-sort.js';

const room = (id, title, createdAt) => ({ id, title, createdAt });

test('normalizeConversationSort falls back to recent', () => {
  assert.equal(normalizeConversationSort('recent'), 'recent');
  assert.equal(normalizeConversationSort('title-asc'), 'title-asc');
  assert.equal(normalizeConversationSort('nope'), 'recent');
  assert.equal(normalizeConversationSort(null), 'recent');
  assert.deepEqual(CONVERSATION_SORT_MODES, ['recent', 'created', 'title-asc', 'title-desc']);
  assert.equal(conversationSortLabel('title-desc'), 'Title Z–A');
  assert.equal(conversationSortLabel('nope'), 'Recent activity');
});

test('sortConversations orders by recent activity, created date, and title', () => {
  const rooms = [
    room('a', 'Zebra', '2026-01-01T00:00:00Z'),
    room('b', 'apple', '2026-03-01T00:00:00Z'),
    room('c', 'Banana', '2026-02-01T00:00:00Z'),
  ];
  const times = new Map([
    ['a', Date.parse('2026-04-01T00:00:00Z')],
    ['c', Date.parse('2026-03-15T00:00:00Z')],
  ]);

  assert.deepEqual(sortConversations(rooms, 'recent', times).map(r => r.id), ['a', 'c', 'b']);
  assert.deepEqual(sortConversations(rooms, 'created').map(r => r.id), ['b', 'c', 'a']);
  assert.deepEqual(sortConversations(rooms, 'title-asc').map(r => r.id), ['b', 'c', 'a']);
  assert.deepEqual(sortConversations(rooms, 'title-desc').map(r => r.id), ['a', 'c', 'b']);
});

test('sortConversations does not mutate the input list', () => {
  const rooms = [room('b', 'B', '2026-02-01T00:00:00Z'), room('a', 'A', '2026-01-01T00:00:00Z')];
  const sorted = sortConversations(rooms, 'title-asc');
  assert.deepEqual(rooms.map(r => r.id), ['b', 'a']);
  assert.deepEqual(sorted.map(r => r.id), ['a', 'b']);
});

test('sortConversations keeps pinned conversations above unpinned ones', () => {
  const rooms = [
    room('a', 'Zebra', '2026-01-01T00:00:00Z'),
    { ...room('b', 'apple', '2026-03-01T00:00:00Z'), pinnedAt: '2026-04-01T00:00:00Z' },
    room('c', 'Banana', '2026-02-01T00:00:00Z'),
    { ...room('d', 'mango', '2026-01-15T00:00:00Z'), pinnedAt: '2026-04-02T00:00:00Z' },
  ];
  const times = new Map([
    ['a', Date.parse('2026-05-01T00:00:00Z')],
    ['b', Date.parse('2026-03-01T00:00:00Z')],
    ['c', Date.parse('2026-04-01T00:00:00Z')],
    ['d', Date.parse('2026-02-01T00:00:00Z')],
  ]);
  assert.deepEqual(sortConversations(rooms, 'recent', times).map(r => r.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(sortConversations(rooms, 'title-asc').map(r => r.id), ['b', 'd', 'c', 'a']);
});
