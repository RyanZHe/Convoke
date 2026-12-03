import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';

for (const separate of [false, true]) test(`/loop revises with ${separate ? 'a separate reviewer' : 'the worker reviewing'}`, async t => {
  const store = { data: { conversations: [{ id: 'room', type: 'chat', title: 'Research' }], messages: [], tasks: [] }, save() {} };
  if (separate) store.data.conversations[0].project = { path: process.cwd(), access: 'ask' };
  const phases = [];
  const app = createApp({ store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: ['codex', 'claude'].map(id => ({ id, name: id, enabled: true, installed: true, executablePath: process.execPath })) }),
    runLocalAgentImpl: async options => {
      if (String(options.turnId).startsWith('title:')) return { content: 'Title' };
      assert.equal(options.persistent, false);
      const input = JSON.parse(options.messages[1].content);
      assert.equal(input.goal, 'Write a release checklist with owners');
      assert.equal(options.runtime.id, separate && input.answer ? 'claude' : 'codex');
      assert.equal(input.runMode, 'single reviewed task');
      assert.equal('recurringScheduler' in input.workerCapabilities, false);
      assert.equal(input.workerCapabilities.project?.access, separate ? 'ask' : undefined);
      assert.equal(options.project?.access, separate && !input.answer ? 'ask' : undefined);
      if (input.answer) {
        phases.push('review');
        const verdict = phases.length === 2 ? { accepted: false, feedback: 'Name the owner.' } : { accepted: true };
        return { content: JSON.stringify(verdict) };
      }
      if (input.previousAnswer) {
        phases.push('revision');
        assert.equal(input.feedback, 'Name the owner.');
        return { content: 'Release checklist: QA owns verification.', runtimeId: 'codex', runtimeName: 'Codex' };
      }
      phases.push('draft');
      return { content: 'Verify release.', runtimeId: 'codex', runtimeName: 'Codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const reply = await fetch('http://127.0.0.1:' + app.address().port + '/api/conversations/room/messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: `/loop ${separate ? '--reviewer claude ' : ''}Write a release checklist with owners`, mode: 'ask', runtimeId: 'codex' }),
  });
  assert.equal(reply.status, 200, await reply.text());
  assert.deepEqual(phases, ['draft', 'review', 'revision', 'review']);
  assert.match(store.data.messages.at(-1).body, /QA owns verification/);
});

test('a confirmed capability blocker returns the worker report without revision', async () => {
  const { runChatLoop } = await import('../src/chat-loop.js');
  const phases = [];
  const result = await runChatLoop({ goal: 'Inspect the project', context: '', generate: async phase => {
    phases.push(phase);
    return { content: phase === 'review' ? '{"blocked":true}' : 'Please attach the project folder.' };
  } });
  assert.deepEqual(phases, ['draft', 'review']);
  assert.match(result.content, /Loop blocked[\s\S]*attach the project folder/);
});

test('an exhausted review delivers the worker report and the outstanding issue', async () => {
  const { runChatLoop } = await import('../src/chat-loop.js');
  let drafts = 0;
  const result = await runChatLoop({ goal: 'Improve Auto routing', context: '', generate: async phase =>
    phase === 'review' ? { content: '{"accepted":false,"feedback":"Clarify the fallback."}' }
      : { content: `Draft ${++drafts}: routing fixed, tests passed.`, runtimeId: 'codex' } });
  assert.match(result.content, /Draft 3: routing fixed, tests passed\.[\s\S]*Review incomplete[\s\S]*Clarify the fallback/);
  assert.equal(result.runtimeId, 'codex');
});
