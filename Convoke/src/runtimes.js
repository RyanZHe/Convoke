import { access, stat, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EFFORT_LEVELS, CHAT_RUNTIME_IDS } from './local-agents.js';
import { validModelId } from './models.js';
import { antigravityRoot } from './antigravity.js';
import { installedAntigravity } from './antigravity-install.js';
import { providerCapabilities } from './provider-capabilities.js';
import { OPENCODE_PROVIDERS, isOpenCodeRuntime } from './opencode.js';

export const RUNTIMES = Object.freeze([
  { id: 'codex', name: 'Codex', vendor: 'OpenAI', commands: ['codex'], kind: 'cli', icon: '⌘' },
  { id: 'claude', name: 'Claude', vendor: 'Anthropic', commands: ['claude'], kind: 'cli', icon: '✳' },
  { id: 'gemini', name: 'Gemini CLI', vendor: 'Google', commands: ['gemini'], kind: 'cli', icon: '✦' },
  { id: 'cursor-agent', name: 'Cursor', vendor: 'Cursor', commands: ['agent', 'cursor-agent'], kind: 'cli', icon: '↗' },
  // Three agents share the OpenCode CLI, one per model provider it connects to.
  { id: 'opencode-go', name: 'OpenCode Go', vendor: 'OpenCode', commands: ['opencode'], kind: 'cli', icon: '◈' },
  { id: 'opencode-zen', name: 'OpenCode Zen', vendor: 'OpenCode', commands: ['opencode'], kind: 'cli', icon: '◈' },
  { id: 'openrouter', name: 'OpenRouter', vendor: 'OpenRouter', commands: ['opencode'], kind: 'cli', icon: '◈' },
  { id: 'cursor', name: 'Cursor', vendor: 'Cursor', commands: ['cursor'], kind: 'desktop', icon: '↗' },
  { id: 'antigravity', name: 'Antigravity ACP', vendor: 'Google', commands: ['agy'], kind: 'acp', icon: '△' },
  { id: 'antigravity-desktop', name: 'Antigravity desktop', vendor: 'Google', commands: ['antigravity'], kind: 'desktop', icon: '△' },
]);

const envValue = (env, name) => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] || '';

export function validateRuntimeSettings(runtimes, platform = process.platform) {
  if (!Array.isArray(runtimes) || runtimes.length !== RUNTIMES.length || new Set(runtimes.map(r => r?.id)).size !== RUNTIMES.length) throw new Error('Provide settings for each supported runtime');
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const settings = {};
  for (const runtime of runtimes) {
    if (!RUNTIMES.some(r => r.id === runtime?.id)) throw new Error('Unknown runtime');
    if (typeof runtime.enabled !== 'boolean' || typeof runtime.executablePath !== 'string') throw new Error('Invalid runtime settings');
    const executablePath = runtime.executablePath.trim();
    if (executablePath.length > 2048 || /[\0\r\n]/.test(executablePath) || (executablePath && !paths.isAbsolute(executablePath))) throw new Error('Executable paths must be absolute file paths');
    if (platform === 'win32' && executablePath && !/\.(exe|cmd|bat)$/i.test(executablePath)) throw new Error('Choose an .exe, .cmd, or .bat executable');
    settings[runtime.id] = { enabled: runtime.enabled, executablePath };
    if (runtime.transport !== undefined && !['native', 'cli'].includes(runtime.transport)) throw new Error('Choose a native or CLI connection.');
    if (runtime.transport === 'cli' && !['codex', 'claude', 'cursor-agent'].includes(runtime.id) && !isOpenCodeRuntime(runtime.id)) throw new Error('This provider has no CLI compatibility adapter.');
    if (runtime.transport) settings[runtime.id].transport = runtime.transport;
    if (runtime.planQuota !== undefined) {
      if (runtime.id !== 'cursor-agent' || typeof runtime.planQuota !== 'boolean') throw new Error('Invalid runtime settings');
      settings[runtime.id].planQuota = runtime.planQuota;
    }
    if (runtime.model !== undefined && (typeof runtime.model !== 'string' || runtime.model.length > 150 || (runtime.model && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(runtime.model)))) throw new Error('Model must be a model ID using letters, numbers, dots, colons, slashes, underscores, or hyphens');
    if (runtime.model) settings[runtime.id].model = runtime.model;
    if (runtime.effort !== undefined && runtime.effort !== '' && !EFFORT_LEVELS[runtime.id]?.includes(runtime.effort)) throw new Error('Choose a supported thinking level for this agent');
    if (runtime.effort) settings[runtime.id].effort = runtime.effort;
    if (runtime.allowedModels !== undefined && runtime.allowedModels !== null) {
      if (!CHAT_RUNTIME_IDS.includes(runtime.id)) throw new Error('Available models can only be configured for chat agents.');
      if (!Array.isArray(runtime.allowedModels) || runtime.allowedModels.length > 200) throw new Error('Available models must be a list of up to 200 model IDs.');
      const normalized = [];
      for (const entry of runtime.allowedModels) {
        if (typeof entry !== 'string') throw new Error('Each available model must be a valid model ID.');
        const id = entry.trim();
        if (!id || !validModelId(id)) throw new Error('Each available model must be a valid model ID.');
        normalized.push(id);
      }
      settings[runtime.id].allowedModels = [...new Set(normalized)];
    }
  }
  return settings;
}

// Settings saved for the single OpenCode agent carry over to each provider agent.
export function migrateOpenCodeSettings(settings) {
  const legacy = settings?.opencode;
  if (!legacy) return false;
  for (const [id, { prefix }] of Object.entries(OPENCODE_PROVIDERS)) {
    if (settings[id]) continue;
    settings[id] = { enabled: legacy.enabled, executablePath: legacy.executablePath || '' };
    if (legacy.model?.startsWith(prefix)) settings[id].model = legacy.model;
    if (Array.isArray(legacy.allowedModels)) settings[id].allowedModels = legacy.allowedModels.filter(model => model.startsWith(prefix));
  }
  delete settings.opencode;
  return true;
}

// Discovery only inspects file metadata. It never launches a CLI or reads credentials.
export async function detectRuntimes({ env = process.env, platform = process.platform, home = os.homedir(), settings = {} } = {}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const local = envValue(env, 'LOCALAPPDATA');
  const roaming = envValue(env, 'APPDATA');
  const pathDirs = envValue(env, 'PATH').split(windows ? ';' : ':').map(p => p.trim().replace(/^"(.*)"$/, '$1')).filter(p => paths.isAbsolute(p));
  const common = [paths.join(home, '.local', 'bin'), paths.join(home, '.cargo', 'bin'), paths.join(home, '.bun', 'bin'), paths.join(home, '.opencode', 'bin'), paths.join(home, '.cursor', 'bin')];
  if (windows) {
    if (roaming) common.push(paths.join(roaming, 'npm'));
  } else common.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin');
  const codexBins = [];
  if (windows && local) {
    const root = paths.join(local, 'OpenAI', 'Codex', 'bin');
    // Desktop-managed Codex binaries use versioned directories and may not be on PATH.
    const versions = await readdir(root, { withFileTypes: true }).catch(() => []);
    codexBins.push(root, ...versions.filter(v => v.isDirectory()).slice(0, 40).map(v => paths.join(root, v.name)));
  }
  const runtimes = await Promise.all(RUNTIMES.map(async runtime => {
    const preference = settings[runtime.id];
    const override = preference?.executablePath || '';
    const directories = [...pathDirs, ...common];
    if (runtime.id === 'codex') directories.push(...codexBins);
    if (windows && local && runtime.id === 'cursor-agent') directories.push(paths.join(local, 'cursor-agent'));
    if (windows && local && runtime.id === 'antigravity') directories.push(paths.join(local, 'agy', 'bin'));
    if (windows && local && runtime.kind === 'desktop') {
      const folder = runtime.id === 'cursor' ? 'cursor' : 'Antigravity';
      directories.push(paths.join(local, 'Programs', folder, 'bin'), paths.join(local, 'Programs', folder, 'resources', 'app', 'bin'), paths.join(local, 'Programs', folder));
    }
    const managed = runtime.id === 'antigravity' && !override ? await installedAntigravity(antigravityRoot(env), platform) : null;
    const commands = runtime.commands;
    const candidates = override ? [override] : [...(managed ? [managed.executablePath] : []), ...[...new Set(directories)].flatMap(dir => commands.flatMap(command => (windows ? ['.exe', '.cmd', '.bat'] : ['']).map(ext => paths.join(dir, command + ext))))];
    let executablePath = null;
    let error = null;
    for (const candidate of candidates) {
      try {
        if (!(await stat(candidate)).isFile()) continue;
        await access(candidate, windows ? constants.F_OK : constants.X_OK);
        executablePath = candidate;
        break;
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') error = 'Some locations could not be accessed.';
      }
    }
    if (override && !executablePath) error = 'The configured file is missing or not executable.';
    const transport = preference?.transport || 'native';
    const bundledSdk = !override && transport === 'native' && ['claude', 'cursor-agent'].includes(runtime.id);
    const installed = Boolean(executablePath) || bundledSdk;
    return { ...runtime, ...(runtime.id === 'cursor-agent' ? { planQuota: preference?.planQuota !== false } : {}), transport, capabilities: providerCapabilities({ ...runtime, transport }), model: preference?.model || null, effort: preference?.effort || null, allowedModels: Array.isArray(preference?.allowedModels) ? [...preference.allowedModels] : null, installed, executablePath, configuredPath: override, enabled: installed && (preference?.enabled ?? true), selected: preference?.enabled ?? installed, source: override ? 'manual' : bundledSdk && !executablePath ? 'bundled-sdk' : 'automatic', error: installed ? null : error };
  }));
  return { runtimes, scannedAt: new Date().toISOString(), platform };
}
