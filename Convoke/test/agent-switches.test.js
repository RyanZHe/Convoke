import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationTurns, agentSegments, switchLabel } from '../public/agent-switches.js';

const you = (id, mode = 'ask') => ({ id, conversationId: 'c', senderId: 'you', mode, body: id, createdAt: `2026-11-11T10:0${id.slice(1)}:00Z` });
const reply = (runtimeId, kind = 'message', senderId = `local:${runtimeId}`) => ({ conversationId: 'c', senderId, runtimeId, kind, body: 'ok' });

test('runs of prompts answered by the same agent collapse, and each switch is labeled', () => {
  const messages = [
    you('p1'), reply('claude'), you('p2'), reply('claude'),
    you('p3'), reply('codex'),
    you('p4', 'compare'), reply('claude', 'comparison'), reply('codex', 'comparison'),
    you('p5', 'fusion'), reply('claude', 'comparison'), reply('codex', 'comparison'), reply('claude', 'fusion', 'fusion'),
    { conversationId: 'other', senderId: 'local:cursor-agent', runtimeId: 'cursor-agent', kind: 'message' },
    you('p6'), { conversationId: 'c', senderId: 'system', kind: 'error', body: 'Operation not completed' },
  ];
  const segments = agentSegments(conversationTurns(messages, 'c'));
  assert.deepEqual(segments.map(segment => [segment.label, segment.turns.length]), [['Claude', 2], ['Codex', 1], ['Compare · Claude and Codex', 1], ['Synthesize · Claude and Codex', 1]]);
  assert.equal(segments[3].synthesizer, 'claude');
  assert.deepEqual(segments.slice(1).map((segment, index) => switchLabel(segments[index], segment)), ['Switched from Claude to Codex', 'Switched to Compare with Claude and Codex', 'Switched to Synthesize with Claude and Codex']);
});

test('the live operation adds the agent replying now, and a failed reply marks its segment', () => {
  const messages = [you('p1'), reply('claude', 'error'), you('p2')];
  const segments = agentSegments(conversationTurns(messages, 'c', { replyToId: 'p2', mode: 'ask', agents: [{ runtimeId: 'antigravity', phase: 'answer' }] }));
  assert.deepEqual(segments.map(segment => [segment.label, segment.failed, segment.running]), [['Claude', true, false], ['Antigravity', false, true]]);
  assert.equal(switchLabel(segments[0], segments[1]), 'Switched from Claude to Antigravity');
  // A discussion keeps one segment while agents take turns.
  const discussion = [you('p1', 'discuss'), reply('claude'), reply('codex'), you('p2', 'discuss'), reply('codex')];
  assert.deepEqual(agentSegments(conversationTurns(discussion, 'c')).map(segment => [segment.label, segment.turns.length]), [['Discuss · Claude and Codex', 2]]);
});
