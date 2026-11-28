import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, addMessage, branchConversation } from '../src/core.js';
import { runDiscussion } from '../src/discussion.js';
import { createApp } from '../src/server.js';
import { dayKey, formatDayLabel, slugifyFilename, exportConversationMarkdown, normalizeReadingPrefs } from '../public/chat-helpers.js';
import { shouldAttachPastedText, pastedTextFileName } from '../public/attachments.js';

function createFixtureStore(conversations = [{ id: 'room-1', type: 'chat', title: 'Room 1' }]) {
  return { data: { conversations, messages: [], tasks: [] }, save() {} };
}

test('GET /api/events streams live operations and state updates and closes cleanly', async () => {
  let pushNext, release;
  const stepOne = new Promise(resolve => { pushNext = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const store = createFixtureStore();
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => {
      const timeline = { entries: [], changedFiles: [], truncated: false };
      options.onActivity?.(timeline);
      await stepOne;
      timeline.entries.push({ kind: 'text', text: 'Working...' });
      options.onActivity?.(timeline);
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
    await readUntil(text => text.includes('event: state') && text.includes('"entries":[]'));
    pushNext();
    await readUntil(text => text.includes('Working...'));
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

test('large message payloads > 64 KB succeed up to 200k chars and reject > 200k chars', async t => {
  const store = createFixtureStore();
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async () => ({ content: 'Received large prompt', runtimeId: 'codex', runtimeName: 'Codex' }),
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;
  const bigPrompt = 'a'.repeat(85000);
  const okRes = await fetch(`${base}/api/conversations/room-1/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: bigPrompt, runtimeId: 'codex' }),
  });
  assert.equal(okRes.status, 200);
  assert.equal(store.data.messages[0].body.length, 85000);
  const tooBig = 'a'.repeat(200001);
  const errRes = await fetch(`${base}/api/conversations/room-1/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: tooBig, runtimeId: 'codex' }),
  });
  assert.equal(errRes.status, 400);
});

test('deleting a prompt/turn removes its replies, resets sessions, and supports undo-delete', async t => {
  const store = createFixtureStore();
  const resets = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-del-att-'));
  const app = createApp({
    store,
    env: {},
    attachmentsRoot: dir,
    providerHubImpl: { reset: async id => { resets.push(id); }, close: async () => {} },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    return new Promise(resolve => app.close(resolve));
  });
  const base = `http://127.0.0.1:${app.address().port}`;
  const upload = await fetch(`${base}/api/attachments`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Attachment-Name': 'note.txt' }, body: 'hello attachment',
  });
  const { attachment } = await upload.json();
  const p1 = addMessage(store.data, 'room-1', 'you', 'First question', 'message', { attachments: [attachment] });
  addMessage(store.data, 'room-1', 'local:codex', 'First answer', 'message', { replyToId: p1.id, runtimeId: 'codex' });
  const p2 = addMessage(store.data, 'room-1', 'you', 'Second question');
  addMessage(store.data, 'room-1', 'local:codex', 'Second answer', 'message', { replyToId: p2.id, runtimeId: 'codex' });

  const delRes = await fetch(`${base}/api/conversations/room-1/messages/${p1.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.deletedIds.length, 2);
  assert.deepEqual(store.data.messages.map(m => m.id), store.data.messages.filter(m => m.replyToId === p2.id || m.id === p2.id).map(m => m.id));
  assert.equal(resets.length, 1);

  const undoRes = await fetch(`${base}/api/conversations/room-1/undo-delete`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ undoToken: delJson.undoToken }),
  });
  assert.equal(undoRes.status, 200);
  assert.equal((await undoRes.json()).restoredCount, 2);
  assert.equal(store.data.messages.length, 4);
  assert.equal(store.data.messages[0].id, p1.id);
  const attRes = await fetch(`${base}/api/attachments/${attachment.id}`);
  assert.equal(attRes.status, 200);
  assert.equal(await attRes.text(), 'hello attachment');
  // Token cannot be reused twice.
  assert.equal((await fetch(`${base}/api/conversations/room-1/undo-delete`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ undoToken: delJson.undoToken }),
  })).status, 404);
});

test('POST /api/conversations/:id/compact creates a backup branch, resets sessions, and saves a summary message', async t => {
  const store = createFixtureStore();
  const resets = [];
  const calls = [];
  const app = createApp({
    store,
    env: {},
    providerHubImpl: { reset: async id => { resets.push(id); }, close: async () => {} },
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => {
      calls.push(options);
      return { content: '## Summary\nAgreed on architecture A.', runtimeId: 'codex', runtimeName: 'Codex', model: 'gpt-6' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;

  addMessage(store.data, 'room-1', 'you', 'Turn 1');
  assert.equal((await fetch(`${base}/api/conversations/room-1/compact`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 409);

  addMessage(store.data, 'room-1', 'local:codex', 'Reply 1', 'message', { runtimeId: 'codex' });
  addMessage(store.data, 'room-1', 'you', 'Turn 2');
  addMessage(store.data, 'room-1', 'local:codex', 'Reply 2', 'message', { runtimeId: 'codex' });

  const res = await fetch(`${base}/api/conversations/room-1/compact`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtimeId: 'codex' }) });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.compactedCount, 4);
  assert.ok(payload.backupRoomId);
  assert.deepEqual(resets, ['room-1']);
  const roomMessages = store.data.messages.filter(m => m.conversationId === 'room-1');
  assert.equal(roomMessages.length, 1);
  assert.equal(roomMessages[0].kind, 'summary');
  assert.match(roomMessages[0].body, /Agreed on architecture A/);
  assert.equal(store.data.messages.filter(m => m.conversationId === payload.backupRoomId).length, 4);
  assert.equal((await fetch(`${base}/chat-helpers.js`)).status, 200);
});

test('chat-helpers and large-paste helpers format dates, slugs, exports, and reading prefs accurately', () => {
  const now = new Date('2026-11-22T15:00:00');
  assert.equal(formatDayLabel('2026-11-22T09:00:00', now), 'Today');
  assert.equal(formatDayLabel('2026-11-21T23:50:00', now), 'Yesterday');
  assert.equal(dayKey('2026-11-22T09:00:00'), '2026-11-22');
  assert.equal(slugifyFilename('Architecture: Plan / v2!'), 'architecture-plan-v2');
  assert.equal(slugifyFilename('!!!'), 'conversation');
  assert.deepEqual(normalizeReadingPrefs({ width: 'wide', fontSize: 'large' }), { width: 'wide', fontSize: 'large' });
  assert.deepEqual(normalizeReadingPrefs({ width: 'bogus', fontSize: 'huge' }), { width: 'standard', fontSize: 'medium' });
  const md = exportConversationMarkdown({ title: 'Test Chat' }, [
    { id: 'm1', senderId: 'you', body: 'Hello', createdAt: '2026-11-22T10:00:00.000Z' },
    { id: 'm2', senderId: 'local:claude', runtimeName: 'Claude', model: 'opus', sessionMode: 'resumed', replyToMessageId: 'm1', body: 'World', reactions: { '👍': ['you'] } },
  ]);
  assert.match(md, /# Test Chat/);
  assert.match(md, /Model: opus · Session resumed/);
  assert.match(md, /> Replying to You: Hello/);
  assert.match(md, /Reactions: 👍 ×1/);
  assert.equal(shouldAttachPastedText('short'), false);
  assert.equal(shouldAttachPastedText('x'.repeat(6000)), true);
  assert.equal(shouldAttachPastedText('line\n'.repeat(85)), true);
  assert.match(pastedTextFileName(now), /^Pasted text 2026-11-22 15\.00\.00\.txt$/);
});

test('every module the page imports is served', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = createApp({ store: createFixtureStore(), env: {} }).listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  try {
    const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
    const modules = [...source.matchAll(/^import .* from '\.\/([\w-]+\.js)';$/gm)].map(match => match[1]);
    assert.ok(modules.includes('context-meter.js'));
    for (const name of modules) assert.equal((await fetch(`http://127.0.0.1:${app.address().port}/${name}`)).status, 200, name);
  } finally { app.close(); }
});
