import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTokenUsage, recordTokenUsage, migrateTokenUsage, tokenAnalytics, validatePricing } from '../src/token-usage.js';
import { branchConversation, Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('normalizes cache, reasoning, zero costs and missing counts without double counting', () => {
  const claude = normalizeTokenUsage({ usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 }, costUsd: 0 });
  assert.equal(claude.inputTokens, 160); assert.equal(claude.totalTokens, 180); assert.equal(claude.costUsd, 0);
  const codex = normalizeTokenUsage({ usage: { inputTokens: 160, cachedInputTokens: 100, outputTokens: 20, reasoningOutputTokens: 12, totalTokens: 180 } });
  assert.equal(codex.totalTokens, 180); assert.equal(codex.inputTokens, 160);
  const cursor = normalizeTokenUsage({ usage: { usage: { inputTokens: 15, outputTokens: 5, cacheReadTokens: 10 }, cost: { chargedCents: 2.5 } } });
  assert.equal(cursor.costUsd, 0.025); assert.equal(cursor.cachedInputTokens, 10);
  assert.equal(normalizeTokenUsage().totalTokens, null); assert.equal(normalizeTokenUsage().costUsd, null);
});

test('rolling periods, per-conversation totals, price coverage and reported cost precedence', () => {
  const data = seededData(); const now = new Date('2026-11-12T12:00:00Z');
  const add = (id, days, result) => recordTokenUsage(data, result, { id, conversationId: 'test-room', runtimeId: 'codex', model: 'm', createdAt: new Date(now - days * 86400000).toISOString() });
  add('a', 1, { usage: { input_tokens: 1000000, cached_input_tokens: 200000, output_tokens: 100000 } });
  add('b', 10, { usage: { input_tokens: 10, output_tokens: 5 }, costUsd: 0 });
  add('c', 40, {}); add('d', 100, { costUsd: 2 });
  data.tokenPricing = validatePricing([{ runtimeId: 'codex', model: 'm', input: 2, output: 10, cachedInput: 1, cacheWrite: 3 }]);
  const result = tokenAnalytics(data, now);
  assert.equal(result.periods[7].calls, 1); assert.equal(result.periods[30].calls, 2); assert.equal(result.periods[90].calls, 3); assert.equal(result.periods.all.calls, 4);
  assert.equal(result.periods[7].costUsd, 2.8); assert.equal(result.periods[30].costUsd, 2.8);
  assert.equal(result.periods.all.unknownCosts, 1); assert.equal(result.periods.all.unknownTokens, 2);
  assert.equal(result.conversations['test-room'].calls, 4);
  assert.throws(() => validatePricing([{ runtimeId: 'x', model: 'y', input: -1 }]), /Prices/);
});

test('ledger survives restart, message branching and deletion without duplicated spend', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-tokens-'));
  try {
    const filename = path.join(dir, 'state.json'); const store = new Store(filename); store.data = seededData();
    store.data.messages.push({ id: 'old', conversationId: 'test-room', senderId: 'local:codex', body: 'answer', usage: { input_tokens: 100, output_tokens: 20 }, createdAt: new Date().toISOString() });
    migrateTokenUsage(store.data); migrateTokenUsage(store.data);
    branchConversation(store.data, store.data.conversations[0], store.data.messages.filter(m => m.id === 'old'), 'Copy');
    store.data.messages = []; store.data.conversations = []; store.save();
    const restored = new Store(filename);
    assert.equal(tokenAnalytics(restored.data).periods.all.totalTokens, 120);
    assert.equal(restored.data.tokenUsage.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('chat records usage once and pricing API updates state summaries', async () => {
  const store = { data: seededData(), save() {} };
  const server = createApp({ store, env: {}, fetchImpl: async () => ({ ok: false }), detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', enabled: true, executablePath: process.execPath }] }), runLocalAgentImpl: async () => ({ content: 'Answer', runtimeId: 'codex', model: 'm', usage: { input_tokens: 100, output_tokens: 50 } }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const send = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await send('/api/conversations/test-room/messages', 'POST', { body: 'Hello', mode: 'ask', runtimeId: 'codex' })).status, 200);
    const result = await (await fetch(base + '/api/usage/tokens')).json();
    assert.equal(result.periods.all.totalTokens, 150); assert.equal(result.conversations['test-room'].calls, 1);
    assert.equal(result.periods.all.unknownCosts, 1);
    const pricing = [{ runtimeId: 'codex', model: 'm', input: 2, output: 10, cachedInput: 1, cacheWrite: 3 }];
    const priced = await (await send('/api/usage/pricing', 'PUT', { pricing })).json();
    assert.equal(priced.periods.all.costUsd, 0.0007);
    assert.equal((await send('/api/usage/pricing', 'PUT', { pricing: [{ ...pricing[0], input: -2 }] })).status, 400);
    const state = await (await fetch(base + '/api/state')).json(); assert.equal(state.tokenAnalytics.periods.all.calls, 1);
    assert.ok(state.messages.find(message => message.senderId === 'local:codex').usageRecordId);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('context usage reports each resumable session and fills the window from the catalog', async () => {
  const { contextUsage } = await import('../src/token-usage.js');
  const { claudeContext } = await import('../src/sdk-worker.js');
  const data = { modelPricing: { prices: { 'openai/gpt-9': { input: 1, output: 1, contextWindow: 400000 } } }, providerSessions: {
    chat: { codex: { id: 's1', context: { used: 100000, size: null, model: 'gpt-9' } }, claude: { id: 's2', context: { used: 50000, size: 200000, model: 'claude-x' } }, antigravity: { id: 's3' } },
  } };
  data.freshContext = { chat: { compare: { codex: { used: 300000, size: null, model: 'gpt-9' } }, discuss: { claude: { used: 1000, size: 200000, model: 'claude-x' } } } };
  assert.deepEqual(contextUsage(data), { chat: {
    ask: {
      codex: { used: 100000, size: 400000, model: 'gpt-9', updatedAt: null, estimatedSize: true },
      claude: { used: 50000, size: 200000, model: 'claude-x', updatedAt: null, estimatedSize: false },
    },
    compare: { codex: { used: 300000, size: 400000, model: 'gpt-9', updatedAt: null, estimatedSize: true } },
    discuss: { claude: { used: 1000, size: 200000, model: 'claude-x', updatedAt: null, estimatedSize: false } },
  } });
  const latest = { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 9000, cache_creation_input_tokens: 500, output_tokens: 490 } };
  assert.deepEqual(claudeContext(latest, { 'claude-opus-5-5[1m]': { contextWindow: 1000000 }, 'claude-haiku-4-5': { contextWindow: 200000 } }), { used: 10000, size: 1000000 });
  assert.deepEqual(claudeContext(latest, {}), { used: 10000, size: null });
  assert.equal(claudeContext(null, {}), null);
});
