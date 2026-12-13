import test from 'node:test';
import assert from 'node:assert/strict';
import { filterConversations } from '../public/conversation-search.js';
import { sortConversations } from '../public/conversation-sort.js';
import { createApp } from '../src/server.js';

const conversations = [
  { id: 'a', title: 'Launch plan', folderId: 'work' },
  { id: 'b', title: 'Recipes' },
  { id: 'c', title: 'Old notes', archivedAt: '2026-01-01' },
];
const messages = [
  { conversationId: 'b', senderId: 'you', body: 'Try the LAUNCH menu' },
  { conversationId: 'b', senderId: 'claude', body: 'Launch menu: [vegan] options' },
  { conversationId: 'c', body: 'Launch checklist 中文' },
  { conversationId: 'missing', body: 'Launch' },
  { conversationId: 'a' },
];
const ids = rooms => rooms.map(room => room.id);

test('search matches titles and message bodies, including archived and folder conversations', () => {
  assert.deepEqual(ids(filterConversations(conversations, messages, '  lAuNcH  ')), ['a', 'b', 'c']);
  assert.deepEqual(ids(filterConversations(conversations, messages, 'Recipes')), ['b']);
  assert.deepEqual(ids(filterConversations(conversations, messages, 'checklist')), ['c']);
  assert.deepEqual(ids(filterConversations(conversations, messages, 'not present')), []);
});

test('search treats punctuation literally and supports non-Latin text', () => {
  assert.deepEqual(ids(filterConversations(conversations, messages, '[vegan]')), ['b']);
  assert.deepEqual(ids(filterConversations(conversations, messages, '.*')), []);
  assert.deepEqual(ids(filterConversations(conversations, messages, '中文')), ['c']);
});

test('empty queries restore all conversations and search preserves data and sort order', () => {
  const before = structuredClone({ conversations, messages });
  for (const query of ['', ' \n ']) assert.deepEqual(filterConversations(conversations, messages, query), conversations);
  const sorted = sortConversations(conversations, 'title-desc');
  assert.deepEqual(ids(filterConversations(sorted, messages, 'launch')), ids(sorted));
  assert.deepEqual({ conversations, messages }, before);
  assert.deepEqual(filterConversations(), []);
});

test('sidebar history hides empty scoped chats until they have content', () => {
  const folderChat = { id: 'folder', folderId: 'work', autoTitle: true, title: 'New chat' };
  const projectChat = { id: 'project', project: { path: '/project' }, autoTitle: true, title: 'New chat' };
  const namedChat = { id: 'named', folderId: 'work', title: 'New chat' };
  const notesChat = { ...folderChat, id: 'notes', discussion: { notes: 'Project context' } };
  const rooms = [folderChat, projectChat, namedChat, notesChat];

  assert.deepEqual(ids(filterConversations(rooms)), ['named', 'notes']);
  assert.deepEqual(ids(filterConversations(rooms, [], 'new chat')), ['named', 'notes']);
  assert.deepEqual(ids(filterConversations(rooms, [], '', { openId: 'folder' })), ['folder', 'named', 'notes']);
  assert.deepEqual(ids(filterConversations(rooms, [], 'unrelated', { openId: 'folder' })), []);
  const history = [{ conversationId: folderChat.id, senderId: 'you', body: 'First message' }];
  assert.deepEqual(ids(filterConversations(rooms, history)), ['folder', 'named', 'notes']);
  assert.deepEqual(ids(filterConversations(rooms, history, 'first message')), ['folder']);
});

test('new messages and renamed titles update search results', () => {
  const rooms = structuredClone(conversations);
  const history = [];
  assert.deepEqual(filterConversations(rooms, history, 'updated'), []);
  history.push({ conversationId: 'b', body: 'Updated response' });
  rooms[0].title = 'Updated title';
  assert.deepEqual(ids(filterConversations(rooms, history, 'updated')), ['a', 'b']);
  rooms.splice(1, 1);
  assert.deepEqual(ids(filterConversations(rooms, history, 'updated')), ['a']);
});

test('sidebar history hides Space conversations from the regular chat list', () => {
  const spaceChat = { id: 'room_space', title: 'Launch Space', spaceId: 'spc_launch' };
  const rooms = [...conversations, spaceChat];
  const history = [...messages, { conversationId: 'room_space', senderId: 'you', body: 'Launch plan in space' }];
  assert.deepEqual(ids(filterConversations(rooms, history)), ['a', 'b', 'c']);
  assert.deepEqual(ids(filterConversations(rooms, history, 'launch')), ['a', 'b', 'c']);
  assert.deepEqual(ids(filterConversations(rooms, history, '', { openId: 'room_space' })), ['a', 'b', 'c']);
});

test('the server serves the search module for the browser', async () => {
  const app = createApp({ store: { data: { conversations: [], messages: [], tasks: [] }, save() {} }, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/conversation-search.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(await response.text(), /export function filterConversations/);
  } finally { await new Promise(resolve => app.close(resolve)); }
});
