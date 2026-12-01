import { mkdir, mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { ACP_TIMEOUT, openAcp } from './acp.js';
import { finalizeActivity } from './activity.js';
import { createProjectFileTools, isProjectToolName, PROJECT_TOOL_INSTRUCTIONS } from './project-file-tools.js';
import { openProjectMcp } from './project-mcp.js';
import { installAntigravity, installedAntigravity, harnessFilename, nativeFilename, supportsNativeAcp, markAntigravitySignIn } from './antigravity-install.js';

const AUTH_METHODS = ['oauth-personal', 'oauth-business', 'gemini-api-key', 'agent-platform'];
export const antigravityRoot = (env = process.env) => path.resolve(env.CONVOKE_ANTIGRAVITY_HOME || path.join(os.homedir(), '.convoke', 'antigravity'));
const NO_LOCAL_TOOLS = ['run_workflow', 'run_command', 'command_status', 'send_command_input', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'view_file', 'view_file_outline', 'view_code_item', 'list_dir', 'find_by_name', 'grep_search', 'read_file', 'edit_file', 'delete_file', 'browser_subagent', 'invoke_subagent', 'schedule', 'manage_task'];
const WEB_TOOLS = ['search_web', 'read_url_content', 'view_content_chunk'];
const PERMISSION_KINDS = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];
const LOCAL_KINDS = ['read', 'edit', 'delete', 'move', 'execute'];
// Antigravity titles permission requests like "Run search_web?"; older builds used "search_web: query".
// The tool is identified by its exact name; a kind that touches local files or commands is never a web tool.
const webToolName = tool => String(tool.title || '').match(/^(?:Run\s+)?(search_web|read_url_content|view_content_chunk)(?!\w)/)?.[1] || null;
const isWebTool = tool => !LOCAL_KINDS.includes(tool.kind) && Boolean(webToolName(tool));

// Decides which agent permission requests reach the user: 'ask' shows an approval card, 'deny' cancels it and
// records it in the reply's activity. Project tools have their own policy in the project MCP server.
// Native local tools stay disabled, and the web toggle controls whether web tools can reach the user.
function permissionPolicy(tool, { webSearch }) {
  return webSearch && isWebTool(tool) ? 'ask' : 'deny';
}

// Only bounded, display-safe fields reach the renderer; the agent's text is untrusted.
function approvalRequest(tool, options) {
  let detail = '';
  try { detail = tool.rawInput === undefined ? '' : typeof tool.rawInput === 'string' ? tool.rawInput : JSON.stringify(tool.rawInput); } catch {}
  return {
    title: String(tool.title || 'Tool').slice(0, 120), kind: ({ search_web: 'search', read_url_content: 'fetch', view_content_chunk: 'fetch' })[webToolName(tool)] || (typeof tool.kind === 'string' ? tool.kind.slice(0, 30) : 'other'), detail: detail.slice(0, 400),
    options: options.map(option => ({ optionId: option.optionId, kind: option.kind, name: String(option.name || '').slice(0, 60) })),
  };
}
const validId = value => typeof value === 'string' && value.length <= 150 && /^[\w][\w.:/-]*$/.test(value);

export function accountModels(session) {
  const modelConfig = session.configOptions?.find(option => option.category === 'model' || option.id === 'model');
  const flatten = options => (options || []).flatMap(option => Array.isArray(option.options) ? flatten(option.options) : [option]);
  const available = modelConfig ? flatten(modelConfig.options).map(option => ({ id: option.value, label: option.name || option.value })) : (session.models?.availableModels || []).map(model => ({ id: model.modelId, label: model.name || model.modelId }));
  return { models: available.filter(model => validId(model.id)).map(model => ({ ...model, label: String(model.label).slice(0, 120) })), currentModel: modelConfig?.currentValue || session.models?.currentModelId || null };
}

export function parseAuthorizationUrl(value, codeLogin = false) {
  if (typeof value !== 'string' || value.length > 16384 || /\s/.test(value)) throw new Error('Invalid Google authorization URL.');
  const url = new URL(value), redirectUri = url.searchParams.get('redirect_uri'), state = url.searchParams.get('state');
  const pathAllowed = url.pathname === '/o/oauth2/v2/auth' || (codeLogin && url.pathname === '/o/oauth2/auth');
  const redirectAllowed = codeLogin ? redirectUri === 'https://antigravity.google/oauth-callback'
    : /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/$/.test(redirectUri || '') && Number(new URL(redirectUri).port) >= 1024;
  if (url.origin !== 'https://accounts.google.com' || !pathAllowed || url.username || url.password || url.hash || !state || state.length > 512 || url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('redirect_uri').length !== 1 || url.searchParams.get('response_type') !== 'code' || !redirectAllowed) throw new Error('Invalid Google authorization URL.');
  return { authorizationUrl: url.href, redirectUri, state };
}

function nativeArguments(root) {
  return ['acp', '--gemini-dir', path.join(root, 'profile'), '--app-data-dir', 'antigravity-acp', '--include-default-customizations=false', '--sandbox'];
}

// The runtime keeps its Google sign-in in its own documented store (the OS keyring); Convoke does not
// imitate a remote session or redirect credential storage.
function configureNativeEnvironment(env) {
  env.AGY_CLI_DISABLE_AUTO_UPDATE = '1';
}

// A sign-in link from the runtime: printed directly, or passed to Convoke's BROWSER helper.
export function loginUrl(line) {
  const text = line.trim(), helper = text.match(/__CONVOKE_AUTH_URL__(".*")/);
  if (helper) { try { return JSON.parse(helper[1]); } catch { return null; } }
  return text.match(/^https:\/\/accounts\.google\.com\/\S+$/)?.[0] || null;
}

// Each Convoke installation has its own Google profile; never use IDE/CLI tokens.
export async function prepareProfile(root, auth, env = process.env) {
  const profile = path.join(root, 'profile'), directory = path.join(profile, 'antigravity-acp');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ auth: { type: auth.method }, ...(auth.project || auth.location ? { gcp: { project: auth.project, location: auth.location } } : {}) }), { mode: 0o600 });
  const removed = /^(GEMINI_HOME|GEMINI_API_KEY|GEMINI_CLI_.*|GOOGLE_.*|GCLOUD_PROJECT|CLOUDSDK_CORE_PROJECT|AGY_ACP_.*|ANTIGRAVITY_HARNESS_PATH|BROWSER|ELECTRON_RUN_AS_NODE|CLAUDECODE|CHROME_CRASHPAD_PIPE_NAME)$/i;
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !removed.test(key)));
  if (auth.method === 'gemini-api-key' && auth.apiKey) childEnv.GEMINI_API_KEY = auth.apiKey;
  if (auth.method === 'agent-platform') {
    if (auth.apiKey) childEnv.GOOGLE_API_KEY = auth.apiKey;
    else if (env.GOOGLE_APPLICATION_CREDENTIALS) childEnv.GOOGLE_APPLICATION_CREDENTIALS = env.GOOGLE_APPLICATION_CREDENTIALS;
  }
  const quote = value => `'${value.replaceAll("'", `'"'"'`)}'`;
  const executable = process.execPath.replaceAll('\\', '/');
  const helper = "process.stderr.on('error',()=>process.exit(0)).write('__CONVOKE_AUTH_URL__'+JSON.stringify(process.argv[1])+'\\n',()=>process.exit(0))";
  const browser = [executable, '-e', helper, '--', '%s'].map(quote).join(' ');
  if (browser.includes(process.platform === 'win32' ? ';' : ':') || /[\r\n\0]/.test(executable) || executable.includes('%s')) throw new Error('This Node runtime path cannot suppress Antigravity browser launches safely.');
  const result = { ...childEnv, GEMINI_HOME: profile, PYTHONUNBUFFERED: '1', ELECTRON_RUN_AS_NODE: '1', BROWSER: browser, NO_COLOR: '1' };
  // Confirm Electron-as-Node also works in packaged builds before starting OAuth.
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', helper, '--', 'convoke-preflight'], { env: result, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', stdout = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Antigravity browser helper timed out.')); }, 10000);
    child.stdout.on('data', data => { stdout = (stdout + data).slice(0, 1000); });
    child.stderr.on('data', data => { output = (output + data).slice(0, 1000); });
    child.once('error', () => { clearTimeout(timer); reject(new Error('Antigravity browser helper could not start.')); });
    child.once('close', code => { clearTimeout(timer); if (code === 0 && !stdout && output === '__CONVOKE_AUTH_URL__"convoke-preflight"\n') resolve(); else reject(new Error('Antigravity browser suppression could not be verified.')); });
  });
  return result;
}

export function createAntigravity({ root = antigravityRoot(), env = process.env, fetchImpl = fetch, openAcpImpl = openAcp, installImpl = installAntigravity, timeoutMs = 180000 } = {}) {
  let status = { phase: 'idle', message: 'Install Antigravity ACP, then sign in with your Google account.', models: [], currentModel: null, authorizationUrl: null };
  let operation, authorization;
  let auth = { method: 'oauth-personal', project: '', location: '', apiKey: '' };
  const connections = new Set();
  const loaded = readFile(path.join(root, 'auth.json'), 'utf8').then(text => { const saved = JSON.parse(text); if (AUTH_METHODS.includes(saved.method)) auth = saved; }).catch(() => {});
  const safeError = error => {
    let message = String(error.message || 'Antigravity request failed.').slice(0, 700);
    if (auth.apiKey) message = message.split(auth.apiKey).join('[redacted]');
    return message.replace(/https?:\/\/\S+/g, '[provider URL]');
  };
  async function resolveRuntime(runtime) {
    if (runtime?.executablePath) {
      const executablePath = runtime.executablePath;
      return { executablePath, native: path.basename(executablePath).toLowerCase() === nativeFilename() };
    }
    const installed = await installedAntigravity(root);
    if (!installed) throw new Error('Install Antigravity ACP in Settings, or configure the agy executable path.');
    return installed;
  }
  async function nativeLogin(installed, signal) {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'convoke-agy-login-'));
    try {
      const childEnv = await prepareProfile(root, auth, env);
      configureNativeEnvironment(childEnv);
      signal.throwIfAborted();
      await new Promise((resolve, reject) => {
        const child = spawn(installed.executablePath, [...nativeArguments(root), '--login'], { cwd, env: childEnv, signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.on('error', reject);
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error('Google sign-in failed. Start a new sign-in and enter the code from the Antigravity page.')));
        for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', line => {
          const url = loginUrl(line);
          if (!url) return;
          try {
            // A local sign-in returns to the runtime's loopback listener; the code flow asks for a pasted code.
            let next, codeLogin = false;
            try { next = parseAuthorizationUrl(url); } catch { next = parseAuthorizationUrl(url, true); codeLogin = true; }
            if (authorization && authorization.authorizationUrl !== next.authorizationUrl) throw new Error('Google started more than one sign-in request.');
            authorization = codeLogin ? { ...next, submit: code => child.stdin.end(code + '\n') } : next;
            status = { ...status, phase: 'waiting', authorizationUrl: next.authorizationUrl, authorizationMode: codeLogin ? 'code' : 'loopback',
              message: codeLogin ? 'Open the Google sign-in link, then enter the code shown on the Antigravity page.' : 'Open the Google sign-in link to continue.' };
          } catch (error) { child.kill(); reject(error); }
        });
      });
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }
  async function connection(runtime, { signal, interactive = false, onUpdate, onApproval, onBlocked, webSearch = false, projectMcp, deadline = timeoutMs, directory } = {}) {
    await loaded;
    const installed = await resolveRuntime(runtime);
    const cwd = directory || await mkdtemp(path.join(os.tmpdir(), 'convoke-acp-'));
    let rpc, owned;
    try {
      const childEnv = await prepareProfile(root, auth, env);
      if (installed.native) configureNativeEnvironment(childEnv);
      else {
        const harness = path.join(path.dirname(installed.executablePath), harnessFilename());
        if (!(await stat(harness).catch(() => null))?.isFile()) throw new Error('Antigravity ACP needs its matching localharness_external helper beside the executable.');
        childEnv.ANTIGRAVITY_HARNESS_PATH = harness;
      }
      Object.assign(childEnv, process.platform === 'win32' ? { TEMP: cwd, TMP: cwd } : { TMPDIR: cwd });
      rpc = openAcpImpl({ executablePath: installed.executablePath, args: installed.native ? nativeArguments(root) : process.platform === 'linux' ? ['--uid='] : [], cwd, env: childEnv, signal, timeoutMs: deadline, onUpdate,
        onAuthorizationUrl: interactive ? value => {
          const next = parseAuthorizationUrl(value);
          if (authorization && authorization.authorizationUrl !== next.authorizationUrl) throw new Error('Google started more than one sign-in request. Retry sign-in.');
          authorization = next;
          status = { ...status, phase: 'waiting', message: 'Open the Google sign-in link to continue.', authorizationUrl: next.authorizationUrl, authorizationMode: 'loopback' };
        } : undefined,
        // The user decides each permission request that policy lets through; everything else is cancelled.
        onPermission: async params => {
          const cancelled = { outcome: { outcome: 'cancelled' } };
          const tool = params?.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {};
          const options = (Array.isArray(params?.options) ? params.options : []).filter(option => typeof option?.optionId === 'string' && option.optionId && option.optionId.length <= 150 && PERMISSION_KINDS.includes(option.kind)).slice(0, 6);
          const title = String(tool.title || '').replace(/^Run\s+/i, '');
          const server = projectMcp?.config.name;
          const prefix = server && [`mcp_${server}_`, `mcp__${server}__`, `${server}: `].find(value => title.startsWith(value));
          const name = prefix && title.slice(prefix.length).match(/^(project_\w+)(?:\?|:|$)/)?.[1];
          if (name && isProjectToolName(name)) {
            const once = options.find(option => option.kind === 'allow_once');
            return once ? { outcome: { outcome: 'selected', optionId: once.optionId } } : cancelled;
          }
          if (permissionPolicy(tool, { webSearch }) !== 'ask') { onBlocked?.(tool); return cancelled; }
          if (!onApproval || !options.length) return cancelled;
          const optionId = await onApproval(approvalRequest(tool, options));
          return options.some(option => option.optionId === optionId) ? { outcome: { outcome: 'selected', optionId } } : cancelled;
        },
      });
      owned = { close: async () => { try { await rpc.close(); } finally { connections.delete(owned); if (!directory) await rm(cwd, { recursive: true, force: true }).catch(() => {}); } } };
      connections.add(owned);
      const initialized = await rpc.request('initialize', { protocolVersion: installed.native ? 1 : 2, clientInfo: { name: 'convoke', title: 'Convoke', version: '0.1.0' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const agent = installed.native ? 'Antigravity ACP Server' : 'antigravity-acp';
      if (initialized.agentInfo?.name !== agent || ![1, 2].includes(initialized.protocolVersion)) throw new Error('Choose the official Antigravity ACP runtime.');
      const version = String(initialized.agentInfo.version || '').match(/(?:^|_)(\d+)\.(\d+)\.(\d+)$/);
      if (installed.native ? !supportsNativeAcp(initialized.agentInfo.version) : !version || Number(version[1]) < 1 || Number(version[1]) === 1 && (Number(version[2]) < 4 || Number(version[2]) === 4 && Number(version[3]) < 5)) throw new Error('Install the current official Antigravity ACP runtime in Settings.');
      return { rpc, cwd, close: owned.close, initialized, native: installed.native };
    } catch (error) {
      if (owned) connections.delete(owned);
      if (rpc) await rpc.close();
      if (!directory) await rm(cwd, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
  async function session(client, webSearch = false, savedId, systemPrompt, projectMcp) {
    await client.rpc.request('authenticate', { methodId: auth.method });
    if (operation?.kind === 'connecting') {
      authorization = null;
      status = { ...status, phase: 'verifying', authorizationUrl: null, message: 'Checking Antigravity account access and models…' };
    }
    const append = projectMcp ? `${PROJECT_TOOL_INSTRUCTIONS} Use the ${projectMcp.config.name} server.\n${systemPrompt || ''}`
      : systemPrompt || 'You are answering a conversation in Convoke. Do not read or change local files, run commands, invoke subagents, or use MCP servers. Answer the supplied conversation only.';
    const result = await client.rpc.request(savedId ? 'session/resume' : 'session/new', { ...(savedId ? { sessionId: savedId } : {}), cwd: client.cwd, mcpServers: projectMcp ? [projectMcp.config] : [], _meta: { antigravity: { disabledTools: [...NO_LOCAL_TOOLS, ...(!webSearch ? WEB_TOOLS : [])], systemPrompt: { append } } } });
    if (savedId && result.sessionId && result.sessionId !== savedId) throw new Error('Antigravity resumed an unexpected session. Reset agent memory.');
    return { ...result, sessionId: savedId || result.sessionId };
  }
  function recordSession(result) {
    const catalog = accountModels(result);
    if (!catalog.models.length) throw new Error('Antigravity signed in but returned no available models. Refresh models or check your account access.');
    status = { ...status, ...catalog, phase: 'ready', message: 'Connected to Antigravity. Account access and models verified.', authorizationUrl: null };
    authorization = null;
    return catalog;
  }
  function startTask(kind, work) {
    if (operation) throw new Error('Antigravity setup is already running. Wait or cancel it first.');
    if (connections.size) throw new Error('Wait for Antigravity work to finish before starting setup.');
    const controller = new AbortController();
    const task = { controller, kind }; operation = task;
    status = { ...status, phase: kind, authorizationUrl: null, message: kind === 'installing' ? 'Starting runtime installation…' : 'Starting Antigravity sign-in…' };
    authorization = null;
    task.promise = Promise.resolve().then(() => work(controller.signal)).catch(error => {
      status = { ...status, phase: controller.signal.aborted ? 'cancelled' : 'error', authorizationUrl: null, message: controller.signal.aborted ? 'Setup cancelled.' : safeError(error) };
      authorization = null;
    }).finally(() => { if (operation === task) operation = null; });
  }
  return {
    async status() { await loaded; return { ...status, installed: Boolean(await installedAntigravity(root)), auth: { method: auth.method, project: auth.project || '', location: auth.location || '', hasApiKey: Boolean(auth.apiKey) } }; },
    install() { startTask('installing', async signal => { await installImpl(root, { fetchImpl, signal, onProgress: message => { status = { ...status, message }; } }); status = { ...status, phase: 'idle', message: 'Antigravity ACP installed. Sign in to load your models.' }; }); },
    async configure(value) {
      await loaded;
      if (operation || connections.size) throw new Error('Wait for Antigravity work to finish before changing its sign-in method.');
      if (!AUTH_METHODS.includes(value.method) || ![value.project || '', value.location || ''].every(text => typeof text === 'string' && /^[\w.:-]{0,150}$/.test(text)) || (value.apiKey !== undefined && (typeof value.apiKey !== 'string' || /[\r\n\0]/.test(value.apiKey) || value.apiKey.length > 4096))) throw new Error('Invalid Antigravity sign-in settings.');
      const next = { method: value.method, project: value.project || '', location: value.location || '', apiKey: value.apiKey === undefined ? auth.method === value.method ? auth.apiKey : '' : value.apiKey };
      if (next.method === 'oauth-business' && (!next.project || !next.location)) throw new Error('Gemini Enterprise needs a GCP project and location.');
      if (next.method === 'gemini-api-key' && !next.apiKey) throw new Error('Enter a Gemini API key.');
      if (next.method === 'agent-platform' && !next.apiKey && (!next.project || !next.location)) throw new Error('Agent Platform needs an API key, or a GCP project and location with Application Default Credentials.');
      await mkdir(root, { recursive: true, mode: 0o700 });
      const temporary = path.join(root, `auth-${randomUUID()}.json`);
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
      const { rename } = await import('node:fs/promises');
      await rename(temporary, path.join(root, 'auth.json'));
      auth = next;
      status = { ...status, phase: 'idle', models: [], currentModel: null, message: 'Sign-in settings saved. Connect to verify access.' };
    },
    connect(runtime) {
      startTask('connecting', async signal => {
        await loaded;
        const installed = await resolveRuntime(runtime);
        if (installed.native && auth.method === 'oauth-personal') {
          await nativeLogin(installed, AbortSignal.any([signal, AbortSignal.timeout(5 * 60000)]));
          authorization = null;
        }
        const client = await connection(runtime, { signal, interactive: true, deadline: 5 * 60000 });
        try { recordSession(await session(client)); } finally { await client.close(); }
        await markAntigravitySignIn(root);
      });
    },
    async callback(value) {
      if (!operation || !authorization || typeof value !== 'string' || value.length > 16384) throw new Error('No Google sign-in is waiting for a return URL.');
      if (authorization.submit) {
        const code = value.trim();
        if (!/^[a-zA-Z0-9_./-]{8,2048}$/.test(code)) throw new Error('Enter the authorization code shown on the Antigravity page.');
        const { submit } = authorization;
        authorization = null;
        status = { ...status, phase: 'verifying', authorizationUrl: null, message: 'Checking Antigravity account access and models…' };
        submit(code);
        return;
      }
      const callback = new URL(value), expected = new URL(authorization.redirectUri);
      if (callback.origin !== expected.origin || callback.pathname !== expected.pathname || callback.username || callback.password || callback.hash || callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') !== authorization.state || callback.searchParams.getAll('code').length !== 1 || !callback.searchParams.get('code')) throw new Error('The return URL does not match this Google sign-in attempt.');
      const response = await fetchImpl(callback.href, { redirect: 'error', signal: AbortSignal.timeout(10000) });
      await response.body?.cancel();
      if (!response.ok) throw new Error('Google sign-in callback failed. Retry sign-in.');
    },
    async cancel() { if (operation) { operation.controller.abort(); await operation.promise; } },
    async logout(runtime) {
      if (operation || connections.size) throw new Error('Wait for Antigravity work to finish before signing out.');
      const client = await connection(runtime);
      try { await client.rpc.request('logout'); } finally { await client.close(); await markAntigravitySignIn(root); }
      if (auth.apiKey) { auth = { ...auth, apiKey: '' }; await writeFile(path.join(root, 'auth.json'), JSON.stringify(auth), { mode: 0o600 }); }
      status = { ...status, phase: 'idle', models: [], currentModel: null, message: 'Signed out of Antigravity.', authorizationUrl: null };
    },
    async catalog(runtime) {
      if (operation) return { models: status.models, currentModel: status.currentModel };
      let client;
      try { client = await connection(runtime, { deadline: 45000 }); return recordSession(await session(client)); }
      catch (error) { status = { ...status, phase: 'error', models: [], currentModel: null, authorizationUrl: null, message: safeError(error) }; throw new Error(safeError(error)); }
      finally { if (client) await client.close(); }
    },
    async run({ runtime, messages, images, signal, onMetadata, onActivity, onApproval, project, cwd, stateDirectory, sessionId: savedId, systemPrompt, timeoutMs: turnTimeoutMs }) {
      if (operation) throw new Error('Finish Antigravity setup in Settings before chatting.');
      if ([...connections].length >= 4) throw new Error('Antigravity is busy. Wait for a running reply to finish.');
      let content = '', sessionId, usage = null, context = null, model = null;
      const activity = { entries: [], changedFiles: [], truncated: false };
      const steps = new Map();
      onActivity?.(activity);
      // A refused request is shown as a failed step, so the reply records what the agent tried.
      const onBlocked = tool => {
        if (activity.entries.length >= 300) { activity.truncated = true; return; }
        const label = `Blocked: ${String(tool.title || tool.kind || 'tool').slice(0, 100)}`;
        const step = tool.toolCallId && steps.get(tool.toolCallId);
        if (step) Object.assign(step, { label, status: 'failed', blocked: true });
        else activity.entries.push({ kind: 'step', action: 'tool', label, detail: '', status: 'failed' });
        onActivity?.(activity);
      };
      const controller = new AbortController();
      const toolSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const projectMcp = project ? await openProjectMcp(createProjectFileTools(project, { signal: toolSignal, onApproval, onChange: file => {
        if (activity.changedFiles.length < 120 && !activity.changedFiles.includes(file)) activity.changedFiles.push(file);
        onActivity?.(activity);
      } })) : null;
      const client = await connection(runtime, { signal, directory: project ? stateDirectory : cwd, projectMcp, onApproval, onBlocked, deadline: turnTimeoutMs || (project ? 20 * 60000 : timeoutMs), webSearch: Boolean(runtime.webSearch), onUpdate: params => {
        if (params?.sessionId !== sessionId) return;
        const update = params.update;
        if (['agent_message_chunk', 'agent_thought_chunk'].includes(update?.sessionUpdate) && update.content?.type === 'text' && typeof update.content.text === 'string') {
          const text = update.content.text;
          if (update.sessionUpdate === 'agent_message_chunk') content += text;
          const kind = update.sessionUpdate === 'agent_thought_chunk' ? 'thinking' : 'text';
          let entry = activity.entries.at(-1);
          if (entry?.kind !== kind && activity.entries.length < 300) { entry = { kind, text: '' }; activity.entries.push(entry); }
          if (entry?.kind === kind) {
            const next = entry.text + text;
            if (next.length > 20000) activity.truncated = true;
            const clipped = next.slice(0, 20000);
            if (clipped !== entry.text) { entry.text = clipped; onActivity?.(activity); }
          } else activity.truncated = true;
        } else if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) {
          let step = steps.get(update.toolCallId);
          if (!step && activity.entries.length < 300) { step = { kind: 'step', action: 'tool', label: 'Tool', detail: '', status: 'running' }; steps.set(update.toolCallId, step); activity.entries.push(step); }
          if (step && !step.blocked) {
            Object.assign(step, { label: String(update.title || step.label).slice(0, 120), status: update.status === 'completed' ? 'done' : update.status === 'failed' ? 'failed' : 'running' });
            onActivity?.(activity);
          }
        } else if (update?.sessionUpdate === 'usage_update') {
          usage = update;
          // ACP reports the session's context occupancy and window as `used` and `size`.
          if (Number.isFinite(update.used)) context = { used: update.used, size: Number.isFinite(update.size) && update.size > 0 ? update.size : null };
        }
      } }).catch(error => { controller.abort(); projectMcp?.close(); throw error; });
      try {
        const created = await session(client, Boolean(runtime.webSearch), savedId, systemPrompt, projectMcp); sessionId = created.sessionId;
        if (!sessionId) throw new Error('Antigravity did not create a session.');
        let catalog = accountModels(created); model = catalog.currentModel;
        if (runtime.model) {
          if (!catalog.models.some(item => item.id === runtime.model)) throw new Error('This model is not available to your Antigravity account. Refresh models and choose another.');
          const option = created.configOptions?.find(item => item.category === 'model' || item.id === 'model');
          if (option) await client.rpc.request('session/set_config_option', { sessionId, configId: option.id, value: runtime.model });
          else await client.rpc.request('session/set_model', { sessionId, modelId: runtime.model });
          model = runtime.model;
        }
        onMetadata?.({ model });
        // ACP carries images as content blocks, only to agents that declare image prompts.
        if (images?.length && client.initialized.agentCapabilities?.promptCapabilities?.image !== true) throw new Error('This Antigravity runtime does not accept images. Update it in Settings, or choose another agent for images.');
        const imageBlocks = await Promise.all((images || []).map(async image => ({ type: 'image', mimeType: image.type, data: (await readFile(image.path)).toString('base64') })));
        const result = await client.rpc.request('session/prompt', { sessionId, prompt: [...imageBlocks, { type: 'text', text: messages.map(message => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n') }] });
        if (result.usage) usage = result.usage;
        if (result.stopReason !== 'end_turn' || !content.trim()) throw new Error(`Antigravity did not complete its answer (${result.stopReason || 'unknown reason'}).`);
        return { content: content.length > 10000 ? content.slice(0, 9940) + '\n\n[Response shortened to fit the conversation.]' : content, usage, model, sessionId, requestedModel: runtime.model || null, runtimeId: 'antigravity', runtimeName: 'Antigravity', activity: finalizeActivity(activity) };
      } catch (error) {
        const safe = new Error(safeError(error));
        if (error.code === ACP_TIMEOUT) { safe.code = ACP_TIMEOUT; safe.method = error.method; }
        safe.activity = activity;
        throw safe;
      }
      finally { controller.abort(); projectMcp?.close(); await client.close(); }
    },
    async close() { if (operation) operation.controller.abort(); await Promise.all([...connections].map(client => client.close())); if (operation) await operation.promise; },
  };
}
