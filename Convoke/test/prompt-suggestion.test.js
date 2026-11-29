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
