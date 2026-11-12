import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { conversationContext } from '../src/providers.js';

async function fixture(t, runner) {
  const calls = [], resets = [];
  const store = { data: { conversations: [{ id: 'room', title: 'Chat', project: null, compareSettings: { runtimeIds: ['codex', 'claude'], models: {} } }], messages: [], tasks: [] }, save() {} };
  const app = createApp({ store, env: {},
    providerHubImpl: { reset: async id => { resets.push(id); }, close: async () => {} },
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', executablePath: '/codex', installed: true, enabled: true }] }),
    runLocalAgentImpl: async options => { calls.push(options); return runner ? runner(options) : { content: 'Answer ' + calls.length, runtimeId: 'codex' }; },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const post = async (suffix, body = {}, roomId = 'room') => {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/conversations/${roomId}/${suffix}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  return { store, calls, resets, post };
}

test('branch off copies only earlier context with new linked IDs and leaves the selected prompt editable', async t => {
  const { store, calls, post } = await fixture(t);
  await post('messages', { body: 'First', runtimeId: 'codex' });
  await post('messages', { body: 'Second', runtimeId: 'codex' });
  const original = structuredClone(store.data.messages);
  const prompt = original[2];
  const result = await post(`messages/${prompt.id}/branch`);
  assert.equal(result.status, 201);
  assert.equal(result.prompt.body, 'Second');
  const copied = store.data.messages.filter(m => m.conversationId === result.room.id);
  assert.deepEqual(copied.map(m => m.body), ['First', 'Answer 1']);
  assert.equal(copied[1].replyToId, copied[0].id);
  assert.notEqual(copied[0].id, original[0].id);
  assert.deepEqual(store.data.messages.filter(m => m.conversationId === 'room'), original);
  assert.deepEqual(result.room.compareSettings, store.data.conversations[0].compareSettings);
  assert.equal(calls.length, 2);
  assert.equal(store.data.providerSessions, undefined);
  await post('messages', { body: 'Edited second', runtimeId: 'codex' }, result.room.id);
  assert.match(calls[2].messages[1].content, /Edited second/);
  assert.doesNotMatch(calls[2].messages[1].content, /you: Second/);
});

test('retry replays original options from that point with fresh memory and preserves the full original chat', async t => {
  const { store, calls, resets, post } = await fixture(t);
  await post('messages', { body: 'First', runtimeId: 'codex', model: 'gpt-test', effort: 'high', webSearch: true });
  await post('messages', { body: 'Later', runtimeId: 'codex' });
  const original = structuredClone(store.data.messages);
  const result = await post(`messages/${original[0].id}/retry`, { body: 'Must be ignored' });
  assert.equal(result.status, 200);
  assert.deepEqual(resets, ['room']);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].runtime.model, 'gpt-test');
  assert.equal(calls[2].runtime.effort, 'high');
  assert.equal(calls[2].runtime.webSearch, true);
  assert.deepEqual(calls[2].history.map(m => m.body), ['First']);
  assert.doesNotMatch(calls[2].messages[1].content, /Answer 1|Later|Answer 2/);
  const current = store.data.messages.filter(m => m.conversationId === 'room');
  assert.deepEqual(current.map(m => m.body), ['First', 'Answer 3']);
  assert.equal(current[1].replyToId, current[0].id);
  const saved = store.data.conversations.find(c => c.id !== 'room');
  assert.match(saved.title, /before retry/);
  assert.deepEqual(store.data.messages.filter(m => m.conversationId === saved.id).map(m => m.body), original.map(m => m.body));
  assert.match(conversationContext(store.data, saved.id), /Later/);
});

test('edit resends changed text with original settings and earlier context while preserving the old chat', async t => {
  const { store, calls, resets, post } = await fixture(t);
  await post('messages', { body: 'First', runtimeId: 'codex' });
  await post('messages', { body: 'Original', runtimeId: 'codex', model: 'gpt-test', effort: 'high', webSearch: true });
  await post('messages', { body: 'Later', runtimeId: 'codex' });
  const original = structuredClone(store.data.messages);
  const result = await post(`messages/${original[2].id}/edit`, { body: '  Revised prompt  ', model: 'ignored' });
  assert.equal(result.status, 200);
  assert.deepEqual(resets, ['room']);
  assert.equal(calls[3].runtime.model, 'gpt-test');
  assert.equal(calls[3].runtime.effort, 'high');
  assert.equal(calls[3].runtime.webSearch, true);
  assert.deepEqual(calls[3].history.map(m => m.body), ['First', 'Answer 1', 'Revised prompt']);
  assert.doesNotMatch(calls[3].messages[1].content, /Original|Later|Answer 2|Answer 3/);
  const current = store.data.messages.filter(m => m.conversationId === 'room');
  assert.deepEqual(current.map(m => m.body), ['First', 'Answer 1', 'Revised prompt', 'Answer 4']);
  assert.equal(current[3].replyToId, current[2].id);
  const saved = store.data.conversations.find(c => c.id !== 'room');
  assert.match(saved.title, /before edit/);
  assert.deepEqual(store.data.messages.filter(m => m.conversationId === saved.id).map(m => m.body), original.map(m => m.body));
});

test('invalid edits leave messages, conversations and provider memory untouched', async t => {
  const { store, calls, resets, post } = await fixture(t);
  await post('messages', { body: 'Original', runtimeId: 'codex' });
  const original = structuredClone(store.data);
  for (const body of [undefined, null, 42, {}, '', '   ', 'x'.repeat(200001)]) {
    assert.equal((await post(`messages/${store.data.messages[0].id}/edit`, { body })).status, 400);
    assert.deepEqual(store.data, original);
  }
  assert.deepEqual(resets, []);
  assert.equal(calls.length, 1);
});

test('prompt actions reject missing prompts, replies, archived chats and running turns without mutation', async t => {
  let started, finish;
  const began = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const { store, post } = await fixture(t, async () => { started(); await pending; return { content: 'done', runtimeId: 'codex' }; });
  const running = post('messages', { body: 'Hello', runtimeId: 'codex' });
  await began;
  const prompt = store.data.messages[0];
  try {
    for (const action of ['retry', 'branch', 'edit']) assert.equal((await post(`messages/${prompt.id}/${action}`)).status, 409);
    assert.equal(store.data.conversations.length, 1);
  } finally { finish(); await running; }
  const reply = store.data.messages[1];
  for (const action of ['retry', 'branch', 'edit']) {
    for (const id of ['missing', reply.id]) assert.equal((await post(`messages/${id}/${action}`)).status, 404);
    store.data.conversations[0].archivedAt = 'archived';
    assert.equal((await post(`messages/${prompt.id}/${action}`)).status, 409);
    delete store.data.conversations[0].archivedAt;
  }
  assert.equal(store.data.messages.length, 2);
  assert.equal(store.data.conversations.length, 1);
});

