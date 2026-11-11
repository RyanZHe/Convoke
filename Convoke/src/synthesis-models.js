import { validModelId, parseCursorVariant } from './models.js';

// Capability policy, consistent with the Ultra preset. Catalog order breaks ties
// for unfamiliar families; only IDs advertised by the provider are eligible.
const FAMILIES = [
  /\bfable\b/i, /\bastra\b/i, /\bopus\b/i, /\bgemini.*\bpro\b/i,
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

export function selectSynthesisModels(runtimes, catalogs) {
  const participants = runtimes.map(runtime => {
    const candidates = (catalogs[runtime.id] || []).filter(model => model.id && validModelId(model.id) && !/^(auto|default)$/i.test(model.id));
    const best = [...candidates].sort(compareModels)[0];
    if (!best) throw new Error(`Cannot choose the best ${runtime.name} model: no model catalog is available. Refresh models or check sign-in in Settings.`);
    return { ...runtime, model: best.id };
  });
  const choice = runtime => catalogs[runtime.id].find(model => model.id === runtime.model);
  const synthesizer = [...participants].sort((a, b) => compareModels(choice(a), choice(b)))[0];
  return { participants, synthesizer };
}
