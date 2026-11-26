import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeTurnUsage } from '../src/usage-snapshots.js';
import { recordTokenUsage, tokenAnalytics, normalizeTokenUsage, migrateTokenUsage } from '../src/token-usage.js';
import { chartDays } from '../public/usage-chart.js';

test('mixed-model Claude usage is split and resumed costs count only new increments', () => {
  const first = { 'claude-sonnet-5-5': { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 200, cacheCreationInputTokens: 0, costUSD: 0.1 }, 'claude-haiku-5-5': { inputTokens: 20, outputTokens: 10, costUSD: 0.01 } };
  const initial = claudeTurnUsage({ modelUsage: first, total_cost_usd: 0.11 });
  const next = claudeTurnUsage({ modelUsage: { ...first, 'claude-sonnet-5-5': { ...first['claude-sonnet-5-5'], inputTokens: 150, costUSD: 0.15 } } }, initial.usageSnapshot, true);
  assert.deepEqual(Object.keys(next.modelUsage), ['claude-sonnet-5-5']);
  assert.equal(next.modelUsage['claude-sonnet-5-5'].inputTokens, 50);
  assert.ok(Math.abs(next.modelUsage['claude-sonnet-5-5'].costUSD - 0.05) < 1e-10);
  const data = { conversations: [{ id: 'chat' }] };
  recordTokenUsage(data, initial, { id: 'first', conversationId: 'chat', runtimeId: 'claude' });
  recordTokenUsage(data, initial, { id: 'first', conversationId: 'chat', runtimeId: 'claude' });
  recordTokenUsage(data, next, { conversationId: 'chat', runtimeId: 'claude' });
  const total = tokenAnalytics(data).periods.all;
  assert.equal(total.calls, 2); assert.equal(total.records, 3); assert.equal(total.models.length, 2);
  assert.equal(total.totalTokens, 400); assert.ok(Math.abs(total.costUsd - 0.16) < 1e-10);
});

test('legacy recovery uses saved model evidence, preserves authoritative cost and diagnoses remaining gaps', () => {
  const data = { conversations: [], tokenUsageMigrated: true, messages: [{ usageRecordId: 'old', requestedModel: 'gpt-6.1-sol', usage: { input_tokens: 100, output_tokens: 10 } }], tokenUsage: [{ id: 'old', runtimeId: 'codex', model: null, costUsd: 0.2 }] };
  migrateTokenUsage(data);
  assert.equal(data.tokenUsage[0].model, 'gpt-6.1-sol'); assert.equal(data.tokenUsage[0].costUsd, 0.2);
  recordTokenUsage(data, { model: 'claude-sonnet-5-5, claude-haiku-5-5', usage: { input_tokens: 10, output_tokens: 10 } }, { runtimeId: 'claude' });
  recordTokenUsage(data, { model: 'gemini-3.8-flash', usage: { sessionUpdate: 'usage_update', used: 9999, size: 1000000 } }, { runtimeId: 'antigravity' });
  const models = tokenAnalytics(data).periods.all.models;
  assert.match(models.find(row => row.runtimeId === 'claude').unpricedReasons[0], /multi-model/);
  assert.match(models.find(row => row.runtimeId === 'antigravity').unpricedReasons[0], /context occupancy/);
});

test('provider, date, session, cache and daily totals reconcile without counting cache or reasoning twice', () => {
  const cursor = normalizeTokenUsage({ usage: { inputTokens: 100, cacheReadTokens: 200, cacheWriteTokens: 30, outputTokens: 20, reasoningTokens: 10 } });
  assert.equal(cursor.inputTokens, 330); assert.equal(cursor.totalTokens, 350);
  const data = { conversations: [{ id: 'a' }, { id: 'b' }] };
  const now = new Date('2026-11-12T16:00:00Z');
  for (const [conversationId, runtimeId, model, createdAt] of [['a', 'codex', 'gpt-6.1-sol', '2026-11-12T14:00:00Z'], ['a', 'claude', 'claude-opus-5-5', '2026-11-12T12:00:00Z'], ['b', 'codex', 'gpt-6.1-sol', '2026-11-10T12:00:00Z']]) recordTokenUsage(data, { usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 10 } }, { conversationId, runtimeId, model, createdAt });
  const total = tokenAnalytics(data, now).periods;
  assert.equal(total[1].calls, 2); assert.equal(total[7].sessions, 2);
  assert.equal(total[7].totalTokens, total[7].days.reduce((sum, day) => sum + day.totalTokens, 0));
  assert.equal(total[7].totalTokens, total[7].providers.reduce((sum, provider) => sum + provider.totalTokens, 0));
  assert.equal(total[7].uncachedInputTokens + total[7].cachedInputTokens + total[7].cacheWriteTokens + total[7].outputTokens, total[7].totalTokens);
  assert.ok(total[7].cacheSavingsUsd > 0);
  assert.deepEqual(chartDays(total[7], now.toISOString(), '7').slice(-3), ['2026-11-10', '2026-11-11', '2026-11-12']);
  assert.equal(chartDays({ days: [] }, now.toISOString(), 'all').length, 1);
});

test('average Cursor estimates count toward usage totals and only unresolved records stay unpriced', () => {
  const data = { conversations: [{ id: 'chat' }] };
  const now = new Date('2026-11-25T12:00:00Z');
  const options = { runtimeId: 'cursor-agent', conversationId: 'chat', createdAt: now.toISOString() };
  recordTokenUsage(data, { usage: { inputTokens: 100000, outputTokens: 10000, cacheReadTokens: 200000 } }, options);
  recordTokenUsage(data, { model: 'auto', usage: { inputTokens: 100000, outputTokens: 10000 } }, options);
  recordTokenUsage(data, { usage: { inputTokens: 10 } }, options);
  recordTokenUsage(data, { usage: { inputTokens: 20, outputTokens: 10, cacheWriteTokens: 5 } }, options);
  recordTokenUsage(data, { costUsd: 0, usage: { inputTokens: 10, outputTokens: 5 } }, options);
  recordTokenUsage(data, { model: 'composer-2.5', usage: { inputTokens: 100000, outputTokens: 10000 } }, options);
  const report = tokenAnalytics(data, now);
  const total = report.periods[30];
  assert.equal(total.unknownCosts, 2);
  assert.equal(total.estimatedCosts, 3);
  assert.ok(Math.abs(total.costUsd - 1.0175) < 1e-9);
  assert.equal(total.providers[0].costUsd, total.costUsd);
  assert.equal(total.days[0].costUsd, total.costUsd);
  assert.equal(report.conversations.chat.costUsd, total.costUsd);
  const auto = total.models.find(row => row.model === 'auto');
  assert.equal(auto.unknownCosts, 0);
  assert.deepEqual(auto.unpricedReasons, []);
});
