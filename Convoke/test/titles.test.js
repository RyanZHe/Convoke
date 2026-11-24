import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeGeneratedTitle, titleFromMessage, newConversation } from '../src/core.js';
import { generateConversationTitle, titleTranscript } from '../src/titles.js';
import { createApp } from '../src/server.js';

test('title helpers truncate messages and clean model output', () => {
  assert.equal(titleFromMessage('Hello\nworld'), 'Hello');
  assert.equal(titleFromMessage('x'.repeat(70)), `${'x'.repeat(57)}…`);
  assert.equal(sanitizeGeneratedTitle('"Architecture Review."'), 'Architecture Review');
  assert.equal(sanitizeGeneratedTitle('Title: Database choice\nmore'), 'Database choice');
  assert.equal(sanitizeGeneratedTitle(''), 'New chat');
  assert.equal(sanitizeGeneratedTitle('y'.repeat(90)), `${'y'.repeat(77)}…`);
});

test('new conversations can opt into automatic titles', () => {
  const data = { conversations: [], messages: [], tasks: [] };
  const plain = newConversation(data, 'Named');
  assert.equal(Object.hasOwn(plain, 'autoTitle'), false);
  const auto = newConversation(data, 'Provisional', { autoTitle: true });
  assert.equal(auto.autoTitle, true);
});

test('first message generates a title for autoTitle chats and rename stops further updates', async () => {
  const calls = [];
  const store = {
    data: {
      conversations: [{ id: 'room', type: 'chat', title: 'How do I ship faster…', autoTitle: true }],
      messages: [],
      tasks: [],
    },
    save() {},
  };
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
    runLocalAgentImpl: async options => {
      calls.push(options);
      if (options.turnId?.startsWith('title:')) return { content: '"Ship Faster Plan."', runtimeId: 'codex' };
      return { content: 'Here is a plan.', runtimeId: 'codex', runtimeName: 'Codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const response = await fetch(`${base}/api/conversations/room/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'How do I ship faster with local agents?', mode: 'ask', runtimeId: 'codex' }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].persistent, false);
    assert.match(calls[1].messages[0].content, /conversation title/i);
    assert.equal(payload.state.conversations[0].title, 'Ship Faster Plan');
    assert.equal(store.data.conversations[0].autoTitle, true);

    assert.equal((await fetch(`${base}/api/conversations/room`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Manual name' }),
    })).status, 200);
    assert.equal(store.data.conversations[0].title, 'Manual name');
    assert.equal(Object.hasOwn(store.data.conversations[0], 'autoTitle'), false);

    calls.length = 0;
    store.data.messages = [{ id: 'only', conversationId: 'room', senderId: 'you', body: 'Ignored', kind: 'message' }];
    // Without autoTitle, generation must not call the title agent or change the name.
    assert.equal(await generateConversationTitle({
      store,
      roomId: 'room',
      body: 'Ignored',
      detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
      runLocalAgent: async options => { calls.push(options); return { content: 'Nope', runtimeId: 'codex' }; },
      env: {},
    }), null);
    assert.equal(calls.length, 0);
    assert.equal(store.data.conversations[0].title, 'Manual name');
  } finally {
    await new Promise(resolve => app.close(resolve));
  }
});

test('title generation failures leave the provisional title in place', async () => {
  const store = {
    data: {
      conversations: [{ id: 'room', type: 'chat', title: 'Provisional title', autoTitle: true }],
      messages: [{ id: 'prompt', conversationId: 'room', senderId: 'you', body: 'Hello there', kind: 'message' }],
      tasks: [],
    },
    save() {},
  };
  await assert.rejects(() => generateConversationTitle({
    store,
    roomId: 'room',
    body: 'Hello there',
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
    runLocalAgent: async () => { throw new Error('offline'); },
    env: {},
  }), /offline/);
  assert.equal(store.data.conversations[0].title, 'Provisional title');
});

test('regenerate title endpoint retitles from the conversation, even after a manual rename', async () => {
  const calls = [];
  const store = {
    data: {
      conversations: [{ id: 'room', type: 'chat', title: 'Manual name' }, { id: 'empty', type: 'chat', title: 'New chat', autoTitle: true }],
      messages: [
        { id: 'p1', conversationId: 'room', senderId: 'you', body: 'Help me plan a launch', kind: 'message' },
        { id: 'r1', conversationId: 'room', senderId: 'codex', body: 'Here is a launch plan.', kind: 'message' },
        { id: 'e1', conversationId: 'room', senderId: 'system', body: 'ignored error', kind: 'error' },
      ],
      tasks: [],
    },
    save() {},
  };
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
    runLocalAgentImpl: async options => { calls.push(options); return { content: '"Product Launch Plan."', runtimeId: 'codex' }; },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = id => fetch(`${base}/api/conversations/${id}/title`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtimeId: 'codex' }) });
  try {
    const response = await post('room');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).title, 'Product Launch Plan');
    assert.equal(store.data.conversations[0].title, 'Product Launch Plan');
    assert.equal(calls[0].persistent, false);
    assert.equal(calls[0].runtime.effort, 'low');
    assert.match(calls[0].messages[1].content, /User: Help me plan a launch/);
    assert.doesNotMatch(calls[0].messages[1].content, /ignored error/);

    const empty = await post('empty');
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /Send a message/);
    assert.equal(calls.length, 1);
  } finally {
    await new Promise(resolve => app.close(resolve));
  }
});

test('title transcript keeps the opening prompt and recent turns', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({ senderId: i % 2 ? 'codex' : 'you', body: `turn ${i}`, kind: 'message' }));
  const text = titleTranscript(messages);
  assert.match(text, /^User: turn 0/);
  assert.match(text, /turn 9$/);
  assert.doesNotMatch(text, /turn 1\b/);
});
