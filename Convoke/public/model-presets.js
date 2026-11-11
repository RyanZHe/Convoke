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
  const enabled = runtimes.filter(runtime => runtime.enabled && (!project || ['codex', 'claude'].includes(runtime.id)));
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
    const runtime = ['codex', 'claude', 'antigravity'].map(id => enabled.find(runtime => runtime.id === id)).find(Boolean);
    return runtime ? { ...preset, runtimeId: runtime.id, model: runtime.model || '', effort: runtime.id === 'antigravity' ? '' : preset.effort } : null;
  });
}
