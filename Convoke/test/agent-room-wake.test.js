import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, addMessage } from '../src/core.js';
import { createSpace, spacesRoot } from '../src/spaces.js';
import { createAgent, createAgentRoom } from '../src/agent-room.js';
import { toolCall } from '../src/agent-room-cli.js';
import { roomAgentStatus } from '../public/spaces.js';

const windows = { skip: process.platform !== 'win32' && 'Windows automation only' };
const hook = { method: 'webhook', url: 'https://api.x.ai/example/private-test-path', key: 'Authorization: Bearer test-hook-secret' };

function fixture(t, app = 'dot', options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-wake-'));
  const store = new Store(path.join(dir, 'state.json'));
  const { space } = createSpace(store.data, spacesRoot({}, store.filename), { name: 'Test Space' });
  const { agent, token } = createAgent(store.data, space.id, { app });
  const sent = [];
  let now = Date.now() + 100;
  const room = createAgentRoom({ store, now: () => now,
    desktop: async (_, opts) => { sent.push('desktop'); return opts.probe ? 'ready' : 'sent'; },
    fetchImpl: async (url, init) => { sent.push({ url, init }); return new Response('', { status: 200 }); },
    ...options,
  });
  t.after(() => { room.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  function post(body = 'Private text', kind = 'message') {
    addMessage(store.data, space.conversationId, 'you', body, kind, { createdAt: new Date(now).toISOString() });
    room.wake();
  }
  async function call(name, args = {}) {
    let reply;
    const res = { once() {}, writeHead() {}, end(data) { reply = JSON.parse(data); } };
    await room.handle({ method: 'POST', headers: { authorization: 'Bearer ' + token } }, res,
      async () => ({ id: 1, method: 'tools/call', params: { name, arguments: args } }));
    return reply.result.content[0].text;
  }
  const wake = room.autoWake;
  return { room, agent, store, sent, post, call, tick: wake.tick, configure: input => wake.configure(agent, input),
    advance: seconds => { now += seconds * 1000; }, check: () => call('room_read', { if_needed: true }) };
}

test('routine polls are silent until enabled and due, respect the reply window, and never steal a live wait', async t => {
  const { room, agent, post, advance, check, configure, call } = fixture(t);
  assert.deepEqual(await toolCall(['check']), { name: 'room_read', arguments: { if_needed: true } });
  post();
  advance(300);
  assert.match(await check(), /No wake/);
  await configure({ method: 'routine' });
  advance(59);
  assert.match(await check(), /No wake/);
  assert.equal(agent.lastReadId, null);
  assert.equal(agent.lastSeenAt, null);
  advance(1);
  assert.match(await check(), /Private text/);
  post('While replying');
  advance(65);
  assert.match(await check(), /No wake/);
  advance(116);
  assert.match(await check(), /While replying/);
  const waiting = call('room_wait', { indefinite: true });
  await new Promise(resolve => setImmediate(resolve));
  advance(600);
  assert.match(await check(), /No wake/);
  assert.ok(room.waiting().has(agent.id));
  post('Live');
  assert.match(await waiting, /Live/);
  await configure({ method: 'off' });
  assert.equal(room.publicState()[0].wake.method, 'off');
});

test('only Grok accepts a provider webhook, secrets stay private, and a wake never contains room content', async t => {
  const { room, agent, store, sent, post, configure, tick, advance, check } = fixture(t, 'grok');
  const dot = fixture(t);
  await assert.rejects(dot.configure(hook), /Only Grok/);
  for (const url of ['https://127.0.0.1/hook', 'https://grok.com.evil.example/hook', 'http://grok.com/hook', 'https://user:pass@grok.com/hook']) {
    await assert.rejects(configure({ ...hook, url }), /HTTPS/);
  }
  await configure(hook);
  const file = path.join(path.dirname(store.filename), 'agent-room', agent.id + '.hook');
  assert.ok(fs.existsSync(file));
  if (process.platform === 'win32') assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /test-hook-secret|private-test-path/);
  else assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  post('Info', 'info');
  advance(120);
  await tick();
  assert.equal(sent.length, 0);
  post();
  advance(59);
  await tick();
  assert.equal(sent.length, 0);
  advance(1);
  await Promise.all([tick(), tick()]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, hook.url);
  assert.equal(sent[0].init.headers.Authorization, 'Bearer test-hook-secret');
  assert.equal(sent[0].init.redirect, 'error');
  assert.deepEqual(JSON.parse(sent[0].init.body), { event: 'convoke.room.unread' });
  assert.doesNotMatch(JSON.stringify(room.publicState()) + fs.readFileSync(store.filename, 'utf8'), /test-hook-secret|private-test-path/);
  assert.equal(roomAgentStatus(room.publicState()[0]), 'Waking up…');
  assert.match(await check(), /Private text/);
  post('More');
  advance(181);
  await tick();
  assert.equal(sent.length, 1, 'cooldown survives a successful check');
  advance(120);
  await tick();
  assert.equal(sent.length, 2);
  advance(600);
  await tick();
  assert.equal(sent.length, 2, 'same unread batch is never sent twice');
  await configure({ method: 'off' });
  assert.equal(fs.existsSync(file), false);
});

test('webhook fallback waits for a real rejoin, never treats HTTP 200 as listening', windows, async t => {
  const { room, configure, tick, advance, post, sent } = fixture(t, 'grok');
  await configure({ ...hook, fallback: true });
  post();
  advance(60);
  await tick();
  assert.equal(room.publicState()[0].waiting, false);
  advance(119);
  await tick();
  assert.equal(sent.length, 1);
  advance(1);
  await tick();
  assert.equal(sent[1], 'desktop');
  advance(600);
  await tick();
  assert.equal(sent.length, 2);
});

test('scheduled fallback ignores own posts and archived rooms, waits twelve minutes and stops on rejoin', windows, async t => {
  const { configure, tick, advance, post, sent, store, call } = fixture(t, 'duet');
  await configure({ method: 'routine', fallback: true });
  await call('room_send', { text: 'My message' });
  advance(1500);
  await tick();
  assert.equal(sent.length, 0);
  post();
  advance(779);
  await tick();
  assert.equal(sent.length, 0);
  const chat = store.data.conversations.at(-1);
  chat.archivedAt = new Date().toISOString();
  advance(1);
  await tick();
  assert.equal(sent.length, 0);
  delete chat.archivedAt;
  await tick();
  assert.equal(sent.length, 1);
  await call('room_read');
  advance(1500);
  await tick();
  assert.equal(sent.length, 1);
});

test('turning off auto-wake cancels in-flight desktop attempts', windows, async t => {
  let signal;
  const { configure, tick, advance, post } = fixture(t, 'dot', {
    desktop: async (_, opts) => {
      signal = opts.signal;
      return new Promise(resolve => signal.addEventListener('abort', () => resolve('failed'), { once: true }));
    },
  });
  await configure({ method: 'desktop' });
  post();
  advance(60);
  const pending = tick();
  assert.equal(signal.aborted, false);
  await configure({ method: 'off' });
  assert.equal(signal.aborted, true);
  await pending;
});

test('desktop wake waits ten seconds away, respects thirty-second cooldown, and skips active listeners', windows, async t => {
  const { configure, tick, advance, post, sent, call } = fixture(t, 'duet');
  await configure({ method: 'desktop' });
  post('First message');
  advance(9);
  await tick();
  assert.equal(sent.length, 0);
  advance(1);
  await tick();
  assert.equal(sent.length, 1);
  assert.match(await call('room_read'), /First message/);
  await call('room_send', { text: 'Reply 1' });
  post('Second message');
  advance(29);
  await tick();
  assert.equal(sent.length, 1, 'thirty-second cooldown holds off immediate second desktop nudge');
  advance(1);
  await tick();
  assert.equal(sent.length, 2);
  assert.match(await call('room_read'), /Second message/);
  const waiting = call('room_wait', { indefinite: true });
  await new Promise(resolve => setImmediate(resolve));
  post('Live while waiting');
  assert.match(await waiting, /Live while waiting/);
  advance(60);
  await tick();
  assert.equal(sent.length, 2, 'active local listener prevents redundant desktop wake');
});

test('startup resume nudges idle desktop apps once, skips active listeners and archived Spaces, and sendJoinPrompt delivers join text', windows, async t => {
  const calls = [];
  let nextResult = 'sent';
  const { room, agent, configure, advance, store, call } = fixture(t, 'duet', {
    desktop: async (_agent, opts) => {
      calls.push({ mode: opts.mode || 'wake', text: opts.text || '' });
      return nextResult;
    },
  });
  await configure({ method: 'desktop' });
  await room.autoWake.resumeDesktop();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'resume');
  // Cooldown prevents immediate repeat resume.
  await room.autoWake.resumeDesktop();
  assert.equal(calls.length, 1);
  // Active listener skips startup resume even after cooldown expires.
  advance(35);
  const waiting = call('room_wait', { indefinite: true });
  await new Promise(resolve => setImmediate(resolve));
  await room.autoWake.resumeDesktop();
  assert.equal(calls.length, 1, 'already listening skips resume');
  const join = await room.sendJoinPrompt(agent);
  assert.equal(join.ok, true);
  assert.equal(calls.at(-1).mode, 'join');
  assert.match(calls.at(-1).text, new RegExp(`Convoke-Room-${agent.id}`));
  assert.match(calls.at(-1).text, /room_wait/);
  nextResult = 'busy';
  const busy = await room.sendJoinPrompt(agent);
  assert.equal(busy.ok, false);
  assert.match(busy.detail, /focused or contains a draft/);
  // Stop the waiter cleanly before archiving.
  addMessage(store.data, store.data.spaces[0].conversationId, 'you', 'done');
  room.wake();
  await waiting;
  store.data.conversations.at(-1).archivedAt = new Date().toISOString();
  advance(35);
  const beforeArchive = calls.length;
  await room.autoWake.resumeDesktop();
  assert.equal(calls.length, beforeArchive, 'archived Space is not resumed');
});
