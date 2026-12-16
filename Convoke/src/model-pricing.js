import bundled from './model-prices.json' with { type: 'json' };

export const PRICING_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const valid = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const providers = new Set(['openai', 'anthropic', 'gemini', 'xai']);
const normalized = value => String(value || '').trim().toLowerCase();

// Store only text-model rates in USD per million tokens, not the full upstream catalog.
export function parseModelPrices(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return {};
  const prices = {};
  for (const [id, entry] of Object.entries(document)) {
    if (!entry || !providers.has(entry.litellm_provider) || entry.mode !== 'chat') continue;
    const vendor = entry.litellm_provider;
    const model = normalized(id).replace(new RegExp(`^${vendor}/`), '');
    // Do not let regional/cloud/reseller entries overwrite first-party rates.
    if (model.includes('/') || !/^(gpt-|o[134](?:-|$)|claude-|gemini-|grok-)/.test(model)) continue;
    const rates = (suffix = '') => {
      const input = entry[`input_cost_per_token${suffix}`];
      const output = entry[`output_cost_per_token${suffix}`];
      if (!valid(input) || !valid(output)) return null;
      const read = entry[`cache_read_input_token_cost${suffix}`];
      const write = entry[`cache_creation_input_token_cost${suffix}`];
      const longWrite = entry[`cache_creation_input_token_cost_above_1hr${suffix}`] ?? entry[`cache_creation_input_token_cost_above_12hr${suffix}`];
      return { cacheWriteLong: valid(longWrite) ? longWrite * 1e6 : null, input: input * 1e6, output: output * 1e6, cachedInput: valid(read) ? read * 1e6 : null, cacheWrite: valid(write) ? write * 1e6 : null };
    };
    const standard = rates(); if (!standard) continue;
    const multiple = entry.provider_specific_entry?.fast;
    const fastRates = (base, suffix = '') => rates(`${suffix}_priority`) || (base && valid(multiple) && multiple > 0 ? Object.fromEntries(Object.entries(base).map(([key, value]) => [key, value === null ? null : value * multiple])) : null);
    const tiers = [...new Set(Object.keys(entry).flatMap(key => key.match(/^input_cost_per_token_above_(\d+)k_tokens$/)?.[1] || []))]
      .map(size => { const suffix = `_above_${size}k_tokens`; const base = rates(suffix); return { above: Number(size) * 1000, rates: base, fast: fastRates(base, suffix) }; }).filter(tier => tier.rates).sort((a, b) => b.above - a.above);
    const fast = fastRates(standard);
    const window = [entry.max_input_tokens, entry.max_tokens].find(value => valid(value) && value >= 1000);
    prices[`${vendor}/${model}`] = { ...standard, tiers, fast, ...(window ? { contextWindow: window } : {}) };
  }
  return prices;
}

// Resolves the catalog row for a recorded model, plus whether Cursor's fast variant was used.
function catalogModel(entry, catalog = {}) {
  let model = normalized(entry.model);
  if (entry.runtimeId === 'cursor-agent') {
    const display = model.match(/^(grok\s+\d+\.\d+|composer\s+\d+\.\d+)(?:\s+(?:256k|500k))?(?:\s+(low|medium|high|xhigh))?(\s+fast)?$/);
    if (display) model = display[1].replace(/\s+/, '-') + (display[2] ? `-${display[2]}` : '') + (display[3] ? '-fast' : '');
  }
  const routes = { codex: ['openai'], claude: ['anthropic'], 'cursor-agent': ['openai', 'anthropic', 'gemini', 'xai', 'cursor'], antigravity: ['openai', 'anthropic', 'gemini'] };
  const allowed = routes[entry.runtimeId] || [];
  let vendor = model.split('/')[0];
  if (model.includes('/')) {
    if (vendor === 'google') vendor = 'gemini';
    if (!allowed.includes(vendor)) return null;
    model = model.slice(model.indexOf('/') + 1);
  } else vendor = null;
  // Context suffixes do not change model identity. Bare family aliases remain ambiguous.
  model = model.replace(/\[(?:1m|200k)\]$/, '');
  let fast = false;
  if (entry.runtimeId === 'cursor-agent') {
    fast = model.endsWith('-fast');
    model = model.replace(/-fast$/, '').replace(/-thinking$/, '').replace(/-(?:none|minimal|low|medium|high|xhigh|extra-high|max)$/, '').replace(/-thinking$/, '');
    model = model.replace(/^cursor-grok-/, 'grok-');
    model = model.replace(/^claude-(\d+\.\d+)-(opus|sonnet|haiku)$/, (_, version, family) => `claude-${family}-${version.replace('.', '-')}`);
  }
  // The saved catalog overrides the bundled one. Looked up in turn: copying both for every
  // usage record made token analytics slow.
  const own = Object.prototype.hasOwnProperty;
  const price = key => (catalog && own.call(catalog, key) ? catalog[key] : own.call(bundled.prices, key) ? bundled.prices[key] : undefined);
  // Cursor's own published rates include its speed/context variants.
  if (entry.runtimeId === 'cursor-agent' && !vendor && price(`cursor/${model}`)) vendor = 'cursor';
  const candidates = (vendor ? [vendor] : allowed).flatMap(provider => {
    const exact = price(`${provider}/${model}`);
    if (exact) return [exact];
    // Dated snapshots may use their exact family's rate, never a newer generation.
    const undated = model.replace(/-\d{8}$/, '');
    return undated !== model && price(`${provider}/${undated}`) ? [price(`${provider}/${undated}`)] : [];
  });
  return candidates.length === 1 ? { price: candidates[0], fast } : null;
}

export function defaultModelPrice(entry, catalog = {}) {
  if (entry.runtimeId === 'codex' && ['codex-auto-review', 'openai/codex-auto-review'].includes(normalized(entry.model))) return { input: 0, output: 0, cachedInput: 0, cacheWrite: 0 };
  const found = catalogModel(entry, catalog);
  if (!found) return null;
  const { price, fast } = found;
  const tier = price.tiers?.find(tier => entry.inputTokens > tier.above);
  if (fast) return (tier ? tier.fast : price.fast) || null;
  return tier?.rates || price;
}

// Published input limit, used when the provider does not report its own window.
export function modelContextWindow(entry, catalog = {}) {
  if (/\[1m\]$/i.test(String(entry.model || '').trim())) return 1000000;
  return catalogModel(entry, catalog)?.price.contextWindow ?? null;
}

export function pricingInfo(data) {
  return { source: PRICING_URL, bundledAt: bundled.updatedAt, fetchedAt: data.modelPricing?.fetchedAt || null, status: data.modelPricing?.status || 'bundled', models: Object.keys({ ...bundled.prices, ...data.modelPricing?.prices }).length };
}

export function createPricingRefresh({ store, fetchImpl = fetch, now = Date.now }) {
  let pending, lastAttempt = null;
  return function refresh(force = false) {
    if (pending) return pending;
    if ((!force && now() - Date.parse(store.data.modelPricing?.fetchedAt || '') < 86400000) || (lastAttempt !== null && now() - lastAttempt < 60000)) return Promise.resolve();
    lastAttempt = now();
    pending = (async () => {
      try {
        const response = await fetchImpl(PRICING_URL, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error('Pricing fetch failed');
        const text = await response.text();
        if (text.length > 16 * 1024 * 1024) throw new Error('Pricing catalog too large');
        const prices = parseModelPrices(JSON.parse(text));
        if (!Object.keys(prices).length) throw new Error('Empty pricing catalog');
        store.data.modelPricing = { prices: { ...store.data.modelPricing?.prices, ...prices }, fetchedAt: new Date(now()).toISOString(), status: 'current' };
      } catch {
        store.data.modelPricing = { ...store.data.modelPricing, status: store.data.modelPricing?.fetchedAt ? 'stale' : 'bundled' };
      }
      store.save();
    })().finally(() => { pending = null; });
    return pending;
  };
}
