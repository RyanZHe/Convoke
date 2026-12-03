import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSuggestion } from '../src/prompt-suggestion.js';
import { createApp } from '../src/server.js';

test('suggestions are cleaned to one plain line', () => {
  assert.equal(sanitizeSuggestion('"Can you add tests too?"\nMore text'), 'Can you add tests too?');
  assert.equal(sanitizeSuggestion('User: show me the diff'), 'show me the diff');
  assert.equal(sanitizeSuggestion('\n\n  '), '');
  assert.equal(sanitizeSuggestion('z'.repeat(400)).length, 280);
});

test('improve-prompt rewrites drafts independently of chat turns', async t => {
  const messages = [
    { id: 'q', conversationId: 'room', senderId: 'you', body: 'Auto picks the wrong fallback.', kind: 'message' },
    { id: 'q2', conversationId: 'other', senderId: 'you', body: 'Unrelated conversation.', kind: 'message' },
  ];
  const store = { data: { conversations: [{ id: 'room', type: 'chat', title: 'Routing' }], messages, tasks: [] }, save() {} };
  const calls = [];
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
    runLocalAgentImpl: async options => {
      calls.push(options);
      return { content: 'Investigate how Auto chooses its fallback.\nVerify the fix with routing tests.' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const improve = payload => fetch(`http://127.0.0.1:${app.address().port}/api/improve-prompt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  assert.equal((await improve({ draft: '   ' })).status, 400);
  assert.equal(calls.length, 0);

  const reply = await improve({ draft: 'improve the auto functionality', conversationId: 'room', runtimeId: 'codex' });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).prompt, 'Investigate how Auto chooses its fallback.\nVerify the fix with routing tests.');
  assert.equal(calls[0].persistent, false);
  assert.equal(calls[0].project, undefined);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content), {
    draft: 'improve the auto functionality', context: 'User: Auto picks the wrong fallback.',
  });

  assert.equal((await improve({ draft: 'draft a checklist' })).status, 200);
  assert.equal(JSON.parse(calls[1].messages[1].content).context, '');
  assert.equal(store.data.messages.length, 2);
});

test('suggest-prompt predicts the next message only after an agent reply', async () => {
  const calls = [];
  const store = {
    data: {
      conversations: [{ id: 'room', type: 'chat', title: 'Plan' }],
      messages: [
        { id: 'q', conversationId: 'room', senderId: 'you', body: 'How do I ship faster?', kind: 'message' },
        { id: 'a', conversationId: 'room', senderId: 'local:codex', body: 'Automate your release checks.', kind: 'message' },
      ],
      tasks: [],
    },
    save() {},
  };
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
    runLocalAgentImpl: async options => { calls.push(options); return { content: '"Which checks should I automate first?"', runtimeId: 'codex' }; },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const suggest = () => fetch(`${base}/api/conversations/room/suggest-prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtimeId: 'codex' }) }).then(res => res.json());
  try {
    assert.deepEqual(await suggest(), { suggestion: 'Which checks should I automate first?', afterId: 'a' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].persistent, false);
    assert.equal(calls[0].turnId, 'suggest:a');
    assert.match(calls[0].messages[0].content, /predict/i);
    assert.match(calls[0].messages[1].content, /Automate your release checks/);

    store.data.messages.push({ id: 'q2', conversationId: 'room', senderId: 'you', body: 'Thanks', kind: 'message' });
    assert.deepEqual(await suggest(), { suggestion: '', afterId: 'q2' });
    assert.equal(calls.length, 1);
  } finally {
    await new Promise(resolve => app.close(resolve));
  }
});
