import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, newFolder, setConversationFolder, deleteFolder, newConversation, branchConversation } from '../src/core.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('folders organize conversations and deleting one ungroups without removing chats', () => {
  const data = seededData();
  const folder = newFolder(data, '  Launch prep  ');
  assert.equal(folder.name, 'Launch prep');
  assert.equal(data.folders.length, 1);
  setConversationFolder(data, data.conversations[0], folder.id);
  assert.equal(data.conversations[0].folderId, folder.id);
  setConversationFolder(data, data.conversations[0], null);
  assert.equal(data.conversations[0].folderId, undefined);
  setConversationFolder(data, data.conversations[0], folder.id);
  setConversationFolder(data, data.conversations[1], folder.id);
  deleteFolder(data, folder.id);
  assert.deepEqual(data.folders, []);
  assert.equal(data.conversations[0].folderId, undefined);
  assert.equal(data.conversations[1].folderId, undefined);
  assert.equal(data.conversations.length, 2);
  assert.throws(() => newFolder(data, ''), /folder name/);
  assert.throws(() => newFolder(data, 'x'.repeat(81)), /folder name/);
  assert.throws(() => setConversationFolder(data, data.conversations[0], 'missing'), /Folder not found/);
});

test('new conversations and branches can inherit a folder', () => {
  const data = seededData();
  const folder = newFolder(data, 'Research');
  const room = newConversation(data, 'Notes', { folderId: folder.id });
  assert.equal(room.folderId, folder.id);
  assert.throws(() => newConversation(data, 'Bad', { folderId: 'missing' }), /Folder not found/);
  data.messages.push({ id: 'm1', conversationId: room.id, senderId: 'you', body: 'hello', kind: 'message' });
  const branch = branchConversation(data, room, data.messages.filter(m => m.conversationId === room.id), 'Notes (branch)');
  assert.equal(branch.folderId, folder.id);
});

test('store migration creates folders and drops dangling folder ids', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-folders-'));
  const filename = path.join(dir, 'state.json');
  fs.writeFileSync(filename, JSON.stringify({
    version: 1,
    starterConversationsRemoved: true,
    conversations: [{ id: 'a', title: 'A', folderId: 'gone' }, { id: 'b', title: 'B' }],
    messages: [],
    tasks: [],
  }));
  try {
    const store = new Store(filename);
    assert.deepEqual(store.data.folders, []);
    assert.equal(store.data.conversations[0].folderId, undefined);
    assert.equal(store.data.conversations[1].folderId, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('folder API creates, renames, moves chats, and ungroups on delete', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-folders-api-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  store.data = seededData();
  store.save();
  const app = createApp({ store, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port;
  const json = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  try {
    assert.equal((await json('/api/folders', 'POST', { name: '' })).status, 400);
    assert.equal((await json('/api/folders', 'POST', { name: 'x'.repeat(81) })).status, 400);
    const created = await json('/api/folders', 'POST', { name: '  Specs  ' });
    assert.equal(created.status, 201);
    const folder = (await created.json()).folder;
    assert.equal(folder.name, 'Specs');
    assert.equal((await (await fetch(base + '/api/state')).json()).folders[0].name, 'Specs');

    assert.equal((await json('/api/folders/' + folder.id, 'PATCH', { name: '' })).status, 400);
    assert.equal((await json('/api/folders/' + folder.id, 'PATCH', { name: 'Launch' })).status, 200);
    assert.equal(store.data.folders[0].name, 'Launch');

    assert.equal((await json('/api/conversations/test-room', 'PATCH', { folderId: 'missing' })).status, 400);
    assert.equal((await json('/api/conversations/test-room', 'PATCH', { folderId: folder.id })).status, 200);
    assert.equal(store.data.conversations[0].folderId, folder.id);
    const nested = await json('/api/conversations', 'POST', { title: 'Inside', folderId: folder.id });
    assert.equal(nested.status, 201);
    assert.equal((await nested.json()).room.folderId, folder.id);

    assert.equal((await json('/api/conversations/test-room', 'PATCH', { folderId: null })).status, 200);
    assert.equal(store.data.conversations[0].folderId, undefined);

    store.data.conversations.find(c => c.title === 'Inside').folderId = folder.id;
    assert.equal((await json('/api/folders/' + folder.id, 'DELETE')).status, 200);
    assert.deepEqual(store.data.folders, []);
    assert.ok(store.data.conversations.every(c => !c.folderId));
    assert.ok(store.data.conversations.some(c => c.title === 'Inside'));
    assert.equal((await json('/api/folders/' + folder.id, 'DELETE')).status, 404);
  } finally {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
