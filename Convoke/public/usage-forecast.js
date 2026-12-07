import { matchesUsageModel, usagePacing } from './usage-pacing.js';
import { limitTitle, resetText } from './usage-limits.js';

const RUNTIME_NAMES = {
  codex: 'Codex',
  claude: 'Claude',
  'cursor-agent': 'Cursor',
  antigravity: 'Antigravity',
  'opencode-go': 'OpenCode Go',
  'opencode-zen': 'OpenCode Zen',
  openrouter: 'OpenRouter',
};

const MENTION_ALIASES = {
  codex: 'codex',
  claude: 'claude',
  cursor: 'cursor-agent',
  'cursor-agent': 'cursor-agent',
  antigravity: 'antigravity',
  'opencode-go': 'opencode-go',
  'opencode-zen': 'opencode-zen',
  openrouter: 'openrouter',
};

const MODEL_WEIGHTS = [
  [/\bfable\b/i, 3.6],
  [/\bastra\b/i, 3.0],
  [/\bopus\b/i, 2.4],
  [/\bneon\b/i, 2.2],
  [/\bargon\b/i, 1.7],
  [/\bgemini.*\bpro\b/i, 1.7],
  [/\bgrok\b/i, 1.5],
  [/\bterra\b/i, 1.4],
  [/\bsonnet\b/i, 1.15],
  [/\bsol\b/i, 1.1],
  [/\bcomposer\b/i, 1.0],
  [/\bhaiku\b/i, 0.45],
  [/\bflash\b/i, 0.45],
  [/\bhydrogen\b/i, 0.5],
  [/\bluna\b/i, 0.5],
  [/\bmini\b/i, 0.5],
];

const EFFORT_MULTIPLIERS = {
  none: 0.65,
  minimal: 0.7,
  low: 0.75,
  medium: 1.0,
  high: 1.45,
  xhigh: 1.75,
  max: 2.0,
};

const SYNTHESIS_FAMILIES = [
  /\bfable\b/i, /\bastra\b/i, /\bneon\b/i, /\bargon\b/i, /\bhydrogen\b/i, /\bopus\b/i, /\bgemini.*\bpro\b/i,
  /\bterra\b/i, /\bgrok\b/i, /\bcomposer\b/i, /\bsol\b/i,
  /\bsonnet\b/i, /\bflash\b/i, /\bluna\b/i, /\bhaiku\b/i,
];
const SYNTHESIS_EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const GENERIC_CODEX_TOKENS = new Set(['codex', 'gpt', 'openai', 'limit', 'usage']);

function parseCursorModel(id) {
  const value = String(id || '');
  const fast = /-fast$/i.test(value);
  const withoutFast = fast ? value.slice(0, -5) : value;
  const match = withoutFast.match(/-(low|medium|high|xhigh|max)$/i);
  return {
    base: match ? withoutFast.slice(0, -match[0].length) : withoutFast,
    effort: match ? match[1].toLowerCase() : '',
    fast,
  };
}

function synthesisRank(model) {
  const family = SYNTHESIS_FAMILIES.findIndex(pattern => pattern.test(`${model.id} ${model.label || ''}`));
  return family < 0 ? 0 : SYNTHESIS_FAMILIES.length - family;
}

function compareSynthesisModels(a, b) {
  const family = synthesisRank(b) - synthesisRank(a);
  if (family) return family;
  if (!synthesisRank(a)) return 0;
  const av = parseCursorModel(a.id);
  const bv = parseCursorModel(b.id);
  return bv.base.localeCompare(av.base, 'en', { numeric: true })
    || SYNTHESIS_EFFORTS.indexOf(bv.effort) - SYNTHESIS_EFFORTS.indexOf(av.effort)
    || Number(av.fast) - Number(bv.fast);
}

// Strongest providers first. Compare and Synthesize default to the top few instead of every provider.
export const DEFAULT_PROVIDER_PRIORITY = ['claude', 'codex', 'antigravity', 'cursor-agent', 'opencode-go', 'opencode-zen', 'openrouter'];
export const DEFAULT_PROVIDER_LIMIT = 3;
export function topProviderIds(ids = [], limit = DEFAULT_PROVIDER_LIMIT) {
  const rank = id => { const i = DEFAULT_PROVIDER_PRIORITY.indexOf(id); return i < 0 ? DEFAULT_PROVIDER_PRIORITY.length : i; };
  const keep = new Set([...ids].sort((a, b) => rank(a) - rank(b)).slice(0, limit));
  return ids.filter(id => keep.has(id));
}

// Mirrors src/synthesis-models.js on the client so Synthesize forecasts reflect real participants & Claude 2× pass.
export function selectSynthesisForecastParticipants(runtimes = [], catalogs = {}, { worktrees = false, projectAgents = null, limit = Infinity } = {}) {
  const allowed = Array.isArray(projectAgents) ? new Set(projectAgents) : null;
  const eligible = (runtimes || []).filter(runtime => runtime?.enabled && (!worktrees || !allowed || allowed.has(runtime.id)));
  const keep = new Set(topProviderIds(eligible.map(runtime => runtime.id), limit));
  const enabled = eligible.filter(runtime => keep.has(runtime.id));
  const participants = enabled.map(runtime => {
    let candidates = (catalogs?.[runtime.id] || []).filter(model => model?.id && !/^(auto|default)$/i.test(model.id));
    if (runtime.id === 'cursor-agent') {
      candidates = candidates.filter(model => /\bgrok\b/i.test(`${model.id} ${model.label || ''}`));
    }
    const best = [...candidates].sort(compareSynthesisModels)[0];
    return {
      runtimeId: runtime.id,
      name: runtime.name || RUNTIME_NAMES[runtime.id] || runtime.id,
      model: best?.id || runtime.model || '',
      modelLabel: best?.label || best?.id || runtime.model || 'Best available',
      effort: '',
    };
  });
  const synthesizer = participants.find(item => item.runtimeId === 'claude') || participants[0] || null;
  return { participants, synthesizerId: synthesizer?.runtimeId || null };
}

export function forecastWindowApplies(runtimeId, model, window) {
  const id = String(window?.id || '').toLowerCase();
  const label = String(window?.label || '').toLowerCase();
  const bucket = String(window?.bucket || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  if (runtimeId === 'claude') {
    const text = `${id} ${label}`;
    if (/\bcowork\b/.test(text)) return false;
    const family = text.match(/\b(opus|sonnet|haiku|fable)\b/)?.[1];
    return !family || !m || m.includes(family);
  }
  if (runtimeId === 'cursor-agent') {
    if (!m) return true;
    const isApiPool = id === 'api' || id === 'apipercentused' || label.includes('api models');
    const isAutoPool = id === 'auto' || id === 'autopercentused' || label.includes('monthly auto');
    const usesIncludedPool = /(?:^|[^a-z])(?:grok|composer|auto)(?:[^a-z]|$)/i.test(m);
    if (usesIncludedPool && isApiPool) return false;
    if (!usesIncludedPool && isAutoPool) return false;
    return true;
  }
  if (runtimeId === 'antigravity' || runtimeId === 'antigravity-cli') {
    if (!m) return true;
    if (id.startsWith('3p-') || (bucket.includes('claude') && bucket.includes('gpt'))) return /claude|opus|sonnet|haiku|fable|gpt|codex/.test(m);
    if (id.startsWith('claude-') || bucket === 'claude') return /claude|opus|sonnet|haiku|fable/.test(m);
    if (id.startsWith('gpt-') || bucket === 'gpt') return /gpt|codex/.test(m);
    const tierMatch = id.match(/^gemini-(argon|carbon|neon|hydrogen)\b/) || bucket.match(/\b(argon|carbon|neon|hydrogen)\b/);
    if (tierMatch) return m.includes(tierMatch[1]);
    if (id.startsWith('gemini') || bucket.includes('gemini')) return m.includes('gemini') || /neon|argon|hydrogen|flash|pro/.test(m);
    return true;
  }
  if (runtimeId === 'codex') {
    if (!m || !bucket || bucket === 'codex' || id.startsWith('codex-')) return true;
    const tokens = bucket.split(/[^a-z0-9.]+/).filter(token => token && !GENERIC_CODEX_TOKENS.has(token));
    return !tokens.length || tokens.every(token => m.includes(token));
  }
  // Other providers scope a window to models by ID when it does not cover the whole agent.
  return Boolean(window) && matchesUsageModel(window, model);
}

export function windowDurationMinutes(window) {
  if (Number.isFinite(window?.windowDurationMins) && window.windowDurationMins > 0) return window.windowDurationMins;
  const label = String(window?.label || '').toLowerCase();
  const interval = label.match(/^(\d+(?:\.\d+)?)-(hour|minute)$/);
  if (interval) return Number(interval[1]) * (interval[2] === 'hour' ? 60 : 1);
  if (label.includes('weekly')) return 10080;
  if (label.includes('monthly')) return 43200;
  if (label.includes('daily') || label.includes('24-hour')) return 1440;
  return 300;
}

function durationScale(minutes) {
  if (minutes <= 360) return 1.0;
  if (minutes <= 1440) return 0.45;
  if (minutes <= 10080) return 0.14;
  return 0.075;
}

export function modelBurnWeight(runtimeId, model = '') {
  const text = String(model || '');
  for (const [pattern, weight] of MODEL_WEIGHTS) {
    if (pattern.test(text)) return weight;
  }
  if (runtimeId === 'claude') return 1.5;
  if (runtimeId === 'codex') return 1.25;
  if (runtimeId === 'cursor-agent') return 1.2;
  if (runtimeId === 'antigravity') return 1.3;
  return 1.2;
}

function effortMultiplier(runtimeId, model = '', effort = '') {
  const key = String(effort || '').toLowerCase() || (runtimeId === 'cursor-agent' ? parseCursorModel(model).effort : '');
  const fastBonus = runtimeId === 'cursor-agent' && parseCursorModel(model).fast ? 1.25 : 1.0;
  return (EFFORT_MULTIPLIERS[key] ?? 1.0) * fastBonus;
}

function parseDraftMentions(text = '') {
  const ids = new Set();
  let all = false;
  for (const [, raw] of String(text || '').matchAll(/(?<![\w@.])@([a-z][a-z-]*)/gi)) {
    const key = raw.toLowerCase();
    if (key === 'all') all = true;
    else if (MENTION_ALIASES[key]) ids.add(MENTION_ALIASES[key]);
  }
  return { all, ids };
}

function findPlanAgent(planUsage, runtimeId) {
  if (!Array.isArray(planUsage)) return null;
  const direct = planUsage.find(item => item?.runtimeId === runtimeId);
  if (direct?.windows?.length) return direct;
  if (runtimeId === 'antigravity') {
    const cli = planUsage.find(item => item?.runtimeId === 'antigravity-cli');
    if (cli?.windows?.length) return cli;
  }
  return direct || null;
}

function historicalCallCost(tokenAnalytics, runtimeId, model = '') {
  const period = tokenAnalytics?.periods?.['30'] || tokenAnalytics?.periods?.all;
  if (!period) return null;
  const provider = period.providers?.find(item => item.runtimeId === runtimeId);
  if (!provider || !provider.calls) return null;
  if (model) {
    const exact = provider.models?.find(item => item.model === model && item.calls > 0 && item.unknownCosts < item.records);
    if (exact && Number.isFinite(exact.costUsd) && exact.costUsd > 0) return exact.costUsd / exact.calls;
  }
  if (provider.unknownCosts < provider.records && Number.isFinite(provider.costUsd) && provider.costUsd > 0) {
    return provider.costUsd / provider.calls;
  }
  return null;
}

export function formatForecastPercent(value) {
  if (!Number.isFinite(value) || value <= 0) return '0%';
  if (value < 0.5) return '<0.5%';
  if (value < 5) return `~${Math.round(value * 10) / 10}%`;
  return `~${Math.round(value)}%`;
}

export function formatForecastRange(minVal, maxVal) {
  if (!Number.isFinite(minVal)) return '';
  if (!Number.isFinite(maxVal) || Math.abs(maxVal - minVal) < 0.4) return formatForecastPercent(minVal);
  const fmt = v => (v < 0.5 ? '<0.5' : v < 5 ? String(Math.round(v * 10) / 10) : String(Math.round(v)));
  const a = fmt(minVal);
  const b = fmt(maxVal);
  return a === b ? `~${a}%` : `~${a}–${b}%`;
}

export function shortWindowLabel(window, providerName = '') {
  const raw = String(window?.label || '').trim();
  if (!raw) return 'window';
  const lower = raw.toLowerCase();
  if (lower === '5-hour') return '5-hour';
  if (lower === 'weekly') return 'weekly';
  if (lower === 'monthly included') return 'monthly';
  if (lower === 'monthly auto') return 'monthly Auto';
  if (lower === 'monthly api models') return 'monthly API';
  if (lower === 'monthly requests') return 'monthly';
  if (lower === 'monthly shared pool') return 'shared pool';
  const title = limitTitle(window, providerName);
  return title.length <= 20 ? title.toLowerCase() : raw.toLowerCase();
}

function calibratedEstimate(priorPercent, units, runtimeId, windowId, calibration) {
  const entry = calibration?.[`${runtimeId}:${windowId}`];
  if (!entry || !Number.isFinite(entry.avgPercentPerUnit) || entry.avgPercentPerUnit <= 0 || !Number.isFinite(entry.samples) || entry.samples <= 0) {
    return { percent: priorPercent, calibratedSamples: 0 };
  }
  const observed = units * entry.avgPercentPerUnit;
  const weight = Math.min(0.85, entry.samples / (entry.samples + 2));
  const blended = priorPercent * (1 - weight) + observed * weight;
  return { percent: Math.max(0.1, Math.min(100, blended)), calibratedSamples: entry.samples };
}

function evaluateWindow(window, { runtimeId, providerName, units, minUnits, maxUnits, stale, calibration, now }) {
  const mins = windowDurationMinutes(window);
  const scale = durationScale(mins);
  const prior = Math.max(0.1, Math.min(100, units * scale));
  const priorMin = Math.max(0.1, Math.min(100, minUnits * scale));
  const priorMax = Math.max(0.1, Math.min(100, maxUnits * scale));
  const { percent, calibratedSamples } = calibratedEstimate(prior, units, runtimeId, window.id, calibration);
  const minEst = calibratedEstimate(priorMin, minUnits, runtimeId, window.id, calibration).percent;
  const maxEst = calibratedEstimate(priorMax, maxUnits, runtimeId, window.id, calibration).percent;

  const rejected = window.limitStatus === 'rejected';
  const currentPercent = Number.isFinite(window.usedPercent) ? Math.max(0, Math.min(100, window.usedPercent)) : rejected ? 100 : null;
  const exhausted = rejected || (currentPercent !== null && currentPercent >= 98);
  const projectedPercent = currentPercent === null ? null : Math.min(100, currentPercent + percent);
  const projectedMaxPercent = currentPercent === null ? null : Math.min(100, currentPercent + maxEst);
  const remainingAfter = projectedPercent === null ? null : Math.max(0, 100 - projectedPercent);
  const pace = stale ? null : usagePacing(window, now);
  const paceAfter = pace && projectedPercent !== null ? projectedPercent - pace.elapsedPercent : null;

  let level = 'ok';
  let reason = '';
  if (exhausted) {
    level = 'danger';
    reason = 'Limit reached';
  } else if ((projectedPercent !== null && projectedPercent >= 95) || (projectedMaxPercent !== null && projectedMaxPercent >= 98)) {
    level = 'danger';
    reason = 'May hit limit';
  } else if (
    (projectedPercent !== null && projectedPercent >= 80)
    || percent >= 10
    || (pace && pace.difference >= 15)
    || (pace && pace.difference < 1 && paceAfter !== null && paceAfter >= 3)
  ) {
    level = 'caution';
    if (projectedPercent !== null && projectedPercent >= 80) reason = `${Math.round(remainingAfter)}% left after`;
    else if (pace && pace.difference >= 15) reason = `${Math.round(pace.difference)}% above pace`;
    else if (pace && paceAfter !== null && paceAfter >= 3) reason = 'Pushes above pace';
    else reason = 'High quota burn';
  }

  return {
    id: window.id || '',
    label: window.label || 'Usage',
    shortLabel: shortWindowLabel(window, providerName),
    title: limitTitle(window, providerName),
    bucket: window.bucket || providerName,
    durationMins: mins,
    currentPercent,
    estimatedPercent: percent,
    estimatedMinPercent: minEst,
    estimatedMaxPercent: maxEst,
    projectedPercent,
    projectedMaxPercent,
    remainingAfter,
    exhausted,
    pace,
    paceAfter,
    resetIn: window.resetsAt ? resetText(window.resetsAt, now) : null,
    resetsAt: window.resetsAt || null,
    stale: Boolean(stale),
    calibratedSamples,
    level,
    reason,
  };
}

const LEVEL_RANK = { ok: 0, caution: 1, danger: 2 };

/**
 * Estimates per-provider quota impact and API-equivalent cost before a Compare,
 * Synthesize, Discuss, or Compare-to-Synthesize run.
 */
export function estimateParallelUsage({
  mode = 'ask',
  participants = [],
  synthesizerId = null,
  planUsage = [],
  tokenAnalytics = null,
  draftText = '',
  attachmentCount = 0,
  historyChars = 0,
  worktrees = false,
  webSearch = false,
  calibration = null,
  now = Date.now(),
} = {}) {
  if (!['compare', 'fusion', 'discuss', 'synthesize_compare'].includes(mode)) return null;
  const list = (participants || []).filter(item => item && item.runtimeId);
  if (!list.length) return null;

  const promptChars = String(draftText || '').trim().length;
  const historyWeight = mode === 'discuss' ? 0.5 : mode === 'synthesize_compare' ? 0.6 : 0.35;
  const effectiveChars = promptChars + Math.max(0, attachmentCount) * 3500 + Math.max(0, historyChars) * historyWeight;
  const contextMul = 1 + Math.min(2.0, effectiveChars / 32000);
  const worktreeMul = worktrees ? 2.4 : 1.0;
  const webMul = webSearch ? 1.25 : 1.0;
  const mentions = mode === 'discuss' ? parseDraftMentions(draftText) : { all: false, ids: new Set() };
  const resolvedSynthesizer = synthesizerId || (list.find(p => p.runtimeId === 'claude')?.runtimeId ?? list[0].runtimeId);

  const items = list.map(participant => {
    const runtimeId = participant.runtimeId;
    const name = participant.name || RUNTIME_NAMES[runtimeId] || runtimeId;
    const model = participant.model || '';
    const effort = participant.effort || '';
    const baseWeight = modelBurnWeight(runtimeId, model);
    const effMul = effortMultiplier(runtimeId, model, effort);
    const singleCallUnits = baseWeight * effMul * contextMul * worktreeMul * webMul;

    let calls = 1;
    let minCalls = 1;
    let maxCalls = 1;
    let units = singleCallUnits;
    let minUnits = singleCallUnits;
    let maxUnits = singleCallUnits;
    let roleNote = '';

    if (mode === 'fusion' && runtimeId === resolvedSynthesizer) {
      calls = 2;
      minCalls = 2;
      maxCalls = 2;
      const synthPassUnits = baseWeight * effMul * (contextMul + 0.35 * Math.max(1, list.length));
      units = singleCallUnits + synthPassUnits;
      minUnits = units;
      maxUnits = units;
      roleNote = 'answer + synthesis';
    } else if (mode === 'synthesize_compare') {
      const peerCount = Math.max(2, participant.peerCount || list.length || 2);
      units = baseWeight * effMul * (contextMul + 0.35 * peerCount);
      minUnits = units;
      maxUnits = units;
      roleNote = 'synthesis pass';
    } else if (mode === 'discuss') {
      const mentioned = mentions.all || mentions.ids.has(runtimeId);
      const perAgentCap = Math.max(2, Math.min(4, Math.ceil(8 / Math.max(1, list.length))));
      minCalls = 1;
      calls = mentioned ? 1.5 : 1.2;
      maxCalls = perAgentCap;
      // Non-mentioned agents may pass cheaply; mentioned agents always produce a full reply.
      minUnits = mentioned ? singleCallUnits : singleCallUnits * 0.45;
      units = singleCallUnits * (mentioned ? 1.45 : 1.05);
      maxUnits = singleCallUnits * perAgentCap;
      roleNote = mentioned ? '@mentioned' : 'may reply or pass';
    }

    const agentUsage = findPlanAgent(planUsage, runtimeId);
    const rawWindows = Array.isArray(agentUsage?.windows)
      ? agentUsage.windows.filter(win => win && forecastWindowApplies(runtimeId, model, win))
      : [];
    const windows = rawWindows
      .map(win => evaluateWindow(win, { runtimeId, providerName: name, units, minUnits, maxUnits, stale: Boolean(agentUsage?.stale), calibration, now }))
      .sort((a, b) => (LEVEL_RANK[b.level] - LEVEL_RANK[a.level]) || (a.durationMins - b.durationMins));

    const primaryWindow = windows[0] || null;
    const perCallCost = historicalCallCost(tokenAnalytics, runtimeId, model);
    const estimatedCostUsd = perCallCost !== null ? perCallCost * calls : null;

    return {
      runtimeId,
      name,
      model,
      modelLabel: participant.modelLabel || model || 'Default',
      effort,
      calls,
      minCalls,
      maxCalls,
      units,
      roleNote,
      primaryWindow,
      windows,
      level: primaryWindow?.level || 'ok',
      reason: primaryWindow?.reason || '',
      estimatedCostUsd,
      quotaAvailable: Boolean(primaryWindow),
      quotaSourceNote: runtimeId === 'antigravity' && agentUsage?.runtimeId === 'antigravity-cli' ? 'Based on Antigravity CLI quota' : '',
    };
  });

  let overallLevel = 'ok';
  for (const item of items) {
    if (LEVEL_RANK[item.level] > LEVEL_RANK[overallLevel]) overallLevel = item.level;
  }

  const totalCalls = Math.round(items.reduce((sum, item) => sum + item.calls, 0));
  const maxCalls = items.reduce((sum, item) => sum + item.maxCalls, 0);
  const pricedItems = items.filter(item => item.estimatedCostUsd !== null);
  const totalEstimatedCostUsd = pricedItems.length ? pricedItems.reduce((sum, item) => sum + item.estimatedCostUsd, 0) : null;
  const calibratedCount = items.reduce((sum, item) => sum + (item.primaryWindow?.calibratedSamples || 0), 0);

  // Build concise inline strip text.
  const quotaItems = items.filter(item => item.primaryWindow);
  const dangerous = quotaItems.filter(item => item.level === 'danger');
  let warningText = '';
  if (dangerous.length) {
    const first = dangerous[0];
    const win = first.primaryWindow;
    warningText = win.exhausted
      ? `${first.name} is at its ${win.shortLabel} limit`
      : `${first.name} (${Math.round(win.currentPercent)}% of ${win.shortLabel}) may hit its limit`;
  }

  let summaryParts;
  if (quotaItems.length) {
    summaryParts = quotaItems.map(item => {
      const win = item.primaryWindow;
      const pct = mode === 'discuss'
        ? formatForecastRange(win.estimatedMinPercent, win.estimatedMaxPercent)
        : formatForecastPercent(win.estimatedPercent);
      const mult = item.calls >= 2 && mode === 'fusion' ? ' 2×' : '';
      return `${item.name}${mult} ${pct} ${win.shortLabel}`;
    });
  } else {
    summaryParts = items.map(item => `${item.name}${item.calls >= 2 && mode === 'fusion' ? ' (2×)' : ''}`);
  }

  const prefix = mode === 'discuss'
    ? `Est. 1–${Math.min(8, maxCalls)} replies`
    : mode === 'fusion'
      ? `Est. ${totalCalls} calls`
      : mode === 'synthesize_compare'
        ? 'Est. synthesis'
        : `Est. ${totalCalls} parallel calls`;

  const summaryText = warningText
    ? `${warningText} · ${summaryParts.join(' · ')}`
    : `${prefix}: ${summaryParts.join(' · ')}`;

  return {
    mode,
    totalCalls,
    maxCalls: mode === 'discuss' ? Math.min(8, maxCalls) : totalCalls,
    level: overallLevel,
    warningText,
    summaryText,
    totalEstimatedCostUsd,
    calibratedCount,
    hasQuotaData: quotaItems.length > 0,
    items,
  };
}

/**
 * Updates rolling per-(provider, window) burn calibration from observed before/after planUsage snapshots.
 * Ignores stale reads, window resets, negative deltas, or implausible spikes.
 */
export function recordQuotaObservation(calibration = {}, beforePlanUsage = [], afterPlanUsage = [], runMeta = {}, now = Date.now()) {
  const next = calibration && typeof calibration === 'object' ? { ...calibration } : {};
  const agents = Array.isArray(runMeta?.agents) ? runMeta.agents : [];
  if (!agents.length || !Array.isArray(beforePlanUsage) || !Array.isArray(afterPlanUsage)) return next;

  for (const agent of agents) {
    if (!agent?.runtimeId || !Number.isFinite(agent.units) || agent.units <= 0) continue;
    const before = findPlanAgent(beforePlanUsage, agent.runtimeId);
    const after = findPlanAgent(afterPlanUsage, agent.runtimeId);
    if (!before || !after || before.stale || after.stale) continue;
    for (const afterWin of after.windows || []) {
      if (!afterWin?.id || !forecastWindowApplies(agent.runtimeId, agent.model, afterWin)) continue;
      const beforeWin = (before.windows || []).find(w => w?.id === afterWin.id);
      if (!beforeWin) continue;
      if (!Number.isFinite(beforeWin.usedPercent) || !Number.isFinite(afterWin.usedPercent)) continue;
      // Skip if the quota window reset between snapshots.
      if (beforeWin.resetsAt && afterWin.resetsAt && beforeWin.resetsAt !== afterWin.resetsAt) continue;
      const delta = afterWin.usedPercent - beforeWin.usedPercent;
      if (!Number.isFinite(delta) || delta <= 0 || delta > 50) continue;
      const key = `${agent.runtimeId}:${afterWin.id}`;
      const observedRate = delta / agent.units;
      if (!Number.isFinite(observedRate) || observedRate <= 0 || observedRate > 40) continue;
      const prev = next[key];
      const samples = Math.min(20, (prev?.samples || 0) + 1);
      const alpha = samples === 1 ? 1 : 0.35;
      const avgPercentPerUnit = prev && Number.isFinite(prev.avgPercentPerUnit)
        ? prev.avgPercentPerUnit * (1 - alpha) + observedRate * alpha
        : observedRate;
      next[key] = { samples, avgPercentPerUnit: Math.round(avgPercentPerUnit * 1000) / 1000, updatedAt: now };
    }
  }
  return next;
}
