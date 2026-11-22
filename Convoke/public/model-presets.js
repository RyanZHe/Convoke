// Resolve presets only against installed agents and discovered model IDs.
export const MODEL_PRESETS = [
  { label: 'Light', effort: 'low', description: 'For quick questions and everyday tasks.', models: [['codex', /sol/i], ['claude', /haiku/i], ['cursor-agent', /composer/i]] },
  { label: 'Standard', effort: 'medium', description: 'A balance of reasoning and usage.', models: [['claude', /opus/i], ['codex', /sol/i], ['claude', /sonnet/i], ['cursor-agent', /grok/i]] },
  { label: 'High', effort: 'high', description: 'More thinking for complex tasks. Higher usage.', models: [['codex', /astra/i], ['claude', /opus/i], ['cursor-agent', /grok/i]] },
  { label: 'Ultra', effort: 'max', description: 'Maximum thinking for thorough answers. Highest usage.', models: [['claude', /fable/i], ['codex', /astra/i], ['claude', /opus/i], ['cursor-agent', /grok/i]] },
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

export function resolveModelPresets(runtimes, catalogs, { project = false } = {}) {
  const enabled = runtimes.filter(runtime => runtime.enabled
    && (!project || ['codex', 'claude'].includes(runtime.id))
    && !(Array.isArray(runtime.allowedModels) && runtime.allowedModels.length === 0));
  return MODEL_PRESETS.map(preset => {
    for (const [id, pattern] of preset.models) {
      if (!enabled.some(runtime => runtime.id === id)) continue;
      const candidates = (catalogs[id] || []).filter(model => pattern.test(model.label + ' ' + model.id));
      const choice = id === 'cursor-agent'
        ? candidates.find(model => !model.fast && (model.effort === preset.effort || preset.label === 'Light' && model.effort === ''))
        : candidates[0];
      if (choice) return { ...preset, runtimeId: id, model: choice.id, effort: id === 'cursor-agent' ? '' : preset.effort };
    }
    // Without a matching catalog family, use an agent's real default and set its thinking level.
    const runtime = ['codex', 'claude', 'antigravity'].map(id => enabled.find(runtime => runtime.id === id)).find(runtime => {
      if (!runtime) return false;
      if (!Array.isArray(runtime.allowedModels)) return true;
      return Boolean((runtime.model && runtime.allowedModels.includes(runtime.model)) || catalogs[runtime.id]?.[0]?.id);
    });
    if (!runtime) return null;
    const model = Array.isArray(runtime.allowedModels)
      ? (runtime.model && runtime.allowedModels.includes(runtime.model) ? runtime.model : catalogs[runtime.id]?.[0]?.id || '')
      : (runtime.model || '');
    return { ...preset, runtimeId: runtime.id, model, effort: runtime.id === 'antigravity' ? '' : preset.effort };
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
export function classifyPrompt(text, { project = false, webSearch = false } = {}) {
  const prompt = String(text || '').trim();
  const tier = routePrompt(prompt);
  const words = prompt ? prompt.split(/\s+/).length : 0;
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
const RUNTIME_ORDER = ['codex', 'claude', 'cursor-agent', 'antigravity'];
const THINKING_RUNTIMES = new Set(['codex', 'claude']);
const known = value => value !== null && value !== undefined;
// AA's blended price weights input three times output.
const blendedPrice = entry => known(entry.priceInput) && known(entry.priceOutput) ? (3 * entry.priceInput + entry.priceOutput) / 4 : null;
// The score that measures quality for this category, and its name. Missing domain scores fall back to intelligence.
function quality(entry, score) {
  const value = score === 'intelligence' ? null : score === 'coding' ? entry.coding : entry.domains?.[score];
  return known(value) ? { name: score, value } : { name: 'intelligence', value: entry.intelligence };
}
// Scale values across the candidates to 0–1. Unknown values sit in the middle.
function normalizer(values) {
  const present = values.filter(known);
  const min = Math.min(...present), max = Math.max(...present);
  return value => !known(value) ? 0.5 : max === min ? 1 : (value - min) / (max - min);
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

// The model Auto sends this draft to, or null when no usable model has scores (Auto then uses presets).
// `exhausted` lists agents whose plan limit is reached; `webSearchAgents` limits the choice when Web search is on.
export function routeByCategory({ runtimes, catalogs, benchmarks, text, project = false, webSearch = false, webSearchAgents = null, exhausted = [] }) {
  if (!benchmarks || !Object.keys(benchmarks).length) return null;
  const { category, tier } = classifyPrompt(text, { project, webSearch });
  const profile = WORK_CATEGORIES[category];
  const usable = RUNTIME_ORDER.map(id => runtimes.find(runtime => runtime.id === id)).filter(runtime => runtime?.enabled
    && !(Array.isArray(runtime.allowedModels) && runtime.allowedModels.length === 0)
    && (!project || ['codex', 'claude'].includes(runtime.id))
    && (!webSearch || !webSearchAgents || webSearchAgents.includes(runtime.id))
    && !exhausted.includes(runtime.id));
  const candidates = usable.flatMap(runtime => candidatesFor(runtime, catalogs[runtime.id] || [], benchmarks[runtime.id], tier));
  if (!candidates.length) return null;
  // Harder work leans on quality; light work leans on speed and price.
  const shift = (tier - 1) * 0.1;
  const weights = { quality: Math.max(0.05, profile.quality + shift), speed: Math.max(0, profile.speed - shift / 2), cost: Math.max(0, profile.cost - shift / 2) };
  const q = normalizer(candidates.map(item => quality(item.entry, profile.score).value));
  const tps = normalizer(candidates.map(item => item.entry.outputSpeed));
  const wait = normalizer(candidates.map(item => item.entry.firstToken));
  const price = normalizer(candidates.map(item => blendedPrice(item.entry)));
  let best = null;
  for (const item of candidates) {
    const speed = (tps(item.entry.outputSpeed) + 1 - wait(item.entry.firstToken)) / 2;
    const value = weights.quality * q(quality(item.entry, profile.score).value) + weights.speed * speed - weights.cost * price(blendedPrice(item.entry));
    if (!best || value > best.value + 1e-9) best = { ...item, value };
  }
  const { entry } = best;
  const score = quality(entry, profile.score);
  const cost = blendedPrice(entry);
  const facts = [`${score.name} score ${Math.round(score.value)}`, entry.outputSpeed ? `${Math.round(entry.outputSpeed)} tokens/s` : '', cost !== null ? `$${cost.toFixed(2)} per million tokens` : ''].filter(Boolean);
  return {
    label: profile.label, category, tier, runtimeId: best.runtimeId, model: best.model, effort: best.effort, benchmark: entry.name,
    description: `Routed as ${profile.label.toLowerCase()}${best.effort ? ` with ${best.effort} thinking` : ''}. ${entry.name}: ${facts.join(', ')}. Scores from Artificial Analysis.`,
  };
}
