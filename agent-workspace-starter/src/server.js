import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, configuredAgents, updateAgentSettings, VALID_MODES, newConversation, addMessage, discussionTargets } from './core.js';
import { DEFAULT_MODEL, compareModelsFromEnv, buildAgentMessages, conversationContext, callOpenRouter } from './providers.js';
import { paperclipConfig, paperclipRequest, createPaperclipTask } from './paperclip.js';
import { detectRuntimes, validateRuntimeSettings } from './runtimes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');
const allowedAssets = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/styles.css', ['styles.css', 'text/css; charset=utf-8']]]);

function respond(res, code, data, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) throw new Error('Request exceeds 64 KB');
  }
  try { return JSON.parse(raw || '{}'); } catch { throw new Error('Invalid JSON'); }
}
function responseState(store, env) {
  const pc = paperclipConfig(env);
  return {
    teammates: configuredAgents(store.data),
    conversations: store.data.conversations,
    messages: store.data.messages,
    tasks: store.data.tasks,
    capabilities: { openrouter: Boolean(env.OPENROUTER_API_KEY), paperclip: Boolean(pc.baseUrl && pc.token && pc.companyId), defaultModel: env.OPENROUTER_DEFAULT_MODEL || DEFAULT_MODEL, compareModels: compareModelsFromEnv(env.OPENROUTER_COMPARE_MODELS), assignees: Object.fromEntries(Object.entries(pc.assignees).map(([id, value]) => [id, Boolean(value)])) },
  };
}
function getRoom(store, roomId) {
  const room = store.data.conversations.find(c => c.id === roomId);
  if (!room) throw new Error('Conversation not found');
  return room;
}
function saveReply(store, roomId, senderId, body, kind = 'message', meta = {}) {
  const message = addMessage(store.data, roomId, senderId, body, kind, meta);
  store.save();
  return message;
}
async function executeMode({ store, env, room, body, mode, assignee, fetchImpl }) {
  const key = env.OPENROUTER_API_KEY || '';
  const defaultModel = env.OPENROUTER_DEFAULT_MODEL || DEFAULT_MODEL;
  const roomId = room.id;
  const agents = configuredAgents(store.data);
  if (mode === 'delegate') {
    const target = String(assignee || 'builder').toLowerCase();
    if (!agents.find(a => a.id === target)?.enabled) throw new Error('Selected assignee is disabled');
    if (!room.participantIds.includes(target)) throw new Error('Selected assignee is not a conversation participant');
    const created = await createPaperclipTask({ config: paperclipConfig(env), conversation: room, title: body.trim().slice(0, 120), description: body, assignee: target, fetchImpl });
    const issue = created.issue || created;
    if (!issue.id) throw new Error('Paperclip did not return an issue ID');
    const record = { id: issue.id, identifier: issue.identifier || issue.id, title: issue.title || body.slice(0, 120), status: issue.status || 'todo', assigneeId: target, conversationId: roomId, createdAt: new Date().toISOString() };
    store.data.tasks.push(record);
    store.save();
    saveReply(store, roomId, 'system', `Created Paperclip task ${record.identifier} for ${target}. Status: ${record.status}. The task has been assigned, not necessarily executed.`, 'task', { issueId: record.id });
    return;
  }
  if (!key) throw new Error('OPENROUTER_API_KEY is not configured. Your message was saved; add a key to run live models.');
  if (mode === 'compare') {
    const models = compareModelsFromEnv(env.OPENROUTER_COMPARE_MODELS);
    const question = conversationContext(store.data, roomId, 12);
    const outputs = await Promise.allSettled(models.map(m => callOpenRouter({ model: m, messages: [{ role: 'user', content: question }], apiKey: key, fetchImpl })));
    outputs.forEach((out, i) => {
      const m = models[i];
      if (out.status === 'fulfilled') saveReply(store, roomId, `model:${m}`, out.value.content, 'comparison', { model: out.value.model, usage: out.value.usage });
      else saveReply(store, roomId, `model:${m}`, `Failed: ${out.reason.message}`, 'error');
    });
    return;
  }
  if (mode === 'fusion') {
    const question = conversationContext(store.data, roomId, 12);
    const result = await callOpenRouter({ model: 'openrouter/fusion', messages: [{ role: 'user', content: question }], apiKey: key, fetchImpl, forceFusion: true, timeoutMs: 120000 });
    saveReply(store, roomId, 'fusion', result.content, 'fusion', { model: result.model, usage: result.usage });
    return;
  }
  const availableRoom = { ...room, participantIds: room.participantIds.filter(id => agents.find(a => a.id === id)?.enabled) };
  const mentions = [...body.matchAll(/@([a-z][\w-]*)\b/gi)].map(m => m[1].toLowerCase());
  if (agents.some(a => !a.enabled && room.participantIds.includes(a.id) && mentions.includes(a.id))) throw new Error('A mentioned teammate is disabled. Enable them in Settings to get a reply.');
  if (!availableRoom.participantIds.length) throw new Error('No available teammates in this conversation. Enable a teammate in Settings.');
  const targets = discussionTargets(availableRoom, body, mode);
  for (const target of targets) {
    const context = conversationContext(store.data, roomId, 16);
    try {
      const result = await callOpenRouter({ model: agents.find(a => a.id === target).model || defaultModel, messages: buildAgentMessages(target, context, agents), apiKey: key, fetchImpl });
      saveReply(store, roomId, target, result.content, 'message', { model: result.model, usage: result.usage });
    } catch (err) {
      saveReply(store, roomId, target, `Could not respond: ${err.message}`, 'error');
    }
  }
}
export function createApp({ store, env = process.env, fetchImpl = fetch, detectRuntimesImpl = detectRuntimes } = {}) {
  const storage = store || new Store(env.DATA_FILE || path.join(__dirname, '..', '.local', 'state.json'));
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const origin = req.headers.origin;
      if (origin && req.method !== 'GET') {
        const host = req.headers.host;
        if (new URL(origin).host !== host || !origin.startsWith('http://')) return respond(res, 403, { error: 'Cross-origin mutations are blocked' });
      }
      if (req.method === 'GET' && allowedAssets.has(pathname)) {
        const [file, mime] = allowedAssets.get(pathname);
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(await readFile(path.join(publicDir, file)));
        return;
      }
      if (req.method === 'GET' && pathname === '/api/state') return respond(res, 200, responseState(storage, env));
      if (req.method === 'GET' && pathname === '/api/settings/runtimes') {
        return respond(res, 200, await detectRuntimesImpl({ env, settings: storage.data.runtimeSettings || {} }));
      }
      if (req.method === 'PUT' && pathname === '/api/settings/runtimes') {
        const { runtimes } = await readBody(req);
        const settings = validateRuntimeSettings(runtimes);
        const result = await detectRuntimesImpl({ env, settings });
        if (result.runtimes.some(r => r.configuredPath && !r.installed)) throw new Error('A configured executable could not be found. Check its absolute path.');
        storage.data.runtimeSettings = settings;
        storage.save();
        return respond(res, 200, result);
      }
      if (req.method === 'PUT' && pathname === '/api/settings/agents') {
        const { agents } = await readBody(req);
        updateAgentSettings(storage.data, agents);
        storage.save();
        return respond(res, 200, { state: responseState(storage, env) });
      }
      if (req.method === 'POST' && pathname === '/api/conversations') {
        const { title, participantIds } = await readBody(req);
        const room = newConversation(storage.data, title, participantIds);
        storage.save();
        return respond(res, 201, { room, state: responseState(storage, env) });
      }
      const match = pathname.match(/^\/api\/conversations\/([\w-]+)\/messages$/);
      if (req.method === 'POST' && match) {
        const room = getRoom(storage, match[1]);
        const { body, mode = 'ask', assignee = 'builder' } = await readBody(req);
        if (!VALID_MODES.has(mode)) throw new Error('Invalid execution mode');
        addMessage(storage.data, room.id, 'you', body, 'message', { mode });
        storage.save();
        try {
          await executeMode({ store: storage, env, room, body, mode, assignee, fetchImpl });
          return respond(res, 200, { state: responseState(storage, env) });
        } catch (err) {
          saveReply(storage, room.id, 'system', `Operation not completed: ${err.message}`, 'error');
          return respond(res, 424, { error: err.message, state: responseState(storage, env) });
        }
      }
      if (req.method === 'POST' && pathname === '/api/tasks/refresh') {
        const config = paperclipConfig(env);
        const refreshed = [];
        for (const task of storage.data.tasks) {
          try {
            const result = await paperclipRequest(config, `/api/issues/${encodeURIComponent(task.id)}`, { fetchImpl });
            const issue = result.issue || result;
            task.status = issue.status || task.status;
            task.title = issue.title || task.title;
            refreshed.push(task.id);
          } catch (err) { task.refreshError = err.message; }
        }
        storage.save();
        return respond(res, 200, { refreshed, state: responseState(storage, env) });
      }
      return respond(res, 404, { error: 'Not found' });
    } catch (err) {
      respond(res, 400, { error: err.message || 'Unexpected error' });
    }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('Prototype can only listen on loopback; it has no authentication');
  const port = Number(process.env.PORT || 3788);
  createApp().listen(port, host, () => console.log(`Teammates prototype: http://${host}:${port}`));
}
