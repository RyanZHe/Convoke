import test from 'node:test';
import assert from 'node:assert/strict';
import { parseModelPrices, defaultModelPrice, createPricingRefresh } from '../src/model-pricing.js';
import { recordTokenUsage, tokenAnalytics } from '../src/token-usage.js';

const raw = { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: 2e-6, output_cost_per_token: 10e-6, cache_read_input_token_cost: 0.1e-6, cache_creation_input_token_cost: 2.5e-6 };
test('offline defaults estimate existing usage, respect overrides and preserve reported costs', () => {
  const data = { conversations: [{ id: 'chat' }] };
  const options = { conversationId: 'chat', runtimeId: 'codex', model: 'gpt-6.1-sol' };
  recordTokenUsage(data, { usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 100 } }, options);
  let result = tokenAnalytics(data);
  assert.equal(result.periods.all.unknownCosts, 0);
  assert.equal(result.periods.all.costUsd, 0.00205);
  assert.deepEqual(result.periods.all.models[0].priceSources, ['automatic']);
  data.tokenPricing = [{ runtimeId: 'codex', model: 'gpt-6.1-sol', input: 1, output: 1, cachedInput: 0, cacheWrite: 0 }];
  assert.equal(tokenAnalytics(data).periods.all.costUsd, 0.0006);
  data.tokenPricing = [];
  recordTokenUsage(data, { costUsd: 0, usage: { input_tokens: 1000, output_tokens: 100 } }, options);
  result = tokenAnalytics(data);
  assert.equal(result.periods.all.costUsd, 0.00205);
  assert.ok(result.periods.all.models[0].priceSources.includes('reported'));
});

test('price lookup scopes providers, handles snapshots and known variants, and rejects guesses', () => {
  const lookup = (runtimeId, model, inputTokens = 0) => defaultModelPrice({ runtimeId, model, inputTokens });
  assert.equal(lookup('codex', 'openai/gpt-6.1-sol').input, 2);
  assert.equal(lookup('claude', 'gpt-6.1-sol'), null);
  assert.equal(lookup('codex', 'openrouter/gpt-6.1-sol'), null);
  for (const alias of ['opus', 'fable', 'auto', 'gpt-future']) assert.equal(lookup('claude', alias), null);
  assert.equal(lookup('claude', 'claude-sonnet-4-5-20250929').input, 3);
  assert.equal(lookup('cursor-agent', 'composer-2.5').input, 0.5);
  assert.equal(lookup('cursor-agent', 'composer-2.5-fast').input, 3);
  assert.equal(lookup('cursor-agent', 'Grok 4.7 256K High Fast').input, 4);
  assert.equal(lookup('cursor-agent', 'grok-4.7-high-fast', 256001).input, 6);
  assert.equal(lookup('codex', 'codex-auto-review').output, 0);
  assert.equal(lookup('cursor-agent', 'claude-4.6-opus-high-thinking').input, 5);
  assert.equal(lookup('codex', 'gpt-6.1-sol', 272000).input, 2);
  assert.equal(lookup('codex', 'gpt-6.1-sol', 272001).input, 4);
});

test('catalog parsing converts units, keeps zero, and never borrows missing cache prices', () => {
  const parsed = parseModelPrices({ 'gpt-test': raw, 'openrouter/gpt-test': { ...raw, input_cost_per_token: 999 }, 'gpt-free': { ...raw, input_cost_per_token: 0 }, 'gpt-bad': { ...raw, output_cost_per_token: -1 }, 'gpt-uncached': { ...raw, cache_read_input_token_cost: undefined } });
  assert.equal(parsed['openai/gpt-test'].input, 2);
  assert.equal(parsed['openai/gpt-free'].input, 0);
  assert.equal(parsed['openai/gpt-bad'], undefined);
  assert.equal(parsed['openai/gpt-uncached'].cachedInput, null);
  const data = { conversations: [], modelPricing: { prices: parsed } };
  recordTokenUsage(data, { usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 5 } }, { runtimeId: 'codex', model: 'gpt-uncached' });
  assert.equal(tokenAnalytics(data).periods.all.unknownCosts, 1);
});

test('refresh caches valid catalogs, deduplicates requests, and retains stale prices on failure', async () => {
  let time = Date.parse('2026-11-12T12:00:00Z'), calls = 0, fail = false;
  const store = { data: {}, save() {} };
  const refresh = createPricingRefresh({ store, now: () => time, fetchImpl: async () => { calls++; if (fail) throw new Error('offline'); return { ok: true, text: async () => JSON.stringify({ 'gpt-test': raw }) }; } });
  await Promise.all([refresh(), refresh()]); assert.equal(calls, 1);
  await refresh(); assert.equal(calls, 1);
  assert.equal(store.data.modelPricing.status, 'current');
  time += 86400001; fail = true; await refresh();
  assert.equal(store.data.modelPricing.status, 'stale'); assert.equal(store.data.modelPricing.prices['openai/gpt-test'].input, 2);
  await refresh(); assert.equal(calls, 2);
});

test('malformed and empty refreshes keep bundled prices available', async () => {
  for (const response of [{ ok: false }, { ok: true, text: async () => 'invalid' }, { ok: true, text: async () => '{}' }]) {
    const store = { data: {}, save() {} };
    await createPricingRefresh({ store, fetchImpl: async () => response })();
    assert.equal(store.data.modelPricing.status, 'bundled');
    assert.equal(defaultModelPrice({ runtimeId: 'codex', model: 'gpt-6.1-sol' }, store.data.modelPricing.prices).input, 2);
  }
});

test('catalog context windows back up providers that do not report their own', async () => {
  const { modelContextWindow } = await import('../src/model-pricing.js');
  const prices = parseModelPrices({ 'gpt-9': { ...raw, max_input_tokens: 400000, max_tokens: 128000 }, 'gpt-9-mini': { ...raw, max_tokens: 64000 }, 'gpt-9-nano': raw });
  assert.equal(prices['openai/gpt-9'].contextWindow, 400000);
  assert.equal(prices['openai/gpt-9-mini'].contextWindow, 64000);
  assert.equal(prices['openai/gpt-9-nano'].contextWindow, undefined);
  assert.equal(modelContextWindow({ runtimeId: 'codex', model: 'gpt-9' }, prices), 400000);
  assert.equal(modelContextWindow({ runtimeId: 'claude', model: 'gpt-9' }, prices), null);
  assert.equal(modelContextWindow({ runtimeId: 'claude', model: 'claude-opus-5-5[1m]' }, prices), 1000000);
});
