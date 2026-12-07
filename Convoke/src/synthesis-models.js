import { validModelId, parseCursorVariant } from './models.js';

// Capability policy, with the user's Gemini preference Neon > Argon > Hydrogen. Catalog order breaks ties
// for unfamiliar families; only IDs advertised by the provider are eligible.
const FAMILIES = [
  /\bfable\b/i, /\bastra\b/i, /\bneon\b/i, /\bargon\b/i, /\bhydrogen\b/i, /\bopus\b/i, /\bgemini.*\bpro\b/i,
  /\bterra\b/i, /\bgrok\b/i, /\bcomposer\b/i, /\bsol\b/i,
  /\bsonnet\b/i, /\bflash\b/i, /\bluna\b/i, /\bhaiku\b/i,
];
const EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
function rank(model) {
  const family = FAMILIES.findIndex(pattern => pattern.test(`${model.id} ${model.label || ''}`));
  return family < 0 ? 0 : FAMILIES.length - family;
}
function compareModels(a, b) {
  const family = rank(b) - rank(a);
  if (family) return family;
  if (!rank(a)) return 0;
  const av = parseCursorVariant(a.id), bv = parseCursorVariant(b.id);
  return bv.base.localeCompare(av.base, 'en', { numeric: true })
    || EFFORTS.indexOf(bv.effort) - EFFORTS.indexOf(av.effort)
    || Number(av.fast) - Number(bv.fast);
}

// The strongest advertised model, by the same policy. Automatic aliases are never chosen.
export function rankModels(models) {
  return [...models].filter(model => model.id && validModelId(model.id) && !/^(auto|default)$/i.test(model.id)).sort(compareModels);
}
export const bestModel = models => rankModels(models)[0] || null;

// Only explicit capacity/access failures permit automatic fallback. Network,
// cancellation, tool and other unexpected failures still require a retry.
export function synthesisUnavailable(error) {
  const code = String(error?.code || '');
  const message = typeof error === 'string' ? error : error?.message || '';
  return /^(?:429|rate_limit_error|rate_limit_exceeded|insufficient_quota|resource_exhausted|model_not_found)$/i.test(code)
    || /\b(?:quota|credits?|usage limit|rate limit|resource_exhausted|insufficient_quota)\b.*\b(?:exhausted|exceeded|reached|depleted|insufficient|out of|limit|unavailable|too low|left)\b|\b(?:out of|insufficient|exhausted)\s+(?:\w+\s+){0,2}(?:credits?|quota)\b|\b(?:hit|reached) your limit\b|\btoo many requests\b|\bmodel\b.*\b(?:not available|not found|not supported|access denied)\b/i.test(message);
}

export function synthesisCandidates(runtime, catalogs) {
  let models = rankModels(catalogs[runtime.id] || []);
  if (runtime.id === 'cursor-agent') models = models.filter(model => /\bgrok\b/i.test(`${model.id} ${model.label || ''}`));
  return models.map(model => ({ ...runtime, model: model.id }));
}

// Compare and Synthesize default to the strongest few providers rather than every enabled one.
export const DEFAULT_PROVIDER_PRIORITY = ['claude', 'codex', 'antigravity', 'cursor-agent', 'opencode-go', 'opencode-zen', 'openrouter'];
export function topProviders(runtimes, limit = 3) {
  const rank = runtime => { const i = DEFAULT_PROVIDER_PRIORITY.indexOf(runtime.id); return i < 0 ? DEFAULT_PROVIDER_PRIORITY.length : i; };
  const keep = new Set([...runtimes].sort((a, b) => rank(a) - rank(b)).slice(0, limit));
  return runtimes.filter(runtime => keep.has(runtime));
}

export function selectSynthesisModels(runtimes, catalogs) {
  const participants = runtimes.filter(runtime => runtime.enabled !== false).map(runtime => {
    let candidates = (catalogs[runtime.id] || []).filter(model => model.id && validModelId(model.id) && !/^(auto|default)$/i.test(model.id));
    if (runtime.id === 'cursor-agent') {
      candidates = candidates.filter(model => /\bgrok\b/i.test(`${model.id} ${model.label || ''}`));
      if (!candidates.length) throw new Error('Cannot choose the best Cursor Grok model: no Grok model is available. Refresh models or check sign-in in Settings.');
    }
    const best = [...candidates].sort(compareModels)[0];
    if (!best) throw new Error(`Cannot choose the best ${runtime.name} model: no model catalog is available. Refresh models or check sign-in in Settings.`);
    return { ...runtime, model: best.id };
  });
  const synthesizer = participants.find(runtime => runtime.id === 'claude') || participants[0];
  return { participants, synthesizer };
}
