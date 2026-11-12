// Claude's modelUsage and dollar total can include earlier resumed turns.
// Save a numeric baseline and price only this turn's increments.
export function claudeTurnUsage(result, previous, resumed = false) {
  const fields = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'cacheCreationEphemeral1hInputTokens', 'thinkingTokens', 'costUSD'];
  const snapshot = Object.fromEntries(Object.entries(result.modelUsage || {}).map(([model, usage]) => [model, Object.fromEntries(fields.filter(field => Number.isFinite(usage[field])).map(field => [field, usage[field]]))]));
  const modelUsage = {};
  if (!resumed || previous) for (const [model, usage] of Object.entries(snapshot)) {
    const before = previous?.[model] || {};
    const delta = Object.fromEntries(Object.entries(usage).map(([key, value]) => [key, value >= (before[key] || 0) ? value - (before[key] || 0) : value]));
    if (Object.values(delta).some(value => value > 0)) modelUsage[model] = delta;
  }
  return { modelUsage: Object.keys(modelUsage).length ? modelUsage : null, usageSnapshot: snapshot, costUsd: resumed ? null : result.total_cost_usd ?? null };
}
