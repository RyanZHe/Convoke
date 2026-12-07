import { unavailableUsage } from './usage.js';
import { readCursorSdkQuota } from './native-quota.js';

// Provider credentials belong to the provider CLI/SDK. This module deliberately contains
// no credential-file readers, browser-session conversion, token renewal, or private account APIs.
const percent = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(100, value) : null;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const labels = { five_hour: '5-hour', seven_day: 'Weekly', seven_day_sonnet: 'Sonnet weekly', seven_day_opus: 'Opus weekly', seven_day_oauth_apps: 'Apps weekly', seven_day_overage_included: 'Included weekly', seven_day_cowork: 'Cowork weekly' };
const scopeToken = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Normalize the official Agent SDK get_usage response; no access token enters Convoke. */
export function normalizeClaudePlanUsage(data, now = new Date()) {
  const rateLimits = data?.rate_limits && typeof data.rate_limits === 'object' ? data.rate_limits : {};
  const windows = Object.entries(labels).flatMap(([id, label]) => {
    const value = rateLimits[id];
    if (!value || typeof value !== 'object') return [];
    const usedPercent = percent(value.utilization);
    return usedPercent === null ? [] : [{ id, label, bucket: 'Claude', usedPercent, resetsAt: date(value.resets_at) }];
  });
  for (const [index, value] of (Array.isArray(rateLimits.model_scoped) ? rateLimits.model_scoped : []).entries()) {
    const usedPercent = percent(value?.utilization);
    const name = typeof value?.display_name === 'string' ? value.display_name.trim().slice(0, 80) : '';
    if (usedPercent === null || !name) continue;
    windows.push({ id: `seven_day_model_${scopeToken(name) || index}`, label: `${name} weekly`, bucket: 'Claude', usedPercent, resetsAt: date(value.resets_at) });
  }
  const plan = typeof data?.subscription_type === 'string' ? data.subscription_type : null;
  const unavailableReason = data?.rate_limits_available === false
    ? 'Claude plan limits do not apply to this API-key or cloud-billed connection.'
    : 'Claude Code did not report subscription limits for this account. Run Claude once, then refresh Usage.';
  return {
    runtimeId: 'claude', plan, status: windows.length ? 'available' : 'unavailable', windows,
    updatedAt: now.toISOString(), source: 'Claude Code /usage',
    ...(windows.length ? {} : { reason: unavailableReason }),
  };
}

/**
 * CLI fallback: only reuse measurements emitted by Claude itself. A refresh never turns into
 * an OAuth request or a synthetic model turn. Native connections refresh through get_usage instead.
 */
export async function readClaudePlanUsage({ previous = null } = {}) {
  if (previous?.windows?.length) return {
    ...previous,
    stale: true,
    reason: 'Claude CLI refreshes plan limits after its next reply. Showing last reported usage.',
  };
  return unavailableUsage('claude', 'Run Claude once to receive its official rate-limit report, then refresh Usage.');
}

/** CLI compatibility: only an explicit API key can read plan quota. The CLI's own sign-in stays private. */
export async function readCursorPlanUsage({ env = {}, fetchImpl } = {}) {
  if (!env.CURSOR_API_KEY) return unavailableUsage('cursor-agent', 'Set CURSOR_API_KEY, or use the native Cursor connection, to see plan quota.');
  return readCursorSdkQuota({ apiKey: env.CURSOR_API_KEY, backendUrl: env.CURSOR_BACKEND_URL || undefined, fetchImpl });
}
