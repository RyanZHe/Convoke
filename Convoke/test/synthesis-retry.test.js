import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { ACP_TIMEOUT } from '../src/acp.js';

async function fixture(t) {
  const calls = [];
  const runtimes = ['codex', 'claude'].map(id => ({ id, name: id, enabled: true, installed: true, executablePath: process.execPath, model: 'default' }));
  const store = { data: { conversations: [{ id: 'room', title: 'Chat' }], messages: [], tasks: [] }, save() {} };
  let failure, block;
  const catalogs = { codex: [{ id: 'gpt-astra' }], claude: [{ id: 'fable' }], antigravity: [] };
  const app = createApp({ store, env: {},
    antigravityImpl: { catalog: async () => ({ models: catalogs.antigravity }), close() {} },
    detectRuntimesImpl: async () => ({ runtimes }),
    discoverChatModelsImpl: async () => catalogs,
    runLocalAgentImpl: async options => {
      calls.push(options);
      if (block) await block(options);
      const failed = failure?.(options);
      if (failed instanceof Error) throw failed;
      if (failed) throw new Error(typeof failed === 'string' ? failed : 'Temporary failure');
      return { content: `Answer ${calls.length}`, runtimeId: options.runtime.id, runtimeName: options.runtime.name };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const post = async (suffix, payload = {}) => {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/conversations/room/${suffix}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    return { status: response.status, ...await response.json() };
  };
  const retry = message => post(`messages/${message.id}/retry-synthesis`);
  const answer = id => store.data.messages.find(message => message.senderId === id);
  return { calls, runtimes, catalogs, store, post, retry, answer, fail: fn => { failure = fn; }, block: fn => { block = fn; } };
}

test('Claude tries every advertised model before falling back to another provider', async t => {
  const { calls, catalogs, post, answer, fail, store } = await fixture(t);
  catalogs.claude = ['fable', 'opus', 'sonnet', 'haiku'].map(id => ({ id }));
  fail(options => options.runtime.id === 'claude' && 'Insufficient credits');
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.equal(answer('local:claude').kind, 'error');
  assert.equal(answer('fusion').runtimeId, 'codex');
  assert.equal(store.data.messages[0].synthesisConfig.synthesizer.id, 'codex');
  assert.deepEqual(calls.filter(call => call.runtime.id === 'claude').map(call => call.runtime.model), ['fable', 'opus', 'sonnet', 'haiku']);
  assert.doesNotMatch(calls.at(-1).messages[1].content, /Insufficient credits/);
});

test('Fable quota exhaustion falls back to Opus for generation and keeps Opus for synthesis and retries', async t => {
  const { calls, catalogs, post, retry, answer, fail, store } = await fixture(t);
  catalogs.claude = ['haiku', 'sonnet', 'fable', 'opus'].map(id => ({ id }));
  fail(options => options.runtime.id === 'claude' && options.runtime.model === 'fable' && "You've hit your limit");
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.deepEqual(calls.filter(call => call.runtime.id === 'claude').map(call => call.runtime.model), ['fable', 'opus', 'opus']);
  assert.equal(answer('local:claude').requestedModel, 'opus');
  assert.equal(answer('fusion').runtimeId, 'claude');
  assert.equal(answer('fusion').requestedModel, 'opus');
  assert.equal(store.data.messages[0].synthesisConfig.participants.find(runtime => runtime.id === 'claude').model, 'opus');
  assert.equal(store.data.messages[0].synthesisConfig.synthesizer.model, 'opus');
  assert.equal((await retry(answer('local:claude'))).status, 200);
  assert.deepEqual(calls.slice(-2).map(call => call.runtime.model), ['opus', 'opus']);
});

test('Fable quota exhaustion during the final step tries Opus before switching providers', async t => {
  const { calls, catalogs, post, answer, fail } = await fixture(t);
  catalogs.claude = ['fable', 'opus', 'sonnet'].map(id => ({ id }));
  fail(options => options.runtime.id === 'claude' && options.runtime.model === 'fable' && options.messages[0].content.startsWith('Synthesize') && 'Quota exceeded');
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.deepEqual(calls.map(call => [call.runtime.id, call.runtime.model]), [['codex', 'gpt-astra'], ['claude', 'fable'], ['claude', 'fable'], ['claude', 'opus']]);
  assert.equal(answer('fusion').requestedModel, 'opus');
});

test('final synthesis switches provider only for quota failures and saves the successful choice', async t => {
  const { calls, post, retry, answer, fail, store } = await fixture(t);
  fail(options => options.runtime.id === 'claude' && options.messages[0].content.startsWith('Synthesize') && 'Quota exceeded');
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.deepEqual(calls.map(call => call.runtime.id), ['codex', 'claude', 'claude', 'codex']);
  assert.equal(store.data.messages[0].synthesisConfig.synthesizer.id, 'codex');
  assert.equal((await retry(answer('fusion'))).status, 200);
  assert.equal(calls.at(-1).runtime.id, 'codex');
});

test('Gemini refresh picks upgraded models and falls back through advertised families', async t => {
  const { runtimes, catalogs, post, answer, fail, calls, store } = await fixture(t);
  runtimes.push({ id: 'antigravity', name: 'Antigravity', enabled: true });
  catalogs.antigravity = ['gemini-3.8-flash', 'gemini-hydrogen', 'gemini-argon', 'gemini-neon'].map(id => ({ id }));
  fail(options => options.runtime.id === 'antigravity' && ['gemini-neon', 'gemini-argon'].includes(options.runtime.model) && 'Quota exceeded');
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.deepEqual(calls.filter(call => call.runtime.id === 'antigravity').map(call => call.runtime.model), ['gemini-neon', 'gemini-argon', 'gemini-hydrogen']);
  assert.equal(answer('local:antigravity').kind, 'comparison');
  assert.equal(store.data.messages[0].synthesisConfig.participants.find(runtime => runtime.id === 'antigravity').model, 'gemini-hydrogen');
});

test('exhausting Antigravity reply-timeout fallbacks lets synthesis finish using saved peer answers', async t => {
  const { calls, runtimes, catalogs, post, retry, answer, fail } = await fixture(t);
  runtimes.push({ id: 'antigravity', name: 'Antigravity', enabled: true, installed: true, executablePath: process.execPath });
  catalogs.antigravity = [{ id: 'gemini-neon' }, { id: 'gemini-argon' }];
  fail(({ runtime }) => runtime.id === 'antigravity'
    && Object.assign(new Error('Antigravity timed out waiting for a reply.'), { code: ACP_TIMEOUT, method: 'session/prompt' }));
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  const timedOut = answer('local:antigravity');
  assert.equal(timedOut.kind, 'error');
  assert.equal(timedOut.synthesisUnavailable, true);
  assert.deepEqual(calls.filter(call => call.runtime.id === 'antigravity').map(call => call.runtime.model), ['gemini-neon', 'gemini-argon']);
  assert.equal(answer('fusion').kind, 'fusion');
  assert.doesNotMatch(calls.at(-1).messages[1].content, /Antigravity|timed out/);
  assert.equal((await retry(answer('fusion'))).status, 200);
  assert.deepEqual(answer('local:antigravity'), timedOut);
  assert.equal(calls.filter(call => call.runtime.id === 'antigravity').length, 2);
  fail(null);
  assert.equal((await retry(timedOut)).status, 200);
  assert.equal(answer('local:antigravity').kind, 'comparison');
  assert.match(calls.at(-1).messages[1].content, /Antigravity:/);
});

test('Antigravity reply timeouts fall back through Neon and Argon to Hydrogen', async t => {
  const { calls, runtimes, catalogs, post, answer, fail, store } = await fixture(t);
  runtimes.push({ id: 'antigravity', name: 'Antigravity', enabled: true });
  catalogs.antigravity = ['gemini-hydrogen', 'gemini-argon', 'gemini-neon'].map(id => ({ id }));
  fail(({ runtime }) => runtime.id === 'antigravity' && runtime.model !== 'gemini-hydrogen'
    && Object.assign(new Error('Antigravity timed out waiting for a reply.'), { code: ACP_TIMEOUT, method: 'session/prompt' }));
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.deepEqual(calls.filter(call => call.runtime.id === 'antigravity').map(call => call.runtime.model), ['gemini-neon', 'gemini-argon', 'gemini-hydrogen']);
  assert.equal(answer('local:antigravity').kind, 'comparison');
  assert.equal(answer('local:antigravity').requestedModel, 'gemini-hydrogen');
  assert.equal(store.data.messages[0].synthesisConfig.participants.find(runtime => runtime.id === 'antigravity').model, 'gemini-hydrogen');
  assert.match(calls.at(-1).messages[1].content, /Antigravity:/);
});

test('Antigravity startup timeouts do not retry other models', async t => {
  const { calls, runtimes, catalogs, post, answer, fail } = await fixture(t);
  runtimes.push({ id: 'antigravity', name: 'Antigravity', enabled: true });
  catalogs.antigravity = ['gemini-neon', 'gemini-argon'].map(id => ({ id }));
  fail(({ runtime }) => runtime.id === 'antigravity'
    && Object.assign(new Error('Antigravity timed out starting its ACP runtime.'), { code: ACP_TIMEOUT, method: 'initialize' }));
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 200);
  assert.equal(calls.filter(call => call.runtime.id === 'antigravity').length, 1);
  assert.equal(answer('local:antigravity').synthesisUnavailable, true);
  assert.equal(answer('fusion').kind, 'fusion');
});

test('individual synthesis retry preserves peers, model choices, original context and later turns', async t => {
  const { calls, runtimes, store, post, retry, answer } = await fixture(t);
  assert.equal((await post('messages', { body: 'Original prompt', mode: 'fusion', webSearch: true })).status, 200);
  const prompt = store.data.messages[0];
  const peer = structuredClone(answer('local:claude'));
  const oldSynthesis = answer('fusion');
  await post('messages', { body: 'Later prompt', runtimeId: 'codex' });
  const later = structuredClone(store.data.messages.slice(-2));
  runtimes[0].model = 'changed-default';
  const start = calls.length;
  assert.equal((await retry(answer('local:codex'))).status, 200);
  assert.deepEqual(calls.slice(start).map(call => call.runtime.id), ['codex', 'claude']);
  assert.equal(calls[start].runtime.model, 'gpt-astra');
  assert.equal(calls[start].runtime.webSearch, true);
  assert.equal(calls[start].persistent, false);
  assert.equal(calls[start + 1].runtime.model, 'fable');
  assert.equal(calls[start + 1].runtime.webSearch, undefined);
  assert.equal(calls[start].messages[1].content, 'you: Original prompt');
  assert.match(calls[start + 1].messages[1].content, new RegExp(answer('local:codex').body));
  assert.match(calls[start + 1].messages[1].content, new RegExp(peer.body));
  assert.doesNotMatch(calls[start + 1].messages[1].content, /Later prompt/);
  assert.deepEqual(answer('local:claude'), peer);
  assert.notEqual(answer('fusion').id, oldSynthesis.id);
  assert.deepEqual(store.data.messages.slice(-2), later);
  assert.equal(store.data.messages.filter(message => message.replyToId === prompt.id).length, 3);
  assert.equal(store.data.messages.filter(message => message.senderId === 'you').length, 2);
});

test('failed agents can be retried independently; synthesis waits until all answers succeed', async t => {
  const { calls, store, post, retry, answer, fail } = await fixture(t);
  fail(() => true);
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 424);
  fail(options => options.runtime.id === 'claude');
  assert.equal((await retry(answer('local:codex'))).status, 424);
  assert.equal(calls.length, 3);
  assert.equal(answer('fusion'), undefined);
  fail(null);
  assert.equal((await retry(answer('local:claude'))).status, 200);
  assert.equal(calls.length, 5);
  assert.equal(answer('fusion').kind, 'fusion');
  const peer = answer('local:claude');
  fail(options => options.runtime.id === 'codex');
  assert.equal((await retry(answer('local:codex'))).status, 424);
  assert.equal(answer('fusion'), undefined, 'stale synthesis is removed after an agent fails');
  assert.deepEqual(answer('local:claude'), peer);
  assert.equal(store.data.messages.filter(message => message.comparisonId && message.runtimeId === 'codex').length, 1);
});

test('retry synthesis reruns only final step and recovers a failed synthesis', async t => {
  const { calls, post, retry, answer, fail } = await fixture(t);
  fail(options => options.messages[0].content.startsWith('Synthesize'));
  assert.equal((await post('messages', { body: 'Prompt', mode: 'fusion' })).status, 424);
  assert.equal(answer('fusion').kind, 'error');
  const peers = [answer('local:codex'), answer('local:claude')];
  fail(null);
  assert.equal((await retry(answer('fusion'))).status, 200);
  assert.equal(calls.length, 4);
  assert.deepEqual([answer('local:codex'), answer('local:claude')], peers);
  assert.equal(answer('fusion').kind, 'fusion');
  assert.equal((await retry(answer('fusion'))).status, 200);
  assert.equal(calls.length, 5);
});

test('synthesis retries reject invalid targets, archived rooms and concurrent requests', async t => {
  const { calls, store, post, retry, answer, block } = await fixture(t);
  await post('messages', { body: 'Prompt', mode: 'fusion' });
  const original = structuredClone(store.data.messages);
  assert.equal((await retry({ id: 'missing' })).status, 404);
  assert.equal((await retry(store.data.messages[0])).status, 404);
  store.data.conversations[0].archivedAt = 'archived';
  assert.equal((await retry(answer('local:codex'))).status, 409);
  delete store.data.conversations[0].archivedAt;
  assert.deepEqual(store.data.messages, original);
  assert.equal(calls.length, 3);
  let started, finish;
  const began = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  block(async () => { started(); await pending; });
  const running = retry(answer('local:codex'));
  await began;
  try {
    assert.equal((await retry(answer('local:claude'))).status, 409);
    assert.equal((await post('messages', { body: 'Other' })).status, 409);
  } finally { finish(); }
  assert.equal((await running).status, 200);
});


test('older saved synthesis turns retain their original participants when another provider is enabled', async t => {
  const { store, runtimes, post, retry, answer, calls } = await fixture(t);
  await post('messages', { body: 'Prompt', mode: 'fusion' });
  delete store.data.messages[0].synthesisConfig;
  runtimes.push({ id: 'antigravity', name: 'Antigravity', enabled: true, installed: true, executablePath: process.execPath });
  assert.equal((await retry(answer('local:codex'))).status, 200);
  assert.deepEqual(calls.slice(3).map(call => call.runtime.id), ['codex', 'claude']);
  assert.deepEqual(store.data.messages[0].comparisonRuntimeIds, ['codex', 'claude']);
});
