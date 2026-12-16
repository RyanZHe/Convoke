import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createActivityTracker, finalizeActivity } from './activity.js';
import { isOpenCodeRuntime, openCodeModel, parseOpenCodeOutput, prepareOpenCodeChat } from './opencode.js';
import { PROVIDER_CAPABILITIES, providerCapabilities } from './provider-capabilities.js';
import { withoutControlSecrets } from './child-env.js';

export const CHAT_RUNTIME_IDS = Object.keys(PROVIDER_CAPABILITIES);

export function selectChatRuntime(runtimes, id = 'auto') {
  if (id !== 'auto' && !CHAT_RUNTIME_IDS.includes(id)) throw new Error('Choose a supported chat agent. Desktop apps cannot answer through the CLI adapter.');
  const runtime = id === 'auto'
    ? CHAT_RUNTIME_IDS.map(key => runtimes.find(r => r.id === key)).find(r => r?.enabled)
    : runtimes.find(r => r.id === id);
  if (!runtime?.enabled || !runtime.executablePath && !(runtime.transport === 'native' && ['claude', 'cursor-agent'].includes(runtime.id))) throw new Error(id === 'auto'
    ? 'No enabled local chat agent found. Install and sign in to a supported agent, then enable it in Settings.'
    : `${runtime?.name || id} is missing or disabled. Check Agent status and Settings.`);
  return runtime;
}

// Providers that support project folders through at least one connection.
export const PROJECT_RUNTIME_IDS = Object.freeze(CHAT_RUNTIME_IDS.filter(id => PROVIDER_CAPABILITIES[id].projectRead));

// Arguments for a turn that runs inside a project folder (the process cwd).
function projectArguments(id, { webSearch, access, platform }) {
  if (['ask', 'auto'].includes(access)) throw new Error('Ask and Auto project permissions require the native connection. Switch this provider to Native in Settings.');
  const edit = ['edit', 'approve-all'].includes(access);
  if (id === 'codex') {
    // The sandbox confines writes to the folder; read-only also blocks commands that change anything.
    // --ignore-user-config also discards [windows] sandbox, and without a Windows sandbox Codex rejects every command.
    return [...(webSearch ? ['--search'] : []), 'exec', '--json', '--sandbox', edit ? 'workspace-write' : 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', ...(platform === 'win32' ? ['-c', 'windows.sandbox=unelevated'] : []), '-'];
  }
  if (id === 'claude') {
    const web = webSearch ? ['WebSearch', 'WebFetch'] : [];
    const tools = ['Read', 'Glob', 'Grep', ...(edit ? ['Edit', 'Write', 'Bash'] : []), ...web];
    // Reading inside the folder needs no approval. Commands and web tools would prompt, and nobody can answer a prompt here.
    const preapproved = [...(edit ? ['Bash'] : []), ...web];
    // --restricted confines the file tools to the folder and ignores settings files.
    return ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--restricted', '--tools', tools.join(','), ...(edit ? ['--permission-mode', 'acceptEdits'] : []), ...(preapproved.length ? ['--allowedTools', preapproved.join(',')] : []), '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'];
  }
  throw new Error('This agent cannot work in a project folder from Convoke.');
}

// Events the final answer is parsed from. Everything else in a project turn (streamed text, tool
// calls, file contents) is shown live and then dropped, so a long session stays small in memory.
function neededForResult(id, event) {
  if (id === 'codex') return !(String(event.type).startsWith('item.') && event.item?.type !== 'agent_message');
  return !['stream_event', 'assistant', 'user'].includes(event.type);
}

export function agentArguments(id, { webSearch = false, project = null, platform = process.platform } = {}) {
  if (webSearch && !providerCapabilities({ id, transport: 'cli' })?.webSearch) throw new Error('This agent cannot search the web from Convoke through its CLI connection.');
  if (project) return projectArguments(id, { webSearch, access: project.access, platform });
  // --search is a top-level Codex flag, so it must come before `exec`. Web search needs no per-call approval.
  if (id === 'codex') return [...(webSearch ? ['--search'] : []), 'exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '-'];
  // Web search enables only Claude's two web tools; every other tool stays unavailable.
  if (id === 'claude') return ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--tools', webSearch ? 'WebSearch,WebFetch' : '', ...(webSearch ? ['--allowedTools', 'WebSearch,WebFetch'] : []), '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'];
  // The runner creates an empty per-request directory; trust applies to that cwd only.
  if (id === 'cursor-agent') return ['-p', '--mode', 'ask', '--output-format', 'stream-json', '--trust'];
  if (isOpenCodeRuntime(id)) return ['run', '--standalone', '--format', 'json', '--archived', '--title', 'Convoke chat', '--agent', 'plan'];
  throw new Error('Unsupported local chat agent');
}

// Reasoning effort accepted by each CLI. Cursor encodes effort in its model IDs instead.
export const EFFORT_LEVELS = Object.freeze({
  codex: Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  claude: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']),
});

// Per-agent thinking levels for a Compare turn: { runtimeId: level }, blank meaning the saved default.
export function validateCompareEfforts(efforts, runtimeIds) {
  if (efforts === undefined) return {};
  if (!efforts || typeof efforts !== 'object' || Array.isArray(efforts) || Object.entries(efforts).some(([id, effort]) => !runtimeIds.includes(id) || typeof effort !== 'string' || (effort && !EFFORT_LEVELS[id]?.includes(effort)))) throw new Error('Choose a supported thinking level for each comparison agent.');
  return efforts;
}

export function effortArguments(id, effort) {
  if (!effort) return [];
  if (!EFFORT_LEVELS[id]?.includes(effort)) throw new Error('Unsupported thinking level for this agent');
  // Codex runs with --ignore-user-config, so config.toml's model_reasoning_effort never applies.
  return id === 'codex' ? ['-c', `model_reasoning_effort=${effort}`] : ['--effort', effort];
}

// Chats run with --setting-sources '' (no user settings), so Claude would ignore the
// `model` in ~/.claude/settings.json. Resolve it here so Convoke can pass it explicitly.
// ANTHROPIC_MODEL is inherited by the CLI and already outranks settings, so report it as-is.
export async function readClaudeDefaultModel({ env = process.env, home = os.homedir(), readFileImpl = readFile } = {}) {
  const valid = value => typeof value === 'string' && value.length <= 150 && /^[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]*$/.test(value);
  if (env.ANTHROPIC_MODEL) return valid(env.ANTHROPIC_MODEL) ? { id: env.ANTHROPIC_MODEL, source: 'env' } : null;
  try {
    const settings = JSON.parse(await readFileImpl(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'), 'utf8'));
    return valid(settings?.model) ? { id: settings.model, source: 'settings' } : null;
  } catch { return null; }
}

function reportedModel(events) {
  const models = [...new Set(events.flatMap(event => [event.model, event.message?.model, event.item?.model, ...Object.keys(event.modelUsage || {})])
    .filter(value => typeof value === 'string' && value.trim() && value !== '<synthetic>'))];
  return models.length ? models.join(', ').slice(0, 300) : null;
}

export function parseAgentOutput(id, stdout) {
  const events = stdout.split(/\r?\n/).filter(line => line.trim()).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
  if (id === 'codex') {
    const failed = events.find(e => e.type === 'turn.failed');
    if (failed) throw new Error(String(failed.error?.message || 'Codex turn failed').slice(0, 500));
    const messages = events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message');
    const content = messages.at(-1)?.item.text;
    if (!events.some(e => e.type === 'turn.completed') || !content?.trim()) throw new Error('Codex returned no completed answer. Check the CLI version and sign-in.');
    return { content, usage: events.find(e => e.type === 'turn.completed')?.usage || null, model: reportedModel(events) };
  }
  if (isOpenCodeRuntime(id)) return parseOpenCodeOutput(events);
  let result;
  try { result = JSON.parse(stdout); } catch { result = events.findLast(e => e.type === 'result'); }
  if (result?.is_error || (result?.subtype && result.subtype !== 'success')) throw new Error(String(result.result || result.errors?.join('; ') || 'Agent request failed').slice(0, 500));
  if (typeof result?.result !== 'string' || !result.result.trim()) throw new Error('Agent returned no readable answer. Check the CLI version and sign-in.');
  return { content: result.result, usage: result.usage || null, costUsd: result.total_cost_usd ?? null, modelUsage: result.modelUsage || null, model: reportedModel([...events, result]), rateLimitEvents: id === 'claude' ? events.filter(event => event.type === 'rate_limit_event') : [] };
}

// Prompts always travel through stdin, never through a shell command or argv.
export function agentCommand(executablePath, args, platform = process.platform) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath)) {
    // cmd expands metacharacters even inside quotes. Reject ambiguous shim paths.
    if ([executablePath, ...args].some(value => /["%!^&|<>\r\n]/.test(value))) throw new Error('This Windows shim path contains shell metacharacters. Choose the underlying .exe in Settings.');
    const command = `"${[executablePath, ...args].map(value => `"${value}"`).join(' ')}"`;
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command], windowsVerbatimArguments: true };
  }
  return { file: executablePath, args, windowsVerbatimArguments: false };
}

// Work in a project folder takes longer and produces more output than a conversational reply.
export function createLocalRunner({ spawnImpl = spawn, timeoutMs = 180000, maxOutputBytes = 2 * 1024 * 1024, projectTimeoutMs = 20 * 60000, projectOutputBytes = 32 * 1024 * 1024, maxConcurrent = 6 } = {}) {
  const active = new Set();
  const waitQueue = [];
  let reservations = 0;
  const acquireSlot = signal => {
    if (signal?.aborted) return Promise.reject(new Error('Local chat cancelled'));
    if (reservations < maxConcurrent) { reservations++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: () => { signal?.removeEventListener('abort', onAbort); resolve(); },
        reject: err => { signal?.removeEventListener('abort', onAbort); reject(err); },
      };
      const onAbort = () => {
        const index = waitQueue.indexOf(entry);
        if (index >= 0) waitQueue.splice(index, 1);
        reject(new Error('Local chat cancelled'));
      };
      waitQueue.push(entry);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  const releaseSlot = () => {
    const next = waitQueue.shift();
    if (next) next.resolve();
    else reservations--;
  };
  function terminate(child) {
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => child.kill());
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  }
  return {
    cancelAll() {
      while (waitQueue.length) waitQueue.shift().reject(new Error('Local chat cancelled'));
      for (const child of active) terminate(child);
    },
    async run({ runtime, messages, env = process.env, signal, onMetadata, project = null, onActivity, timeoutMs: requestedTimeoutMs }) {
      let slotAcquired = false;
      // Only a directory created here is removed afterwards. A project folder is never cleaned up.
      let isolatedDir;
      try {
        await acquireSlot(signal);
        slotAcquired = true;
        const cwd = project ? project.path : (isolatedDir = await mkdtemp(path.join(os.tmpdir(), 'convoke-chat-')));
        const args = agentArguments(runtime.id, { webSearch: Boolean(runtime.webSearch), project });
        if (isOpenCodeRuntime(runtime.id)) await prepareOpenCodeChat(cwd);
        const tracker = createActivityTracker(runtime.id, { root: project?.path });
        // The caller keeps this reference; the timeline grows in place as events arrive.
        if (tracker) onActivity?.(tracker.state);
        const deadline = requestedTimeoutMs || (project ? projectTimeoutMs : timeoutMs);
        const outputLimit = project ? projectOutputBytes : maxOutputBytes;
        const model = isOpenCodeRuntime(runtime.id) ? openCodeModel(runtime.id, runtime.model)
          : runtime.model || (runtime.id === 'claude' && !env.ANTHROPIC_MODEL ? (await readClaudeDefaultModel({ env }))?.id : '');
        if (model) args.push('--model', model);
        args.push(...effortArguments(runtime.id, runtime.effort));
        const command = agentCommand(runtime.executablePath, args);
        const childEnv = { ...withoutControlSecrets(env), NO_COLOR: '1' };
        // Do not inherit Electron's Node mode or a parent CLI's nested-session marker.
        delete childEnv.ELECTRON_RUN_AS_NODE;
        delete childEnv.CLAUDECODE;
        if (isOpenCodeRuntime(runtime.id)) childEnv.PWD = cwd;
        const output = await new Promise((resolve, reject) => {
          if (signal?.aborted) return reject(new Error('Local chat cancelled'));
          const child = spawnImpl(command.file, command.args, {
            cwd, env: childEnv, shell: false, windowsHide: true,
            windowsVerbatimArguments: command.windowsVerbatimArguments,
            detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
          });
          active.add(child);
          let stdout = '', stderr = '', bytes = 0, failure, pendingLine = '';
          const stop = message => { if (!failure) { failure = new Error(message); terminate(child); } };
          const abort = () => stop('Local chat cancelled');
          const minutes = Math.max(1, Math.round(deadline / 60000));
          const timeout = setTimeout(() => stop(`Local agent timed out after ${minutes} minute${minutes === 1 ? '' : 's'}. ${project ? 'Check the folder for partial changes, then try a smaller request.' : 'Check its sign-in and try again.'}`), deadline);
          signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) abort();
          child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
          const tooMuch = () => stop('Local agent output exceeded the limit. Try a shorter request.');
          const retain = line => {
            bytes += Buffer.byteLength(line) + 1;
            if (bytes > outputLimit) return tooMuch();
            stdout += line + '\n';
          };
          const consume = line => {
            let event = null;
            try { event = JSON.parse(line); } catch {}
            if (event && typeof event === 'object') {
              const model = reportedModel([event]); if (model) onMetadata?.({ model });
              if (runtime.id === 'claude' && event.type === 'rate_limit_event') onMetadata?.({ rateLimitEvent: event });
              if (tracker.push(event)) onActivity?.(tracker.state);
              if (project && !neededForResult(runtime.id, event)) return;
            }
            retain(line);
          };
          child.stdout.on('data', chunk => {
            pendingLine += chunk;
            const lines = pendingLine.split(/\r?\n/); pendingLine = lines.pop();
            // A line that never ends is not buffered without bound. One project event (a file's contents) can be large.
            if (pendingLine.length > (project ? Math.max(outputLimit, 16 * 1024 * 1024) : outputLimit)) return tooMuch();
            for (const line of lines) consume(line);
          });
          child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
          child.on('error', error => { failure = new Error(`Could not start ${runtime.name}: ${error.message}`); });
          child.stdin.on('error', error => { if (error.code !== 'EPIPE') stop('Could not send the prompt to the local agent.'); });
          child.once('close', code => {
            clearTimeout(timeout); signal?.removeEventListener('abort', abort); active.delete(child);
            if (pendingLine && !failure) {
              consume(pendingLine); pendingLine = '';
            }
            if (failure) return reject(failure);
            if (code !== 0) {
              let detail = stderr.slice(-700);
              if (/^\s*\{/.test(stdout)) {
                try { parseAgentOutput(runtime.id, stdout); } catch (error) { detail = error.message; }
              }
              for (const [key, value] of Object.entries(env)) {
                if (/(KEY|TOKEN|SECRET|PASSWORD)$/i.test(key) && typeof value === 'string' && value.length > 8) detail = detail.split(value).join('[redacted]');
              }
              const hint = /authenticat|oauth|\blog[ -]?in\b|\bsign[ -]?in\b|expired.*token|invalid.*token/i.test(detail) ? ' Sign in using its CLI and retry.' : '';
              return reject(new Error(`${runtime.name} exited with code ${code}.${hint} ${detail}`));
            }
            resolve({ stdout, stderr });
          });
          child.stdin.end(messages.map(m => `${m.role.toUpperCase()}:\n${m.content}`).join('\n\n'));
        });
        const result = parseAgentOutput(runtime.id, output.stdout);
        // OpenCode does not report its model, so record the one it was asked to use.
        if (isOpenCodeRuntime(runtime.id)) result.model = model;
        result.model ||= output.stderr.match(/^model:\s*(\S[^\r\n]*)/mi)?.[1]?.trim() || null;
        // Store messages have a 200,000 character bound; avoid losing a successful turn.
        const content = result.content.length > 200000 ? result.content.slice(0, 199940) + '\n\n[Response shortened to fit the conversation.]' : result.content;
        return { ...result, content, requestedModel: runtime.model || null, runtimeId: runtime.id, runtimeName: runtime.name, ...(tracker ? { activity: finalizeActivity(tracker.state) } : {}) };
      } finally {
        if (slotAcquired) releaseSlot();
        if (isolatedDir) await rm(isolatedDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}
