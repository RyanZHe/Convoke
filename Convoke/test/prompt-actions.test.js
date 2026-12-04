import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { activeMessages } from '../public/response-versions.js';

async function fixture(t, runner, runtimeIds = ['codex']) {
  const calls = [], resets = [];
  const store = { data: { conversations: [{ id: 'room', title: 'Chat', project: null, compareSettings: { runtimeIds: ['codex', 'claude'], models: {} } }], messages: [], tasks: [] }, save() {} };
  const app = createApp({ store, env: {},
    providerHubImpl: { reset: async id => { resets.push(id); }, close: async () => {} },
    detectRuntimesImpl: async () => ({ runtimes: runtimeIds.map(id => ({ id, name: id, executablePath: `/${id}`, installed: true, enabled: true })) }),
    runLocalAgentImpl: async options => { calls.push(options); return runner ? runner(options) : { content: 'Answer ' + calls.length, runtimeId: 'codex' }; },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const request = async (suffix, body, roomId, method) => {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/conversations/${roomId}/${suffix}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  const post = (suffix, body = {}, roomId = 'room') => request(suffix, body, roomId, 'POST');
  const remove = suffix => request(suffix, undefined, 'room', 'DELETE');
  return { store, calls, resets, post, remove };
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

test('retry regenerates in the same chat and uses the selected version for follow-ups', async t => {
  const { store, calls, resets, post } = await fixture(t);
  await post('messages', { body: 'First', runtimeId: 'codex', model: 'gpt-test', effort: 'high', webSearch: true });
  await post('messages', { body: 'Later', runtimeId: 'codex' });
  const [prompt, originalReply, laterPrompt, laterReply] = store.data.messages;
  const result = await post(`messages/${prompt.id}/retry`, { body: 'Must be ignored' });
  assert.equal(result.status, 200);
  assert.deepEqual(resets, ['room']);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].runtime.model, 'gpt-test');
  assert.equal(calls[2].runtime.effort, 'high');
  assert.equal(calls[2].runtime.webSearch, true);
  assert.equal(calls[2].persistent, false);
  assert.deepEqual(calls[2].history.map(m => m.body), ['First']);
  assert.doesNotMatch(calls[2].messages[1].content, /Answer 1|Later|Answer 2/);
  assert.equal(store.data.conversations.length, 1);
  const visible = activeMessages(result.state.messages);
  assert.deepEqual(visible.map(m => m.body), ['First', 'Answer 3', 'Later', 'Answer 2']);
  assert.equal(visible[1].replyToId, visible[0].id);
  assert.equal(visible[2].id, laterPrompt.id);
  assert.equal(visible[3].id, laterReply.id);
  assert.ok(store.data.messages.includes(originalReply));

  const versionUrl = `messages/${prompt.id}/response-version`;
  assert.equal((await post(versionUrl, { versionId: laterPrompt.id })).status, 404);
  const original = await post(versionUrl, { versionId: prompt.id });
  assert.deepEqual(activeMessages(original.state.messages).map(m => m.body), ['First', 'Answer 1', 'Later', 'Answer 2']);
  const retried = await post(versionUrl, { versionId: visible[0].id });
  assert.deepEqual(activeMessages(retried.state.messages), visible);
  assert.deepEqual(resets, ['room', 'room', 'room']);

  assert.equal((await post('messages', { body: 'Follow-up', runtimeId: 'codex' })).status, 200);
  assert.deepEqual(calls[3].history.map(m => m.body), ['First', 'Answer 3', 'Later', 'Answer 2', 'Follow-up']);
  const third = await post(`messages/${visible[0].id}/retry`);
  assert.equal(third.status, 200);
  assert.deepEqual(activeMessages(third.state.messages).map(m => m.body), ['First', 'Answer 5', 'Later', 'Answer 2', 'Follow-up', 'Answer 4']);
  assert.equal(store.data.messages.filter(m => m.responseVersionOf === prompt.id).length, 2);
  assert.equal(store.data.conversations.length, 1);
});

test('a failed retry keeps the successful version selected and saves the error as an alternate', async t => {
  let fail = false;
  const { store, post } = await fixture(t, async () => {
    if (fail) throw new Error('Agent unavailable');
    return { content: 'Original response', runtimeId: 'codex' };
  });
  await post('messages', { body: 'Prompt', runtimeId: 'codex' });
  const [prompt] = store.data.messages;
  fail = true;
  const failure = await post(`messages/${prompt.id}/retry`);
  assert.equal(failure.status, 424);
  assert.deepEqual(activeMessages(failure.state.messages).map(m => m.body), ['Prompt', 'Original response']);
  const alternate = failure.state.messages.find(m => m.responseVersionOf === prompt.id);
  const selected = await post(`messages/${prompt.id}/response-version`, { versionId: alternate.id });
  assert.deepEqual(activeMessages(selected.state.messages).map(m => m.body), ['Prompt', 'Could not respond: Agent unavailable']);
  assert.equal(store.data.conversations.length, 1);
});

test('Auto failover retries a failed Ask prompt on the agent, model, and thinking level it names', async t => {
  const { store, calls, resets, post } = await fixture(t, async ({ runtime }) => {
    if (runtime.id === 'codex') throw new Error('Model is hosted outside your region');
    return { content: 'Answer from ' + runtime.id, runtimeId: runtime.id };
  }, ['codex', 'claude']);
  const failure = await post('messages', { body: 'Prompt', runtimeId: 'codex', model: 'gpt-test', effort: 'high' });
  assert.equal(failure.status, 424);
  const [prompt, error] = store.data.messages;
  assert.deepEqual([error.kind, error.senderId, error.replyToId], ['error', 'local:codex', prompt.id]);
  // The override is validated like a new message and changes nothing when rejected.
  const before = structuredClone(store.data);
  assert.equal((await post(`messages/${prompt.id}/retry`, { runtimeId: 'unknown-agent' })).status, 400);
  assert.equal((await post(`messages/${prompt.id}/retry`, { runtimeId: 'claude', model: 'not a model id' })).status, 400);
  assert.deepEqual(store.data, before);
  assert.deepEqual(resets, []);
  const retried = await post(`messages/${prompt.id}/retry`, { runtimeId: 'claude', model: 'opus', effort: 'max' });
  assert.equal(retried.status, 200);
  assert.deepEqual([calls[1].runtime.id, calls[1].runtime.model, calls[1].runtime.effort], ['claude', 'opus', 'max']);
  assert.deepEqual(activeMessages(retried.state.messages).map(m => m.body), ['Prompt', 'Answer from claude']);
  // A plain retry of the new version keeps the agent the failover chose.
  const visiblePrompt = activeMessages(retried.state.messages)[0];
  assert.equal((await post(`messages/${visiblePrompt.id}/retry`)).status, 200);
  assert.equal(calls[2].runtime.id, 'claude');
});

test('Discuss retry reads through the original prompt and preserves later turns', async t => {
  let reply = 'First discussion response';
  const { store, calls, post } = await fixture(t, async ({ runtime, history }) => ({
    content: runtime.id === 'codex' && history.at(-1).senderId === 'you' ? reply : '[PASS]', runtimeId: runtime.id,
  }), ['codex', 'claude']);
  await post('messages', { body: 'Discuss this', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'] });
  const [prompt] = store.data.messages;
  await post('messages', { body: 'Later', runtimeId: 'codex' });
  const priorCalls = calls.length;
  reply = 'New discussion response';
  const retried = await post(`messages/${prompt.id}/retry`);
  assert.equal(retried.status, 200);
  assert.equal(store.data.conversations.length, 1);
  assert.deepEqual(activeMessages(retried.state.messages).map(m => m.body), ['Discuss this', 'New discussion response', 'Later', 'First discussion response']);
  for (const call of calls.slice(priorCalls)) {
    assert.equal(call.persistent, false);
    assert.ok(call.history.every(m => ['Discuss this', 'New discussion response'].includes(m.body)));
  }
});

test('Compare retry versions the whole set of agent responses and branches and deletes by turn', async t => {
  const { store, calls, post, remove } = await fixture(t, async ({ runtime }) => ({ content: `${runtime.id} answer ${calls.length}`, runtimeId: runtime.id }), ['codex', 'claude']);
  await post('messages', { body: 'Compare this', mode: 'compare', compareRuntimeIds: ['codex', 'claude'] });
  const [prompt, ...firstReplies] = store.data.messages;
  await post('messages', { body: 'Later', runtimeId: 'codex' });
  const later = store.data.messages[3];
  const retried = await post(`messages/${prompt.id}/retry`);
  assert.equal(retried.status, 200);
  const [second, ...rest] = activeMessages(retried.state.messages);
  assert.notEqual(second.id, prompt.id);
  assert.deepEqual(rest.slice(0, 2).map(m => m.comparisonId), [second.id, second.id]);
  assert.deepEqual(rest.slice(0, 2).map(m => m.runtimeId).sort(), ['claude', 'codex']);
  assert.equal(rest[2].id, later.id);
  for (const call of calls.slice(-2)) assert.deepEqual(call.history.map(m => m.body), ['Compare this']);

  const branched = await post(`messages/${later.id}/branch`);
  assert.equal(branched.status, 201);
  const copied = branched.state.messages.filter(m => m.conversationId === branched.room.id);
  assert.equal(copied.length, 6);
  assert.deepEqual(activeMessages(copied).map(m => m.body), ['Compare this', ...rest.slice(0, 2).map(m => m.body)]);

  const removed = await remove(`messages/${second.id}`);
  assert.equal(removed.status, 200);
  assert.ok(removed.deletedIds.includes(prompt.id));
  assert.ok(firstReplies.every(reply => removed.deletedIds.includes(reply.id)));
  assert.equal(removed.deletedIds.length, 6);
  const restored = await post('undo-delete', { undoToken: removed.undoToken });
  assert.equal(restored.status, 200);
  assert.deepEqual(activeMessages(restored.state.messages.filter(m => m.conversationId === 'room')).map(m => m.body), ['Compare this', ...rest.map(m => m.body)]);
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

