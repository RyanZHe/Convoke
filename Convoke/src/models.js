import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { agentCommand, CHAT_RUNTIME_IDS } from './local-agents.js';

// Claude Code aliases always resolve to the latest model in each family; availability depends on the plan.
export const CLAUDE_MODELS = [
  { id: 'fable', label: 'Fable', description: 'Most capable' },
  { id: 'opus', label: 'Opus', description: 'Strong all-round' },
  { id: 'sonnet', label: 'Sonnet', description: 'Fast and balanced' },
  { id: 'haiku', label: 'Haiku', description: 'Quickest, lightest' },
];

export const validModelId = value => typeof value === 'string' && value.length <= 150 && (!value || /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value));

export function validateCompareModels(models, runtimeIds) {
  if (models === undefined) return {};
  if (!models || typeof models !== 'object' || Array.isArray(models) || Object.entries(models).some(([id, model]) => !runtimeIds.includes(id) || !validModelId(model))) throw new Error('Choose a valid model ID for each selected comparison agent.');
  return models;
}

export function parseCursorModels(stdout) {
  return stripVTControlCharacters(stdout).split(/\r?\n/).flatMap(line => {
    const match = line.match(/^\s*([a-zA-Z0-9][a-zA-Z0-9._:/-]*)\s+-\s+(.+?)\s*$/);
    return match ? [{ id: match[1], label: match[2].replace(/\s*\((?:current|default)\)/gi, '').slice(0, 120) }] : [];
  });
}

// Premium's included weekly pool covers these families; CLI availability alone
// also includes separately billed third-party models. Keep discovered IDs/variants.
export const isCursorPremiumModel = id => /^(?:(?:cursor-)?grok-4\.[567]|composer-2\.5)(?:-|$)/.test(id);

// Catalog discovery never submits a prompt or reads authentication files.
export async function discoverChatModels({ runtimes, env = process.env, home = os.homedir(), readFileImpl = readFile, execFileImpl = promisify(execFile) }) {
  const models = { codex: [], claude: CLAUDE_MODELS.map(model => ({ ...model })), 'cursor-agent': [] };
  await Promise.all([
    (async () => {
      try {
        const cache = JSON.parse(await readFileImpl(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'models_cache.json'), 'utf8'));
        models.codex = (cache.models || []).filter(model => validModelId(model.slug) && model.slug && model.visibility !== 'hide').map(model => ({ id: model.slug, label: String(model.display_name || model.slug).slice(0, 120) }));
      } catch { /* Defaults and custom model IDs remain available without a cache. */ }
    })(),
    (async () => {
      const runtime = runtimes.find(item => item.id === 'cursor-agent' && item.enabled && item.executablePath);
      if (!runtime) return;
      try {
        const command = agentCommand(runtime.executablePath, ['--list-models']);
        const childEnv = { ...env, NO_COLOR: '1' }; delete childEnv.ELECTRON_RUN_AS_NODE;
        const { stdout } = await execFileImpl(command.file, command.args, { cwd: os.tmpdir(), env: childEnv, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments, timeout: 8000, maxBuffer: 256 * 1024 });
        models['cursor-agent'] = parseCursorModels(stdout).filter(model => isCursorPremiumModel(model.id));
      } catch { /* Offline/unavailable catalogs still allow a custom model ID. */ }
    })(),
  ]);
  for (const id of CHAT_RUNTIME_IDS) {
    const configured = runtimes.find(runtime => runtime.id === id)?.model;
    if (configured && !models[id].some(model => model.id === configured)) models[id].unshift({ id: configured, label: id === 'cursor-agent' && !isCursorPremiumModel(configured) ? `${configured} (outside Premium list; billing varies)` : configured });
  }
  return models;
}
