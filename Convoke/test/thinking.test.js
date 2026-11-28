import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createActivityTracker, finalizeActivity } from '../src/activity.js';
import { createLocalRunner } from '../src/local-agents.js';

test('Codex thinking updates in place and survives final-answer deduplication', () => {
  const tracker = createActivityTracker('codex');
  for (const [type, text] of [['item.started', 'Checking'], ['item.updated', 'Checking the options.'], ['item.completed', 'Checked the options.']]) {
    assert.equal(tracker.push({ type, item: { id: 'r1', type: 'reasoning', text } }), true);
  }
  tracker.push({ type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Final answer' } });
  assert.deepEqual(finalizeActivity(tracker.state).entries, [{ kind: 'thinking', text: 'Checked the options.' }]);
  assert.equal(tracker.state.entries.length, 2);
});

test('Claude thinking streams by block, reconciles complete messages, and excludes signatures and redacted content', () => {
  const tracker = createActivityTracker('claude');
  const stream = event => tracker.push({ type: 'stream_event', event });
  stream({ type: 'message_start' });
  for (const index of [0, 1]) {
    stream({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
    stream({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: `Step ${index}` } });
    stream({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: '.' } });
    stream({ type: 'content_block_stop', index });
  }
  assert.deepEqual(tracker.state.entries.map(e => e.text), ['Step 0.', 'Step 1.']);
  assert.equal(stream({ type: 'content_block_delta', index: 1, delta: { type: 'signature_delta', signature: 'secret signature' } }), false);
  tracker.push({ type: 'assistant', message: { content: [
    { type: 'thinking', thinking: 'Step 0.', signature: 'secret signature' },
    { type: 'thinking', thinking: 'Step 1.', signature: 'secret signature' },
    { type: 'redacted_thinking', data: 'encrypted data' },
    { type: 'text', text: 'Answer' },
  ] } });
  assert.deepEqual(finalizeActivity(tracker.state).entries, [
    { kind: 'thinking', text: 'Step 0.' }, { kind: 'thinking', text: 'Step 1.' },
  ]);
  assert.equal(JSON.stringify(tracker.state).includes('secret signature'), false);
  assert.equal(JSON.stringify(tracker.state).includes('encrypted data'), false);
  assert.equal(tracker.push({ type: 'assistant', parent_tool_use_id: 'nested', message: { content: [{ type: 'thinking', thinking: 'Nested' }] } }), false);
});

test('thinking is bounded live and in storage, and truncation is reported', () => {
  const tracker = createActivityTracker('codex');
  tracker.push({ type: 'item.completed', item: { id: 'long', type: 'reasoning', text: 'x'.repeat(30000) } });
  assert.equal(tracker.state.entries[0].text.length, 20000);
  assert.equal(tracker.state.truncated, true);
  const saved = finalizeActivity(tracker.state);
  assert.equal(saved.entries[0].text.length, 10000);
  assert.equal(saved.truncated, true);
  assert.equal(saved.stepCount, 0);
  assert.equal(tracker.state.entries[0].text.length, 20000);
});

test('regular chats capture thinking from fragmented CLI output and a final line without a newline', async () => {
  for (const id of ['codex', 'claude']) {
    const events = id === 'codex' ? [
      { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Answer' } },
      { type: 'turn.completed' },
      { type: 'item.completed', item: { id: 'thought', type: 'reasoning', text: 'Checking options.' } },
    ] : [
      { type: 'result', subtype: 'success', result: 'Answer' },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Checking options.' }] } },
    ];
    let live;
    let notifications = 0;
    const runner = createLocalRunner({ spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
      child.stdin.on('finish', () => {
        const output = events.map(JSON.stringify).join('\n');
        child.stdout.write(output.slice(0, 11));
        child.stdout.write(output.slice(11));
        child.emit('close', 0);
      });
      return child;
    } });
    const result = await runner.run({ runtime: { id, name: id, executablePath: process.execPath }, env: { ANTHROPIC_MODEL: 'test' }, messages: [{ role: 'user', content: 'Hi' }], onActivity: state => { live = state; notifications++; } });
    assert.equal(result.content, 'Answer');
    assert.equal(live.entries.at(-1).text, 'Checking options.');
    assert.ok(notifications >= 2, `${id} runner must notify onActivity when events arrive`);
    assert.deepEqual(result.activity.entries.at(-1), { kind: 'thinking', text: 'Checking options.' });
  }
});
