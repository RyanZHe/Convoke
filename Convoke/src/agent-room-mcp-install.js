// One-click local MCP config installer for desktop AI apps on this computer:
// - Dot (ChatGPT app / Codex): ~/.codex/config.toml -> [mcp_servers.convoke_dot]
// - Duet (Claude Desktop): claude_desktop_config.json -> mcpServers.convoke_duet
//   (on Windows, whichever copy the installed Claude build reads; see claudeWindowsConfigCandidates)
//
// Each app gets one workspace-wide local MCP entry so adding the app to new Spaces never
// requires editing config files or restarting the desktop app again.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridgeLaunch } from './agent-room.js';

export const MCP_INSTALL_APPS = Object.freeze(['dot', 'duet']);
const SERVER_KEYS = Object.freeze({ dot: 'convoke_dot', duet: 'convoke_duet' });

const sha256 = text => createHash('sha256').update(text).digest('hex');

const CLAUDE_CONFIG_FILE = 'claude_desktop_config.json';

function mtime(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return -1; }
}

// Every place Claude Desktop for Windows has kept its config, newest layout first:
// - %LOCALAPPDATA%\Claude-Data\claude_<id>\ (current builds move their data here and leave a
//   ".user-data-left" marker in the old folder; the old file is then ignored)
// - the Microsoft Store package's redirected copy of %APPDATA%\Claude, when one exists
// - %APPDATA%\Claude (classic installs)
function claudeWindowsConfigCandidates(env, home) {
  const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', CLAUDE_CONFIG_FILE);
  const listDirs = (root, pattern) => {
    try {
      return fs.readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && pattern.test(entry.name))
        .map(entry => path.join(root, entry.name));
    } catch { return []; }
  };
  const newest = dirs => dirs
    .map(dir => ({ dir, time: Math.max(mtime(path.join(dir, CLAUDE_CONFIG_FILE)), mtime(dir)) }))
    .sort((a, b) => b.time - a.time)
    .map(item => path.join(item.dir, CLAUDE_CONFIG_FILE));
  const dataDirs = newest(listDirs(path.join(localAppData, 'Claude-Data'), /^claude(?:_|$)/i));
  const packaged = listDirs(path.join(localAppData, 'Packages'), /^Claude_/i)
    .map(dir => path.join(dir, 'LocalCache', 'Roaming', 'Claude', CLAUDE_CONFIG_FILE))
    .filter(file => fs.existsSync(file));
  return [...dataDirs, ...packaged, roaming];
}

// Config files Claude Desktop no longer reads. Entries left there are cleaned up on install and
// removal so stale credentials do not linger.
export function legacyConfigPathsForApp(app, env = process.env, platform = process.platform, home = os.homedir()) {
  if (app !== 'duet' || platform !== 'win32') return [];
  if (typeof env.CONVOKE_CLAUDE_DESKTOP_CONFIG === 'string' && env.CONVOKE_CLAUDE_DESKTOP_CONFIG.trim()) return [];
  const [active, ...rest] = claudeWindowsConfigCandidates(env, home);
  return rest.filter(file => file !== active && fs.existsSync(file));
}

export function claudeDesktopConfigPath(env = process.env, platform = process.platform, home = os.homedir()) {
  if (typeof env.CONVOKE_CLAUDE_DESKTOP_CONFIG === 'string' && env.CONVOKE_CLAUDE_DESKTOP_CONFIG.trim()) {
    return path.resolve(env.CONVOKE_CLAUDE_DESKTOP_CONFIG.trim());
  }
  if (platform === 'win32') return claudeWindowsConfigCandidates(env, home)[0];
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude_desktop_config.json');
}

export function codexConfigPath(env = process.env, home = os.homedir()) {
  if (typeof env.CONVOKE_CODEX_CONFIG === 'string' && env.CONVOKE_CODEX_CONFIG.trim()) {
    return path.resolve(env.CONVOKE_CODEX_CONFIG.trim());
  }
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
}

export function configPathForApp(app, env = process.env, platform = process.platform, home = os.homedir()) {
  if (app === 'duet') return claudeDesktopConfigPath(env, platform, home);
  if (app === 'dot') return codexConfigPath(env, home);
  throw Object.assign(new Error(`Local MCP auto-install is supported for Dot and Duet.`), { status: 400 });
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

export function stripTomlMcpServer(source, key) {
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let skipping = false;
  const headerRe = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/;
  const targetPrefix = `mcp_servers.${key}`;
  for (const line of lines) {
    const match = headerRe.exec(line);
    if (match) {
      const section = match[1].trim();
      skipping = section === targetPrefix || section.startsWith(`${targetPrefix}.`);
    }
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

export function formatTomlMcpServer(key, server) {
  const quote = value => JSON.stringify(String(value));
  return [
    `[mcp_servers.${key}]`,
    `command = ${quote(server.command)}`,
    `args = [${server.args.map(quote).join(', ')}]`,
    'tool_timeout_sec = 660',
    '',
    `[mcp_servers.${key}.env]`,
    ...Object.entries(server.env).map(([name, value]) => `${name} = ${quote(value)}`),
  ].join('\n');
}

function writeCodexMcpServer(file, key, server) {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const cleaned = stripTomlMcpServer(existing, key);
  const block = formatTomlMcpServer(key, server);
  const next = cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`;
  atomicWrite(file, next);
}

function removeCodexMcpServer(file, key) {
  if (!fs.existsSync(file)) return false;
  const existing = fs.readFileSync(file, 'utf8');
  const cleaned = stripTomlMcpServer(existing, key);
  if (cleaned === existing.replace(/\r\n/g, '\n').trimEnd()) return false;
  atomicWrite(file, cleaned ? `${cleaned}\n` : '');
  return true;
}

function writeClaudeMcpServer(file, key, server) {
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
    ? { ...root.mcpServers }
    : {};
  mcpServers[key] = { command: server.command, args: server.args, env: server.env };
  atomicWrite(file, JSON.stringify({ ...root, mcpServers }, null, 2) + '\n');
}

function removeClaudeMcpServer(file, key) {
  if (!fs.existsSync(file)) return false;
  let root;
  try { root = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  if (!root?.mcpServers || typeof root.mcpServers !== 'object' || !Object.hasOwn(root.mcpServers, key)) return false;
  const mcpServers = { ...root.mcpServers };
  delete mcpServers[key];
  atomicWrite(file, JSON.stringify({ ...root, mcpServers }, null, 2) + '\n');
  return true;
}

function hasInstalledEntry(app, file) {
  const key = SERVER_KEYS[app];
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

export function publicLocalRoomMcp(data, { env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const saved = data?.localRoomMcp || {};
  const out = {};
  for (const app of MCP_INSTALL_APPS) {
    const configPath = configPathForApp(app, env, platform, home);
    const record = saved[app];
    const installed = Boolean(record?.tokenSha256?.length === 64 && hasInstalledEntry(app, configPath));
    out[app] = {
      installed,
      installedAt: installed ? record.installedAt || null : null,
      configFile: path.basename(configPath),
    };
  }
  return out;
}

export function workspaceAppForToken(data, token) {
  if (typeof token !== 'string' || !token.startsWith('cvk_local_')) return null;
  const supplied = Buffer.from(sha256(token));
  const saved = data?.localRoomMcp || {};
  for (const app of MCP_INSTALL_APPS) {
    const hash = saved[app]?.tokenSha256;
    if (typeof hash === 'string' && hash.length === 64 && timingSafeEqual(Buffer.from(hash), supplied)) return app;
  }
  return null;
}

export function installLocalRoomMcp(data, {
  apps = MCP_INSTALL_APPS,
  roomFile,
  launch = bridgeLaunch(),
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  now = Date.now(),
} = {}) {
  if (!roomFile) throw Object.assign(new Error('Agent Room discovery file is unavailable.'), { status: 400 });
  const list = Array.isArray(apps) && apps.length ? [...new Set(apps)] : [...MCP_INSTALL_APPS];
  for (const app of list) {
    if (!MCP_INSTALL_APPS.includes(app)) throw Object.assign(new Error(`Unsupported local MCP app: ${app}`), { status: 400 });
  }
  data.localRoomMcp ||= {};
  const installed = [];
  const iso = new Date(now).toISOString();
  for (const app of list) {
    const token = `cvk_local_${randomBytes(24).toString('base64url')}`;
    const server = {
      command: launch.command,
      args: launch.args,
      env: { ...launch.env, CONVOKE_ROOM_FILE: roomFile, CONVOKE_ROOM_TOKEN: token },
    };
    const file = configPathForApp(app, env, platform, home);
    const key = SERVER_KEYS[app];
    if (app === 'duet') writeClaudeMcpServer(file, key, server);
    else writeCodexMcpServer(file, key, server);
    for (const legacy of legacyConfigPathsForApp(app, env, platform, home)) {
      try { removeClaudeMcpServer(legacy, key); } catch {}
    }
    data.localRoomMcp[app] = { tokenSha256: sha256(token), installedAt: iso };
    installed.push({ app, key, configPath: file });
  }
  return { installed, status: publicLocalRoomMcp(data, { env, platform, home }) };
}

export function uninstallLocalRoomMcp(data, {
  apps = MCP_INSTALL_APPS,
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
} = {}) {
  const list = Array.isArray(apps) && apps.length ? [...new Set(apps)] : [...MCP_INSTALL_APPS];
  const removed = [];
  for (const app of list) {
    if (!MCP_INSTALL_APPS.includes(app)) continue;
    const file = configPathForApp(app, env, platform, home);
    const key = SERVER_KEYS[app];
    let changed = app === 'duet' ? removeClaudeMcpServer(file, key) : removeCodexMcpServer(file, key);
    for (const legacy of legacyConfigPathsForApp(app, env, platform, home)) {
      try { changed = removeClaudeMcpServer(legacy, key) || changed; } catch {}
    }
    if (data?.localRoomMcp?.[app]) {
      delete data.localRoomMcp[app];
      if (!Object.keys(data.localRoomMcp).length) delete data.localRoomMcp;
    }
    if (changed) removed.push(app);
  }
  return { removed, status: publicLocalRoomMcp(data, { env, platform, home }) };
}
