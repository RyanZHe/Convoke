import test from 'node:test';
import assert from 'node:assert/strict';
import { recordTokenUsage, tokenAnalytics } from '../src/token-usage.js';
import { receiptData, receiptMoney, usageStreak } from '../public/usage-receipt.js';

test('receipt summarizes the selected period by agent and model with streak and cache rate', () => {
  const data = { conversations: [{ id: 'a' }, { id: 'b' }] };
  const now = new Date('2026-11-13T17:00:00Z');
  const add = (conversationId, runtimeId, model, createdAt, costUsd) => recordTokenUsage(data, { model, costUsd, usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 50 } }, { conversationId, runtimeId, createdAt });
  add('a', 'claude', 'claude-opus-5-5', '2026-11-13T10:00:00Z', 2);
  add('a', 'claude', 'claude-haiku-5-5', '2026-11-12T10:00:00Z', 0.001);
  add('b', 'codex', 'gpt-6-astra', '2026-11-11T10:00:00Z', 0.5);
  add('b', 'codex', 'gpt-6-astra', '2026-10-01T10:00:00Z', 9);
  const receipt = receiptData(tokenAnalytics(data, now), { period: '7', now, providerName: id => id.toUpperCase() });
  assert.equal(receipt.title, 'Weekly AI receipt');
  assert.ok(Math.abs(receipt.costUsd - 2.501) < 1e-9);
  assert.deepEqual(receipt.providers.map(row => row.name), ['CLAUDE', 'CODEX']);
  assert.deepEqual(receipt.providers[0].models.map(row => row.name), ['claude-opus-5-5', 'claude-haiku-5-5']);
  assert.equal(receipt.streak, 3); assert.equal(receipt.activeDays, 3); assert.equal(receipt.spanDays, 7); assert.equal(receipt.calls, 3);
  assert.equal(receipt.cacheHitRate, 0.9);
  const codex = receiptData(tokenAnalytics(data, now), { period: 'all', provider: 'codex', now });
  assert.equal(codex.providers.length, 1); assert.equal(codex.costUsd, 9.5); assert.equal(codex.streak, 0); assert.equal(codex.title, 'All-time AI receipt');
});

test('receipt money and streak edge cases', () => {
  assert.equal(receiptMoney(2911.676), '$2,911.68'); assert.equal(receiptMoney(0.001), '<$0.01'); assert.equal(receiptMoney(0), '$0.00'); assert.equal(receiptMoney(5, true), 'unpriced');
  const now = new Date('2026-11-13T01:00:00Z');
  assert.equal(usageStreak([{ date: '2026-11-12', calls: 1 }, { date: '2026-11-11', calls: 2 }, { date: '2026-11-09', calls: 1 }], now), 2);
  assert.equal(usageStreak([], now), 0);
  assert.equal(receiptData(null, { now }).providers.length, 0);
});
