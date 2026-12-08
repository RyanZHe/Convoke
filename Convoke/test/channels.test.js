import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import {
  CONFIRM_TTL_MS, briefSummary, channelConfig, createChannelCore, createChannels, decisionCard,
  sanitizeChannelError, validGatewaySocketUrl,
} from '../src/channels.js';

const SHA = 'a'.repeat(64);
const OWNER = { telegram: '1001', slack: 'U0OWNER', discord: '111111111111111111' };
const CHAT = { telegram: '1001', slack: 'D0CHAT', discord: '222222222222222222' };
const ENV = {
  CONVOKE_TELEGRAM_BOT_TOKEN: '123:abc_DEF', CONVOKE_TELEGRAM_CHAT_ID: CHAT.telegram, CONVOKE_TELEGRAM_OWNER_ID: OWNER.telegram,
  CONVOKE_SLACK_APP_TOKEN: 'xapp-1-A1-abc', CONVOKE_SLACK_BOT_TOKEN: 'xoxb-1-abc', CONVOKE_SLACK_CHANNEL_ID: CHAT.slack, CONVOKE_SLACK_OWNER_ID: OWNER.slack,
  CONVOKE_DISCORD_BOT_TOKEN: 'discord.bot.token-abcdefghijkl', CONVOKE_DISCORD_CHANNEL_ID: CHAT.discord, CONVOKE_DISCORD_OWNER_ID: OWNER.discord,
};

async function until(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out');
}

function fakeData() {
  return {
    teammates: [{ id: 'tm_scout', name: 'Release Scout' }],
    teammateRuns: [],
    teammateDecisions: [{
      id: 'dec_000000000001', teammateId: 'tm_scout', status: 'pending', title: 'Publish v0.2.4 release notes?',
      question: 'Leave PR #143 out?', destination: 'github.com/convoke/convoke/releases', payloadPreview: '# v0.2.4\n- Brief',
      payloadSha256: SHA, createdAt: '2026-12-08T09:00:00.000Z',
    }],
    features: [],
  };
}

test('a channel is enabled only with valid credentials and an explicit owner ID', () => {
  const all = channelConfig(ENV);
  assert.equal(all.telegram.ownerId, OWNER.telegram);
  assert.equal(all.slack.chatId, CHAT.slack);
  assert.equal(all.discord.preview, 'preview');
  assert.equal(channelConfig({ ...ENV, CONVOKE_TELEGRAM_OWNER_ID: '' }).telegram, null, 'no owner, no inbound channel');
  assert.equal(channelConfig({ ...ENV, CONVOKE_SLACK_APP_TOKEN: 'xoxb-wrong-kind' }).slack, null);
  assert.equal(channelConfig({ ...ENV, CONVOKE_DISCORD_OWNER_ID: 'everyone' }).discord, null);
  assert.equal(channelConfig({ ...ENV, CONVOKE_CHANNEL_PAYLOAD: 'hidden' }).telegram.preview, 'hidden');
  assert.deepEqual(channelConfig({}), { telegram: null, slack: null, discord: null });
});

test('decision cards and brief summaries carry the decision, never a way around confirmation', () => {
  const data = fakeData();
  const card = decisionCard(data.teammateDecisions[0], 'Release Scout');
  assert.match(card.text, /Release Scout needs your call\nPublish v0\.2\.4 release notes\?\nLeave PR #143 out\?\nTo: github\.com/);
  assert.match(card.text, /# v0\.2\.4/);
  assert.match(card.text, /Payload aaaaaaaaaaaa$/);
  assert.deepEqual(card.buttons.map(item => item.data), ['cv:ap:dec_000000000001', 'cv:rv:dec_000000000001', 'cv:dm:dec_000000000001']);
  assert.doesNotMatch(decisionCard(data.teammateDecisions[0], 'Release Scout', { preview: 'hidden' }).text, /# v0\.2\.4/);
  const summary = briefSummary(data, { now: Date.parse('2026-12-08T10:00:00Z') });
  assert.match(summary.text, /1 decision waiting:\n• Release Scout — Publish v0\.2\.4 release notes\?/);
  assert.equal(summary.pending.length, 1);
});

test('only the owner in the configured chat is answered, and approval needs a one-time confirmation', async () => {
  const data = fakeData();
  const resolved = [];
  let clock = 1_000_000;
  let tokens = 0;
  const core = createChannelCore({
    getData: () => data,
    now: () => clock,
    token: () => `tok${++tokens}abcd`,
    resolve: async (id, input, { actor }) => {
      resolved.push({ id, input, actor });
      if (input.action === 'approve' && input.expectedSha256 !== data.teammateDecisions[0].payloadSha256) {
        throw Object.assign(new Error('hash'), { status: 409, hashMismatch: true });
      }
      data.teammateDecisions[0].status = input.action === 'approve' ? 'approved' : input.action === 'revise' ? 'revised' : 'dismissed';
      return { decision: data.teammateDecisions[0], rememberedRule: input.rememberRule || null };
    },
  });
  const config = channelConfig(ENV).telegram;
  const owner = { senderId: 1001, chatId: 1001 };

  assert.equal(await core.handle('telegram', config, { kind: 'button', senderId: 999, chatId: 1001, data: 'cv:ap:dec_000000000001' }), null, 'a stranger is ignored');
  assert.equal(await core.handle('telegram', config, { kind: 'text', senderId: 1001, chatId: -500, text: 'brief' }), null, 'the owner in another chat is ignored');

  const [prompt] = await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ap:dec_000000000001' });
  assert.match(prompt.text, /^Confirm: Publish v0\.2\.4/);
  assert.deepEqual(prompt.buttons.map(item => item.data), ['cv:ok:tok1abcd', 'cv:no:tok1abcd']);
  assert.equal(resolved.length, 0, 'the first tap approves nothing');

  // A confirmation is bound to its channel and expires.
  assert.match((await core.handle('slack', channelConfig(ENV).slack, { senderId: OWNER.slack, chatId: CHAT.slack, kind: 'button', data: 'cv:ok:tok1abcd' }))[0].text, /expired/);
  await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ap:dec_000000000001' });
  clock += CONFIRM_TTL_MS + 1;
  assert.match((await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ok:tok2abcd' }))[0].text, /expired/);
  await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ap:dec_000000000001' });
  assert.match((await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:no:tok3abcd' }))[0].text, /Cancelled/);

  // The draft changed after the card was sent: the stale hash is refused.
  await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ap:dec_000000000001' });
  data.teammateDecisions[0].payloadSha256 = 'b'.repeat(64);
  assert.match((await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ok:tok4abcd' }))[0].text, /draft changed/);

  await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ap:dec_000000000001' });
  const [done] = await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ok:tok5abcd' });
  assert.equal(done.text, 'Approved: Publish v0.2.4 release notes?');
  assert.deepEqual(resolved.at(-1), { id: 'dec_000000000001', input: { action: 'approve', expectedSha256: 'b'.repeat(64) }, actor: { kind: 'channel-owner', channel: 'telegram', userId: '1001' } });
  assert.match((await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ok:tok5abcd' }))[0].text, /expired/, 'a confirmation works once');
  assert.match((await core.handle('telegram', config, { ...owner, kind: 'button', data: 'cv:ap:dec_000000000001' }))[0].text, /already approved/);
});

test('Revise turns the owner’s next reply into feedback, and “Remember:” saves it as a rule', async () => {
  const data = fakeData();
  const resolved = [];
  const core = createChannelCore({
    getData: () => data,
    resolve: async (id, input) => { resolved.push(input); return { decision: data.teammateDecisions[0], rememberedRule: input.rememberRule || null }; },
  });
  const config = channelConfig(ENV).discord;
  const owner = { senderId: OWNER.discord, chatId: CHAT.discord };
  const [ask] = await core.handle('discord', config, { ...owner, kind: 'button', data: 'cv:rv:dec_000000000001' });
  assert.match(ask.text, /What should Release Scout change\?/);
  const [reply] = await core.handle('discord', config, { ...owner, kind: 'text', text: 'Remember: leave experimental flags out until enabled by default' });
  assert.equal(reply.text, 'Release Scout is revising. Saved rule: leave experimental flags out until enabled by default');
  assert.deepEqual(resolved[0], { action: 'revise', feedback: 'leave experimental flags out until enabled by default', rememberRule: 'leave experimental flags out until enabled by default' });
  const [help] = await core.handle('discord', config, { ...owner, kind: 'text', text: 'what now?' });
  assert.match(help.text, /answers only you/);
  const replies = await core.handle('discord', config, { ...owner, kind: 'text', text: '/brief' });
  assert.match(replies[0].text, /Today’s Brief/);
  assert.equal(replies[1].buttons[0].data, 'cv:ap:dec_000000000001');
});

class FakeSocket extends EventTarget {
  static all = [];
  constructor(url) { super(); this.url = url; this.sent = []; FakeSocket.all.push(this); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.dispatchEvent(Object.assign(new Event('close'), { code })));
  }
  receive(value) { this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(value) })); }
}

function recorder(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), body, headers: init.headers || {} });
    for (const [pattern, reply] of routes) if (pattern.test(String(url))) return Response.json(typeof reply === 'function' ? await reply(body, init) : reply);
    throw new Error(`Unexpected request ${url}`);
  };
  return { calls, fetchImpl };
}

test('Slack Socket Mode acknowledges every envelope and answers only the owner', async () => {
  FakeSocket.all = [];
  const data = fakeData();
  const { calls, fetchImpl } = recorder([
    [/apps\.connections\.open/, { ok: true, url: 'wss://slack.test/socket' }],
    [/chat\.postMessage/, { ok: true }],
  ]);
  const channels = createChannels({
    env: { CONVOKE_SLACK_APP_TOKEN: ENV.CONVOKE_SLACK_APP_TOKEN, CONVOKE_SLACK_BOT_TOKEN: ENV.CONVOKE_SLACK_BOT_TOKEN, CONVOKE_SLACK_CHANNEL_ID: CHAT.slack, CONVOKE_SLACK_OWNER_ID: OWNER.slack },
    fetchImpl, WebSocketImpl: FakeSocket, getData: () => data, resolve: async () => ({}), wait: () => new Promise(() => {}),
  });
  channels.start();
  await until(() => FakeSocket.all.length === 1);
  const socket = FakeSocket.all[0];
  assert.equal(calls[0].headers.Authorization, `Bearer ${ENV.CONVOKE_SLACK_APP_TOKEN}`, 'the app-level token opens the socket');
  socket.receive({ type: 'hello' });
  assert.equal(channels.status().slack.connected, true);

  socket.receive({ envelope_id: 'e1', type: 'interactive', payload: { type: 'block_actions', user: { id: 'U0STRANGER' }, channel: { id: CHAT.slack }, actions: [{ value: 'cv:ap:dec_000000000001' }] } });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(socket.sent, [{ envelope_id: 'e1' }]);
  assert.equal(calls.filter(call => /chat\.postMessage/.test(call.url)).length, 0, 'a stranger gets no reply');

  socket.receive({ envelope_id: 'e2', type: 'interactive', payload: { type: 'block_actions', user: { id: OWNER.slack }, channel: { id: CHAT.slack }, actions: [{ value: 'cv:ap:dec_000000000001' }] } });
  await until(() => calls.some(call => /chat\.postMessage/.test(call.url)));
  const post = calls.find(call => /chat\.postMessage/.test(call.url));
  assert.equal(post.headers.Authorization, `Bearer ${ENV.CONVOKE_SLACK_BOT_TOKEN}`);
  assert.equal(post.body.channel, CHAT.slack);
  assert.match(post.body.text, /^Confirm: Publish/);
  assert.deepEqual(post.body.blocks[1].elements.map(item => item.value.slice(0, 6)), ['cv:ok:', 'cv:no:']);

  // New decisions go out as cards.
  channels.notify('decision:created', { decision: data.teammateDecisions[0], teammate: data.teammates[0] });
  await until(() => calls.filter(call => /chat\.postMessage/.test(call.url)).length === 2);
  assert.match(calls.at(-1).body.text, /Release Scout needs your call/);
  channels.stop();
  assert.equal(socket.closed, true);
});

test('the Discord gateway identifies, heartbeats, acknowledges owner button taps, and drops a refused intent', async () => {
  FakeSocket.all = [];
  const data = fakeData();
  const beats = [];
  const { calls, fetchImpl } = recorder([
    [/gateway\/bot/, { url: 'wss://gateway.test' }],
    [/interactions\/.*\/callback/, {}],
    [/channels\/\d+\/messages/, { id: 'm1' }],
  ]);
  let waits = 0;
  const channels = createChannels({
    env: { CONVOKE_DISCORD_BOT_TOKEN: ENV.CONVOKE_DISCORD_BOT_TOKEN, CONVOKE_DISCORD_CHANNEL_ID: CHAT.discord, CONVOKE_DISCORD_OWNER_ID: OWNER.discord },
    fetchImpl, WebSocketImpl: FakeSocket, getData: () => data, resolve: async () => ({}),
    wait: async () => { waits++; },
  });
  // Keep heartbeats out of real timers.
  const originalSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn, ms) => { beats.push(ms); return { unref() {} }; };
  try {
    channels.start();
    await until(() => FakeSocket.all.length === 1);
    const socket = FakeSocket.all[0];
    assert.equal(socket.url, 'wss://gateway.test/?v=10&encoding=json');
    socket.receive({ op: 10, d: { heartbeat_interval: 41250 } });
    const identify = socket.sent.find(packet => packet.op === 2);
    assert.equal(identify.d.token, ENV.CONVOKE_DISCORD_BOT_TOKEN);
    assert.ok(identify.d.intents & (1 << 15), 'asks for message content first');
    socket.receive({ op: 0, s: 1, t: 'READY', d: {} });
    assert.equal(channels.status().discord.connected, true);
    socket.receive({ op: 1 });
    assert.deepEqual(socket.sent.at(-1), { op: 1, d: 1 });

    socket.receive({ op: 0, s: 2, t: 'INTERACTION_CREATE', d: { id: 'i1', token: 't1', type: 3, channel_id: CHAT.discord, user: { id: '999999999999999999' }, data: { custom_id: 'cv:dm:dec_000000000001' } } });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls.filter(call => /interactions/.test(call.url)).length, 0, 'a stranger’s tap is not even acknowledged');

    socket.receive({ op: 0, s: 3, t: 'INTERACTION_CREATE', d: { id: 'i2', token: 't2', type: 3, channel_id: CHAT.discord, member: { user: { id: OWNER.discord } }, data: { custom_id: 'cv:rv:dec_000000000001' } } });
    await until(() => calls.some(call => /channels\/\d+\/messages/.test(call.url)));
    assert.deepEqual(calls.find(call => /interactions\/i2\/t2\/callback/.test(call.url)).body, { type: 6 });
    const message = calls.find(call => /channels\/\d+\/messages/.test(call.url));
    assert.match(message.body.content, /What should Release Scout change/);
    assert.deepEqual(message.body.allowed_mentions, { parse: [] });

    // 4014: Message Content is not enabled for the bot. Reconnect without it.
    socket.close(4014);
    await until(() => FakeSocket.all.length === 2);
    FakeSocket.all[1].receive({ op: 10, d: { heartbeat_interval: 41250 } });
    const retry = FakeSocket.all[1].sent.find(packet => packet.op === 2);
    assert.equal(retry.d.intents & (1 << 15), 0);
    assert.ok(waits >= 1);
    assert.deepEqual(beats, [41250, 41250]);
  } finally {
    globalThis.setInterval = originalSetInterval;
    channels.stop();
  }
});

test('Release Scout’s Decision Card is approved and revised from Telegram exactly like the desktop Brief', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-channels-e2e-'));
  const env = {
    DATA_FILE: path.join(dir, 'state.json'), ANTHROPIC_API_KEY: 'k',
    CONVOKE_TELEGRAM_BOT_TOKEN: ENV.CONVOKE_TELEGRAM_BOT_TOKEN, CONVOKE_TELEGRAM_CHAT_ID: CHAT.telegram, CONVOKE_TELEGRAM_OWNER_ID: OWNER.telegram,
  };
  const queue = [];
  const sent = [];
  const answered = [];
  let updateId = 0;
  const push = update => queue.push({ update_id: ++updateId, ...update });
  const owner = { id: 1001 };
  const chat = { id: 1001 };
  const fetchImpl = async (url, init = {}) => {
    const method = String(url).split('/').pop();
    const body = init.body ? JSON.parse(init.body) : {};
    if (!String(url).startsWith('https://api.telegram.org/bot123:abc_DEF/')) throw new Error(`Unexpected ${url}`);
    if (method === 'getUpdates') {
      await new Promise(resolve => setTimeout(resolve, 10));
      const ready = queue.filter(update => update.update_id >= (body.offset || 0));
      queue.length = 0;
      return Response.json({ ok: true, result: ready });
    }
    if (method === 'sendMessage') { sent.push(body); return Response.json({ ok: true, result: { message_id: sent.length } }); }
    if (method === 'answerCallbackQuery') { answered.push(body.callback_query_id); return Response.json({ ok: true, result: true }); }
    throw new Error(`Unexpected method ${method}`);
  };
  const executed = [];
  const server = createApp({
    env, fetchImpl, accessToken: 'tok',
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', name: 'Claude', enabled: true, installed: true, transport: 'native' }] }),
    executeTeammateActionImpl: async decision => { executed.push(decision.payloadSha256); return { published: true }; },
    runLocalAgentImpl: async options => ({
      content: '```convoke-teammate\n' + JSON.stringify({
        summary: 'Drafted v0.2.4 notes',
        draft: { filename: 'v0.2.4.md', content: /experimental flags out/i.test(options.messages[0].content) ? '# v0.2.4\n- Brief' : '# v0.2.4\n- Brief\n- Flag #143' },
        proposedAction: { actionType: 'github.release.publish', destination: 'github.com/convoke/convoke/releases', title: 'Publish v0.2.4 release notes?', artifactPath: 'drafts/v0.2.4.md' },
        message: 'Drafted v0.2.4.',
      }) + '\n```',
    }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': 'tok' } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    const { data: { teammate } } = await api('/api/teammates', { method: 'POST', body: JSON.stringify({ name: 'Release Scout', instruction: 'Draft release notes.', routing: { defaultRuntimeId: 'claude' } }) });
    await api(`/api/teammates/${teammate.id}/run`, { method: 'POST', body: '{}' });
    await until(() => sent.some(message => /Release Scout needs your call/.test(message.text)));
    const card = sent.find(message => /needs your call/.test(message.text));
    assert.equal(card.chat_id, CHAT.telegram);
    const [approve, revise] = card.reply_markup.inline_keyboard[0];
    assert.equal(approve.text, 'Approve…');
    assert.deepEqual((await api('/api/channels')).data.channels.telegram, { configured: true, connected: true, lastError: null });

    // A stranger who learns the button data gets nothing.
    const before = sent.length;
    push({ callback_query: { id: 'q0', from: { id: 4242 }, message: { chat }, data: approve.callback_data } });
    push({ message: { from: { id: 4242 }, chat: { id: 4242 }, text: 'brief' } });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(sent.length, before);
    assert.deepEqual(answered, []);

    // Revise & Remember from the phone: the rule lands in RULES.md and the teammate re-drafts.
    push({ callback_query: { id: 'q1', from: owner, message: { chat }, data: revise.callback_data } });
    await until(() => sent.some(message => /What should Release Scout change/.test(message.text)));
    push({ message: { from: owner, chat, text: 'Remember: Leave experimental flags out until enabled by default' } });
    await until(() => sent.some(message => /Saved rule/.test(message.text)));
    const rules = await readFile(path.join(dir, 'teammates', teammate.id, 'RULES.md'), 'utf8');
    assert.match(rules, /Leave experimental flags out until enabled by default/);
    await until(() => sent.filter(message => /needs your call/.test(message.text)).length === 2);
    const second = sent.filter(message => /needs your call/.test(message.text))[1];
    assert.match(second.text, /# v0\.2\.4\n- Brief\n\nPayload/, 'the revised draft follows the rule');

    // Approve takes two taps; the second resolves through resolveDecision with the card's hash.
    push({ callback_query: { id: 'q2', from: owner, message: { chat }, data: second.reply_markup.inline_keyboard[0][0].callback_data } });
    await until(() => sent.some(message => /^Confirm: Publish/.test(message.text)));
    assert.equal(executed.length, 0);
    const confirm = sent.find(message => /^Confirm: Publish/.test(message.text)).reply_markup.inline_keyboard[0][0];
    push({ callback_query: { id: 'q3', from: owner, message: { chat }, data: confirm.callback_data } });
    await until(() => sent.some(message => /^Approved: Publish/.test(message.text)));
    assert.equal(executed.length, 1);
    const state = (await api('/api/state')).data;
    const decisions = state.teammateDecisions;
    assert.equal(decisions.find(item => item.status === 'approved').resolution.resolvedBy, 'channel-owner');
    assert.equal(decisions.find(item => item.status === 'revised').resolution.rememberedRule, 'Leave experimental flags out until enabled by default');
    assert.deepEqual(answered, ['q1', 'q2', 'q3']);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('channels can be configured from Settings, redact secrets, send Brief on demand, and push scheduled daily Briefs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-channels-ui-'));
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    const method = String(url).split('/').pop();
    const body = init.body ? JSON.parse(init.body) : {};
    if (method === 'getUpdates') {
      await new Promise(resolve => setTimeout(resolve, 15));
      return Response.json({ ok: true, result: [] });
    }
    if (method === 'sendMessage') { sent.push(body); return Response.json({ ok: true, result: { message_id: sent.length } }); }
    throw new Error(`Unexpected ${url}`);
  };
  const server = createApp({ env: { DATA_FILE: path.join(dir, 'state.json') }, fetchImpl, accessToken: 'tok' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': 'tok' } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    // Initially unconfigured.
    const initial = await api('/api/channels');
    assert.equal(initial.status, 200);
    assert.equal(initial.data.channels.telegram.configured, false);
    assert.equal((await api('/api/channels/brief', { method: 'POST', body: '{}' })).status, 409);

    // Save Telegram credentials + daily Brief schedule via PUT /api/channels.
    const saved = await api('/api/channels', {
      method: 'PUT',
      body: JSON.stringify({
        telegram: { token: '123:abc_DEF', chatId: '1001', ownerId: '1001' },
        preview: 'hidden',
        dailyBrief: { enabled: true, cron: '30 8 * * 1-5', skipWhenQuiet: false },
      }),
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.channels.telegram.configured, true);
    assert.equal(saved.data.sources.telegram, 'saved');
    assert.equal(saved.data.preview, 'hidden');
    assert.equal(saved.data.dailyBrief.enabled, true);
    assert.ok(saved.data.dailyBrief.nextAt);
    // Tokens and IDs never leave the server.
    assert.equal(JSON.stringify(saved.data).includes('123:abc_DEF'), false);

    await until(() => server.channels.status().telegram.connected);

    // One-click Send Brief now pushes Today's Brief to Telegram.
    const pushed = await api('/api/channels/brief', { method: 'POST', body: '{}' });
    assert.equal(pushed.status, 200);
    assert.equal(pushed.data.sent, 1);
    assert.match(sent.at(-1).text, /Today’s Brief/);

    // Scheduled dispatchDue sends once when due and coalesces future ticks.
    const beforeScheduled = sent.length;
    const dueTime = Date.parse(saved.data.dailyBrief.nextAt) + 1000;
    assert.equal(server.channels.dispatchDue(dueTime), true);
    assert.equal(server.channels.dispatchDue(dueTime + 100), false, 'misfire coalescing sends once');
    await until(() => sent.length > beforeScheduled);
    assert.match(sent.at(-1).text, /Today’s Brief/);

    // Clearing saved credentials disconnects Telegram cleanly.
    const cleared = await api('/api/channels', { method: 'PUT', body: JSON.stringify({ clear: 'telegram' }) });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.channels.telegram.configured, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('channel security: redacts secrets in errors, enforces wss:// gateways, hides payloads on /brief, and blocks interaction path traversal', async () => {
  const tgConfig = { token: '123456:SECRET_TOKEN_XYZ', chatId: '1001', ownerId: '1001', preview: 'hidden' };
  const scrubbed = sanitizeChannelError(new Error('fetch failed for https://api.telegram.org/bot123456:SECRET_TOKEN_XYZ/getUpdates'), tgConfig);
  assert.equal(scrubbed.includes('SECRET_TOKEN_XYZ'), false);
  assert.match(scrubbed, /\[redacted\]/);

  assert.equal(validGatewaySocketUrl('wss://gateway.discord.gg'), 'wss://gateway.discord.gg/');
  for (const bad of ['ws://gateway.discord.gg', 'http://example.com', 'wss://user:pass@gateway.discord.gg', 'javascript:alert(1)', '']) {
    assert.equal(validGatewaySocketUrl(bad), null, bad);
  }

  // /brief honors preview: 'hidden' and omits payloadPreview.
  const data = fakeData();
  const core = createChannelCore({ getData: () => data, resolve: async () => ({}) });
  const briefReplies = await core.handle('telegram', tgConfig, { kind: 'text', senderId: '1001', chatId: '1001', text: '/brief' });
  assert.equal(briefReplies.length, 2);
  assert.equal(briefReplies[1].text.includes('## Highlights'), false, 'hidden preview must omit payloadPreview on /brief');

  // Slack refuses an insecure ws:// socket URL without ever constructing a WebSocket.
  FakeSocket.all = [];
  const slackBad = createChannels({
    env: { CONVOKE_SLACK_APP_TOKEN: ENV.CONVOKE_SLACK_APP_TOKEN, CONVOKE_SLACK_BOT_TOKEN: ENV.CONVOKE_SLACK_BOT_TOKEN, CONVOKE_SLACK_CHANNEL_ID: CHAT.slack, CONVOKE_SLACK_OWNER_ID: OWNER.slack },
    fetchImpl: async () => Response.json({ ok: true, url: 'ws://insecure.slack.test/socket' }),
    WebSocketImpl: FakeSocket,
    getData: () => data,
    resolve: async () => ({}),
    wait: () => new Promise(() => {}),
  });
  slackBad.start();
  await until(() => Boolean(slackBad.status().slack.lastError));
  assert.equal(FakeSocket.all.length, 0);
  assert.match(slackBad.status().slack.lastError, /invalid Socket Mode URL/i);
  slackBad.stop();

  // Discord rejects path-traversal interaction IDs/tokens before calling /interactions/.../callback.
  const discordCalls = [];
  const discordFetch = async (url, init = {}) => {
    discordCalls.push(String(url));
    if (/gateway\/bot/.test(String(url))) return Response.json({ url: 'wss://gateway.test' });
    return Response.json({ id: 'm1' });
  };
  FakeSocket.all = [];
  const origInterval = globalThis.setInterval;
  globalThis.setInterval = () => ({ unref() {} });
  const discordCh = createChannels({
    env: { CONVOKE_DISCORD_BOT_TOKEN: ENV.CONVOKE_DISCORD_BOT_TOKEN, CONVOKE_DISCORD_CHANNEL_ID: CHAT.discord, CONVOKE_DISCORD_OWNER_ID: OWNER.discord },
    fetchImpl: discordFetch,
    WebSocketImpl: FakeSocket,
    getData: () => data,
    resolve: async () => ({}),
    wait: () => new Promise(() => {}),
  });
  try {
    discordCh.start();
    await until(() => FakeSocket.all.length === 1);
    const socket = FakeSocket.all[0];
    socket.receive({ op: 0, s: 1, t: 'INTERACTION_CREATE', d: { id: '../guilds/1', token: '../../evil', type: 3, channel_id: CHAT.discord, user: { id: OWNER.discord }, data: { custom_id: 'cv:ap:dec_000000000001' } } });
    await until(() => discordCalls.some(url => /channels\/\d+\/messages/.test(url)));
    assert.equal(discordCalls.some(url => url.includes('/interactions/')), false, 'malicious interaction id/token must not invoke callback route');
  } finally {
    globalThis.setInterval = origInterval;
    discordCh.stop();
  }
});
