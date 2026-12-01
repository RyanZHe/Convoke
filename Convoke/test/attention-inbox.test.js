import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultNotificationPrefs,
  normalizeNotificationPrefs,
  deriveAttentionItems,
  detectCompletedRuns,
  shouldSendDesktopNotification,
  formatDesktopNotification,
  finishedAttentionKey,
  normalizeAttentionInbox,
  mergeAttentionInbox,
  attentionClearKeys,
} from '../public/attention-inbox.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const NOW = Date.parse('2026-11-30T15:00:00Z');

test('deriveAttentionItems prioritizes approvals, errors, goals, paused discussions, worktrees, and finished runs', () => {
  const state = {
    conversations: [
      { id: 'r-approval', title: 'Research web' },
      { id: 'r-error', title: 'Broken query' },
      { id: 'r-paused', title: 'Architecture debate' },
      { id: 'r-goal', title: 'Overnight refactor', goal: { id: 'g1', status: 'blocked', note: 'Needs API key' } },
      { id: 'r-trees', title: 'Compare fixes', project: { path: '/repo' }, worktrees: [{ id: 'w1', runtimeId: 'claude', source: '/repo' }, { id: 'w2', runtimeId: 'codex', source: '/repo' }] },
      { id: 'r-finished', title: 'Summary chat' },
      { id: 'r-archived', title: 'Old error', archivedAt: '2026-11-01T00:00:00Z' },
    ],
    messages: [
      { id: 'm1', conversationId: 'r-error', senderId: 'you', body: 'Run it', createdAt: '2026-11-30T14:50:00Z' },
      { id: 'm2', conversationId: 'r-error', senderId: 'local:claude', runtimeId: 'claude', replyToId: 'm1', kind: 'error', body: 'Rate limit exceeded', createdAt: '2026-11-30T14:51:00Z' },
      { id: 'm3', conversationId: 'r-paused', senderId: 'system', kind: 'info', discussPaused: true, body: 'The agents paused after 8 messages.', createdAt: '2026-11-30T14:52:00Z' },
      { id: 'm4', conversationId: 'r-finished', senderId: 'local:codex', runtimeId: 'codex', body: 'All tests pass now.', createdAt: '2026-11-30T14:55:00Z' },
      { id: 'm5', conversationId: 'r-archived', senderId: 'system', kind: 'error', body: 'Archived failure', createdAt: '2026-11-01T00:00:00Z' },
    ],
    operations: [
      {
        conversationId: 'r-approval',
        mode: 'ask',
        agents: [
          {
            runtimeId: 'antigravity',
            runtimeName: 'Gemini subagent',
            subagent: true,
            approvals: [
              {
                id: 'appr-1',
                kind: 'search',
                title: 'Google Search',
                detail: 'node 22 sqlite docs',
                options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
              },
            ],
          },
        ],
      },
    ],
  };

  const finishedRooms = new Map([
    ['r-finished', { conversationId: 'r-finished', messageId: 'm4', mode: 'ask', agentName: 'Codex', snippet: 'All tests pass now.', finishedAt: NOW - 60000 }],
    // Should be suppressed because r-error already has a higher-priority error item.
    ['r-error', { conversationId: 'r-error', messageId: 'm2', mode: 'ask', agentName: 'Claude', snippet: 'Rate limit exceeded', finishedAt: NOW - 120000 }],
  ]);

  const result = deriveAttentionItems({ state, finishedRooms, now: NOW });
  assert.equal(result.runningCount, 1);
  assert.deepEqual(result.items.map(item => item.kind), [
    'approval',
    'error',
    'goal_blocked',
    'discuss_paused',
    'worktrees_ready',
    'finished',
  ]);
  assert.equal(result.counts.total, 6);
  assert.equal(result.counts.approval, 1);
  assert.equal(result.counts.issue, 3);
  assert.equal(result.counts.finished, 2);

  const approval = result.items[0];
  assert.equal(approval.dismissible, false);
  assert.equal(approval.approvalId, 'appr-1');
  assert.match(approval.summary, /Gemini subagent wants to search the web/);

  const paused = result.items.find(i => i.kind === 'discuss_paused');
  assert.equal(paused.canContinue, true);

  const trees = result.items.find(i => i.kind === 'worktrees_ready');
  assert.equal(trees.openDiff, true);

  // Archived rooms never appear.
  assert.equal(result.byRoom['r-archived'], undefined);
  assert.equal(result.byRoom['r-approval'].kind, 'approval');
});

test('dismissal hides dismissible items by exact key, cannot dismiss approvals, and re-surfaces on newer events', () => {
  const baseState = {
    conversations: [{ id: 'r1', title: 'Chat' }],
    messages: [{ id: 'err-1', conversationId: 'r1', senderId: 'system', kind: 'error', body: 'Oops', createdAt: '2026-11-30T14:00:00Z' }],
    operations: [],
  };

  const initial = deriveAttentionItems({ state: baseState, now: NOW });
  assert.equal(initial.items.length, 1);
  const key = initial.items[0].key;

  const afterDismiss = deriveAttentionItems({ state: baseState, dismissedKeys: [key], now: NOW });
  assert.equal(afterDismiss.items.length, 0);

  // A new error message gets a fresh key and re-surfaces.
  const nextState = {
    ...baseState,
    messages: [
      ...baseState.messages,
      { id: 'err-2', conversationId: 'r1', senderId: 'system', kind: 'error', body: 'Timed out', createdAt: '2026-11-30T14:05:00Z' },
    ],
  };
  const resurfaced = deriveAttentionItems({ state: nextState, dismissedKeys: [key], now: NOW });
  assert.equal(resurfaced.items.length, 1);
  assert.equal(resurfaced.items[0].messageId, 'err-2');

  // Pending approvals stay visible even if their key is placed in dismissedKeys.
  const withApproval = {
    ...baseState,
    operations: [{
      conversationId: 'r1',
      agents: [{ runtimeId: 'claude', runtimeName: 'Claude', approvals: [{ id: 'ap-9', kind: 'tool', title: 'Bash', options: [] }] }],
    }],
  };
  const stillThere = deriveAttentionItems({ state: withApproval, dismissedKeys: ['approval:ap-9'], now: NOW });
  assert.equal(stillThere.items.length, 1);
  assert.equal(stillThere.items[0].kind, 'approval');
});

test('detectCompletedRuns catches transitions from running to finished, failed, and paused discussion', () => {
  const prevOps = [
    { conversationId: 'c1', mode: 'compare', replyToId: 'p1', agents: [{ runtimeId: 'claude', runtimeName: 'Claude' }] },
    { conversationId: 'c2', mode: 'discuss', replyToId: 'p2', agents: [{ runtimeId: 'codex', runtimeName: 'Codex' }] },
    { conversationId: 'c3', mode: 'ask', replyToId: 'p3', agents: [{ runtimeId: 'codex', runtimeName: 'Codex' }] },
  ];
  const nextState = {
    conversations: [
      { id: 'c1', title: 'Compare' },
      { id: 'c2', title: 'Discuss' },
      { id: 'c3', title: 'Still running' },
    ],
    operations: [{ conversationId: 'c3', mode: 'ask', replyToId: 'p3', agents: [] }],
    messages: [
      { id: 'p1', conversationId: 'c1', senderId: 'you', body: 'Compare X and Y', createdAt: '2026-11-30T14:50:00Z' },
      { id: 'a1', conversationId: 'c1', senderId: 'local:claude', runtimeId: 'claude', replyToId: 'p1', kind: 'comparison', body: 'Here is my analysis.', createdAt: '2026-11-30T14:51:00Z' },
      { id: 'p2', conversationId: 'c2', senderId: 'you', body: 'Debate', createdAt: '2026-11-30T14:50:00Z' },
      { id: 'a2', conversationId: 'c2', senderId: 'system', replyToId: 'p2', kind: 'info', discussPaused: true, body: 'Paused after 8 messages', createdAt: '2026-11-30T14:52:00Z' },
    ],
  };

  const completed = detectCompletedRuns(prevOps, nextState, NOW);
  assert.equal(completed.length, 2);
  const first = completed.find(c => c.conversationId === 'c1');
  const second = completed.find(c => c.conversationId === 'c2');
  assert.equal(first.failed, false);
  assert.equal(first.discussPaused, false);
  assert.equal(first.messageId, 'a1');
  assert.equal(second.discussPaused, true);
});

test('desktop notification policy respects defaults, focus, categories, and deduplication', () => {
  assert.equal(defaultNotificationPrefs({ isDesktop: true }).enabled, true);
  assert.equal(defaultNotificationPrefs({ isDesktop: false }).enabled, false);
  const prefs = normalizeNotificationPrefs({ enabled: true, onlyWhenUnfocused: true, finished: false }, { isDesktop: false });
  assert.equal(prefs.enabled, true);
  assert.equal(prefs.approvals, true);
  assert.equal(prefs.finished, false);

  const approvalItem = { key: 'approval:1', kind: 'approval', conversationId: 'c1', roomTitle: 'Web research', label: 'Approval needed', summary: 'Gemini wants to search the web', detail: 'cats' };
  const finishedItem = { key: 'finished:c2:m9', kind: 'finished', conversationId: 'c2', roomTitle: 'Refactor', label: 'Finished', summary: 'Codex finished', detail: 'Done' };

  // Suppressed while focused when onlyWhenUnfocused is true.
  assert.equal(shouldSendDesktopNotification(approvalItem, prefs, { windowFocused: true, activeRoomId: 'c2' }), false);
  // Fires when unfocused.
  assert.equal(shouldSendDesktopNotification(approvalItem, prefs, { windowFocused: false, activeRoomId: 'c1' }), true);
  // Deduplicated once already notified.
  assert.equal(shouldSendDesktopNotification(approvalItem, prefs, { windowFocused: false, notifiedKeys: ['approval:1'] }), false);
  // Category disabled.
  assert.equal(shouldSendDesktopNotification(finishedItem, prefs, { windowFocused: false }), false);

  // When onlyWhenUnfocused is false, notifies for background rooms even while focused, but not the active room.
  const alwaysPrefs = { ...prefs, onlyWhenUnfocused: false, finished: true };
  assert.equal(shouldSendDesktopNotification(finishedItem, alwaysPrefs, { windowFocused: true, activeRoomId: 'c1' }), true);
  assert.equal(shouldSendDesktopNotification(finishedItem, alwaysPrefs, { windowFocused: true, activeRoomId: 'c2' }), false);

  const formatted = formatDesktopNotification(approvalItem);
  assert.equal(formatted.title, 'Approval needed · Web research');
  assert.match(formatted.body, /Gemini wants to search the web/);
  assert.equal(formatted.conversationId, 'c1');
});

test('clear read keeps a finished run hidden behind a higher-priority card', () => {
  const state = {
    conversations: [{ id: 'r1', title: 'Chat' }],
    messages: [
      { id: 'm1', conversationId: 'r1', senderId: 'you', body: 'Run it', createdAt: '2026-11-30T14:50:00Z' },
      { id: 'm2', conversationId: 'r1', senderId: 'local:claude', runtimeId: 'claude', replyToId: 'm1', kind: 'error', body: 'Rate limit', createdAt: '2026-11-30T14:51:00Z' },
    ],
    operations: [],
  };
  const finishedRooms = new Map([
    ['r1', { conversationId: 'r1', messageId: 'm9', mode: 'ask', agentName: 'Claude', snippet: 'Earlier reply', finishedAt: NOW - 5000 }],
  ]);
  const visible = deriveAttentionItems({ state, finishedRooms, now: NOW });
  assert.deepEqual(visible.items.map(item => item.kind), ['error']);

  const keys = attentionClearKeys(visible.items, finishedRooms);
  assert.ok(keys.includes(visible.items[0].key));
  assert.ok(keys.includes(finishedAttentionKey('r1', finishedRooms.get('r1'))));

  const cleared = deriveAttentionItems({ state, finishedRooms, dismissedKeys: keys, now: NOW });
  assert.equal(cleared.items.length, 0);

  const saved = normalizeAttentionInbox({ dismissed: keys, finished: [...finishedRooms.values()] });
  assert.deepEqual(saved.dismissed, keys);
  assert.equal(saved.finished.length, 0);
  const restored = deriveAttentionItems({ state, finishedRooms: saved.finished, dismissedKeys: saved.dismissed, now: NOW });
  assert.equal(restored.items.length, 0);
});

test('attention inbox merge keeps clears from either side and drops read runs', () => {
  const saved = normalizeAttentionInbox({
    dismissed: ['error:r1:m2'],
    finished: [{ conversationId: 'r-old', messageId: 'm1', mode: 'ask', agentName: 'Codex', snippet: 'Done', finishedAt: NOW }],
  });
  const local = {
    dismissed: ['finished:r-old:m1'],
    finished: [{ conversationId: 'r-new', messageId: 'm4', mode: 'compare', agentName: 'Claude', snippet: 'Ready', finishedAt: NOW }],
  };
  const merged = mergeAttentionInbox(saved, local);
  assert.ok(merged.dismissed.includes('error:r1:m2'));
  assert.ok(merged.dismissed.includes('finished:r-old:m1'));
  assert.deepEqual(merged.finished.map(entry => entry.conversationId), ['r-new']);
  assert.equal(normalizeAttentionInbox({ dismissed: ['nope', 4], finished: [{ conversationId: 'bad id', messageId: 'm' }] }).dismissed.length, 0);
});

test('server stores cleared inbox items in the workspace', async () => {
  const data = seededData();
  const server = createApp({ store: { data, save() {} }, env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const saved = await fetch(`${base}/api/attention-inbox`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dismissed: ['error:r1:m2', 'finished:r-old:m1', 'not-a-key'],
        finished: [
          { conversationId: 'r-old', messageId: 'm1', mode: 'ask', agentName: 'Codex', snippet: 'Done', finishedAt: NOW },
          { conversationId: 'r-new', messageId: 'm4', mode: 'compare', agentName: 'Claude', snippet: 'Ready', finishedAt: NOW },
        ],
      }),
    });
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.deepEqual(body.attentionInbox.dismissed, ['error:r1:m2', 'finished:r-old:m1']);
    assert.deepEqual(body.attentionInbox.finished.map(entry => entry.conversationId), ['r-new']);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.deepEqual(state.attentionInbox, body.attentionInbox);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('server serves /attention-inbox.js with strict CSP', async () => {
  const server = createApp({ store: { data: seededData(), save() {} }, env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/attention-inbox.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
