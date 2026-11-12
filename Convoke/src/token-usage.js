import { defaultModelPrice, pricingInfo } from './model-pricing.js';
import { randomUUID } from 'node:crypto';

const number = (...values) => values.find(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) ?? null;

// Input includes cache reads/writes; reasoning is a subset of output, not extra tokens.
export function normalizeTokenUsage(result = {}) {
  const raw = result.usage || {};
  const u = raw.usage || raw;
  const read = number(u.cache_read_input_tokens, u.cached_input_tokens, u.cachedInputTokens, u.cacheReadTokens, u.input_tokens_details?.cached_tokens) ?? 0;
  const write = number(u.cache_creation_input_tokens, u.cacheWriteTokens) ?? 0;
  let input = number(u.input_tokens, u.inputTokens, u.prompt_tokens);
  if (input !== null && ('cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u)) input += read + write;
  const output = number(u.output_tokens, u.outputTokens, u.completion_tokens);
  const cost = number(result.costUsd, result.total_cost_usd, u.costUSD, u.costUsd);
  const cents = number(raw.cost?.chargedCents);
  return {
    inputTokens: input, outputTokens: output, cachedInputTokens: read, cacheWriteTokens: write,
    reasoningTokens: number(u.reasoningOutputTokens, u.reasoningTokens, u.reasoning_tokens, u.output_tokens_details?.reasoning_tokens) ?? 0,
    totalTokens: number(u.total_tokens, u.totalTokens) ?? (input !== null || output !== null ? (input ?? 0) + (output ?? 0) : null),
    costUsd: cost ?? (cents === null ? null : cents / 100),
  };
}

export function recordTokenUsage(data, result, { conversationId, runtimeId, model, turnId, purpose = 'reply', id = randomUUID(), createdAt = new Date().toISOString() } = {}) {
  data.tokenUsage ||= [];
  if (data.tokenUsage.some(entry => entry.id === id)) return id;
  data.tokenUsage.push({ id, conversationId, runtimeId, model: result.model || model || null, turnId, purpose, createdAt, ...normalizeTokenUsage(result) });
  return id;
}

export function migrateTokenUsage(data) {
  if (data.tokenUsageMigrated) return;
  for (const message of data.messages || []) {
    if (!message.usage || message.usageRecordId) continue;
    message.usageRecordId = recordTokenUsage(data, message, { id: `message:${message.id}`, conversationId: message.conversationId, runtimeId: message.runtimeId, model: message.requestedModel, turnId: message.replyToId, createdAt: message.createdAt });
  }
  data.tokenUsageMigrated = true;
}

export function validatePricing(pricing) {
  if (!Array.isArray(pricing) || pricing.length > 200) throw new Error('Provide up to 200 model prices.');
  const keys = new Set();
  return pricing.map(row => {
    if (!row || typeof row.runtimeId !== 'string' || !row.runtimeId.trim() || row.runtimeId.length > 80 || typeof row.model !== 'string' || !row.model.trim() || row.model.length > 200) throw new Error('Each price needs an agent and exact model ID.');
    const clean = { runtimeId: row.runtimeId.trim(), model: row.model.trim() };
    const key = JSON.stringify([clean.runtimeId, clean.model]);
    if (keys.has(key)) throw new Error('Duplicate model price.');
    keys.add(key);
    for (const field of ['input', 'output', 'cachedInput', 'cacheWrite']) {
      if (number(row[field]) === null || row[field] > 1000000) throw new Error('Prices must be non-negative USD amounts per million tokens.');
      clean[field] = row[field];
    }
    return clean;
  });
}

function priceEntry(entry, pricing, catalog) {
  if (entry.costUsd !== null) return { costUsd: entry.costUsd, estimated: false, priceSource: 'reported' };
  const override = pricing.find(row => row.runtimeId === entry.runtimeId && row.model === entry.model);
  const rate = override || defaultModelPrice(entry, catalog);
  if (!rate || entry.inputTokens === null || entry.outputTokens === null || (entry.cachedInputTokens > 0 && rate.cachedInput === null) || (entry.cacheWriteTokens > 0 && rate.cacheWrite === null)) return { costUsd: null, estimated: false, priceSource: 'unavailable' };
  return { estimated: true, priceSource: override ? 'custom' : 'automatic', costUsd: (Math.max(0, entry.inputTokens - entry.cachedInputTokens - entry.cacheWriteTokens) * rate.input + entry.cachedInputTokens * rate.cachedInput + entry.cacheWriteTokens * rate.cacheWrite + entry.outputTokens * rate.output) / 1e6 };
}

function totals(entries) {
  const sum = field => entries.reduce((total, entry) => total + (entry[field] ?? 0), 0);
  return { calls: entries.length, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cachedInputTokens: sum('cachedInputTokens'), cacheWriteTokens: sum('cacheWriteTokens'), reasoningTokens: sum('reasoningTokens'), totalTokens: sum('totalTokens'), costUsd: sum('costUsd'), unknownTokens: entries.filter(entry => entry.totalTokens === null).length, unknownCosts: entries.filter(entry => entry.costUsd === null).length, estimatedCosts: entries.filter(entry => entry.estimated).length };
}

export function tokenAnalytics(data, now = new Date()) {
  const entries = (data.tokenUsage || []).map(entry => ({ ...entry, ...priceEntry(entry, data.tokenPricing || [], data.modelPricing?.prices) }));
  const aggregate = list => ({ ...totals(list), models: [...new Set(list.map(entry => JSON.stringify([entry.runtimeId, entry.model])))].map(key => { const [runtimeId, model] = JSON.parse(key); const modelEntries = list.filter(entry => entry.runtimeId === runtimeId && entry.model === model); return { runtimeId, model, priceSources: [...new Set(modelEntries.map(entry => entry.priceSource))], defaultPrice: defaultModelPrice({ runtimeId, model, inputTokens: 0 }, data.modelPricing?.prices), ...totals(modelEntries) }; }) });
  return {
    periods: Object.fromEntries([7, 30, 90, 365, 'all'].map(days => [days, aggregate(entries.filter(entry => days === 'all' || (Date.parse(entry.createdAt) >= now.getTime() - days * 86400000 && Date.parse(entry.createdAt) <= now.getTime())))])),
    conversations: Object.fromEntries((data.conversations || []).map(room => [room.id, aggregate(entries.filter(entry => entry.conversationId === room.id))])),
    pricing: data.tokenPricing || [],
    automaticPricing: pricingInfo(data),
  };
}
