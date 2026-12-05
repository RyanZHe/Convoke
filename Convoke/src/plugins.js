// Local plugins add panels to the right side of a conversation. Each plugin is a folder holding a
// convoke-plugin.json manifest and static files. Panels run in sandboxed frames that cannot reach
// Convoke; they talk to the app through a message bridge, limited to the permissions the person granted.
import { readdir, readFile, realpath, stat, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST = 'convoke-plugin.json';
export const MAX_PLUGINS = 32;
const ID = /^[a-z][a-z0-9-]{1,39}$/;
const PANEL_ID = /^[a-z][a-z0-9-]{0,39}$/;
const EVENTS = new Set(['context', 'attention', 'run-finished']);
const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_PLUGIN_STORAGE = 256 * 1024;

export const PLUGIN_PERMISSIONS = Object.freeze({
  conversation: 'Read the open conversation’s title, mode, and project folder',
  messages: 'Read the latest messages in the open conversation',
  composer: 'Insert text into the message box (you still send it)',
  storage: 'Save its own data in Convoke',
  notify: 'Show notifications in Convoke',
  attention: 'Read Attention Inbox items and finished runs',
  commands: 'Run shell commands in the project folder after you confirm each one',
});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

const here = path.dirname(fileURLToPath(import.meta.url));
export const EXAMPLES_DIR = path.join(here, '..', 'plugins');
export const EXAMPLE_PLUGINS = Object.freeze(['kanban', 'test-runner']);

export function pluginsRoot(env = process.env, storeFile = '') {
  if (env.CONVOKE_PLUGINS_DIR) return path.resolve(env.CONVOKE_PLUGINS_DIR);
  return path.join(path.dirname(storeFile || env.DATA_FILE || path.join(here, '..', '.local', 'state.json')), 'plugins');
}

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

// Checks a manifest and returns the normalized plugin, or throws a message for the settings list.
export function validateManifest(raw, folder) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The manifest must be a JSON object.');
  const id = raw.id;
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Use an id of 2–40 lowercase letters, numbers, and hyphens, starting with a letter.');
  if (folder && id !== folder) throw new Error(`The id "${id}" must match its folder name "${folder}".`);
  const name = text(raw.name, 60);
  if (!name) throw new Error('Give the plugin a name.');
  const panels = Array.isArray(raw.panels) ? raw.panels : [];
  if (!panels.length || panels.length > 4) throw new Error('Declare 1–4 panels.');
  const panelIds = new Set();
  const cleanPanels = panels.map(panel => {
    const panelId = panel?.id;
    if (typeof panelId !== 'string' || !PANEL_ID.test(panelId) || panelIds.has(panelId)) throw new Error('Give each panel a unique lowercase id.');
    panelIds.add(panelId);
    const title = text(panel.title, 24);
    if (!title) throw new Error(`Give panel "${panelId}" a title of up to 24 characters.`);
    const entry = typeof panel.entry === 'string' ? panel.entry.replace(/\\/g, '/') : '';
    if (!/^[\w][\w./-]{0,200}\.html?$/.test(entry) || entry.split('/').some(part => part === '..' || part === '.')) throw new Error(`Panel "${panelId}" needs an HTML entry file inside the plugin folder.`);
    return { id: panelId, title, entry };
  });
  const permissions = Array.isArray(raw.permissions) ? [...new Set(raw.permissions)] : [];
  const unknown = permissions.filter(item => !Object.hasOwn(PLUGIN_PERMISSIONS, item));
  if (unknown.length) throw new Error(`Unknown permission: ${unknown.join(', ')}.`);
  const events = Array.isArray(raw.events) ? [...new Set(raw.events)] : [];
  if (events.some(item => !EVENTS.has(item))) throw new Error('Events can be context, attention, and run-finished.');
  if ((events.includes('attention') || events.includes('run-finished')) && !permissions.includes('attention')) throw new Error('Listening for attention or run-finished events needs the attention permission.');
  const network = Array.isArray(raw.network) ? [...new Set(raw.network)] : [];
  if (network.length > 8) throw new Error('List up to 8 network origins.');
  const origins = network.map(item => {
    const url = typeof item === 'string' && URL.parse(item);
    if (!url || url.protocol !== 'https:' || url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || /[*\s;,']/.test(item)) throw new Error('Network origins must be plain HTTPS origins such as https://hooks.slack.com.');
    return url.origin;
  });
  return {
    id,
    name,
    version: text(raw.version, 20) || '0.0.0',
    description: text(raw.description, 280),
    author: text(raw.author, 80),
    panels: cleanPanels,
    permissions,
    events,
    network: origins,
    background: raw.background === true,
  };
}

// Every folder under the plugins root with a manifest, valid or not.
export async function discoverPlugins(root) {
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const folders = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name).sort().slice(0, MAX_PLUGINS);
  const plugins = [];
  for (const folder of folders) {
    const dir = path.join(root, folder);
    let raw;
    try { raw = await readFile(path.join(dir, MANIFEST), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') continue; plugins.push({ id: folder, name: folder, dir, error: `Could not read ${MANIFEST}: ${error.message}` }); continue; }
    try { plugins.push({ ...validateManifest(JSON.parse(raw), folder), dir }); }
    catch (error) { plugins.push({ id: folder, name: folder, dir, error: error instanceof SyntaxError ? `${MANIFEST} is not valid JSON.` : error.message }); }
  }
  return plugins;
}

// What the person allowed. A plugin that now asks for more stays off until it is reviewed again.
export function pluginStatus(plugin, settings = {}) {
  const saved = settings[plugin.id];
  const granted = Array.isArray(saved?.permissions) ? saved.permissions : [];
  const needsReview = Boolean(saved?.enabled) && !plugin.error && (plugin.permissions.some(item => !granted.includes(item)) || (plugin.network || []).some(origin => !(saved.network || []).includes(origin)));
  return { enabled: Boolean(saved?.enabled) && !plugin.error && !needsReview, needsReview, granted };
}

export function publicPlugin(plugin, settings) {
  const { dir, ...rest } = plugin;
  return { ...rest, ...pluginStatus(plugin, settings) };
}

// Reads a file inside the plugin folder; links and paths that leave the folder are refused.
export async function readPluginFile(plugin, relative) {
  const clean = String(relative || '').replace(/\\/g, '/');
  if (!clean || clean.split('/').some(part => !part || part === '..' || part === '.' || part.startsWith('.'))) throw Object.assign(new Error('Not found'), { status: 404 });
  const base = await realpath(plugin.dir);
  let file;
  try { file = await realpath(path.join(base, ...clean.split('/'))); }
  catch { throw Object.assign(new Error('Not found'), { status: 404 }); }
  if (!file.startsWith(base + path.sep)) throw Object.assign(new Error('Not found'), { status: 404 });
  const info = await stat(file);
  if (!info.isFile()) throw Object.assign(new Error('Not found'), { status: 404 });
  if (info.size > MAX_FILE_BYTES) throw Object.assign(new Error('Plugin files must be 5 MB or smaller.'), { status: 413 });
  const mime = MIME[path.extname(file).toLowerCase()];
  if (!mime) throw Object.assign(new Error('Unsupported plugin file type.'), { status: 415 });
  return { body: await readFile(file), mime };
}

// Panel frames get an opaque origin. Scripts and styles load only from the plugin's own folder,
// and network requests reach only the origins the manifest lists.
export function pluginFrameCsp(plugin, host) {
  const own = `http://${host}/plugins/${plugin.id}/`;
  const connect = plugin.network?.length ? plugin.network.join(' ') : "'none'";
  return `sandbox allow-scripts allow-forms allow-modals allow-downloads; default-src 'none'; script-src 'unsafe-inline' ${own}; style-src 'unsafe-inline' ${own}; img-src data: blob: ${own}; font-src data: ${own}; media-src data: blob: ${own}; connect-src ${connect}; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
}

// The `convoke` object a panel uses. Requests go to the parent window, which checks permissions.
export const PLUGIN_BRIDGE = `(function () {
  var pending = new Map(), listeners = new Map(), next = 0, context = null;
  function emit(event, data) { (listeners.get(event) || []).slice().forEach(function (fn) { try { fn(data); } catch (error) { console.error(error); } }); }
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.convokePlugin !== 1) return;
    var data = event.data;
    if (data.replyTo) {
      var waiting = pending.get(data.replyTo);
      if (!waiting) return;
      pending.delete(data.replyTo);
      if (data.error) waiting.reject(new Error(data.error)); else waiting.resolve(data.result);
      return;
    }
    if (data.event === 'context') context = data.data;
    if (data.event === 'theme') applyTheme(data.data);
    if (data.event) emit(data.event, data.data);
  });
  function applyTheme(theme) {
    if (!theme || typeof theme !== 'object') return;
    var style = document.documentElement.style;
    Object.keys(theme.tokens || {}).forEach(function (key) { if (/^--convoke-[a-z-]+$/.test(key)) style.setProperty(key, String(theme.tokens[key])); });
    document.documentElement.dataset.convokeTheme = theme.scheme === 'dark' ? 'dark' : 'light';
  }
  function call(method, params) {
    var id = 'r' + (++next);
    return new Promise(function (resolve, reject) {
      pending.set(id, { resolve: resolve, reject: reject });
      parent.postMessage({ convokePlugin: 1, id: id, method: method, params: params === undefined ? null : params }, '*');
    });
  }
  window.convoke = Object.freeze({
    version: 1,
    get context() { return context; },
    on: function (event, fn) { if (typeof fn !== 'function') return function () {}; var list = listeners.get(event) || []; list.push(fn); listeners.set(event, list); return function () { listeners.set(event, (listeners.get(event) || []).filter(function (item) { return item !== fn; })); }; },
    getContext: function () { return call('context'); },
    getMessages: function (limit) { return call('messages', { limit: limit }); },
    getAttention: function () { return call('attention'); },
    insertDraft: function (text) { return call('composer.insert', { text: String(text) }); },
    notify: function (message, options) { return call('notify', { message: String(message), tone: options && options.tone }); },
    openConversation: function (id) { return call('conversation.open', { id: String(id) }); },
    runCommand: function (command) { return call('command.run', { command: String(command) }); },
    storage: Object.freeze({
      get: function (key) { return call('storage.get', { key: key }); },
      set: function (key, value) { return call('storage.set', { key: key, value: value }); },
      remove: function (key) { return call('storage.set', { key: key, value: null }); },
      all: function () { return call('storage.all'); }
    })
  });
  parent.postMessage({ convokePlugin: 1, ready: true }, '*');
})();`;

// Adds the bridge before any of the panel's own scripts.
export function injectBridge(html) {
  const source = String(html);
  const tag = `<script>${PLUGIN_BRIDGE}</script>`;
  const head = source.match(/<head[^>]*>/i);
  if (head) return source.slice(0, head.index + head[0].length) + tag + source.slice(head.index + head[0].length);
  const doctype = source.match(/^\s*<!doctype[^>]*>/i);
  return doctype ? doctype[0] + tag + source.slice(doctype[0].length) : tag + source;
}

// Plugin data is a small JSON object per plugin.
export function updatePluginStorage(current, key, value) {
  if (typeof key !== 'string' || !key || key.length > 100) throw new Error('Storage keys must be 1–100 characters.');
  const next = { ...(current || {}) };
  if (value === null || value === undefined) delete next[key];
  else next[key] = JSON.parse(JSON.stringify(value));
  if (Object.keys(next).length > 200) throw new Error('A plugin can store up to 200 keys.');
  if (Buffer.byteLength(JSON.stringify(next)) > MAX_PLUGIN_STORAGE) throw new Error('A plugin can store up to 256 KB.');
  return next;
}

// Copies a bundled example into the plugins folder. Existing folders are left alone.
export async function installExample(root, name) {
  if (!EXAMPLE_PLUGINS.includes(name)) throw new Error('Unknown example plugin.');
  const target = path.join(root, name);
  await mkdir(root, { recursive: true });
  try { await mkdir(target); }
  catch (error) {
    if (error.code === 'EEXIST') throw Object.assign(new Error(`A plugin folder named "${name}" already exists.`), { status: 409 });
    throw error;
  }
  // A plain copy works both from a source checkout and from a packaged app archive.
  async function copy(from, to) {
    for (const entry of await readdir(from)) {
      const source = path.join(from, entry);
      if ((await stat(source)).isDirectory()) {
        await mkdir(path.join(to, entry));
        await copy(source, path.join(to, entry));
      }
      else await writeFile(path.join(to, entry), await readFile(source), { flag: 'wx' });
    }
  }
  try { await copy(path.join(EXAMPLES_DIR, name), target); }
  catch (error) { await rm(target, { recursive: true, force: true }).catch(() => {}); throw error; }
  return target;
}
