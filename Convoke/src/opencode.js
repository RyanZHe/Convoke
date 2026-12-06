import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const catalog = [
  ['opencode-go/beam-contributor', 'Beam Contributor'],
  ['opencode-go/deepseek-v4-pro', 'DeepSeek V4 Pro'],
  ['opencode-go/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash 1017'],
  ['opencode-go/glm-5.3-flash', 'GLM-5.3-Flash'],
  ['opencode-go/glm-5.4', 'GLM-5.4'],
  ['opencode-go/hy4', 'Hy4'],
  ['opencode-go/hy4-flash', 'Hy4 Flash'],
  ['opencode-go/iceman-contributor-free', 'Iceman Contributor Free'],
  ['opencode-go/kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['opencode-go/longcat-2.5', 'LongCat-2.5'],
  ['opencode-go/mimo-v2.6-flash', 'MiMo-V2.6-Flash'],
  ['opencode-go/mimo-v2.6-pro', 'MiMo-V2.6-Pro'],
  ['opencode-go/minimax-m3.1-flash', 'MiniMax M3.1 Flash'],
  ['opencode-go/minimax-m4', 'MiniMax M4'],
  ['opencode-go/muse-spark-1.3-contributor', 'Muse Spark 1.3 Contributor'],
  ['opencode-go/qwen3.8-flash', 'Qwen3.8 Flash'],
  ['opencode-go/qwen4-max', 'Qwen4 Max'],
  ['opencode-go/step-5', 'Step 5'],
  ['opencode/grok-build-0.1', 'Grok Build 0.1'],
  ['opencode/mistral-large-4', 'Mistral Large 4'],
  ['opencode/muse-ember-1.0', 'Muse Ember 1.0'],
  ['opencode/muse-spark-1.3', 'Muse Spark 1.3'],
  ['opencode/muse-wonder-1.0', 'Muse Wonder'],
  ['openrouter/amazon/ergo-1.0', 'Ergo 1.0'],
  ['openrouter/baidu/ernie-5.5-flash-preview:free', 'ERNIE-5.5-Flash-Preview (free)'],
  ['openrouter/deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash 1017'],
  ['openrouter/google/gemma-4-31b-it:free', 'Gemma 4 31B (free)'],
  ['openrouter/meta/muse-glimmer-30b', 'Muse Glimmer 30B'],
  ['openrouter/meta/muse-spark-open', 'Muse Spark Open'],
  ['openrouter/moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['openrouter/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'Nemotron 3 Nano Omni (free)'],
  ['openrouter/nvidia/nemotron-3-ultra-550b-a55b:free', 'Nemotron 3 Ultra (free)'],
  ['openrouter/nvidia/nemotron-3.5-lightning:free', 'Nemotron 3.5 Lightning (free)'],
  ['openrouter/nvidia/nemotron-3.5-super-vl', 'Nemotron 3.5 Super VL'],
  ['openrouter/nvidia/nemotron-3.5-super-vl:free', 'Nemotron 3.5 Super VL (free)'],
  ['openrouter/openai/gpt-oss-120b', 'GPT OSS 120B'],
  ['openrouter/qwen/qwen4-max', 'Qwen4 Max'],
  ['openrouter/stepfun/step-5', 'Step 5'],
  ['openrouter/thinkingmachines/inkling-2-mini', 'Inkling 2 Mini'],
  ['openrouter/thinkingmachines/inkling-2-small', 'Inkling 2 Small'],
];

// Each OpenCode provider is its own agent. Model IDs keep the provider prefix the OpenCode CLI expects.
export const OPENCODE_PROVIDERS = Object.freeze({
  'opencode-go': Object.freeze({ prefix: 'opencode-go/', defaultModel: 'opencode-go/kimi-k3.1-pro' }),
  'opencode-zen': Object.freeze({ prefix: 'opencode/', defaultModel: 'opencode/muse-spark-1.3' }),
  openrouter: Object.freeze({ prefix: 'openrouter/', defaultModel: 'openrouter/stepfun/step-5' }),
});
export const isOpenCodeRuntime = id => Object.hasOwn(OPENCODE_PROVIDERS, id);

export function openCodeModels(runtimeId) {
  const { prefix } = OPENCODE_PROVIDERS[runtimeId];
  return catalog.filter(([id]) => id.startsWith(prefix)).map(([id, label]) => ({ id, label }));
}

// OpenCode's own default model may belong to another provider, so every run names one from this agent's provider.
export function openCodeModel(runtimeId, model) {
  const { prefix, defaultModel } = OPENCODE_PROVIDERS[runtimeId];
  if (!model) return defaultModel;
  return model.startsWith(prefix) ? model : prefix + model;
}

export function openCodeProviderId(runtimeId) {
  return OPENCODE_PROVIDERS[runtimeId].prefix.slice(0, -1);
}

// Splits a Convoke OpenCode model ID into the { providerID, id } reference OpenCode v2's HTTP API expects.
export function openCodeModelRef(runtimeId, model) {
  const full = openCodeModel(runtimeId, model);
  const { prefix } = OPENCODE_PROVIDERS[runtimeId];
  return { providerID: prefix.slice(0, -1), id: full.slice(prefix.length) };
}

export function formatOpenCodeModelId(ref) {
  if (!ref || typeof ref !== 'object') return null;
  if (typeof ref.providerID !== 'string' || !ref.providerID || typeof ref.id !== 'string' || !ref.id) return null;
  return `${ref.providerID}/${ref.id}`;
}

export async function prepareOpenCodeChat(cwd) {
  // Only the temporary chat profile gets these rules. OpenCode still resolves provider credentials.
  await writeFile(path.join(cwd, 'opencode.json'), JSON.stringify({
    snapshots: false,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    policies: ['tool.use', 'mcp.use', 'skill.use', 'websearch.use'].map(action => ({ action, resource: '*', effect: 'deny' })),
  }));
}

export function parseOpenCodeOutput(events) {
  const error = events.findLast(event => event.type === 'error')?.error;
  if (error) throw new Error(String(error.message || error.data?.message || 'OpenCode request failed').slice(0, 500));
  const content = events.filter(event => event.type === 'text' && typeof event.part?.text === 'string').map(event => event.part.text).join('');
  if (!content.trim()) throw new Error('OpenCode returned no readable answer. Check the CLI version and provider sign-in.');
  const steps = events.filter(event => event.type === 'step_finish' && event.part?.tokens);
  const usage = steps.length ? { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } : null;
  for (const { part: { tokens } } of steps) {
    usage.input_tokens += tokens.input ?? 0;
    usage.output_tokens += tokens.output ?? 0;
    usage.reasoning_tokens += tokens.reasoning ?? 0;
    usage.cache_read_input_tokens += tokens.cache?.read ?? 0;
    usage.cache_creation_input_tokens += tokens.cache?.write ?? 0;
  }
  const costUsd = steps.length && steps.every(({ part }) => Number.isFinite(part.cost)) ? steps.reduce((sum, { part }) => sum + part.cost, 0) : null;
  return { content, usage, costUsd, model: null };
}
