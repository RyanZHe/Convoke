import test from 'node:test';
import assert from 'node:assert/strict';
import { groupConversations, snoozeActive, snoozeLabel, snoozePresets } from '../public/thread-groups.js';
import { matchScore, paletteResults } from '../public/command-palette.js';
import { checksLabel, linkedOrder } from '../public/pr-queue.js';
import { watchLabel } from '../public/pull-requests.js';

test('running chats go to Working, snoozed chats wait unless they need you, and search shows everything', () => {
  const now = Date.parse('2026-12-14T12:00:00');
  const later = new Date(now + 3600_000).toISOString();
  const snoozedAt = new Date(now - 60_000).toISOString();
  const chats = [
    { id: 'running', snoozedUntil: later },
    { id: 'snoozed', snoozedUntil: later, snoozedAt },
    { id: 'old-news', snoozedUntil: later, snoozedAt },
    { id: 'needs-you', snoozedUntil: later, snoozedAt },
    { id: 'expired', snoozedUntil: new Date(now - 1).toISOString() },
    { id: 'plain' },
  ];
  // An inbox item from before the snooze keeps the chat snoozed; a newer one brings it back.
  const attentionTimes = new Map([['old-news', now - 120_000], ['needs-you', now - 1000]]);
  const options = { runningIds: new Set(['running']), attentionTimes, now };
  const groups = groupConversations(chats, options);
  assert.deepEqual(groups.working.map(c => c.id), ['running']);
  assert.deepEqual(groups.snoozed.map(c => c.id), ['snoozed', 'old-news']);
  assert.deepEqual(groups.rest.map(c => c.id), ['needs-you', 'expired', 'plain']);
  const searching = groupConversations(chats, { ...options, searching: true });
  assert.equal(searching.rest.length, chats.length);
  assert.equal(snoozeActive({ snoozedUntil: 'nonsense' }, now), false);
});

test('snooze presets stay in the future and land on sensible local times', () => {
  const morning = new Date('2026-12-14T09:30:00'); // a Monday
  const ids = snoozePresets(morning).map(preset => preset.id);
  assert.deepEqual(ids, ['hour', 'evening', 'tomorrow', 'week']);
  const presets = Object.fromEntries(snoozePresets(morning).map(preset => [preset.id, preset.until]));
  assert.equal(presets.evening.getHours(), 18);
  assert.equal(presets.tomorrow.getDate(), 15);
  assert.equal(presets.tomorrow.getHours(), 9);
  assert.equal(presets.week.getDay(), 1);
  assert.equal(presets.week.getDate(), 21, 'next week means the following Monday, not today');
  assert.ok(!snoozePresets(new Date('2026-12-14T17:30:00')).some(preset => preset.id === 'evening'));
  for (const preset of snoozePresets(new Date('2026-12-19T23:10:00'))) assert.ok(preset.until > new Date('2026-12-19T23:10:00'));
  assert.match(snoozeLabel(presets.tomorrow, morning), /^Tomorrow /);
});

test('the palette ranks title matches, finds message matches, and lists commands after ">"', () => {
  assert.ok(matchScore('New chat', 'new') > matchScore('Renew chat', 'new'));
  assert.ok(matchScore('Open pull requests', 'pull') > matchScore('Open pull requests', 'opr'));
  assert.ok(matchScore('Open pull requests', 'opr') > 0);
  assert.equal(matchScore('Settings', 'xyz'), 0);
  const run = () => {};
  const commands = [
    { id: 'new', group: 'Commands', label: 'New chat', run },
    { id: 'pin', group: 'Commands', label: 'Pin this chat', run, disabled: true },
    { id: 'reviews', group: 'Commands', label: 'Open pull requests', keywords: 'review queue', run },
  ];
  const chats = [
    { id: 'chat:a', conversationId: 'a', group: 'Chats', label: 'Fix login bug', run },
    { id: 'chat:b', conversationId: 'b', group: 'Chats', label: 'Release notes', run },
  ];
  assert.deepEqual(paletteResults({ query: '', commands, chats }).map(item => item.id), ['chat:a', 'chat:b', 'new', 'reviews']);
  assert.deepEqual(paletteResults({ query: '>', commands, chats }).map(item => item.id), ['new', 'reviews']);
  assert.deepEqual(paletteResults({ query: 'login', commands, chats }).map(item => item.id), ['chat:a']);
  assert.deepEqual(paletteResults({ query: 'review', commands, chats }).map(item => item.id), ['reviews']);
  const bodies = paletteResults({ query: 'stack trace', commands, chats, messageMatches: new Set(['b']) });
  assert.deepEqual(bodies.map(item => item.id), ['chat:b']);
  assert.match(bodies[0].detail, /Message match/);
});

test('the review queue puts pull requests that need you first and summarizes checks and watching', () => {
  assert.equal(checksLabel({ total: 3, failing: 1, pending: 1 }), '1 failing');
  assert.equal(checksLabel({ total: 3, failing: 0, pending: 2 }), '2 running');
  assert.equal(checksLabel({ total: 3, failing: 0, pending: 0 }), 'Checks passed');
  assert.equal(checksLabel({ total: 0 }), 'No checks');
  const order = [
    { prState: 'MERGED' }, { prState: 'OPEN', reviewDecision: 'APPROVED', checks: {} },
    { prState: 'OPEN', reviewDecision: 'CHANGES_REQUESTED', checks: {} }, { prState: 'OPEN', checks: { failing: 2 } }, { error: 'offline' },
  ].map(linkedOrder);
  assert.deepEqual(order, [4, 2, 1, 0, 3]);
  assert.equal(watchLabel(undefined), 'Not watching');
  assert.equal(watchLabel({ enabled: true, status: 'waiting' }), 'Waiting for the chat to finish');
  assert.equal(watchLabel({ enabled: false, status: 'done', note: 'Merged' }), 'Merged · not watching');
});
