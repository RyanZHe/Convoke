import { defaultModelPrice, modelContextWindow, pricingInfo } from './model-pricing.js';
import { randomUUID } from 'node:crypto';

const number = (...values) => values.find(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) ?? null;

// Input includes cache reads/writes; reasoning is a subset of output, not extra tokens.
export function normalizeTokenUsage(result = {}) {
  const raw = result.usage || {};
  const u = raw.usage || raw;
  const read = number(u.cache_read_input_tokens, u.cached_input_tokens, u.cachedInputTokens, u.cacheReadTokens, u.cacheReadInputTokens, u.input_tokens_details?.cached_tokens) ?? 0;
  const write = number(u.cache_creation_input_tokens, u.cacheWriteTokens, u.cache_write_input_tokens, u.cacheCreationInputTokens) ?? 0;
  let input = number(u.input_tokens, u.inputTokens, u.prompt_tokens);
  if (input !== null && ('cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u || 'cacheReadTokens' in u || 'cacheReadInputTokens' in u)) input += read + write;
  const output = number(u.output_tokens, u.outputTokens, u.completion_tokens);
  const cost = number(result.costUsd, result.total_cost_usd, u.costUSD, u.costUsd);
  const cents = number(raw.cost?.chargedCents);
  return {
    inputTokens: input, outputTokens: output, cachedInputTokens: read, cacheWriteTokens: write, cacheWriteLongTokens: number(u.cache_creation?.ephemeral_1h_input_tokens, u.cacheCreationEphemeral1hInputTokens) ?? 0,
    reasoningTokens: number(u.reasoningOutputTokens, u.reasoning_output_tokens, u.thinkingTokens, u.output_tokens_details?.thinking_tokens, u.reasoningTokens, u.reasoning_tokens, u.output_tokens_details?.reasoning_tokens) ?? 0,
    totalTokens: number(u.total_tokens, u.totalTokens) ?? (input !== null || output !== null ? (input ?? 0) + (output ?? 0) : null),
    costUsd: cost ?? (cents === null ? null : cents / 100),
  };
}

export function recordTokenUsage(data, result, { conversationId, runtimeId, model, turnId, purpose = 'reply', id = randomUUID(), callId = id, createdAt = new Date().toISOString() } = {}) {
  data.tokenUsage ||= [];
  if (data.tokenUsage.some(entry => entry.id === id)) return id;
  if (result.modelUsage && Object.keys(result.modelUsage).length) {
    for (const [usedModel, usage] of Object.entries(result.modelUsage)) recordTokenUsage(data, { model: usedModel, usage }, { conversationId, runtimeId, turnId, purpose, createdAt, callId, id: `${id}:${usedModel}` });
    return id;
  }
  data.tokenUsage.push({ id, callId, conversationId, runtimeId, model: result.model || model || null, turnId, purpose, createdAt, requestedModel: model || null, contextOnly: result.usage?.sessionUpdate === 'usage_update' && !('inputTokens' in result.usage), ...normalizeTokenUsage(result) });
  return id;
}

export function migrateTokenUsage(data) {
  if (!data.tokenUsageMigrated) {
    for (const message of data.messages || []) {
      if (!message.usage || message.usageRecordId) continue;
      message.usageRecordId = recordTokenUsage(data, message, { id: `message:${message.id}`, conversationId: message.conversationId, runtimeId: message.runtimeId, model: message.requestedModel, turnId: message.replyToId, createdAt: message.createdAt });
    }
    data.tokenUsageMigrated = true;
  }
  if (data.tokenUsageDetailsVersion === 2) return;
  const messages = new Map((data.messages || []).filter(message => message.usageRecordId).map(message => [message.usageRecordId, message]));
  for (const entry of data.tokenUsage || []) {
    const message = messages.get(entry.id);
    if (!message) continue;
    if (message.usage) { const usage = normalizeTokenUsage(message); if (number(entry.costUsd) !== null) usage.costUsd = entry.costUsd; Object.assign(entry, usage); }
    if ((!entry.model || ['default', 'auto'].includes(entry.model)) && message.requestedModel && !['default', 'auto'].includes(message.requestedModel)) entry.model = message.requestedModel;
    entry.contextOnly = message.usage?.sessionUpdate === 'usage_update' && entry.inputTokens === null;
  }
  data.tokenUsageDetailsVersion = 2;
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

const findOverride = (entry, pricing) => pricing.find(row => row.runtimeId === entry.runtimeId && row.model === entry.model);
const missingModel = model => ['', 'auto', 'default'].includes(String(model || '').trim().toLowerCase());
const cursorEstimateModels = ['cursor/composer-2.5', 'cursor/grok-4.7'];

function costAtRate(entry, rate) {
  const cached = entry.cachedInputTokens || 0;
  const writes = entry.cacheWriteTokens || 0;
  const longWrites = entry.cacheWriteLongTokens || 0;
  const writeRate = rate.cacheWriteLong ?? rate.cacheWrite ?? 0;
  return (Math.max(0, entry.inputTokens - cached - writes) * rate.input
    + cached * (rate.cachedInput ?? 0)
    + Math.max(0, writes - longWrites) * (rate.cacheWrite ?? 0)
    + longWrites * writeRate
    + entry.outputTokens * rate.output) / 1e6;
}

function averageCursorCost(entry, pricing, catalog) {
  const costs = [];
  for (const model of cursorEstimateModels) {
    for (const variant of [model, model + '-fast']) {
      const candidate = { ...entry, model: variant };
      const rate = findOverride(candidate, pricing) || findOverride({ ...candidate, model: variant.split('/')[1] }, pricing) || defaultModelPrice(candidate, catalog);
      if (!rate || (entry.cachedInputTokens > 0 && rate.cachedInput == null) || (entry.cacheWriteTokens > 0 && rate.cacheWrite == null)) return null;
      costs.push(costAtRate(entry, rate));
    }
  }
  return costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
}

function priceEntry(entry, pricing, catalog) {
  const override = findOverride(entry, pricing);
  const rate = override || defaultModelPrice(entry, catalog);
  const savings = rate && rate.cachedInput !== null ? Math.max(0, rate.input - rate.cachedInput) * entry.cachedInputTokens / 1e6 : null;
  if (number(entry.costUsd) !== null) return { costUsd: entry.costUsd, estimated: false, priceSource: 'reported', cacheSavingsUsd: savings };
  let reason = null;
  if (entry.contextOnly) reason = 'Provider reported context occupancy only, not billable input/output tokens.';
  else if (number(entry.inputTokens) === null || number(entry.outputTokens) === null) reason = 'Provider did not report input and output token counts.';
  else if (missingModel(entry.model)) {
    reason = 'The actual model ID was not recorded for this call.';
    if (entry.runtimeId === 'cursor-agent') {
      const costUsd = averageCursorCost(entry, pricing, catalog);
      if (costUsd !== null) return { costUsd, estimated: true, priceSource: 'conditional estimate', cacheSavingsUsd: savings };
    }
  } else if (entry.model.includes(',')) reason = 'Older multi-model reply has combined tokens without a per-model split.';
  else if (!rate) reason = 'No published price matches this model and speed variant.';
  else if (entry.cachedInputTokens > 0 && rate.cachedInput === null) reason = 'No cache-read rate is available for this model.';
  else if (entry.cacheWriteTokens > 0 && rate.cacheWrite === null) reason = 'No cache-write rate is available for this model.';
  if (reason) return { costUsd: null, estimated: false, priceSource: 'unavailable', unpricedReason: reason, cacheSavingsUsd: savings };
  return { estimated: true, priceSource: override ? 'custom' : 'automatic', cacheSavingsUsd: savings, costUsd: costAtRate(entry, rate) };
}

function totals(entries) {
  const sum = field => entries.reduce((total, entry) => total + (entry[field] ?? 0), 0);
  return { calls: new Set(entries.map(entry => entry.callId || entry.id)).size, records: entries.length, sessions: new Set(entries.map(entry => entry.conversationId).filter(Boolean)).size, inputTokens: sum('inputTokens'), uncachedInputTokens: entries.reduce((sum, entry) => sum + Math.max(0, (entry.inputTokens || 0) - entry.cachedInputTokens - entry.cacheWriteTokens), 0), outputTokens: sum('outputTokens'), cachedInputTokens: sum('cachedInputTokens'), cacheWriteTokens: sum('cacheWriteTokens'), reasoningTokens: sum('reasoningTokens'), totalTokens: sum('totalTokens'), costUsd: sum('costUsd'), cacheSavingsUsd: sum('cacheSavingsUsd'), unknownSavings: entries.filter(entry => entry.cachedInputTokens > 0 && entry.cacheSavingsUsd === null).length, unknownTokens: entries.filter(entry => entry.totalTokens === null).length, unknownCosts: entries.filter(entry => entry.costUsd === null).length, estimatedCosts: entries.filter(entry => entry.estimated).length };
}
function grouped(entries, key) {
  const groups = new Map();
  for (const entry of entries) { const value = key(entry); if (!groups.has(value)) groups.set(value, []); groups.get(value).push(entry); }
  return [...groups];
}
export function tokenAnalytics(data, now = new Date()) {
  const entries = (data.tokenUsage || []).map(entry => ({ ...entry, ...priceEntry(entry, data.tokenPricing || [], data.modelPricing?.prices) }));
  const daily = list => grouped(list.filter(entry => Number.isFinite(Date.parse(entry.createdAt))), entry => new Date(entry.createdAt).toISOString().slice(0, 10)).sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({ date, ...totals(rows) }));
  const aggregate = list => ({ ...totals(list), days: daily(list), models: grouped(list, entry => JSON.stringify([entry.runtimeId, entry.model])).map(([key, rows]) => {
    const [runtimeId, model] = JSON.parse(key);
    return { runtimeId, model, priceSources: [...new Set(rows.map(entry => entry.priceSource))], unpricedReasons: [...new Set(rows.map(entry => entry.unpricedReason).filter(Boolean))], defaultPrice: defaultModelPrice({ runtimeId, model, inputTokens: 0 }, data.modelPricing?.prices), ...totals(rows) };
  }) });
  const byConversation = new Map(grouped(entries, entry => entry.conversationId));
  return {
    periods: Object.fromEntries([1, 7, 30, 90, 365, 'all'].map(days => {
      const list = entries.filter(entry => days === 'all' || (Date.parse(entry.createdAt) >= now.getTime() - days * 86400000 && Date.parse(entry.createdAt) <= now.getTime()));
      return [days, { ...aggregate(list), providers: grouped(list, entry => entry.runtimeId).map(([runtimeId, rows]) => ({ runtimeId, ...aggregate(rows) })) }];
    })),
    // Grouped once: scanning every record for each conversation grew with conversations × records.
    conversations: Object.fromEntries((data.conversations || []).map(room => [room.id, aggregate(byConversation.get(room.id) || [])])),
    pricing: data.tokenPricing || [], automaticPricing: pricingInfo(data), generatedAt: now.toISOString(),
  };
}

// How full each agent's context is, by conversation, mode and agent. Ask reports its
// resumable session; the other modes report the last fresh prompt they sent. The
// provider's own window wins; otherwise the published limit for the model is used.
export function contextUsage(data) {
  const result = {};
  const add = (conversationId, mode, runtimeId, context) => {
    if (!Number.isFinite(context?.used)) return;
    const size = context.size ?? modelContextWindow({ runtimeId, model: context.model }, data.modelPricing?.prices);
    ((result[conversationId] ||= {})[mode] ||= {})[runtimeId] = { used: context.used, size: Number.isFinite(size) && size > 0 ? size : null, model: context.model || null, updatedAt: context.updatedAt || null, estimatedSize: context.size == null && Number.isFinite(size) };
  };
  for (const [conversationId, sessions] of Object.entries(data.providerSessions || {})) {
    for (const [runtimeId, record] of Object.entries(sessions || {})) add(conversationId, 'ask', runtimeId, record?.context);
  }
  for (const [conversationId, modes] of Object.entries(data.freshContext || {})) {
    for (const [mode, agents] of Object.entries(modes || {})) for (const [runtimeId, context] of Object.entries(agents || {})) add(conversationId, mode, runtimeId, context);
  }
  for (const [conversationId, sessions] of Object.entries(data.discussionSessions || {})) {
    for (const [runtimeId, record] of Object.entries(sessions || {})) if (!record?.inFlight) add(conversationId, 'discuss', runtimeId, record?.context);
  }
  return result;
}
