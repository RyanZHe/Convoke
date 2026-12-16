import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { agentCommand, CHAT_RUNTIME_IDS } from './local-agents.js';
import { OPENCODE_PROVIDERS, openCodeModels } from './opencode.js';
import { withoutControlSecrets } from './child-env.js';

// Claude aliases always resolve to the latest model in each family; availability depends on the plan.
const CLAUDE_MODELS = [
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
    // Cursor pads some labels with doubled spaces and zero-width characters ("Grok 4.7  Low Fast\u200b\u200b").
    const label = match?.[2].replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s*\((?:current|default)\)/gi, '').replace(/\s+/g, ' ').trim();
    return match && label ? [{ id: match[1], label: label.slice(0, 120) }] : [];
  });
}

// Premium's included weekly pool covers these families; CLI availability alone
// also includes separately billed third-party models. Keep discovered IDs/variants.
const isCursorPremiumModel = id => /^(?:(?:cursor-)?grok-4\.[567]|composer-2\.5)(?:-|$)/.test(id);

// Picker groups for the Premium families, in display order; variants keep Cursor CLI's order within a group.
const CURSOR_PREMIUM_GROUPS = [
  { pattern: /^composer-2\.5(?:-|$)/, group: 'Composer 2.5' },
  { pattern: /^(?:cursor-)?grok-4\.7(?:-|$)/, group: 'Grok 4.7' },
  { pattern: /^(?:cursor-)?grok-4\.6(?:-|$)/, group: 'Grok 4.6' },
  { pattern: /^(?:cursor-)?grok-4\.5(?:-|$)/, group: 'Grok 4.5' },
];
export function groupCursorModels(models) {
  return CURSOR_PREMIUM_GROUPS.flatMap(({ pattern, group }) => models.filter(model => pattern.test(model.id)).map(model => ({ ...model, group, ...parseCursorVariant(model.id) })));
}

// Cursor encodes thinking level and speed in the model ID: grok-4.7-xhigh-fast, claude-4.6-opus-high-thinking.
// Split an ID into the model it belongs to, its thinking level ('' when the ID names none) and whether it is the fast variant.
// Pickers combine these back by looking up a real catalog ID, never by building a string.
export function parseCursorVariant(id) {
  let base = id, effort = '', fast = false, thinking = false;
  if (base.endsWith('-fast')) { fast = true; base = base.slice(0, -5); }
  if (base.endsWith('-thinking')) { thinking = true; base = base.slice(0, -9); }
  const level = base.match(/-(none|minimal|low|medium|high|xhigh|extra-high|max)$/);
  if (level) { effort = level[1] === 'extra-high' ? 'xhigh' : level[1]; base = base.slice(0, -level[0].length); }
  if (!thinking && base.endsWith('-thinking')) { thinking = true; base = base.slice(0, -9); }
  return { base: thinking ? `${base}-thinking` : base, effort, fast };
}

// The Cursor CLI resolves its default from ~/.cursor/cli-config.json (e.g. Auto), so name it in the picker.
export async function readCursorDefaultModel({ home = os.homedir(), readFileImpl = readFile } = {}) {
  try {
    const config = JSON.parse(await readFileImpl(path.join(home, '.cursor', 'cli-config.json'), 'utf8'));
    const id = [config?.model?.displayModelId, config?.model?.modelId].find(value => validModelId(value) && value);
    if (!id) return null;
    const label = typeof config.model.displayName === 'string' && config.model.displayName.trim() ? config.model.displayName.trim().slice(0, 60) : id;
    return { id, label, source: 'cursor-config', premium: isCursorPremiumModel(id) };
  } catch { return null; }
}

export function filterCatalogModels(runtimeId, discovered, allowedModels, { includeManual = true } = {}) {
  const list = Array.isArray(discovered) ? discovered : [];
  if (!Array.isArray(allowedModels)) return list;
  const allowed = new Set(allowedModels);
  const kept = list.filter(model => model?.id && allowed.has(model.id));
  if (!includeManual) return kept;
  const seen = new Set(kept.map(model => model.id));
  // Only attach split-variant fields when the discovered Cursor catalog itself uses split variants;
  // native SDK catalogs use flat entries, and mixing shapes hides non-variant entries in the picker.
  const hasCursorVariants = runtimeId === 'cursor-agent' && list.some(model => typeof model?.base === 'string');
  const manual = [];
  for (const entry of allowedModels) {
    const id = typeof entry === 'string' ? entry.trim() : '';
    if (!id || seen.has(id) || !validModelId(id)) continue;
    seen.add(id);
    manual.push({ id, label: id, ...(hasCursorVariants ? parseCursorVariant(id) : {}) });
  }
  return [...kept, ...manual];
}

export function applyAllowedModels(catalogs, runtimes, options = {}) {
  const byId = new Map((Array.isArray(runtimes) ? runtimes : []).map(runtime => [runtime.id, runtime]));
  return Object.fromEntries(
    Object.entries(catalogs || {}).map(([id, list]) => [id, filterCatalogModels(id, list, byId.get(id)?.allowedModels ?? null, options)])
  );
}

// Catalog discovery never submits a prompt or reads authentication files.
export async function discoverChatModels({ runtimes, env = process.env, home = os.homedir(), readFileImpl = readFile, execFileImpl = promisify(execFile), includeConfigured = true }) {
  const models = { antigravity: [], codex: [], claude: CLAUDE_MODELS.map(model => ({ ...model })), 'cursor-agent': [], ...Object.fromEntries(Object.keys(OPENCODE_PROVIDERS).map(id => [id, openCodeModels(id)])) };
  await Promise.all([
    (async () => {
      if (runtimes.find(runtime => runtime.id === 'codex')?.transport === 'native') return;
      try {
        const cache = JSON.parse(await readFileImpl(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'models_cache.json'), 'utf8'));
        models.codex = (cache.models || []).filter(model => validModelId(model.slug) && model.slug && model.visibility !== 'hide').map(model => ({
          id: model.slug, label: String(model.display_name || model.slug).slice(0, 120),
          ...(Array.isArray(model.supported_reasoning_levels) ? { effortLevels: model.supported_reasoning_levels.map(option => option.effort) } : {}),
        }));
      } catch { /* Defaults and custom model IDs remain available without a cache. */ }
    })(),
    (async () => {
      const runtime = runtimes.find(item => item.id === 'cursor-agent' && item.transport !== 'native' && item.enabled && item.executablePath);
      if (!runtime) return;
      try {
        const command = agentCommand(runtime.executablePath, ['--list-models']);
        const childEnv = { ...withoutControlSecrets(env), NO_COLOR: '1' }; delete childEnv.ELECTRON_RUN_AS_NODE;
        const { stdout } = await execFileImpl(command.file, command.args, { cwd: os.tmpdir(), env: childEnv, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments, timeout: 8000, maxBuffer: 256 * 1024 });
        models['cursor-agent'] = groupCursorModels(parseCursorModels(stdout));
      } catch { /* Offline/unavailable catalogs still allow a custom model ID. */ }
    })(),
  ]);
  for (const id of CHAT_RUNTIME_IDS) {
    const configured = runtimes.find(runtime => runtime.id === id)?.model;
    if (includeConfigured && configured && !models[id].some(model => model.id === configured)) models[id].unshift({ id: configured, label: id === 'cursor-agent' && runtimes.find(runtime => runtime.id === id)?.transport !== 'native' && !isCursorPremiumModel(configured) ? `${configured} (outside Premium list; billing varies)` : configured, ...(id === 'cursor-agent' ? parseCursorVariant(configured) : {}) });
  }
  return models;
}
