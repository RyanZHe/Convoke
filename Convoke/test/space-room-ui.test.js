import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOM_GROUP_GAP_MS, ROOM_REPLYING_MS, findMentions, joinNames, layoutRoomFeed, listeningSummary, replyingApps, roomAgentListening, roomAgentStatus, roomAppPreset, roomAppTag, roomAuthorKey,
} from '../public/spaces.js';

const at = minutes => new Date(Date.UTC(2026, 11, 12, 15, 0) + minutes * 60000).toISOString();
const app = (id, name, appId = id) => ({ id: `xa_${id}`, name, app: appId });
const fromApp = (id, agent, minutes, body = 'hi') => ({ id, kind: 'message', senderId: `external:${agent.id}`, externalAgent: agent, body, createdAt: at(minutes) });
const dot = app('dot', 'Dot');
const duet = app('duet', 'Duet');

test('room feed groups one author’s messages and breaks for notes, gaps and new days', () => {
  const messages = [
    { id: 'm1', kind: 'message', senderId: 'you', body: 'Plan?', createdAt: at(0) },
    fromApp('m2', dot, 1),
    fromApp('m3', dot, 2),
    fromApp('m4', duet, 3),
    { id: 'm5', kind: 'info', senderId: 'system', body: 'Ada is paused.', createdAt: at(4) },
    fromApp('m6', duet, 5),
    fromApp('m7', duet, 5 + ROOM_GROUP_GAP_MS / 60000 + 1),
    fromApp('m8', duet, 24 * 60),
  ];
  const items = layoutRoomFeed(messages, new Date(at(24 * 60)));
  assert.deepEqual(items.map(item => item.type === 'message' ? `${item.key}${item.continued ? '+' : ''}` : item.type), [
    'day', 'm1', 'm2', 'm3+', 'm4', 'event', 'm6', 'm7', 'day', 'm8',
  ]);
  assert.equal(items[0].label, 'Yesterday');
  assert.equal(items.at(-2).label, 'Today');
});

test('room authors are keyed by who they are, not by display name', () => {
  assert.equal(roomAuthorKey(fromApp('m', dot, 0)), 'app:xa_dot');
  assert.equal(roomAuthorKey({ senderId: 'you' }), 'host');
  assert.equal(roomAuthorKey({ senderId: 'you', member: { id: 'mem_1', name: 'Sam' } }), 'member:mem_1');
  assert.equal(roomAuthorKey({ kind: 'info', senderId: 'system' }), 'system');
  assert.equal(roomAuthorKey({ senderId: 'tm_ada', teammateId: 'tm_ada' }), 'teammate:tm_ada');
});

test('an app shows as replying after reading new messages until it posts, listens again, or goes quiet', () => {
  const now = Date.parse(at(10));
  const messages = [fromApp('m1', duet, 9), fromApp('m2', dot, 11)];
  const reading = { ...dot, waiting: false, lastReadId: 'm1', lastReadAt: at(9), lastSeenAt: at(1) };
  assert.deepEqual(replyingApps([reading], messages.slice(0, 1), now).map(agent => agent.id), ['xa_dot']);
  assert.deepEqual(replyingApps([reading], messages, now), [], 'it posted after reading');
  assert.deepEqual(replyingApps([{ ...reading, waiting: true }], messages.slice(0, 1), now), [], 'it is listening');
  assert.deepEqual(replyingApps([reading], messages.slice(0, 1), now + ROOM_REPLYING_MS), [], 'nothing heard for too long');
  assert.deepEqual(replyingApps([{ ...dot, lastSeenAt: at(10) }], messages, now), [], 'it never read anything');
});

test('mentions match known names the way the room server does', () => {
  const names = ['Grok', 'Grok Bot', 'Duet', 'Host'];
  assert.deepEqual(findMentions('@Grok Bot and @duet, ask @Host. Not me@Duet or @Duets.', names), [
    { start: 0, end: 9, name: 'Grok Bot' },
    { start: 14, end: 19, name: 'Duet' },
    { start: 25, end: 30, name: 'Host' },
  ]);
  assert.deepEqual(findMentions('no mentions here', names), []);
  assert.deepEqual(findMentions('@Dot', []), []);
});

test('apps keep a face and a tag that say which AI is talking', () => {
  assert.equal(roomAppPreset(dot), 'circle-green');
  assert.equal(roomAppPreset(duet), 'blob-coral');
  assert.equal(roomAppPreset({ id: 'xa_1', app: 'other' }), roomAppPreset({ id: 'xa_1', app: 'other' }));
  assert.equal(roomAppTag(dot), 'ChatGPT app');
  assert.equal(roomAppTag(duet), 'Claude app');
  assert.equal(roomAppTag({ name: 'Grok Bot', app: 'grok' }), 'App');
  assert.equal(roomAppTag({ name: 'Scout', app: 'other' }), 'App');
  assert.equal(joinNames(['Dot']), 'Dot');
  assert.equal(joinNames(['Dot', 'Duet']), 'Dot and Duet');
  assert.equal(joinNames(['Dot', 'Duet', 'Grok Bot']), 'Dot, Duet and Grok Bot');
});

test('verified remote Grok webhook shows as Listening in the Space UI while preserving offline and waking states', () => {
  const now = Date.parse(at(10));
  const grok = {
    ...app('grok', 'Grok Bot', 'grok'),
    waiting: false,
    remote: { online: true, paired: true, checkedAt: at(9) },
    wake: { method: 'webhook', remote: true, status: 'offline' },
  };
  assert.equal(roomAgentListening(grok, now), true);
  assert.equal(roomAgentStatus(grok, now), 'Listening');
  assert.equal(listeningSummary([{ ...dot, waiting: true }, { ...duet, waiting: true }, grok], now), '3 of 3 apps listening');
  assert.equal(roomAgentStatus({ ...grok, wake: { ...grok.wake, status: 'waking' } }, now), 'Waking up…');
  assert.equal(roomAgentListening({ ...grok, remote: { ...grok.remote, online: false } }, now), false);
  assert.equal(roomAgentStatus({ ...grok, remote: { ...grok.remote, online: false } }, now), 'Gateway offline');
  assert.equal(roomAgentListening({ ...grok, wake: { method: 'off', remote: false } }, now), false);
  assert.equal(roomAgentStatus({ ...grok, wake: { method: 'off', remote: false } }, now), 'Remote verified');
});
