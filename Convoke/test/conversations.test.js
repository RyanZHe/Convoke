import { seededData } from './fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';

test('archive, restore, and deletion persist and clean up only the selected conversation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-conversations-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  store.data = seededData();
  store.save();
  store.data.tasks.push({ id: 'external-task', conversationId: 'test-room' }, { id: 'keep', conversationId: 'test-chat' });
  const app = createApp({ store, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port;
  const call = (id, method, body) => fetch(base + '/api/conversations/' + id, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  try {
    assert.equal((await call('missing', 'DELETE')).status, 404);
    assert.equal((await call('test-room', 'PATCH', { archived: 'yes' })).status, 400);
    assert.equal((await call('test-room', 'PATCH', { archived: true })).status, 200);
    assert.ok(new Store(filename).data.conversations[0].archivedAt);
    assert.equal(store.data.messages.length, 1);
    const blocked = await fetch(base + '/api/conversations/test-room/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'hello' }) });
    assert.equal(blocked.status, 409);
    assert.equal(store.data.messages.length, 1);
    assert.equal((await call('test-room', 'PATCH', { archived: false })).status, 200);
    assert.equal(new Store(filename).data.conversations[0].archivedAt, null);
    assert.equal((await call('test-room', 'DELETE')).status, 200);
    let saved = new Store(filename).data;
    assert.deepEqual(saved.conversations.map(c => c.id), ['test-chat']);
    assert.deepEqual(saved.messages, []);
    assert.deepEqual(saved.tasks.map(t => t.id), ['keep']);
    assert.equal((await call('test-chat', 'DELETE')).status, 200);
    saved = new Store(filename).data;
    assert.deepEqual(saved.conversations, []);
    assert.equal((await call('test-chat', 'DELETE')).status, 404);
  } finally { await new Promise(resolve => app.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('running conversations cannot be archived or deleted', async () => {
  let finish, started;
  const began = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const store = { data: { conversations: [{ id: 'room', participantIds: ['manager'] }], messages: [], tasks: [] }, save() {} };
  const app = createApp({ store, env: {}, detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', installed: true, enabled: true, executablePath: '/codex' }] }), runLocalAgentImpl: async () => { started(); await pending; return { content: 'done', runtimeId: 'codex' }; } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/conversations/room';
  const reply = fetch(base + '/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Hello', runtimeId: 'codex' }) });
  try {
    await Promise.race([began, reply.then(async response => { throw new Error('Reply ended before runner started: ' + await response.text()); })]);
    for (const method of ['PATCH', 'DELETE']) {
      const response = await fetch(base, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'PATCH' ? JSON.stringify({ archived: true }) : undefined });
      assert.equal(response.status, 409);
    }
    assert.equal(store.data.conversations.length, 1);
    assert.ok(!store.data.conversations[0].archivedAt);
  } finally { finish(); await reply; await new Promise(resolve => app.close(resolve)); }
});
