// Resolve presets only against installed agents and discovered model IDs.
export const MODEL_PRESETS = [
  { label: 'Light', effort: 'low', description: 'For quick questions and everyday tasks.', models: [['codex', /sol/i], ['claude', /haiku/i], ['cursor-agent', /composer/i]] },
  { label: 'Standard', effort: 'medium', description: 'A balance of reasoning and usage.', models: [['claude', /opus/i], ['codex', /sol/i], ['claude', /sonnet/i], ['cursor-agent', /grok/i]] },
  { label: 'High', effort: 'high', description: 'More thinking for complex tasks. Higher usage.', models: [['codex', /astra/i], ['claude', /opus/i], ['cursor-agent', /grok/i]] },
  { label: 'Ultra', effort: 'max', description: 'Maximum thinking for thorough answers. Highest usage.', models: [['claude', /fable/i], ['codex', /astra/i], ['claude', /opus/i], ['cursor-agent', /grok/i]] },
];

export function resolveModelPresets(runtimes, catalogs, { project = false } = {}) {
  const enabled = runtimes.filter(runtime => runtime.enabled && (!project || runtime.id !== 'cursor-agent'));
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
    const runtime = ['codex', 'claude'].map(id => enabled.find(runtime => runtime.id === id)).find(Boolean);
    return runtime ? { ...preset, runtimeId: runtime.id, model: runtime.model || '', effort: preset.effort } : null;
  });
}
