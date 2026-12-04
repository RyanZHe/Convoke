// Model scores from Artificial Analysis (https://artificialanalysis.ai/), used by Auto to pick a model
// for each category of work. The free Data API needs a key and allows 100 requests a day, so the
// catalog is fetched at most once a day and kept in the state file. Attribution is required wherever
// the scores are shown.
export const BENCHMARK_URL = 'https://artificialanalysis.ai/api/v2/language/models/free';
export const BENCHMARK_SOURCE = 'Artificial Analysis';
const DAY_MS = 86400000;
const MAX_PAGES = 5;

const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const positive = value => { const n = number(value); return n !== null && n > 0 ? n : null; };
// Domain scores Auto can route on. AA reports these per model on the free tier.
const DOMAIN_FIELDS = {
  engineering: 'artificial_analysis_engineering_index',
  finance: 'artificial_analysis_finance_and_accounting_index',
  legal: 'artificial_analysis_legal_index',
  health: 'artificial_analysis_healthcare_and_medical_index',
  strategy: 'artificial_analysis_strategy_and_ops_index',
  economics: 'artificial_analysis_economics_index',
};

// Keep only what routing needs. Entries without an intelligence score cannot be ranked.
export function parseBenchmarks(models) {
  if (!Array.isArray(models)) return [];
  return models.flatMap(model => {
    const evaluations = model?.evaluations || {};
    const intelligence = number(evaluations.artificial_analysis_intelligence_index);
    if (!model?.name || intelligence === null) return [];
    const v3 = model.performance_v3 || {}, legacy = model.performance || {};
    return [{
      name: String(model.name).slice(0, 120),
      slug: String(model.slug || '').slice(0, 120),
      creator: String(model.model_creator?.name || '').slice(0, 80),
      intelligence,
      coding: number(evaluations.artificial_analysis_coding_index),
      domains: Object.fromEntries(Object.entries(DOMAIN_FIELDS).map(([key, field]) => [key, number(evaluations[field])])),
      outputSpeed: positive(v3.mean_output_tokens_per_second) ?? positive(legacy.median_output_tokens_per_second),
      firstToken: positive(v3.mean_time_to_first_token_seconds) ?? positive(legacy.median_time_to_first_token_seconds),
      priceInput: number(model.pricing?.price_1m_input_tokens),
      priceOutput: number(model.pricing?.price_1m_output_tokens),
    }];
  });
}

// Words that name a vendor, a thinking level, or a variant rather than the model itself.
const NOISE = new Set(['claude', 'anthropic', 'openai', 'google', 'xai', 'cursor', 'models', 'model', 'thinking', 'reasoning', 'adaptive', 'effort', 'non', 'fast', 'preview', 'latest', 'exp', 'experimental', 'beta', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'extra', 'max', 'default']);

// "claude-opus-4-6", "claude-4.6-opus-high-thinking" and "Claude Opus 4.6 (Max Effort)" all become "opus@4.6".
export function modelSignature(text) {
  const tokens = String(text || '').toLowerCase()
    .replace(/^(?:[a-z0-9_-]+\/)+/, '').replace(/:free$/, '').replace(/\([^)]*\)/g, ' ')
    .replace(/\b([a-z]+)(\d+)\b/g, '$1 $2').split(/[^a-z0-9]+/).filter(Boolean);
  const words = [], version = [];
  for (const token of tokens) {
    if (/^\d+$/.test(token)) { if (token.length < 6) version.push(Number(token)); continue; } // Long digit runs are snapshot dates.
    // Max is a Qwen model family as well as a thinking level on other models.
    if (/^\d+[km]$/.test(token) || (NOISE.has(token) && !(token === 'max' && tokens.includes('qwen')))) continue;
    words.push(token);
  }
  if (!words.length) return null;
  // Catalogs also contain unversioned names like Muse Spark Open and GPT OSS 120B.
  // Require the literal multi-word name here so a single alias like "opus" never matches.
  if (!version.length) return words.length > 1 ? tokens.join('-') : null;
  return `${[...new Set(words)].sort().join(' ')}@${version.join('.')}`;
}

// For each catalog model, the AA entry with the same signature. AA lists a model once per reasoning
// setting; the strongest one stands for the model, since Auto also raises the thinking level for hard work.
export function matchBenchmarks(catalogs, entries) {
  const bySignature = new Map();
  for (const entry of entries || []) {
    for (const signature of new Set([modelSignature(entry.name), modelSignature(entry.slug)])) {
      if (!signature) continue;
      const current = bySignature.get(signature);
      if (!current || entry.intelligence > current.intelligence) bySignature.set(signature, entry);
    }
  }
  const matched = {};
  for (const [runtimeId, models] of Object.entries(catalogs || {})) {
    for (const model of Array.isArray(models) ? models : []) {
      if (!model?.id) continue;
      const entry = bySignature.get(modelSignature(model.id)) || bySignature.get(modelSignature(model.label));
      if (entry) (matched[runtimeId] ||= {})[model.id] = entry;
    }
  }
  return matched;
}

export function benchmarkApiKey(data, env = {}) {
  if (env.ARTIFICIAL_ANALYSIS_API_KEY) return { key: env.ARTIFICIAL_ANALYSIS_API_KEY, source: 'environment' };
  if (data.benchmarkSettings?.apiKey) return { key: data.benchmarkSettings.apiKey, source: 'settings' };
  return { key: null, source: null };
}

// What the app may show. The key itself never leaves the server.
export function benchmarkInfo(data, env = {}) {
  const saved = data.modelBenchmarks || {};
  return { source: BENCHMARK_SOURCE, keySource: benchmarkApiKey(data, env).source, status: saved.status || 'none', error: saved.error || null, fetchedAt: saved.fetchedAt || null, models: saved.models?.length || 0 };
}

export function validateBenchmarkKey(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^[\x21-\x7e]{8,200}$/.test(value.trim())) throw new Error('Enter the Artificial Analysis API key exactly as shown in your account.');
  return value.trim();
}

export function createBenchmarkRefresh({ store, env = {}, fetchImpl = fetch, now = Date.now }) {
  let pending, lastAttempt = null;
  return function refresh(force = false) {
    if (pending) return pending;
    const { key } = benchmarkApiKey(store.data, env);
    if (!key) return Promise.resolve();
    const saved = store.data.modelBenchmarks;
    // A changed key always refetches; otherwise once a day, and failures wait a minute before retrying.
    const sameKey = saved?.keyHint === key.slice(-4);
    if (!force && sameKey && now() - Date.parse(saved?.fetchedAt || '') < DAY_MS) return Promise.resolve();
    if (!force && lastAttempt !== null && now() - lastAttempt < 60000) return Promise.resolve();
    lastAttempt = now();
    pending = (async () => {
      try {
        const models = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
          const response = await fetchImpl(`${BENCHMARK_URL}?page=${page}`, { headers: { 'x-api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
          if (response.status === 401 || response.status === 403) throw new Error('Artificial Analysis rejected the API key.');
          if (response.status === 429) throw new Error('Artificial Analysis daily request limit reached. Scores refresh tomorrow.');
          if (!response.ok) throw new Error(`Artificial Analysis returned HTTP ${response.status}.`);
          const text = await response.text();
          if (text.length > 8 * 1024 * 1024) throw new Error('Artificial Analysis response too large.');
          const body = JSON.parse(text);
          models.push(...parseBenchmarks(body?.data));
          if (!body?.pagination?.has_more) break;
        }
        if (!models.length) throw new Error('Artificial Analysis returned no scored models.');
        store.data.modelBenchmarks = { models, fetchedAt: new Date(now()).toISOString(), status: 'current', keyHint: key.slice(-4) };
      } catch (error) {
        const usable = saved?.models?.length && sameKey;
        store.data.modelBenchmarks = { ...(usable ? saved : {}), status: usable ? 'stale' : 'error', error: error.name === 'TimeoutError' ? 'Artificial Analysis did not respond in time.' : error.message };
      }
      store.save();
    })().finally(() => { pending = null; });
    return pending;
  };
}
