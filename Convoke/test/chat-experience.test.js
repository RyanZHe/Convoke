import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, addMessage, branchConversation } from '../src/core.js';
import { runDiscussion } from '../src/discussion.js';
import { createApp } from '../src/server.js';

function createFixtureStore(conversations = [{ id: 'room-1', type: 'chat', title: 'Room 1' }]) {
  return { data: { conversations, messages: [], tasks: [] }, save() {} };
}

test('GET /api/events streams live operations and state updates and closes cleanly', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const store = createFixtureStore();
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => {
      options.onActivity?.({ entries: [{ kind: 'text', text: 'Working...' }], changedFiles: [], truncated: false });
      await held;
      return { content: 'Finished reply', runtimeId: 'codex', runtimeName: 'Codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const sseAbort = new AbortController();
  const sseResponse = await fetch(`${base}/api/events`, { signal: sseAbort.signal });
  assert.equal(sseResponse.status, 200);
  assert.match(sseResponse.headers.get('content-type'), /text\/event-stream/);
  const reader = sseResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const readUntil = async predicate => {
    const deadline = Date.now() + 5000;
    while (!predicate(buffer)) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for SSE data: ' + buffer);
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE stream ended unexpectedly');
      buffer += decoder.decode(value, { stream: true });
    }
  };
  try {
    await readUntil(text => text.includes('event: operations'));
    const postPromise = fetch(`${base}/api/conversations/room-1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Hi', mode: 'ask', runtimeId: 'codex' }),
    });
    await readUntil(text => text.includes('Working...') && text.includes('event: state'));
    release();
    const res = await postPromise;
    assert.equal(res.status, 200);
    await readUntil(text => text.includes('Finished reply'));
  } finally {
    sseAbort.abort();
    await new Promise(resolve => app.close(resolve));
  }
});

test('two different conversations can run concurrently without blocking each other', async t => {
  let releaseOne;
  const heldOne = new Promise(resolve => { releaseOne = resolve; });
  let startedOne;
  const beganOne = new Promise(resolve => { startedOne = resolve; });
  const store = createFixtureStore([
    { id: 'room-1', type: 'chat', title: 'Room 1' },
    { id: 'room-2', type: 'chat', title: 'Room 2' },
  ]);
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => {
      if (options.conversationId === 'room-1') {
        startedOne();
        await heldOne;
        return { content: 'Reply 1', runtimeId: 'codex', runtimeName: 'Codex' };
      }
      return { content: 'Reply 2', runtimeId: 'codex', runtimeName: 'Codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;
  const runOne = fetch(`${base}/api/conversations/room-1/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'First chat', runtimeId: 'codex' }),
  });
  await beganOne;
  const resTwo = await fetch(`${base}/api/conversations/room-2/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Second chat', runtimeId: 'codex' }),
  });
  assert.equal(resTwo.status, 200);
  assert.equal(store.data.messages.find(m => m.conversationId === 'room-2' && m.senderId === 'local:codex')?.body, 'Reply 2');
  releaseOne();
  assert.equal((await runOne).status, 200);
  assert.equal(store.data.messages.find(m => m.conversationId === 'room-1' && m.senderId === 'local:codex')?.body, 'Reply 1');
});

test('POST /api/conversations/:id/stop aborts only that running conversation', async t => {
  let started, aborted = false;
  const began = new Promise(resolve => { started = resolve; });
  const store = createFixtureStore();
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => new Promise((_resolve, reject) => {
      started();
      options.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('Stopped'));
      }, { once: true });
    }),
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;
  const running = fetch(`${base}/api/conversations/room-1/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Long task', runtimeId: 'codex' }),
  });
  await began;
  const stopRes = await fetch(`${base}/api/conversations/room-1/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(stopRes.status, 200);
  assert.equal((await stopRes.json()).stopped, true);
  await running;
  assert.equal(aborted, true);
});

test('synthesize-compare creates a fusion reply from existing Compare answers and supports retry-synthesis', async t => {
  const calls = [];
  const runtimes = ['codex', 'claude'].map(id => ({ id, name: id, enabled: true, installed: true, executablePath: process.execPath, model: 'default' }));
  const catalogs = { codex: [{ id: 'gpt-astra' }], claude: [{ id: 'fable' }] };
  const store = createFixtureStore();
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes }),
    discoverChatModelsImpl: async () => catalogs,
    runLocalAgentImpl: async options => {
      calls.push(options);
      return { content: `Reply ${calls.length} (${options.runtime.id})`, runtimeId: options.runtime.id, runtimeName: options.runtime.name };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}/api/conversations/room-1`;
  const post = (suffix, body = {}) => fetch(`${base}/${suffix}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const compareRes = await post('messages', { body: 'Compare approaches', mode: 'compare', compareRuntimeIds: ['codex', 'claude'] });
  assert.equal(compareRes.status, 200);
  assert.equal(calls.length, 2);
  const prompt = store.data.messages[0];
  assert.equal(store.data.messages.some(m => m.senderId === 'fusion'), false);

  const synthRes = await post(`messages/${prompt.id}/synthesize-compare`);
  assert.equal(synthRes.status, 200);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].runtime.id, 'claude');
  assert.equal(calls[2].runtime.model, 'fable');
  const fusion = store.data.messages.find(m => m.senderId === 'fusion' && m.replyToId === prompt.id);
  assert.ok(fusion);
  assert.equal(fusion.kind, 'fusion');
  assert.ok(prompt.synthesisConfig);

  const retryRes = await post(`messages/${fusion.id}/retry-synthesis`);
  assert.equal(retryRes.status, 200);
  assert.equal(calls.length, 4);
  assert.equal(store.data.messages.filter(m => m.senderId === 'fusion').length, 1);

  assert.equal((await post('messages/missing/synthesize-compare')).status, 404);
});

test('message reactions toggle, persist on disk, validate emojis, and coexist with stars', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-reactions-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const room = { id: 'room-1', type: 'chat', title: 'Room 1' };
  store.data.conversations.push(room);
  const msg = addMessage(store.data, 'room-1', 'local:claude', 'Hello group', 'message', { discussion: true });
  store.save();
  const app = createApp({ store, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}/api/conversations/room-1/messages/${msg.id}`;
  const patch = body => fetch(base, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await patch({})).status, 400);
    assert.equal((await patch({ reaction: { emoji: 'invalid' } })).status, 400);
    assert.equal((await patch({ reaction: { emoji: '👍' }, starred: true })).status, 200);
    let saved = new Store(filename).data.messages[0];
    assert.deepEqual(saved.reactions, { '👍': ['you'] });
    assert.ok(saved.starredAt);
    assert.equal((await patch({ reaction: { emoji: '👍' } })).status, 200);
    saved = new Store(filename).data.messages[0];
    assert.equal(Object.hasOwn(saved, 'reactions'), false);
    assert.ok(saved.starredAt);
  } finally {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Discuss threaded replies validate targets, prioritize the replied-to agent, format transcript, and remap on branch', async t => {
  const calls = [];
  const runtimes = ['codex', 'claude'].map(id => ({ id, name: id, enabled: true, installed: true, executablePath: process.execPath }));
  const store = createFixtureStore();
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes }),
    runLocalAgentImpl: async options => {
      calls.push(options);
      return { content: options.runtime.id === 'claude' ? 'Claude point' : '[pass]', runtimeId: options.runtime.id, runtimeName: options.runtime.name };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}/api/conversations/room-1`;
  const post = (suffix, body = {}) => fetch(`${base}/${suffix}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  assert.equal((await post('messages', { body: 'First', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'] })).status, 200);
  const claudeMsg = store.data.messages.find(m => m.senderId === 'local:claude');
  assert.ok(claudeMsg);

  assert.equal((await post('messages', { body: 'Invalid mode', mode: 'ask', runtimeId: 'codex', replyToMessageId: claudeMsg.id })).status, 400);
  assert.equal((await post('messages', { body: 'Missing target', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'], replyToMessageId: 'nope' })).status, 400);

  const replyRes = await post('messages', { body: 'Follow-up', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'], replyToMessageId: claudeMsg.id });
  assert.equal(replyRes.status, 200);
  const followUp = store.data.messages.find(m => m.body === 'Follow-up');
  assert.equal(followUp.replyToMessageId, claudeMsg.id);
  const claudePrompt = calls.findLast(call => call.runtime.id === 'claude').messages[1].content;
  assert.match(claudePrompt, /replying to Claude: "Claude point"/);
  assert.match(claudePrompt, /You mentioned you directly, so you must reply/);

  const branch = branchConversation(store.data, store.data.conversations[0], store.data.messages.filter(m => m.conversationId === 'room-1'), 'Branch');
  const branchedMessages = store.data.messages.filter(m => m.conversationId === branch.id);
  const branchedTarget = branchedMessages.find(m => m.senderId === 'local:claude');
  const branchedFollowUp = branchedMessages.find(m => m.body === 'Follow-up');
  assert.equal(branchedFollowUp.replyToMessageId, branchedTarget.id);
  assert.notEqual(branchedFollowUp.replyToMessageId, claudeMsg.id);

  // Verify runDiscussion emits discussPaused metadata when hitting maxAgentMessages.
  const notes = [];
  const discussStore = { data: { conversations: [{ id: 'd' }], messages: [] }, save() {} };
  const turn = addMessage(discussStore.data, 'd', 'you', 'Go');
  await runDiscussion({
    store: discussStore,
    roomId: 'd',
    turnId: turn.id,
    participants: [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude' }],
    maxAgentMessages: 2,
    random: () => 0,
    run: async runtime => ({ content: `Msg from ${runtime.id}` }),
    post: (runtime, content, _res, replyToId) => addMessage(discussStore.data, 'd', `local:${runtime.id}`, content, 'message', { runtimeId: runtime.id, replyToId }),
    fail: () => {},
    note: (text, meta) => notes.push({ text, meta }),
  });
  assert.deepEqual(notes[0]?.meta, { discussPaused: true });
});
