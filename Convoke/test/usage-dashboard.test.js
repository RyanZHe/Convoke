import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeTurnUsage } from '../src/usage-snapshots.js';
import { recordTokenUsage, tokenAnalytics, normalizeTokenUsage, migrateTokenUsage } from '../src/token-usage.js';
import { chartDays } from '../public/usage-chart.js';
import { costText, chartCostText, unpricedPercent, costEstimateNote, tokenText, chartTokenText, unknownTokensPercent, tokenCoverageNote, cacheSavingsNote } from '../public/token-usage.js';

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

test('unpriced spending formats cleanly with percentage tooltip copy instead of inline suffixes', () => {
  assert.equal(unpricedPercent({ calls: 10, records: 10, unknownCosts: 0 }), null);
  assert.equal(unpricedPercent({ calls: 1000, records: 1000, unknownCosts: 1 }), '0.1%');
  assert.equal(unpricedPercent({ calls: 2000, records: 2000, unknownCosts: 1 }), '<0.1%');
  assert.equal(unpricedPercent({ calls: 3, records: 3, unknownCosts: 1 }), '33.3%');
  assert.equal(unpricedPercent({ calls: 2, records: 2, unknownCosts: 1 }), '50%');
  assert.equal(unpricedPercent({ calls: 2000, records: 2000, unknownCosts: 1999 }), '99.9%');
  assert.equal(unpricedPercent({ calls: 5, records: 5, unknownCosts: 5 }), '100%');

  const partial = { calls: 1000, records: 1000, costUsd: 67.9, estimatedCosts: 400, unknownCosts: 1 };
  assert.equal(costText(partial), '$67.90');
  assert.equal(costEstimateNote(partial), 'API estimate excludes 0.1% unpriced records.');
  assert.equal(chartCostText(partial), '$67.90 (excludes 0.1% unpriced)');

  const full = { calls: 11, records: 11, costUsd: 12.5, estimatedCosts: 11, unknownCosts: 0 };
  assert.equal(costText(full), '$12.50');
  assert.equal(costEstimateNote(full), 'API-equivalent estimate, not your subscription bill.');
  assert.equal(chartCostText(full), '$12.50');

  const allUnpriced = { calls: 4, records: 4, costUsd: 0, estimatedCosts: 0, unknownCosts: 4 };
  assert.equal(costText(allUnpriced), 'Unpriced');
  assert.equal(costEstimateNote(allUnpriced), 'All recorded usage in this selection is unpriced.');
  assert.equal(chartCostText(allUnpriced), 'Unpriced');

  assert.equal(costText({ calls: 0 }), '\u2014');
  assert.equal(costEstimateNote({ calls: 0 }), '');

  assert.equal(unknownTokensPercent({ calls: 10, records: 10, unknownTokens: 0 }), null);
  assert.equal(unknownTokensPercent({ calls: 1000, records: 1000, unknownTokens: 1 }), '0.1%');
  assert.equal(unknownTokensPercent({ calls: 2000, records: 2000, unknownTokens: 1 }), '<0.1%');
  assert.equal(unknownTokensPercent({ calls: 5, records: 5, unknownTokens: 5 }), '100%');

  const partialTokens = { calls: 1000, records: 1000, totalTokens: 12400000, unknownTokens: 1, unknownSavings: 2 };
  assert.equal(tokenText(partialTokens), '12.4M');
  assert.equal(tokenCoverageNote(partialTokens), 'Recorded tokens exclude 0.1% untracked records.');
  assert.equal(chartTokenText(partialTokens), '12,400,000 tokens (excludes 0.1% untracked)');
  assert.equal(cacheSavingsNote(partialTokens), 'Cache savings exclude 0.2% records without cache-read pricing.');

  const fullTokens = { calls: 11, records: 11, totalTokens: 540000, unknownTokens: 0, unknownSavings: 0 };
  assert.equal(tokenText(fullTokens), '540K');
  assert.equal(tokenCoverageNote(fullTokens), 'Total recorded input, cache, and output tokens across 11 calls.');
  assert.equal(chartTokenText(fullTokens), '540,000 tokens');
  assert.equal(cacheSavingsNote(fullTokens), '');

  const allUnknownTokens = { calls: 4, records: 4, totalTokens: 0, unknownTokens: 4 };
  assert.equal(tokenText(allUnknownTokens), 'Unavailable');
  assert.equal(tokenCoverageNote(allUnknownTokens), 'No token counts were recorded in this selection.');
  assert.equal(chartTokenText(allUnknownTokens), 'tokens unavailable');

  assert.equal(tokenText({ calls: 0 }), '0');
  assert.equal(tokenCoverageNote({ calls: 0 }), '');
});
