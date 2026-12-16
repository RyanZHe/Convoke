import { canEditProject, needsProjectApproval } from './projects.js';
import { projectTools, runProjectTool } from './codex-project-tools.js';
import { openJsonRpc } from './json-rpc.js';
import { createActivityTracker, finalizeActivity } from './activity.js';
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SUBAGENT_SERVER, subagentToolTimeout } from './subagents.js';
import { workspaceServerName } from './workspace-tools.js';
import { TODO_MCP_SERVER, TODO_TOOL_TIMEOUT_MS } from './project-task-agent.js';
import { FEATURE_MCP_SERVER, FEATURE_TOOL_TIMEOUT_MS } from './features.js';
import { PREVIEW_MCP_SERVER, PREVIEW_TOOL_TIMEOUT_MS, PREVIEW_URL_PATTERN } from './preview-broker.js';
import { withoutControlSecrets } from './child-env.js';

// Convoke's per-turn subagent endpoint, as Codex MCP configuration. Its one tool needs no approval.
export function codexSubagentConfig(subagents) {
  if (!subagents?.url) return {};
  const key = `mcp_servers.${SUBAGENT_SERVER}`;
  return { [`${key}.url`]: subagents.url, [`${key}.startup_timeout_sec`]: 20, [`${key}.tool_timeout_sec`]: Math.round(subagentToolTimeout(subagents) / 1000), [`${key}.default_tools_approval_mode`]: 'approve' };
}

// Convoke's per-turn folder TODO MCP endpoint for Codex.
export function codexTodoConfig(todoMcp) {
  if (typeof todoMcp?.url !== 'string' || !/^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+\/mcp\/todos\/[a-f0-9]+$/.test(todoMcp.url)) return {};
  const key = `mcp_servers.${TODO_MCP_SERVER}`;
  return { [`${key}.url`]: todoMcp.url, [`${key}.startup_timeout_sec`]: 15, [`${key}.tool_timeout_sec`]: Math.round(TODO_TOOL_TIMEOUT_MS / 1000), [`${key}.default_tools_approval_mode`]: 'approve' };
}

// Convoke's per-turn feature proposal endpoint for Codex. It can list and propose, never decide.
export function codexFeatureConfig(featureMcp) {
  if (typeof featureMcp?.url !== 'string' || !/^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+\/mcp\/features\/[a-f0-9]+$/.test(featureMcp.url)) return {};
  const key = `mcp_servers.${FEATURE_MCP_SERVER}`;
  return { [`${key}.url`]: featureMcp.url, [`${key}.startup_timeout_sec`]: 15, [`${key}.tool_timeout_sec`]: Math.round(FEATURE_TOOL_TIMEOUT_MS / 1000), [`${key}.default_tools_approval_mode`]: 'approve' };
}

// Convoke's per-turn live preview endpoint for Codex: the agent drives the preview the user watches.
export function codexPreviewConfig(previewMcp) {
  if (typeof previewMcp?.url !== 'string' || !PREVIEW_URL_PATTERN.test(previewMcp.url)) return {};
  const key = `mcp_servers.${PREVIEW_MCP_SERVER}`;
  return { [`${key}.url`]: previewMcp.url, [`${key}.startup_timeout_sec`]: 15, [`${key}.tool_timeout_sec`]: Math.round(PREVIEW_TOOL_TIMEOUT_MS / 1000), [`${key}.default_tools_approval_mode`]: 'approve' };
}

export function codexWorkspaceMcpConfig(servers = []) {
  return Object.fromEntries(servers.flatMap(server => {
    const key = 'mcp_servers.' + workspaceServerName(server.id);
    return [
      [key + '.url', server.url],
      [key + '.enabled_tools', server.tools],
      [key + '.default_tools_approval_mode', 'approve'],
      ...(server.tokenEnv ? [[key + '.bearer_token_env_var', server.tokenEnv]] : []),
    ];
  }));
}

export function codexLaunchArguments({ webSearch = false, platform = process.platform } = {}) {
  return ['app-server', '--listen', 'stdio://', '-c', `web_search=${webSearch ? 'live' : 'disabled'}`, ...(platform === 'win32' ? ['-c', 'windows.sandbox=unelevated'] : [])];
}

export function createCodexProvider({ openRpcImpl = openJsonRpc } = {}) {
  const active = new Set();
  let profileWrite = Promise.resolve();
  async function prepareProfile(directory, cwd) {
    profileWrite = profileWrite.catch(() => {}).then(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const filename = path.join(directory, 'convoke-projects.json');
      const projects = new Set(JSON.parse(await readFile(filename, 'utf8').catch(() => '[]')));
      for (const project of projects) if (!(await stat(project).catch(() => null))?.isDirectory()) projects.delete(project);
      projects.add(cwd);
      // Untrusted roots do not contribute project configuration to this managed profile.
      const config = 'cli_auth_credentials_store = "file"\n[features]\napps = false\nmulti_agent = false\n' + [...projects].map(project => `[projects.${JSON.stringify(project)}]\ntrust_level = "untrusted"\n`).join('');
      const temporary = path.join(directory, `config-${randomUUID()}.tmp`);
      await writeFile(temporary, config, { mode: 0o600 }); await rename(temporary, path.join(directory, 'config.toml'));
      await writeFile(filename, JSON.stringify([...projects]), { mode: 0o600 });
    });
    await profileWrite;
  }
  async function connect(options, hooks = {}) {
    if (process.versions.electron && path.resolve(options.runtime.executablePath || '') === path.resolve(process.execPath)) throw new Error('Choose the Codex CLI executable, not the Convoke application.');
    if (!options.profileDirectory) throw new Error('Codex native profile directory is required.');
    await prepareProfile(options.profileDirectory, options.cwd);
    const env = { ...withoutControlSecrets(options.env), NO_COLOR: '1' }; delete env.ELECTRON_RUN_AS_NODE; delete env.CLAUDECODE;
    env.CODEX_HOME = options.profileDirectory;
    const rpc = openRpcImpl({ executablePath: options.runtime.executablePath, args: codexLaunchArguments({ webSearch: options.runtime.webSearch }), cwd: options.cwd, env, signal: options.signal, timeoutMs: options.timeoutMs || (options.project ? 20 * 60000 : 180000), ...hooks,
      onRequest: (method, params) => {
        if (method === 'item/tool/call' && needsProjectApproval(options.project)) return runProjectTool(params, options, rpc);
        if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) return { decision: 'decline' };
        if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
        throw new Error('Interactive questions and external tools are unavailable.');
      },
    });
    active.add(rpc);
    try { await rpc.request('initialize', { ...(needsProjectApproval(options.project) ? { capabilities: { experimentalApi: true } } : {}), clientInfo: { name: 'convoke', title: 'Convoke', version: '0.1.0' } }); rpc.notify('initialized'); return rpc; }
    catch (error) { await rpc.close(); active.delete(rpc); throw error; }
  }
  return {
    async account(action, options) {
      let finish, fail;
      const loggedIn = new Promise((resolve, reject) => { finish = resolve; fail = reject; }); loggedIn.catch(() => {});
      const rpc = await connect({ ...options, timeoutMs: action === 'login' ? 5 * 60000 : 30000 }, { onFailure: fail, onNotification: (method, params) => {
        if (method === 'account/login/completed') { if (params.success) finish(); else fail(new Error('Codex sign-in failed. Please retry.')); }
      } });
      try {
        if (action === 'auth-status') { const result = await rpc.request('account/read', { refreshToken: false }); return { status: result.account ? 'logged-in' : 'logged-out' }; }
        if (action === 'usage') return { account: (await rpc.request('account/read', { refreshToken: false })).account, limits: await rpc.request('account/rateLimits/read') };
        if (action === 'logout') { await rpc.request('account/logout'); return { status: 'logged-out' }; }
        const result = await rpc.request('account/login/start', { type: 'chatgpt' });
        options.onLoginUrl?.(result.authUrl); await loggedIn;
        const account = await rpc.request('account/read', { refreshToken: false });
        if (!account.account) throw new Error('Codex sign-in completed without account access.');
        return { status: 'logged-in' };
      } finally { active.delete(rpc); await rpc.close(); }
    },
    async listModels(options) {
      const rpc = await connect(options);
      try {
        const result = await rpc.request('model/list', { limit: 100 });
        return (result.data || []).filter(model => model.hidden !== true).map(model => ({
          id: model.model || model.id, label: model.displayName || model.model || model.id,
          ...(Array.isArray(model.supportedReasoningEfforts) ? { effortLevels: model.supportedReasoningEfforts.map(option => option.reasoningEffort) } : {}),
        }));
      }
      finally { active.delete(rpc); await rpc.close(); }
    },
    async sendTurn(options) {
      const tracker = createActivityTracker('codex', { root: options.project?.path }); options.onActivity?.(tracker.state);
      let threadId, turnId, content = '', usage, context = null, previousUsageTotal, model = options.runtime.model || null;
      const items = new Map();
      let resolveTurn, rejectTurn;
      const completion = new Promise((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
      // Handshake errors can reject before the turn starts; keep the deferred handled.
      completion.catch(() => {});
      const rpc = await connect(options, { onFailure: rejectTurn, onNotification: (method, params) => {
        // Account-wide, so it carries no threadId. Usage bookkeeping must never fail the turn.
        if (method === 'account/rateLimits/updated') { try { options.onUsageLimits?.(params?.rateLimits); } catch { /* Ignore. */ } return; }
        if (!threadId || params?.threadId !== threadId) return;
        if (turnId && params.turnId && params.turnId !== turnId) return;
        if (method === 'item/agentMessage/delta') {
          const id = params.itemId; items.set(id, (items.get(id) || '') + (params.delta || ''));
          let entry = tracker.state.entries.find(item => item.providerItemId === id);
          if (!entry && tracker.state.entries.length < 300) { entry = { kind: 'text', text: '', providerItemId: id }; tracker.state.entries.push(entry); }
          if (entry) {
            const next = items.get(id).slice(0, 20000);
            if (next !== entry.text) { entry.text = next; options.onActivity?.(tracker.state); }
          }
        } else if (['item/reasoning/summaryTextDelta', 'item/reasoning/textDelta'].includes(method)) {
          const id = `thinking:${params.itemId}`;
          const text = (items.get(id) || '') + (params.delta || ''); items.set(id, text);
          if (tracker.push({ type: 'item.updated', item: { id: params.itemId, type: 'reasoning', text } })) options.onActivity?.(tracker.state);
        } else if (method === 'item/started' || method === 'item/completed') {
          const item = params.item;
          if (item?.type === 'agentMessage' && method === 'item/completed') {
            content = item.text || items.get(item.id) || content;
            const entry = tracker.state.entries.find(entry => entry.providerItemId === item.id);
            if (entry) { entry.text = content.slice(0, 20000); delete entry.providerItemId; options.onActivity?.(tracker.state); }
            else if (tracker.push({ type: 'item.completed', item: { ...item, type: 'agent_message' } })) options.onActivity?.(tracker.state);
          }
          else if (item?.type === 'dynamicToolCall' && projectTools.some(spec => spec.name === item.tool)) {
            const event = method === 'item/started' ? 'item.started' : 'item.completed';
            const status = item.success === false ? 'failed' : item.status;
            const args = item.arguments || {};
            const step = item.tool === 'project_command' ? { type: 'command_execution', command: args.command, aggregated_output: item.contentItems?.map(part => part.text || '').join('\n') } :
              item.tool === 'project_edit' ? { type: 'file_change', changes: [{ path: args.path, kind: args.before ? 'update' : 'add' }] } :
              { type: 'mcp_tool_call', tool: item.tool };
            if (tracker.push({ type: event, item: { ...step, id: item.id, status } })) options.onActivity?.(tracker.state);
          }
          else if (item) {
            const type = { commandExecution: 'command_execution', fileChange: 'file_change', webSearch: 'web_search', reasoning: 'reasoning', mcpToolCall: 'mcp_tool_call', plan: 'plan' }[item.type];
            if (type && tracker.push({ type: method === 'item/started' ? 'item.started' : 'item.completed', item: { ...item, type, text: typeof item.text === 'string' ? item.text : [...(item.summary || []), ...(item.content || [])].filter(value => typeof value === 'string').join('\n'), command: item.command, aggregated_output: item.aggregatedOutput, exit_code: item.exitCode, plan: item.plan, steps: item.steps, items: item.items } })) options.onActivity?.(tracker.state);
          }
        } else if (method === 'thread/tokenUsage/updated') {
          const report = params.tokenUsage;
          // `last` is one model response. A tool-using turn can contain several;
          // thread totals let us count subsequent responses without counting duplicates.
          const last = report?.last || report;
          if (last) {
            if (usage && previousUsageTotal && report?.total) {
              for (const key of Object.keys(last)) {
                if (Number.isFinite(last[key]) && Number.isFinite(report.total[key]) && Number.isFinite(previousUsageTotal[key])) usage[key] = (usage[key] || 0) + Math.max(0, report.total[key] - previousUsageTotal[key]);
              }
            } else usage = { ...last };
            previousUsageTotal = report?.total;
            // The latest response's full prompt plus its answer is what the thread now carries.
            if (Number.isFinite(last.totalTokens)) context = { used: last.totalTokens, size: Number.isFinite(report?.modelContextWindow) ? report.modelContextWindow : null };
          }
        }
        else if (method === 'turn/completed') { if (params.turn?.status === 'completed') resolveTurn(); else rejectTurn(new Error(params.turn?.error?.message || `Codex turn ${params.turn?.status || 'failed'}.`)); }
      } });
      try {
        const gated = needsProjectApproval(options.project);
        const edit = canEditProject(options.project) && !gated;
        const base = { cwd: options.cwd, approvalPolicy: 'never', sandbox: edit ? 'workspace-write' : 'read-only', ...(model ? { model } : {}), developerInstructions: gated ? options.systemPrompt + '\nUse project_read and project_search to inspect the project, project_edit to create or change text files, and project_command for shell commands and deletions.' : options.systemPrompt, config: { 'features.shell_tool': Boolean(options.project) && !gated, ...codexSubagentConfig(options.subagents), ...codexTodoConfig(options.todoMcp), ...codexFeatureConfig(options.featureMcp), ...codexPreviewConfig(options.previewMcp), ...codexWorkspaceMcpConfig(options.workspaceMcp) } };
        const started = options.sessionId
          ? await rpc.request('thread/resume', { ...base, threadId: options.sessionId, excludeTurns: true })
          : await rpc.request('thread/start', { ...base, ephemeral: !options.persistent, ...(gated ? { dynamicTools: projectTools } : {}) });
        threadId = started.thread?.id;
        if (!threadId || options.sessionId && threadId !== options.sessionId) throw new Error('Codex did not resume the expected thread. Reset agent memory to start again.');
        model = started.model || model; options.onMetadata?.({ model });
        const startedTurn = await rpc.request('turn/start', { threadId, cwd: options.cwd, approvalPolicy: 'never', sandboxPolicy: edit ? { type: 'workspaceWrite', writableRoots: [options.cwd], networkAccess: true } : { type: 'readOnly' }, input: [...(options.images || []).map(image => ({ type: 'localImage', path: image.path })), { type: 'text', text: options.prompt }], ...(model ? { model } : {}), ...(options.runtime.effort ? { effort: options.runtime.effort } : {}) });
        turnId = startedTurn.turn?.id;
        await completion;
        content ||= [...items].filter(([key]) => !key.startsWith('thinking:')).at(-1)?.[1] || '';
        if (!content.trim()) throw new Error('Codex returned no completed answer.');
        return { content, model, usage: usage || null, context, sessionId: threadId, activity: finalizeActivity(tracker.state) };
      } finally { active.delete(rpc); await rpc.close(); }
    },
    async close() { await Promise.all([...active].map(rpc => rpc.close())); },
  };
}
