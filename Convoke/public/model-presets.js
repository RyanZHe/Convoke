import { matchesUsageModel, usagePacing } from './usage-pacing.js';

// Resolve presets only against installed agents and discovered model IDs.
// A pattern takes its first match in catalog order, so OpenCode and OpenRouter entries name one model each.
// Their tiers rise with Artificial Analysis intelligence scores: a higher tier never picks a weaker model.
export const MODEL_PRESETS = [
  { label: 'Light', effort: 'low', description: 'For quick questions and everyday tasks.', models: [
    ['codex', /sol/i], ['claude', /haiku/i], ['cursor-agent', /composer/i],
    ['opencode-go', /deepseek-v4\.1-flash/i], ['openrouter', /ernie-5\.5-flash/i], ['opencode-zen', /muse-ember/i],
    // Paid fallback once OpenRouter's daily free requests run out.
    ['openrouter', /deepseek-v4\.1-flash/i],
  ] },
  { label: 'Standard', effort: 'medium', description: 'A balance of reasoning and usage.', models: [
    ['claude', /opus/i], ['codex', /sol/i], ['claude', /sonnet/i], ['cursor-agent', /grok/i],
    ['opencode-go', /step-5/i], ['opencode-zen', /muse-spark-1\.3/i], ['openrouter', /step-5/i],
  ] },
  { label: 'High', effort: 'high', description: 'More thinking for complex tasks. Higher usage.', models: [
    ['codex', /astra/i], ['claude', /opus/i], ['cursor-agent', /grok/i],
    ['opencode-go', /qwen4-max/i], ['opencode-zen', /muse-wonder/i], ['openrouter', /qwen4-max/i],
  ] },
  { label: 'Ultra', effort: 'max', description: 'Maximum thinking for thorough answers. Highest usage.', models: [
    ['claude', /fable/i], ['codex', /astra/i], ['claude', /opus/i], ['cursor-agent', /grok/i],
    ['opencode-go', /kimi-k3\.1-pro/i], ['opencode-zen', /muse-wonder/i], ['openrouter', /kimi-k3\.1-pro/i],
  ] },
];

// Auto mode: which preset a prompt deserves, as an index into MODEL_PRESETS (0 Light … 3 Ultra).
export function routePrompt(text) {
  const prompt = text.trim();
  const words = prompt ? prompt.split(/\s+/).length : 0;
  let level = words < 25 ? 0 : words < 150 ? 1 : 2;
  // Code, stack traces, and file names need more than a quick answer.
  if (/```|^\s+at \S.*:\d+|\b[\w-]+\.(js|ts|tsx|py|go|rs|java|cs|cpp|css|html|json|sql)\b/m.test(prompt)) level = Math.max(level, 1);
  if (/\b(prove|proof|architect\w*|design|refactor\w*|debug\w*|root cause|trade-?offs?|step[- ]by[- ]step|optimi[sz]\w*|migrat\w*|audit\w*|analy[sz]\w*|strategy)\b/i.test(prompt)) level = Math.max(level, 2);
  // Ultra is the costliest preset, so it takes an explicit request for depth on top of a hard task.
  if (/\b(thorough(ly)?|exhaustive(ly)?|comprehensive(ly)?|rigorous(ly)?|in[- ]depth|deep dive)\b/i.test(prompt)) level = level >= 2 ? 3 : 2;
  return level;
}

// The preset Auto sends with: the routed one, or the nearest available (cheaper on a tie). Null when none resolve.
export function routePreset(presets, text, route = routePrompt) {
  const want = route(text);
  return [...presets.keys()].sort((a, b) => Math.abs(a - want) - Math.abs(b - want) || a - b).map(index => presets[index]).find(Boolean) || null;
}

// Models Auto skips for now, as { runtimeId, model }. A blank model covers the whole agent.
const blockedAgent = (blocked, runtimeId) => Array.isArray(blocked) && blocked.some(item => item?.runtimeId === runtimeId && !item.model);
const blockedModel = (blocked, runtimeId, model) => Array.isArray(blocked) && blocked.some(item => item?.runtimeId === runtimeId && (!item.model || item.model === model));
// The model that answered the conversation's last Auto message.
const isPrevious = (previous, runtimeId, model) => Boolean(previous && previous.runtimeId === runtimeId && (previous.model || '') === (model || ''));
// Staying on the current model keeps the agent's context and style. Another model has to be clearly better:
// about three intelligence points on a quality-heavy category, or two preference ranks within a preset.
const STICKY_BONUS = 0.1;
const PRESET_STICKY_BONUS = 0.24;

// Auto failover: a model that just failed is skipped for a while. A second failure on another model of
// the same agent points at the agent itself (sign-in, plan, or region), so then the whole agent is skipped.
export const AUTO_BLOCK_MS = 30 * 60 * 1000;
export function recordAutoFailure(blocks, runtimeId, model = '', now = Date.now()) {
  const active = activeAutoBlocks(blocks, now);
  const agentFailing = active.some(block => block.runtimeId === runtimeId && block.model !== (model || ''));
  return [...active, { runtimeId, model: agentFailing ? '' : model || '', until: now + AUTO_BLOCK_MS }];
}
export function activeAutoBlocks(blocks, now = Date.now()) {
  return (Array.isArray(blocks) ? blocks : []).filter(block => block?.runtimeId && block.until > now);
}

export function resolveModelPresets(runtimes, catalogs, { project = false, planUsage = null, now = Date.now(), previous = null, blocked = null } = {}) {
  const enabled = runtimes.filter(runtime => runtime.enabled
    && (!project || (runtime.capabilities?.projectRead ?? ['codex', 'claude'].includes(runtime.id)))
    && !(Array.isArray(runtime.allowedModels) && runtime.allowedModels.length === 0)
    && !blockedAgent(blocked, runtime.id));
  const hasUsage = Array.isArray(planUsage) && planUsage.length > 0;
  const paceCache = hasUsage ? new Map() : null;
  return MODEL_PRESETS.map((preset, presetIndex) => {
    const matches = [];
    for (const [rank, [id, pattern]] of preset.models.entries()) {
      if (!enabled.some(runtime => runtime.id === id)) continue;
      const candidates = (catalogs[id] || []).filter(model => pattern.test(model.label + ' ' + model.id));
      for (const candidate of candidates) {
        if (id === 'cursor-agent' && (candidate.fast || !(candidate.effort === preset.effort || preset.label === 'Light' && candidate.effort === ''))) continue;
        if (blockedModel(blocked, id, candidate.id)) continue;
        const pacing = hasUsage ? candidatePacing(planUsage, id, candidate.id, now, paceCache) : null;
        if (pacing?.exhausted) continue;
        matches.push({ runtimeId: id, model: candidate.id, effort: THINKING_RUNTIMES.has(id) ? preset.effort : '', pacing, rank });
        break;
      }
    }
    if (matches.length) {
      let chosen = matches[0];
      if ((hasUsage || previous) && matches.length > 1) {
        let bestScore = -Infinity;
        for (const match of matches) {
          const score = -match.rank * 0.12 + pacingAdjustment(match.pacing, presetIndex) + (isPrevious(previous, match.runtimeId, match.model) ? PRESET_STICKY_BONUS : 0);
          if (score > bestScore + 1e-9) { bestScore = score; chosen = match; }
        }
      }
      const fact = pacingFact(chosen.pacing);
      return {
        ...preset,
        runtimeId: chosen.runtimeId,
        model: chosen.model,
        effort: chosen.effort,
        ...(fact ? { description: `${preset.description} (${fact}).` } : {}),
        ...(chosen.pacing ? { pacing: chosen.pacing } : {}),
      };
    }
    // Without a matching catalog family, use an agent's real default and set its thinking level.
    const runtime = ['codex', 'claude', 'antigravity'].map(id => enabled.find(runtime => runtime.id === id)).find(runtime => {
      if (!runtime) return false;
      const fallbackModel = Array.isArray(runtime.allowedModels)
        ? (runtime.model && runtime.allowedModels.includes(runtime.model) ? runtime.model : catalogs[runtime.id]?.[0]?.id || '')
        : (runtime.model || '');
      if (Array.isArray(runtime.allowedModels) && !fallbackModel) return false;
      if (blockedModel(blocked, runtime.id, fallbackModel)) return false;
      if (hasUsage && candidatePacing(planUsage, runtime.id, fallbackModel, now, paceCache)?.exhausted) return false;
      return true;
    });
    if (!runtime) {
      // Give unranked models a Standard fallback. Auto can pick the nearest available tier.
      if (preset.label !== 'Standard') return null;
      for (const id of ['opencode-go', 'opencode-zen', 'openrouter']) {
        if (!enabled.some(agent => agent.id === id)) continue;
        for (const candidate of catalogs[id] || []) {
          if (blockedModel(blocked, id, candidate.id)) continue;
          const pacing = candidatePacing(planUsage, id, candidate.id, now, paceCache);
          if (!pacing?.exhausted) return { ...preset, runtimeId: id, model: candidate.id, effort: '', pacing };
        }
      }
      return null;
    }
    const model = Array.isArray(runtime.allowedModels)
      ? (runtime.model && runtime.allowedModels.includes(runtime.model) ? runtime.model : catalogs[runtime.id]?.[0]?.id || '')
      : (runtime.model || '');
    const pacing = hasUsage ? candidatePacing(planUsage, runtime.id, model, now, paceCache) : null;
    const fact = pacingFact(pacing);
    return {
      ...preset,
      runtimeId: runtime.id,
      model,
      effort: runtime.id === 'antigravity' ? '' : preset.effort,
      ...(fact ? { description: `${preset.description} (${fact}).` } : {}),
      ...(pacing ? { pacing } : {}),
    };
  });
}

// Auto by category of work. The draft is classified locally on every keystroke, then the enabled
// models are ranked on Artificial Analysis scores for that category. Nothing here waits on the network.
// quality / speed / cost are the weights for the category; `score` names the AA score that measures quality.
export const WORK_CATEGORIES = {
  debugging: { label: 'Debugging', score: 'coding', quality: 0.75, speed: 0.15, cost: 0.10 },
  coding: { label: 'Coding', score: 'coding', quality: 0.70, speed: 0.15, cost: 0.15 },
  legal: { label: 'Legal', score: 'legal', quality: 0.75, speed: 0.10, cost: 0.15 },
  health: { label: 'Health', score: 'health', quality: 0.75, speed: 0.10, cost: 0.15 },
  finance: { label: 'Finance', score: 'finance', quality: 0.70, speed: 0.15, cost: 0.15 },
  economics: { label: 'Economics', score: 'economics', quality: 0.65, speed: 0.15, cost: 0.20 },
  strategy: { label: 'Strategy', score: 'strategy', quality: 0.60, speed: 0.20, cost: 0.20 },
  research: { label: 'Research', score: 'intelligence', quality: 0.60, speed: 0.20, cost: 0.20 },
  writing: { label: 'Writing', score: 'intelligence', quality: 0.40, speed: 0.30, cost: 0.30 },
  quick: { label: 'Quick question', score: 'intelligence', quality: 0.20, speed: 0.60, cost: 0.20 },
  general: { label: 'General', score: 'intelligence', quality: 0.50, speed: 0.30, cost: 0.20 },
};

const CODE = /```|^\s+at \S.*:\d+|^\s*File ".*", line \d+|\b[\w-]+\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|cs|cpp|rb|php|swift|css|scss|html|json|ya?ml|toml|sql|sh|ps1)\b|=>|\b(npm|pnpm|yarn|pip|cargo|git|docker|kubectl)\s+[a-z]/m;
const CODING_WORDS = /\b(code|coding|function|method|api|endpoint|compiler?|unit tests?|regex|script|repo|repository|refactor\w*|implement\w*|typescript|javascript|python|rust|golang|sql|css|html|react|node\.?js|frontend|backend|database|pull request|commit|deploy\w*)\b/i;
const FAILURE = /\b(errors?|exceptions?|stack ?trace|traceback|crash\w*|fail(s|ed|ing|ure)?|broken|bug|doesn'?t work|not working|throws?|segfault|panic|regression|root cause|debug\w*)\b|[a-z](Error|Exception)\b|^\s+at \S.*:\d+|^Traceback/im;
// Checked in this order; a domain wins with two different terms, or one in a short prompt.
const DOMAINS = [
  ['legal', /\b(contracts?|clauses?|liabilit\w+|indemnif\w+|lawsuits?|litigation|attorney|lawyer|legal|statutes?|gdpr|copyright|trademark|patents?|nda|terms of service|jurisdiction|plaintiff|defendant)\b/gi],
  ['health', /\b(symptoms?|diagnos\w+|treatment|medication|dosage|clinical|patients?|disease|medical|doctor|physician|therapy|prescription|side effects?|syndrome|infection|vaccines?|surgery|healthcare)\b/gi],
  ['finance', /\b(invoices?|ledger|accounting|tax(es)?|revenue|profit|cash ?flow|balance sheet|ebitda|budget|depreciation|payroll|bookkeeping|valuation|dcf|portfolio|dividends?|accruals?|gaap|ifrs|expenses?)\b/gi],
  ['economics', /\b(inflation|gdp|interest rates?|monetary|fiscal|recession|unemployment|macroeconomic\w*|microeconomic\w*|supply and demand|elasticity|tariffs?|trade deficit|central bank|economy|economics)\b/gi],
  ['strategy', /\b(strategy|strategic|roadmap|okrs?|kpis?|go-to-market|market entry|competitors?|competitive|positioning|process improvement|stakeholders?|business plan|pricing strategy)\b/gi],
];
const RESEARCH = /\b(latest|current|recent|news|research|sources?|cite|citations?|look up|compare|comparison|versus|vs)\b|https?:\/\//i;
const WRITING = /\b(draft|rewrite|reword|proofread|polish|email|letter|essay|blog|article|cover letter|tone|summari[sz]e|translate|paraphrase|tagline|copywriting|headline|bio|speech|story|poem)\b/i;

// Which category the draft belongs to, and how hard it is (0 Light … 3 Ultra, as in routePrompt).
// `previous` is the conversation's last Auto route ({ category, tier }), so short follow-ups keep its level.
export function classifyPrompt(text, { project = false, webSearch = false, previous = null } = {}) {
  const prompt = String(text || '').trim();
  const words = prompt ? prompt.split(/\s+/).length : 0;
  return continueConversation(classifyDraft(prompt, words, { project, webSearch }), words, previous);
}

// A short follow-up ("yes, do it") continues the conversation's work instead of starting a quick question,
// and a short message about the same work keeps the level the conversation reached. Long drafts stand alone.
function continueConversation(classified, words, previous) {
  if (!previous || !WORK_CATEGORIES[previous.category] || !Number.isInteger(previous.tier) || words >= 25) return classified;
  const tier = Math.min(3, Math.max(classified.tier, previous.tier));
  if (classified.category === 'quick') return { category: previous.category, tier, continued: true };
  if (classified.category === previous.category && tier > classified.tier) return { ...classified, tier, continued: true };
  return classified;
}

function classifyDraft(prompt, words, { project, webSearch }) {
  const tier = routePrompt(prompt);
  const code = CODE.test(prompt) || CODING_WORDS.test(prompt);
  // Inside a project folder the agent works on files, so the work is coding unless something is broken.
  if (FAILURE.test(prompt) && (code || project)) return { category: 'debugging', tier };
  if (project || code) return { category: 'coding', tier };
  for (const [category, pattern] of DOMAINS) {
    const hits = new Set((prompt.match(pattern) || []).map(word => word.toLowerCase()));
    if (hits.size >= 2 || (hits.size === 1 && words <= 40)) return { category, tier };
  }
  if (webSearch || RESEARCH.test(prompt)) return { category: 'research', tier };
  if (WRITING.test(prompt)) return { category: 'writing', tier };
  if (words < 25) return { category: 'quick', tier };
  return { category: 'general', tier };
}

const TIER_EFFORTS = ['low', 'medium', 'high', 'max'];
export const THINKING_LEVELS = { codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], claude: ['low', 'medium', 'high', 'xhigh', 'max'] };
const THINKING_RUNTIMES = new Set(['codex', 'claude']);
export const isFreeRoute = (runtimeId, model) => runtimeId === 'openrouter' && /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(model);
const known = value => value !== null && value !== undefined;
// AA's blended price weights input three times output.
const blendedPrice = entry => known(entry.priceInput) && known(entry.priceOutput) ? (3 * entry.priceInput + entry.priceOutput) / 4 : null;
// The score that measures quality for this category, and its name. Missing domain scores fall back to intelligence.
// AA's free tier no longer reports a coding index, so coding work uses the engineering index when it is missing.
function quality(entry, score) {
  if (score === 'coding' && !known(entry.coding) && known(entry.domains?.engineering)) return { name: 'engineering', value: entry.domains.engineering };
  const value = score === 'intelligence' ? null : score === 'coding' ? entry.coding : entry.domains?.[score];
  return known(value) ? { name: score, value } : { name: 'intelligence', value: entry.intelligence };
}
// Scale values across the candidates to 0–1. Unknown values sit in the middle.
// minSpan keeps small score gaps between close frontier models from outweighing quota pacing.
function normalizer(values, minSpan = 0) {
  const present = values.filter(known);
  const min = Math.min(...present), max = Math.max(...present);
  const span = Math.max(max - min, minSpan);
  return value => !known(value) ? 0.5 : max === min ? 1 : (value - min) / span;
}

const GENERIC_CODEX_TOKENS = new Set(['codex', 'gpt', 'openai', 'limit', 'usage']);
function windowApplies(runtimeId, model, window) {
  const id = String(window.id || '').toLowerCase();
  const label = String(window.label || '').toLowerCase();
  const bucket = String(window.bucket || '').toLowerCase();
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
  if (runtimeId === 'antigravity') {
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
  return matchesUsageModel(window, model);
}

const PACE_WEIGHTS = [0.35, 0.28, 0.20, 0.12];
function pacingAdjustment(pacing, tier) {
  if (!pacing || !Number.isFinite(pacing.pressure)) return 0;
  const weight = PACE_WEIGHTS[tier] ?? PACE_WEIGHTS[1];
  const p = pacing.pressure;
  return p > 0 ? -weight * Math.min(1, p / 50) : weight * 0.6 * Math.min(1, -p / 50);
}
function pacingFact(pacing) {
  if (!pacing) return '';
  if (pacing.difference !== null) {
    const delta = Math.round(Math.abs(pacing.difference));
    return delta < 1 ? `on ${pacing.label} pace` : `${delta}% ${pacing.difference > 0 ? 'above' : 'below'} ${pacing.label} pace`;
  }
  if (pacing.usedPercent !== null && pacing.usedPercent > 80) {
    const label = /quota$/i.test(pacing.label) ? pacing.label : `${pacing.label} quota`;
    return `${Math.round(100 - pacing.usedPercent)}% ${label} left`;
  }
  return '';
}

// Summarizes the most constrained applicable quota window for a provider/model candidate.
export function candidatePacing(planUsage, runtimeId, model = '', now = Date.now(), paceCache = null) {
  const agent = Array.isArray(planUsage) ? planUsage.find(item => item?.runtimeId === runtimeId) : null;
  if (!agent || agent.stale || !Array.isArray(agent.windows) || !agent.windows.length) return null;
  const windows = agent.windows.filter(window => window && windowApplies(runtimeId, model, window));
  if (!windows.length) return null;
  const cached = window => {
    if (!paceCache) return usagePacing(window, now);
    if (paceCache.has(window)) return paceCache.get(window);
    const result = usagePacing(window, now);
    paceCache.set(window, result);
    return result;
  };
  const rejected = windows.find(window => window.limitStatus === 'rejected' || (Number.isFinite(window.usedPercent) && window.usedPercent >= 98));
  if (rejected) return { exhausted: true, pressure: 100, difference: null, usedPercent: 100, status: 'Exhausted', label: rejected.label || 'Usage' };
  let worst = null;
  for (const window of windows) {
    const pace = cached(window);
    const used = Number.isFinite(window.usedPercent) ? Math.max(0, Math.min(100, window.usedPercent)) : null;
    if (!pace && used === null) continue;
    // Untouched 0% windows without a reset timer stay neutral; high unpaced usage still adds pressure.
    const diff = pace ? pace.difference : (used > 50 ? used - 50 : 0);
    const nearLimit = used !== null && used > 80 ? (used - 80) * 2.5 : -Infinity;
    const pressure = Math.max(-100, Math.min(100, Math.max(diff, nearLimit)));
    if (!worst || pressure > worst.pressure) {
      worst = {
        exhausted: false,
        pressure,
        difference: pace ? pace.difference : null,
        usedPercent: used,
        status: pace ? pace.status : (used !== null && used > 80 ? 'Low quota' : 'On pace'),
        label: window.label || 'Usage',
      };
    }
  }
  return worst;
}

// One choice per catalog model that has scores. Cursor encodes thinking level in the model ID, so pick
// its variant for the tier; Codex and Claude take the tier's thinking level directly.
function candidatesFor(runtime, catalog, scores, tier) {
  if (!scores) return [];
  const effort = TIER_EFFORTS[tier];
  if (runtime.id !== 'cursor-agent') return catalog.filter(model => scores[model.id]).map(model => ({ runtimeId: runtime.id, model: model.id, effort: THINKING_RUNTIMES.has(runtime.id) ? effort : '', entry: scores[model.id] }));
  const groups = new Map();
  for (const model of catalog) if (scores[model.id] && !model.fast) groups.set(model.base || model.id, [...(groups.get(model.base || model.id) || []), model]);
  return [...groups.values()].map(variants => {
    const model = variants.find(item => item.effort === effort) || variants.find(item => !item.effort) || variants[0];
    return { runtimeId: runtime.id, model: model.id, effort: '', entry: scores[model.id] };
  });
}

const candidatePrice = item => isFreeRoute(item.runtimeId, item.model) ? 0 : blendedPrice(item.entry);

function routineCodingChoice(candidates, previous) {
  // Compare scores on the same index. Prefer a coding index when available.
  const metric = candidates.some(item => known(item.entry.coding)) ? 'coding' : 'engineering';
  const scoreOf = item => metric === 'coding' ? item.entry.coding : item.entry.domains?.engineering;
  const strongest = Math.max(...candidates.map(scoreOf).filter(Number.isFinite));
  const floor = strongest * 0.9;
  const shortlist = candidates.filter(item => Number.isFinite(scoreOf(item)) && scoreOf(item) >= floor);
  if (!shortlist.length) return null;
  // Protect a scarce subscription window first. Within that group prefer a
  // known lower price, then conversation continuity and benchmark strength.
  const scarce = item => Number((item.pacing?.pressure ?? 0) >= 25);
  const costOf = item => candidatePrice(item) ?? Infinity;
  const sticky = item => Number(isPrevious(previous, item.runtimeId, item.model));
  const best = shortlist.sort((a, b) => scarce(a) - scarce(b) || costOf(a) - costOf(b)
    || sticky(b) - sticky(a) || scoreOf(b) - scoreOf(a))[0];
  return { best, explanation: ` Routine coding used a ${metric} score floor of ${Number(floor.toFixed(2))} (90% of the best eligible score), then quota and price.` };
}

function weightedChoice(candidates, profile, tier, previous) {
  // Harder work leans on quality; light work leans on speed and price.
  const shift = (tier - 1) * 0.1;
  const weights = { quality: Math.max(0.05, profile.quality + shift), speed: Math.max(0, profile.speed - shift / 2), cost: Math.max(0, profile.cost - shift / 2) };
  const qualities = candidates.map(item => quality(item.entry, profile.score).value);
  const maxQuality = Math.max(0, ...qualities.filter(known));
  const q = normalizer(qualities, maxQuality > 1 ? 20 : 0.2);
  const tps = normalizer(candidates.map(item => item.entry.outputSpeed));
  const wait = normalizer(candidates.map(item => item.entry.firstToken));
  const price = normalizer(candidates.map(candidatePrice));
  let best = null;
  for (const item of candidates) {
    const speed = (tps(item.entry.outputSpeed) + 1 - wait(item.entry.firstToken)) / 2;
    const value = weights.quality * q(quality(item.entry, profile.score).value) + weights.speed * speed - weights.cost * price(candidatePrice(item)) + pacingAdjustment(item.pacing, tier)
      + (isPrevious(previous, item.runtimeId, item.model) ? STICKY_BONUS : 0);
    if (!best || value > best.value + 1e-9) best = { ...item, value };
  }
  return best;
}

// The model Auto sends this draft to, or null when no usable model has scores (Auto then uses presets).
// `exhausted` lists agents whose plan limit is reached; `planUsage` supplies per-window quota pacing.
// `minTier` raises the difficulty floor (0 Light … 3 Ultra) for work known to be harder than its text suggests.
// `previous` is the conversation's last Auto route ({ category, tier, runtimeId, model }); `blocked` lists models
// that just failed, as { runtimeId, model } with a blank model for the whole agent.
export function routeByCategory({ runtimes, catalogs, benchmarks, text, project = false, webSearch = false, webSearchAgents = null, exhausted = [], planUsage = null, now = Date.now(), minTier = 0, previous = null, blocked = null }) {
  if (!benchmarks || !Object.keys(benchmarks).length) return null;
  const classified = classifyPrompt(text, { project, webSearch, previous });
  const { category } = classified;
  const tier = Math.min(3, Math.max(classified.tier, minTier));
  const profile = WORK_CATEGORIES[category];
  const usable = runtimes.filter(runtime => runtime?.enabled
    && !(Array.isArray(runtime.allowedModels) && runtime.allowedModels.length === 0)
    && (!project || (runtime.capabilities?.projectRead ?? ['codex', 'claude'].includes(runtime.id)))
    && (!webSearch || supportsSearch(runtime, webSearchAgents))
    && !exhausted.includes(runtime.id)
    && !blockedAgent(blocked, runtime.id));
  const hasUsage = Array.isArray(planUsage) && planUsage.length > 0;
  const paceCache = hasUsage ? new Map() : null;
  const candidates = usable
    .flatMap(runtime => candidatesFor(runtime, catalogs[runtime.id] || [], benchmarks[runtime.id], tier))
    .filter(item => !blockedModel(blocked, item.runtimeId, item.model))
    .map(item => ({ ...item, pacing: hasUsage ? candidatePacing(planUsage, item.runtimeId, item.model, now, paceCache) : null }))
    .filter(item => !item.pacing?.exhausted);
  if (!candidates.length) return null;
  const routine = category === 'coding' && tier <= 1 ? routineCodingChoice(candidates, previous) : null;
  const best = routine?.best ?? weightedChoice(candidates, profile, tier, previous);
  const { entry } = best;
  const score = quality(entry, profile.score);
  const cost = candidatePrice(best);
  const facts = [
    `${score.name} score ${Math.round(score.value)}`,
    entry.outputSpeed ? `${Math.round(entry.outputSpeed)} tokens/s` : '',
    cost !== null ? `$${cost.toFixed(2)} per million tokens` : '',
    pacingFact(best.pacing),
  ].filter(Boolean);
  return {
    label: profile.label, category, tier, runtimeId: best.runtimeId, model: best.model, effort: best.effort, benchmark: entry.name, pacing: best.pacing || null,
    description: `Routed as ${profile.label.toLowerCase()}${best.effort ? ` with ${best.effort} thinking` : ''}${classified.continued ? ' to continue this conversation' : ''}. ${entry.name}: ${facts.join(', ')}. Scores from Artificial Analysis.${routine?.explanation || ''}`,
  };
}

function supportsSearch(runtime, webSearchAgents) {
  return webSearchAgents ? webSearchAgents.includes(runtime.id) : runtime.capabilities?.webSearch ?? ['codex', 'claude'].includes(runtime.id);
}

// `basis` is the work the route was based on ({ category, tier }). The app saves it with the model as the
// conversation's `previous` route for the next message.
export function routeChatAuto(options) {
  const { runtimes, text, project, webSearch, webSearchAgents, planUsage, exhausted = [], now, previous = null, blocked = null, freeOnly, stalledTest } = options;
  let catalogs = options.catalogs;
  let eligible = runtimes.filter(runtime => !exhausted.includes(runtime.id) && (!webSearch || supportsSearch(runtime, webSearchAgents)));
  if (freeOnly) {
    if (options.hasImages || project) return null; // OpenRouter's CLI supports text and text attachments.
    eligible = eligible.filter(runtime => runtime.id === 'openrouter');
    const allowed = eligible[0]?.allowedModels;
    catalogs = { openrouter: (catalogs.openrouter || []).filter(item => isFreeRoute('openrouter', item.id) && (!allowed || allowed.includes(item.id))) };
  }
  const { category, tier } = classifyPrompt(text, { project, webSearch, previous });
  const basis = { category, tier };
  if (stalledTest && project && THINKING_RUNTIMES.has(previous?.runtimeId)) {
    const id = previous.runtimeId, model = previous.model;
    const runtime = eligible.find(item => item.enabled && item.id === id);
    const levels = THINKING_LEVELS[id];
    const index = levels.indexOf(stalledTest.effort);
    const catalogModel = catalogs[id]?.find(item => item.id === model);
    const supported = levels.filter(level => !catalogModel?.effortLevels || catalogModel.effortLevels.includes(level));
    const effort = supported.find(level => levels.indexOf(level) > index) || (supported.includes(stalledTest.effort) ? stalledTest.effort : '');
    if (runtime && runtime.capabilities?.projectRead !== false && index >= 0
      && effort && (catalogModel || model === (runtime.model || ''))
      && (!runtime.allowedModels || runtime.allowedModels.includes(model))
      && !blockedModel(blocked, id, model) && !candidatePacing(planUsage, id, model, now)?.exhausted) {
      const change = effort === stalledTest.effort ? `Kept thinking at ${effort}` : `Raised thinking to ${effort}`;
      return { basis, category, tier, label: WORK_CATEGORIES[category].label, runtimeId: id, model, effort,
        description: `${change} because “${stalledTest.name}” still failed after two edits.` };
    }
  }
  const routed = routeByCategory({ ...options, runtimes: eligible, catalogs });
  if (routed) return { ...routed, basis };
  const preset = routePreset(resolveModelPresets(eligible, catalogs, { project, planUsage, now, previous, blocked }), text, () => tier);
  return preset ? { ...preset, basis } : null;
}

export function routeTask({ runtimes, catalogs, benchmarks, title, notes = '', project = false, planUsage = null, now = Date.now() }) {
  const text = [title, notes].map(part => String(part || '').trim()).filter(Boolean).join('\n\n');
  const minTier = project ? 1 : 0;
  const usable = project ? runtimes.filter(runtime => runtime.capabilities?.projectEdit ?? ['codex', 'claude'].includes(runtime.id)) : runtimes;
  const routed = routeByCategory({ runtimes: usable, catalogs, benchmarks, text, project, planUsage, now, minTier });
  if (routed) return routed;
  const tier = Math.min(3, Math.max(minTier, routePrompt(text)));
  const preset = routePreset(resolveModelPresets(usable, catalogs, { project, planUsage, now }), text, () => tier);
  return preset ? { ...preset, tier } : null;
}
