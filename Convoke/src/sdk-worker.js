import { randomUUID } from 'node:crypto';
import { canEditProject, isGitMetadataPath, needsProjectApproval } from './projects.js';
import fs from 'node:fs';
import { claudeTurnUsage } from './usage-snapshots.js';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readCursorSdkQuota } from './native-quota.js';
import { createProjectFileTools, PROJECT_TOOL_INSTRUCTIONS } from './project-file-tools.js';
import { SUBAGENT_SERVER, SUBAGENT_TOOL_ID, subagentToolTimeout } from './subagents.js';
import { TODO_MCP_SERVER, TODO_MCP_TOOL_IDS, TODO_TOOL_TIMEOUT_MS } from './project-task-agent.js';
import { FEATURE_MCP_SERVER, FEATURE_MCP_TOOL_IDS, FEATURE_TOOL_TIMEOUT_MS } from './features.js';
import { workspaceServerName } from './workspace-tools.js';
import { PREVIEW_MCP_SERVER, PREVIEW_MCP_TOOL_IDS, PREVIEW_TOOL_TIMEOUT_MS, PREVIEW_URL_PATTERN } from './preview-broker.js';
const privateValues = new Set();
let quotaRequest = false;

// Whether a file the agent wants to write is in the project's Git metadata, also through a link.
function writesGitMetadata(cwd, file) {
  if (typeof file !== 'string' || !file) return true;
  const root = path.resolve(cwd || '.');
  const target = path.resolve(root, file);
  const candidates = [path.relative(root, target)];
  try {
    let existing = target;
    const rest = [];
    while (!fs.existsSync(existing) && path.dirname(existing) !== existing) { rest.unshift(path.basename(existing)); existing = path.dirname(existing); }
    candidates.push(path.relative(fs.realpathSync.native(root), path.join(fs.realpathSync.native(existing), ...rest)));
  } catch { /* the lexical check still applies */ }
  return candidates.some(isGitMetadataPath);
}

// SDKs run in a separate process so environment, credentials and cancellation stay isolated.
export function claudeSdkOptions(packet, env = process.env, requestApproval) {
  const edit = canEditProject(packet.project);
  const ask = needsProjectApproval(packet.project) ? (packet.project.access === 'ask' ? ['Bash', 'Edit', 'Write'] : ['Bash']) : [];
  const web = packet.runtime.webSearch ? ['WebSearch', 'WebFetch'] : [];
  const tools = packet.project ? ['Read', 'Glob', 'Grep', ...(edit ? ['Edit', 'Write', 'Bash'] : []), ...web] : web;
  // In Auto, edits run without asking, except in Git metadata: canUseTool sees each one.
  const screened = packet.project?.access === 'auto' ? ['Edit', 'Write'] : [];
  const cleanEnv = { ...env }; delete cleanEnv.CLAUDECODE;
  const executablePath = packet.runtime.executablePath;
  const subagents = typeof packet.subagents?.url === 'string' && /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+\/mcp\/subagents\/[a-f0-9]+$/.test(packet.subagents.url) ? packet.subagents : null;
  const todoMcp = typeof packet.todoMcp?.url === 'string' && /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+\/mcp\/todos\/[a-f0-9]+$/.test(packet.todoMcp.url) ? packet.todoMcp : null;
  const featureMcp = typeof packet.featureMcp?.url === 'string' && /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+\/mcp\/features\/[a-f0-9]+$/.test(packet.featureMcp.url) ? packet.featureMcp : null;
  const previewMcp = typeof packet.previewMcp?.url === 'string' && PREVIEW_URL_PATTERN.test(packet.previewMcp.url) ? packet.previewMcp : null;
  const workspaceMcp = packet.workspaceMcp || [];
  const workspaceTools = workspaceMcp.flatMap(server => server.tools.map(tool => 'mcp__' + workspaceServerName(server.id) + '__' + tool));
  const mcpServers = {
    ...Object.fromEntries(workspaceMcp.map(server => [workspaceServerName(server.id), {
      type: 'http', url: server.url, ...(server.tokenEnv ? { headers: { Authorization: 'Bearer ' + env[server.tokenEnv] } } : {}),
    }])),
    ...(subagents ? { [SUBAGENT_SERVER]: { type: 'http', url: subagents.url, timeout: subagentToolTimeout(subagents), alwaysLoad: true } } : {}),
    ...(todoMcp ? { [TODO_MCP_SERVER]: { type: 'http', url: todoMcp.url, timeout: TODO_TOOL_TIMEOUT_MS, alwaysLoad: true } } : {}),
    ...(featureMcp ? { [FEATURE_MCP_SERVER]: { type: 'http', url: featureMcp.url, timeout: FEATURE_TOOL_TIMEOUT_MS, alwaysLoad: true } } : {}),
    ...(previewMcp ? { [PREVIEW_MCP_SERVER]: { type: 'http', url: previewMcp.url, timeout: PREVIEW_TOOL_TIMEOUT_MS, alwaysLoad: true } } : {}),
  };
  return {
    cwd: packet.cwd, env: cleanEnv, systemPrompt: packet.systemPrompt,
    ...(executablePath && !/\.(cmd|bat)$/i.test(executablePath) ? { pathToClaudeCodeExecutable: executablePath } : {}),
    ...(packet.runtime.model ? { model: packet.runtime.model } : {}),
    ...(packet.runtime.effort ? { effort: packet.runtime.effort } : {}),
    ...(packet.sessionId ? { resume: packet.sessionId } : {}),
    persistSession: Boolean(packet.persistent), includePartialMessages: true,
    tools, allowedTools: [...tools.filter(tool => !ask.includes(tool) && !screened.includes(tool)), ...(subagents ? [SUBAGENT_TOOL_ID] : []), ...(todoMcp ? TODO_MCP_TOOL_IDS : []), ...(featureMcp ? FEATURE_MCP_TOOL_IDS : []), ...(previewMcp ? PREVIEW_MCP_TOOL_IDS : []), ...workspaceTools],
    ...(ask.length ? { settings: { permissions: { ask, blockWritesOutsideWorkingDirectories: true } } } : {}),
    canUseTool: async (tool, input) => {
      if (screened.includes(tool)) {
        return writesGitMetadata(packet.cwd, input?.file_path)
          ? { behavior: 'deny', message: 'Files in .git cannot be edited without approval. Run a command instead, which asks the user first.' }
          : { behavior: 'allow', updatedInput: input };
      }
      if (ask.includes(tool)) {
        const command = tool === 'Bash';
        const detail = command ? input.command : JSON.stringify(input, null, 2);
        if (await requestApproval?.(command ? 'Run command' : tool + ' file', detail)) return { behavior: 'allow', updatedInput: input };
      }
      return { behavior: 'deny', message: 'This action was not approved.' };
    },
    permissionMode: edit && !ask.length ? 'acceptEdits' : 'default',
    settingSources: [], skills: [], plugins: [], mcpServers, strictMcpConfig: true,
    extraArgs: { 'disable-slash-commands': null, ...(packet.project ? { restricted: null } : {}) },
  };
}

// Image attachments are read here, in the worker, from paths the provider hub resolved.
export async function readPacketImages(packet, readFileImpl = readFile) {
  const images = Array.isArray(packet.images) ? packet.images.slice(0, 8) : [];
  return Promise.all(images.map(async image => {
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image?.type) || typeof image.path !== 'string') throw new Error('Unsupported image attachment.');
    return { type: image.type, data: (await readFileImpl(image.path)).toString('base64') };
  }));
}

export function claudeContext(latest, modelUsage = {}) {
  const usage = latest?.usage;
  if (!usage) return null;
  const used = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'].reduce((sum, key) => sum + (Number.isFinite(usage[key]) ? usage[key] : 0), 0);
  if (!used) return null;
  const entries = Object.entries(modelUsage || {});
  const match = entries.find(([id]) => latest.model && (id === latest.model || id.startsWith(latest.model) || latest.model.startsWith(id.replace(/\[.*\]$/, ''))))?.[1];
  const size = match?.contextWindow ?? (entries.length === 1 ? entries[0][1].contextWindow : null);
  return { used, size: Number.isFinite(size) && size > 0 ? size : null };
}

export async function runClaudeSdk(packet, emit, { query }, requestApproval) {
  const options = claudeSdkOptions(packet, process.env, requestApproval);
  let release;
  async function* noPrompt() { await new Promise(resolve => { release = resolve; }); }
  const images = packet.action === 'models' ? [] : await readPacketImages(packet);
  // With images the prompt is one streamed user message holding image blocks before the text.
  async function* withImages() {
    yield { type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content: [...images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.type, data: image.data } })), { type: 'text', text: packet.prompt }] } };
    // Keep the SDK control channel open for permission callbacks until the result.
    if (needsProjectApproval(packet.project)) await new Promise(resolve => { release = resolve; });
  }
  const request = query({ prompt: packet.action === 'models' || packet.action === 'usage' ? noPrompt() : (images.length || needsProjectApproval(packet.project)) ? withImages() : packet.prompt, options });
  try {
    if (packet.action === 'models') {
      const models = await request.supportedModels();
      return { models: models.map(model => ({
        id: model.value, label: model.displayName || model.value,
        ...(model.supportsEffort === false ? { effortLevels: [] } : Array.isArray(model.supportedEffortLevels) ? { effortLevels: model.supportedEffortLevels } : {}),
      })) };
    }
    if (packet.action === 'usage') {
      // Official read-only control request: no model turn, transcript scan, or credential handling.
      const usage = await request.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      return { usage };
    }
    let result, sessionId, latest = null;
    const modelUsage = new Set();
    for await (const event of request) {
      if (event.session_id) sessionId = event.session_id;
      if (event.type === 'system' && event.subtype === 'init' && event.model) { modelUsage.add(event.model); emit({ type: 'metadata', model: event.model }); }
      if (event.type === 'rate_limit_event') emit({ type: 'rate-limit', event });
      emit({ type: 'activity', event });
      // The newest main-thread call's prompt and answer are what the session now holds.
      if (event.type === 'assistant' && !event.parent_tool_use_id && event.message?.usage) latest = { usage: event.message.usage, model: event.message.model };
      if (event.type === 'result') { result = event; release?.(); }
    }
    if (!result || result.subtype !== 'success' || result.is_error || !result.result?.trim()) throw new Error(String(result?.errors?.join('; ') || result?.result || 'Claude returned no completed answer.').slice(0, 700));
    if (packet.persistent && !sessionId) throw new Error('Claude returned no session identifier.');
    return { content: result.result, usage: result.usage || null, context: claudeContext(latest, result.modelUsage), ...claudeTurnUsage(result, packet.usageSnapshot, Boolean(packet.sessionId)), model: Object.keys(result.modelUsage || {}).join(', ') || [...modelUsage].join(', ') || null, sessionId };
  } finally { release?.(); request.close(); }
}

export async function runCursorSdk(packet, emit, sdk, requestApproval) {
  const store = new sdk.FileCredentialStore(packet.authPath);
  const credential = await store.load();
  const apiKey = process.env.CURSOR_API_KEY || credential?.apiKey;
  if (apiKey) privateValues.add(apiKey);
  if (packet.action === 'auth-status') return { status: process.env.CURSOR_API_KEY ? 'environment' : (await sdk.Cursor.auth.status({ store })).status };
  if (packet.action === 'login') {
    await sdk.Cursor.auth.login({ store, openBrowser: false, apiKeyName: 'Convoke', onLoginUrl: url => emit({ type: 'login-url', url }) });
    return { status: 'logged-in' };
  }
  if (packet.action === 'logout') { await sdk.Cursor.auth.logout({ store }); return { status: process.env.CURSOR_API_KEY ? 'environment' : 'logged-out' }; }
  if (packet.action === 'usage') return readCursorSdkQuota({ apiKey, backendUrl: process.env.CURSOR_BACKEND_URL || (!process.env.CURSOR_API_KEY ? credential?.backendUrl : undefined) });
  if (!apiKey) throw new Error('Sign in to Cursor SDK in Settings, or set CURSOR_API_KEY. The Cursor CLI login is separate.');
  if (packet.action === 'models') {
    const models = await sdk.Cursor.models.list({ apiKey });
    return { models: models.map(model => ({ id: model.id, label: model.displayName || model.id, parameters: model.parameters, variants: model.variants })) };
  }
  const model = { id: !packet.runtime.model || packet.runtime.model === 'auto' ? 'default' : packet.runtime.model };
  // Large web results spill into the SDK's virtual /tmp. Read and Grep can
  // inspect those results without exposing host files or enabling edits/shell.
  const tools = packet.runtime.webSearch ? ['webSearch', 'webFetch', 'read', 'grep'] : [];
  const local = { cwd: packet.cwd, store: new sdk.JsonlLocalAgentStore(path.join(packet.cwd, 'cursor-store')), fs: sdk.tempFs(), settingSources: [] };
  if (packet.project) {
    tools.push('mcp');
    local.customTools = createProjectFileTools(packet.project, {
      onApproval: async ({ title, detail }) => await requestApproval?.(title, detail) ? 'allow' : 'deny',
      onChange: file => emit({ type: 'project-change', file }),
    });
  }
  const options = { apiKey, model, tools, mcpServers: {}, local };
  const agent = packet.sessionId ? await sdk.Agent.resume(packet.sessionId, options) : await sdk.Agent.create(options);
  try {
    let reportedModel;
    // Billing may arrive later; attribute only new per-turn billing records.
    const before = await agent.getUsage?.().catch(() => null);
    const images = await readPacketImages(packet);
    const text = [packet.project && PROJECT_TOOL_INSTRUCTIONS, packet.systemPrompt, packet.prompt].filter(Boolean).join('\n\n');
    const run = await agent.send(images.length ? { text, images: images.map(image => ({ data: image.data, mimeType: image.type })) } : text, { model, mcpServers: {}, onDelta: ({ update }) => { if (['text-delta', 'thinking-delta'].includes(update.type)) emit({ type: 'cursor-delta', update }); } });
    for await (const event of run.stream()) { if (event.type === 'system' && event.model?.id) reportedModel = event.model.id; emit({ type: 'cursor-activity', event }); }
    const result = await run.wait();
    if (result.status !== 'finished' || !result.result?.trim()) throw new Error(result.error?.message || `Cursor did not complete its answer (${result.status}).`);
    const after = await agent.getUsage?.().catch(() => null);
    const previousIds = new Set((before?.runs || []).map(entry => entry.runId));
    const billed = before && after?.runs?.filter(entry => !previousIds.has(entry.runId));
    const cents = billed?.length && billed.every(entry => Number.isFinite(entry.cost?.chargedCents)) ? billed.reduce((sum, entry) => sum + entry.cost.chargedCents, 0) : null;
    return { content: result.result, sessionId: agent.agentId, model: [result.model?.id, reportedModel, model.id].find(id => id && !['default', 'auto'].includes(id)) || null, usage: result.usage || null, costUsd: cents === null ? null : cents / 100 };
  } finally { agent.close(); }
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) { input += chunk; if (Buffer.byteLength(input) > 32 * 1024 * 1024) throw new Error('Provider input exceeded the limit.'); }
  const packet = JSON.parse(input);
  quotaRequest = packet.action === 'usage';
  const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
  // Library diagnostics belong on stderr, never on the structured result stream.
  console.log = console.warn = (...values) => process.stderr.write(values.map(String).join(' ').slice(0, 2000) + '\n');
  const approvals = new Map();
  if (process.send) process.on('message', response => {
    approvals.get(response?.id)?.(response.allowed === true);
    approvals.delete(response?.id);
  });
  const requestApproval = (title, detail) => new Promise(resolve => {
    if (!process.connected) return resolve(false);
    const id = randomUUID();
    approvals.set(id, resolve);
    process.send({ id, title, detail }, error => { if (error) { approvals.delete(id); resolve(false); } });
  });
  const result = packet.runtime.id === 'claude'
    ? await runClaudeSdk(packet, emit, await import('@anthropic-ai/claude-agent-sdk'), requestApproval)
    : await runCursorSdk(packet, emit, await import('@cursor/sdk'), requestApproval);
  emit({ type: 'result', result });
  await new Promise(resolve => process.stdout.write('', resolve));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The SDK's native handles and fetch's Windows handles need normal shutdown
  // after a quota probe; forced exit can assert in libuv after emitting a result.
  main().then(() => { if (quotaRequest) process.exitCode = 0; else process.exit(0); }, error => {
    let message = String(error.message || 'SDK request failed.').slice(0, 700);
    for (const value of privateValues) message = message.split(value).join('[redacted]');
    for (const [key, value] of Object.entries(process.env)) if (/(KEY|TOKEN|SECRET|PASSWORD)$/i.test(key) && value?.length > 8) message = message.split(value).join('[redacted]');
    const quotaError = ['credentials', 'auth', 'network', 'rate_limit', 'response'].includes(error.code) ? { code: error.code, ...(/^[a-f0-9]{64}$/.test(error.accountKey || '') ? { accountKey: error.accountKey } : {}) } : {};
    process.stdout.write(JSON.stringify({ type: 'error', message, ...quotaError }) + '\n', () => { if (quotaRequest) process.exitCode = 1; else process.exit(1); });
  });
}
