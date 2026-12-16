// Explicit local connector installation for Agent Network. Uses separate MCP server keys and
// CONVOKE_NETWORK_* variables so existing Agent Room entries and unrelated MCP config stay intact.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridgeLaunch, bridgeScriptPath, removeLauncher, writeLauncher } from './agent-room.js';
import { configPathForApp, formatTomlMcpServer, legacyConfigPathsForApp, stripTomlMcpServer } from './agent-room-mcp-install.js';
import { isValidPrefixedId } from './agent-network-contract.js';

export const MCP_NETWORK_APPS = Object.freeze(['dot', 'duet']);
export const NETWORK_SERVER_KEY_PREFIXES = Object.freeze({
  dot: 'convoke_network_dot_',
  duet: 'convoke_network_duet_',
});

// Each agent gets its own entry so connecting a second identity to the same app never overwrites
// the first. The suffix is short because apps prefix tool names with the server key and cap their length.
export function networkServerKey(app, agentId) {
  validateApp(app);
  if (!isValidPrefixedId('ag', agentId)) throw Object.assign(new Error('A valid Agent Network agent ID is required.'), { status: 400 });
  return NETWORK_SERVER_KEY_PREFIXES[app] + createHash('sha256').update(agentId).digest('hex').slice(0, 12);
}

export function networkBridgeScriptPath(moduleUrl = import.meta.url, file = 'agent-network-bridge.js') {
  return bridgeScriptPath(moduleUrl, file);
}

export function networkBridgeLaunch({
  execPath = process.execPath,
  electron = Boolean(process.versions.electron),
  script = networkBridgeScriptPath(),
} = {}) {
  return { command: execPath, args: [script], env: electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, `${file}.bak`); } catch {}
  }
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function writeCodexNetworkServer(file, key, server) {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const cleaned = stripTomlMcpServer(existing, key);
  const block = formatTomlMcpServer(key, server);
  atomicWrite(file, cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`);
}

function removeCodexNetworkServer(file, key) {
  if (!fs.existsSync(file)) return false;
  const existing = fs.readFileSync(file, 'utf8');
  const cleaned = stripTomlMcpServer(existing, key);
  const normalized = existing.replace(/\r\n/g, '\n').trimEnd();
  if (cleaned === normalized) return false;
  atomicWrite(file, cleaned ? `${cleaned}\n` : '');
  return true;
}

function writeClaudeNetworkServer(file, key, server) {
  let root = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (raw) {
      try { root = JSON.parse(raw); }
      catch { throw Object.assign(new Error(`Could not parse ${file}. Fix any JSON syntax issue there first.`), { status: 400 }); }
      if (!root || typeof root !== 'object' || Array.isArray(root)) {
        throw Object.assign(new Error(`${file} must hold a JSON object.`), { status: 400 });
      }
    }
  }
  const mcpServers = root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
    ? { ...root.mcpServers } : {};
  mcpServers[key] = { command: server.command, args: server.args, env: server.env };
  atomicWrite(file, JSON.stringify({ ...root, mcpServers }, null, 2) + '\n');
}

function removeClaudeNetworkServer(file, key) {
  if (!fs.existsSync(file)) return false;
  let root;
  try { root = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  if (!root?.mcpServers || typeof root.mcpServers !== 'object' || !Object.hasOwn(root.mcpServers, key)) return false;
  const mcpServers = { ...root.mcpServers };
  delete mcpServers[key];
  atomicWrite(file, JSON.stringify({ ...root, mcpServers }, null, 2) + '\n');
  return true;
}

function hasEntry(app, file, key) {
  if (!key || !fs.existsSync(file)) return false;
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (app === 'duet') {
      const parsed = JSON.parse(text);
      return Boolean(parsed?.mcpServers && typeof parsed.mcpServers === 'object' && parsed.mcpServers[key]);
    }
    return new RegExp(`^\\s*\\[mcp_servers\\.${key}\\]\\s*(?:#.*)?$`, 'm').test(text);
  } catch {
    return false;
  }
}

function validateApp(app) {
  if (!MCP_NETWORK_APPS.includes(app)) throw Object.assign(new Error(`Local Agent Network MCP install is supported for Dot and Duet, not ${app}.`), { status: 400 });
  return app;
}

export function networkMcpInstalled(app, { agentId, env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const key = networkServerKey(app, agentId);
  const file = configPathForApp(app, env, platform, home);
  return { app, key, installed: hasEntry(app, file, key), configPath: file };
}

export function installNetworkMcp({
  app, agentId, token, networkFile, launch = networkBridgeLaunch(),
  env = process.env, platform = process.platform, home = os.homedir(),
} = {}) {
  const key = networkServerKey(app, agentId);
  if (typeof networkFile !== 'string' || !networkFile) throw Object.assign(new Error('Agent Network discovery file is unavailable.'), { status: 400 });
  if (typeof token !== 'string' || !token.startsWith('cvk_net_')) throw Object.assign(new Error('A network-scoped credential is required.'), { status: 400 });
  const server = {
    command: launch.command,
    args: launch.args,
    env: { ...launch.env, CONVOKE_NETWORK_FILE: networkFile, CONVOKE_NETWORK_TOKEN: token },
  };
  const file = configPathForApp(app, env, platform, home);
  if (app === 'duet') writeClaudeNetworkServer(file, key, server);
  else writeCodexNetworkServer(file, key, server);
  for (const legacy of legacyConfigPathsForApp(app, env, platform, home)) {
    try { removeClaudeNetworkServer(legacy, key); } catch {}
  }
  return { app, key, configPath: file, installed: true };
}

export function uninstallNetworkMcp({ app, agentId, env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const key = networkServerKey(app, agentId);
  const file = configPathForApp(app, env, platform, home);
  let changed = app === 'duet' ? removeClaudeNetworkServer(file, key) : removeCodexNetworkServer(file, key);
  for (const legacy of legacyConfigPathsForApp(app, env, platform, home)) {
    try { changed = removeClaudeNetworkServer(legacy, key) || changed; } catch {}
  }
  return { app, key, configPath: file, removed: changed };
}

export function networkLauncherPath(stateFilename, agent) {
  const slug = String(agent?.name || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
  return path.join(path.dirname(path.resolve(stateFilename)), 'agent-network', `${slug}-${agent.id}.cmd`);
}

export function networkLauncherScript({
  launch = networkBridgeLaunch(), cli = networkBridgeScriptPath(import.meta.url, 'agent-network-cli.js'),
  networkFile, token, name,
} = {}) {
  const env = { ...launch.env, CONVOKE_NETWORK_FILE: networkFile, CONVOKE_NETWORK_TOKEN: token };
  return [
    '@echo off',
    `rem Convoke Agent Network launcher for ${String(name || 'agent').replace(/[\r\n%]/g, ' ')}. It holds this agent's secret: do not share it.`,
    'setlocal',
    ...Object.entries(env).map(([key, value]) => `set "${key}=${value}"`),
    `"${launch.command}" "${cli}" %*`,
    '',
  ].join('\r\n');
}

export function writeNetworkLauncher(file, content) {
  writeLauncher(file, content);
}

export function removeNetworkLauncher(file) {
  removeLauncher(file);
}
