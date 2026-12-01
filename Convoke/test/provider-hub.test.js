import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, access, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProviderHub, sessionPrompt } from '../src/provider-hub.js';
import { markAntigravitySignIn } from '../src/antigravity-install.js';
import { providerCapabilities } from '../src/provider-capabilities.js';
import { seededData } from './fixtures.js';
import { createApp } from '../src/server.js';

const runtime = (id = 'codex') => ({ id, name: id, executablePath: process.execPath, enabled: true, transport: 'native' });
const user = (id, body) => ({ id, body, senderId: 'you', kind: 'message', conversationId: 'test-chat' });
const reply = (id, turn, provider = 'codex') => ({ id, body: 'Previous answer', senderId: `local:${provider}`, runtimeId: provider, replyToId: turn, kind: 'message', conversationId: 'test-chat' });
const messages = [{ role: 'system', content: 'System instructions' }, { role: 'user', content: 'Recent context' }];
async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-provider-test-'));
  const calls = [], store = { data: seededData(), save() {} };
  let legacyCalls = 0;
  const adapter = { async sendTurn(options) { calls.push(options); return { content: 'Answer', sessionId: options.sessionId || `session-${calls.length}` }; }, async close() {} };
  const make = (overrides = {}) => createProviderHub({ store, root, env: {}, legacyRunner: { async run() { legacyCalls++; return { content: 'CLI answer' }; }, cancelAll() {} }, antigravity: { close() {} }, adapters: { codex: adapter, claude: adapter, 'cursor-agent': adapter, antigravity: adapter, ...overrides } });
  try { await run({ root, store, calls, make, legacyCalls: () => legacyCalls }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('Ask resumes across hub restarts without replaying old prompts or its own replies', async () => fixture(async ({ store, calls, make }) => {
  const first = user('turn1', 'Remember the early decision');
  let hub = make();
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: first.id, persistent: true, history: [first], messages });
  const saved = JSON.stringify(store.data);
  await hub.close(); store.data = JSON.parse(saved); hub = make();
  const second = user('turn2', 'Continue that decision');
  const result = await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: second.id, persistent: true, history: [first, reply('reply1', first.id), second], messages });
  assert.equal(calls[1].sessionId, 'session-1');
  assert.equal(calls[1].prompt, 'you: Continue that decision');
  assert.equal(calls[1].cwd, calls[0].cwd);
  assert.equal(result.sessionMode, 'resumed');
  assert.equal(result.sessionId, undefined);
  await hub.close();
}));

test('Compare and synthesis calls use fresh workspaces without updating Ask memory', async () => fixture(async ({ store, calls, make }) => {
  const hub = make();
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: 'turn1', persistent: true, history: [user('turn1', 'Question')], messages });
  const saved = JSON.stringify(store.data.providerSessions);
  for (let i = 0; i < 2; i++) {
    const result = await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: 'compare', persistent: false, messages });
    assert.equal(result.sessionMode, 'independent'); assert.equal(calls.at(-1).sessionId, undefined);
    await assert.rejects(access(calls.at(-1).cwd));
  }
  assert.notEqual(calls[1].cwd, calls[2].cwd);
  assert.equal(JSON.stringify(store.data.providerSessions), saved);
  await hub.close();
}));

test('a durable in-flight marker prevents resuming a partially executed turn after a crash', async () => fixture(async ({ store, calls, make }) => {
  let hub = make();
  const first = user('turn1', 'Initial request');
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: first.id, persistent: true, history: [first], messages });
  store.data.providerSessions['test-chat'].codex.inFlight = true;
  await hub.close(); hub = make();
  const next = user('turn2', 'Inspect current files before continuing');
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: next.id, persistent: true, history: [first, reply('answer1', first.id), next], messages });
  assert.equal(calls[1].sessionId, undefined);
  assert.notEqual(calls[1].cwd, calls[0].cwd);
  assert.ok(calls[1].prompt.includes(first.body));
  assert.equal(store.data.providerSessions['test-chat'].codex.inFlight, undefined);
  await hub.close();
}));

test('first sessions use complete saved history; cross-provider replies reach later resumed turns', async () => fixture(async ({ calls, make }) => {
  const hub = make();
  const history = Array.from({ length: 24 }, (_, index) => user(`turn${index}`, `Message ${index}`));
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: 'turn23', persistent: true, history, messages });
  assert.ok(calls[0].prompt.includes('Message 0'));
  const other = reply('other', 'turn24', 'claude');
  const next = user('turn25', 'Use both answers');
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: next.id, persistent: true, history: [...history, reply('own', 'turn23'), user('turn24', 'Another provider'), other, next], messages });
  assert.ok(calls[1].prompt.includes('local:claude: Previous answer'));
  assert.ok(!calls[1].prompt.includes('local:codex: Previous answer'));
  await hub.close();
}));

test('project access and account changes start separate sessions and never reuse elevated memory', async () => fixture(async ({ root, calls, make }) => {
  const hub = make(); const project = { path: root, access: 'edit' };
  const first = { runtime: runtime(), conversationId: 'test-chat', turnId: 'turn1', persistent: true, history: [user('turn1', 'Work')], messages };
  await hub.run({ ...first, project });
  await hub.run({ ...first, project: { ...project, access: 'read' } });
  assert.equal(calls[1].sessionId, undefined);
  assert.notEqual(calls[1].stateDirectory, calls[0].stateDirectory);
  await mkdir(path.join(root, 'codex-home'), { recursive: true });
  await writeFile(path.join(root, 'codex-home', 'auth.json'), 'credential-metadata-fixture');
  await hub.run({ ...first, project: { ...project, access: 'read' } });
  assert.equal(calls[2].sessionId, undefined);
  assert.equal(calls[2].prompt, 'you: Work');
  await hub.close();
}));

test('a failed native turn invalidates the session and never retries through the CLI', async () => fixture(async ({ store, make, legacyCalls }) => {
  let calls = 0;
  const hub = make({ codex: { async sendTurn() { calls++; throw new Error('Resume failed'); }, close() {} } });
  await assert.rejects(hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: 'turn1', persistent: true, history: [user('turn1', 'Edit')], messages }), /Resume failed/);
  assert.equal(calls, 1); assert.equal(legacyCalls(), 0);
  assert.equal(store.data.providerSessions['test-chat'].codex, undefined);
  await hub.close();
}));

test('session reset removes only managed workspaces and rejects overlapping persistent turns', async () => fixture(async ({ store, make }) => {
  let finish, started;
  const ready = new Promise(resolve => { started = resolve; });
  const hub = make({ codex: { async sendTurn() { started(); return new Promise(resolve => { finish = () => resolve({ content: 'Done', sessionId: 'native-id' }); }); }, close() {} } });
  const options = { runtime: runtime(), conversationId: 'test-chat', turnId: 'turn1', persistent: true, history: [user('turn1', 'Question')], messages };
  const pending = hub.run(options); await ready;
  await assert.rejects(hub.run(options), /already has a running turn/);
  await assert.rejects(hub.reset('test-chat'), /Wait for the running reply/);
  finish(); await pending;
  const directory = store.data.providerSessions['test-chat'].codex.directory;
  await hub.reset('test-chat'); await assert.rejects(access(directory));
  assert.equal(store.data.providerSessions['test-chat'], undefined);
  await hub.close();
}));

test('CLI compatibility is explicit, stateless, and subject to capability checks', async () => fixture(async ({ make, legacyCalls }) => {
  const hub = make(); const cli = { ...runtime(), transport: 'cli' };
  await hub.run({ runtime: cli, messages, conversationId: 'test-chat', turnId: 'turn1', persistent: true });
  assert.equal(legacyCalls(), 1);
  assert.equal(providerCapabilities(cli).persistentSessions, false);
  await assert.rejects(hub.run({ runtime: { ...runtime('cursor-agent'), transport: 'cli' }, project: { path: '/', access: 'edit' }, messages }), /project access/);
  assert.equal(providerCapabilities(runtime('cursor-agent')).webSearch, true);
  assert.equal(providerCapabilities({ ...runtime('cursor-agent'), transport: 'cli' }).webSearch, false);
  await assert.rejects(hub.run({ runtime: { ...runtime('cursor-agent'), transport: 'cli', webSearch: true }, messages }), /web search/);
  await hub.run({ runtime: { ...runtime('cursor-agent'), webSearch: true }, messages });
  await hub.close();
}));

test('session delta construction rejects an inconsistent checkpoint instead of dropping history', () => {
  assert.throws(() => sessionPrompt([user('new', 'New')], { lastTurnId: 'missing' }, 'codex'), /no longer matches/);
});

test('credentials changed during a turn never bind its session to the new account', async () => fixture(async ({ root, store, make }) => {
  const hub = make({ codex: { async sendTurn() {
    await mkdir(path.join(root, 'codex-home'), { recursive: true });
    await writeFile(path.join(root, 'codex-home', 'auth.json'), 'new-account-metadata');
    return { content: 'Answer', sessionId: 'old-account-session' };
  }, close() {} } });
  await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: 'turn1', persistent: true, history: [user('turn1', 'Question')], messages });
  assert.equal(store.data.providerSessions['test-chat'].codex, undefined);
  await hub.close();
}));

test('session handles remain private, reset is available over the API, and deletion clears mappings', async () => {
  const store = { data: seededData(), save() {} };
  store.data.providerSessions = { 'test-chat': { codex: { id: 'private-native-handle' } } };
  const resets = [];
  const server = createApp({ store, env: {}, providerHubImpl: { async reset(id) { resets.push(id); }, async close() {} } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const state = await (await fetch(base + '/api/state')).json();
    assert.ok(!JSON.stringify(state).includes('private-native-handle'));
    assert.equal(state.capabilities.providers.codex.persistentSessions, true);
    assert.equal((await fetch(base + '/api/conversations/test-chat/sessions', { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(base + '/api/conversations/test-chat', { method: 'DELETE' })).status, 200);
    assert.deepEqual(resets, ['test-chat', 'test-chat']);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('provider hub preserves long replies up to 200k chars and queues extra runs instead of failing', async () => {
  const longText = 'word '.repeat(5000); // 25,000 chars (> previous 10,000 limit)
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-provider-queue-'));
  const store = { data: seededData(), save() {} };
  let releaseFirst, firstStarted;
  const began = new Promise(resolve => { firstStarted = resolve; });
  let inFlight = 0, peak = 0, calls = 0;
  const hub = createProviderHub({
    store,
    root,
    env: {},
    maxConcurrent: 1,
    legacyRunner: { async run() { return { content: 'ok' }; }, cancelAll() {} },
    antigravity: { close() {} },
    adapters: {
      codex: {
        async sendTurn() {
          const call = ++calls;
          inFlight++;
          peak = Math.max(peak, inFlight);
          if (call === 1) {
            firstStarted();
            await new Promise(resolve => { releaseFirst = resolve; });
          }
          inFlight--;
          return { content: call === 1 ? longText : 'queued-ok', sessionId: `s-${call}` };
        },
        async close() {},
      },
    },
  });
  try {
    const first = hub.run({ runtime: runtime(), conversationId: 'chat-a', turnId: 't1', persistent: false, messages });
    await began;
    const second = hub.run({ runtime: runtime(), conversationId: 'chat-b', turnId: 't2', persistent: false, messages });
    const abortThird = new AbortController();
    const third = hub.run({ runtime: runtime(), conversationId: 'chat-c', turnId: 't3', persistent: false, messages, signal: abortThird.signal });
    abortThird.abort();
    await assert.rejects(third, /Stopped/);
    releaseFirst();
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1.content.length, longText.length);
    assert.equal(r2.content, 'queued-ok');
    assert.equal(peak, 1);
  } finally {
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('resumed sessions keep their context occupancy until memory is reset, with fresh-prompt sizes', async () => fixture(async ({ store, make }) => {
  const hub = make({ codex: { async sendTurn(options) { return { content: 'Answer', sessionId: 'kept', model: 'gpt-x', context: { used: 1234, size: 8000 } }; }, async close() {} } });
  const result = await hub.run({ runtime: runtime(), conversationId: 'test-chat', turnId: 'turn1', persistent: true, history: [user('turn1', 'Question')], messages });
  assert.deepEqual(result.context, { used: 1234, size: 8000 });
  assert.deepEqual({ ...store.data.providerSessions['test-chat'].codex.context, updatedAt: null }, { used: 1234, size: 8000, model: 'gpt-x', updatedAt: null });
  store.data.freshContext = { 'test-chat': { compare: { codex: { used: 1 } } }, other: { compare: { codex: { used: 2 } } } };
  await hub.reset('test-chat');
  assert.equal(store.data.providerSessions['test-chat'], undefined);
  assert.deepEqual(store.data.freshContext, { other: { compare: { codex: { used: 2 } } } });
  await hub.close();
}));

test('Antigravity account changes follow Convoke sign-ins, never the runtime OAuth token', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-provider-test-'));
  const home = path.join(root, 'antigravity'), calls = [], store = { data: seededData(), save() {} };
  const adapter = { async sendTurn(options) { calls.push(options); return { content: 'Answer', sessionId: options.sessionId || `session-${calls.length}` }; }, async close() {} };
  const hub = createProviderHub({ store, root, env: { CONVOKE_ANTIGRAVITY_HOME: home }, legacyRunner: { async run() { return { content: '' }; }, cancelAll() {} }, antigravity: { close() {} }, adapters: { antigravity: adapter } });
  const history = [user('turn1', 'Hello')];
  const ask = async (id, body) => {
    if (history.length > 1 || id !== 'turn1') history.push(reply(`reply-${history.length}`, history.at(-1).id, 'antigravity'), user(id, body));
    await hub.run({ runtime: runtime('antigravity'), conversationId: 'test-chat', turnId: id, persistent: true, history: [...history], messages });
  };
  try {
    await markAntigravitySignIn(home);
    await ask('turn1', 'Hello');
    const token = path.join(home, 'profile', 'antigravity-acp');
    await mkdir(token, { recursive: true });
    await writeFile(path.join(token, 'antigravity-oauth-token'), JSON.stringify({ id_token_email: 'other@example.com', token: { refresh_token: 'changed' } }));
    await ask('turn2', 'Continue');
    assert.equal(calls[1].sessionId, 'session-1');
    await markAntigravitySignIn(home);
    await ask('turn3', 'Again');
    assert.equal(calls[2].sessionId, undefined);
  } finally { await hub.close(); await rm(root, { recursive: true, force: true }); }
});
