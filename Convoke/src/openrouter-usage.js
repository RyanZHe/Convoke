import { createHash } from 'node:crypto';
import { runOpenCodeCli } from './opencode-usage.js';

const KEY_URL = 'https://openrouter.ai/api/v1/key';
const INTERVALS = { daily: ['Daily', 1440], weekly: ['Weekly', 10080], monthly: ['Monthly', null] };
const nonnegative = value => Number.isFinite(value) && value >= 0;
const fail = (code, message, accountKey) => Object.assign(new Error(message), { code, accountKey });

function budgetWindow(budget, index) {
  if (!budget || !nonnegative(budget.limit_usd) || !nonnegative(budget.spend_usd)) return null;
  const [interval, windowDurationMins] = INTERVALS[budget.reset_interval] || [];
  const name = String(budget.scope || '').replace(/_/g, ' ').trim().toLowerCase();
  const scope = /\b(limit|budget)$/.test(name) ? name : `${name} budget`.trim();
  const end = Date.parse(budget.resets_at);
  const resetsAt = Number.isFinite(end) ? new Date(end).toISOString() : null;
  const window = {
    id: `budget-${index}`, label: interval ? `${interval} ${scope}` : scope.charAt(0).toUpperCase() + scope.slice(1),
    // Credit budgets cover every OpenRouter model, including free variants.
    resetsAt,
    usedPercent: budget.limit_usd > 0 ? Math.min(100, budget.spend_usd / budget.limit_usd * 100) : 100,
  };
  if (windowDurationMins) window.windowDurationMins = windowDurationMins;
  if (budget.reset_interval === 'monthly' && resetsAt) {
    // Monthly budgets follow UTC calendar months, which have no fixed length.
    const reset = new Date(end);
    window.startsAt = new Date(Date.UTC(reset.getUTCFullYear(), reset.getUTCMonth() - 1, reset.getUTCDate(), reset.getUTCHours(), reset.getUTCMinutes())).toISOString();
  }
  return window;
}

export function normalizeOpenRouterUsage(data, now = new Date()) {
  const windows = [];
  const free = data?.free_model_daily_requests;
  if (nonnegative(free?.used) && free.limit > 0) {
    windows.push({
      id: 'free-daily', label: 'Daily free requests', modelSuffix: ':free', windowDurationMins: 1440,
      usedPercent: Math.min(100, free.used / free.limit * 100),
      // OpenRouter counts free-model requests per UTC day.
      resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
    });
  }
  (Array.isArray(data?.budgets) ? data.budgets : []).forEach((budget, index) => {
    const window = budgetWindow(budget, index);
    if (window) windows.push(window);
  });
  return {
    runtimeId: 'openrouter',
    status: windows.length ? 'available' : 'unavailable',
    windows,
    updatedAt: now.toISOString(),
    source: 'OpenRouter key saved in OpenCode',
    ...(windows.length ? {} : { reason: 'OpenRouter reported no limits for this key.' }),
  };
}

// OpenRouter reports usage only to its API keys, so reuse the key OpenCode already stores.
export async function readOpenRouterUsage({ runtime, env = process.env, fetchImpl = fetch, execFileImpl, timeoutMs = 12000 }) {
  let key;
  try {
    const credentials = JSON.parse(await runOpenCodeCli(runtime, ['auth', 'export', 'openrouter'], { env, execFileImpl }));
    key = (Array.isArray(credentials) ? credentials : [])
      .find(item => item?.integrationID === 'openrouter' && item.active !== false && item.value?.type === 'key')?.value.key;
  } catch {
    throw fail('response', 'Could not read the OpenRouter key saved in OpenCode. Update OpenCode, then refresh Usage.');
  }
  if (typeof key !== 'string' || !key) throw fail('credentials', 'Connect OpenRouter in OpenCode with /connect, then refresh Usage.');
  const accountKey = createHash('sha256').update(key).digest('hex');
  let response;
  try {
    // Never let a redirect carry the key to another address.
    response = await fetchImpl(KEY_URL, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw fail('network', 'Could not reach OpenRouter. Check your connection, then refresh Usage.', accountKey);
  }
  if (response.status === 401 || response.status === 403) throw fail('auth', 'OpenRouter rejected the key saved in OpenCode. Reconnect OpenRouter with /connect, then refresh Usage.', accountKey);
  if (response.status === 429) throw fail('rate_limit', 'OpenRouter is limiting usage checks. Refresh again in a minute.', accountKey);
  const data = response.ok ? await response.json().then(body => body?.data, () => null) : null;
  if (!data || typeof data !== 'object') throw fail('response', 'OpenRouter returned an unexpected usage response. Try Refresh.', accountKey);
  return { ...normalizeOpenRouterUsage(data), accountKey };
}
