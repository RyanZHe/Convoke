import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CHAT_RUNTIME_IDS = ['codex', 'claude', 'cursor-agent'];

export function selectChatRuntime(runtimes, id = 'auto') {
  if (id !== 'auto' && !CHAT_RUNTIME_IDS.includes(id)) throw new Error('Choose Codex, Claude Code, or Cursor Agent CLI for chat. Desktop apps cannot answer through the CLI adapter.');
  const runtime = id === 'auto'
    ? CHAT_RUNTIME_IDS.map(key => runtimes.find(r => r.id === key)).find(r => r?.enabled)
    : runtimes.find(r => r.id === id);
  if (!runtime?.enabled || !runtime.executablePath) throw new Error(id === 'auto'
    ? 'No enabled local chat agent found. Install and sign in to Codex, Claude Code, or Cursor Agent CLI, then enable it in Settings.'
    : `${runtime?.name || id} is missing or disabled. Check Agent status and Settings.`);
  return runtime;
}

// Agents that can search the web from Convoke. Cursor's Ask mode rejects its web tools without an
// interactive approval, and its only override (--force) would also allow shell commands.
export const WEB_SEARCH_RUNTIME_IDS = Object.freeze(['codex', 'claude']);

export function agentArguments(id, { webSearch = false } = {}) {
  if (webSearch && !WEB_SEARCH_RUNTIME_IDS.includes(id)) throw new Error('This agent cannot search the web from Convoke.');
  // --search is a top-level Codex flag, so it must come before `exec`. Web search needs no per-call approval.
  if (id === 'codex') return [...(webSearch ? ['--search'] : []), 'exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '-'];
  // Web search enables only Claude's two web tools; every other tool stays unavailable.
  if (id === 'claude') return ['-p', '--output-format', 'stream-json', '--verbose', '--tools', webSearch ? 'WebSearch,WebFetch' : '', ...(webSearch ? ['--allowedTools', 'WebSearch,WebFetch'] : []), '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'];
  // The runner creates an empty per-request directory; trust applies to that cwd only.
  if (id === 'cursor-agent') return ['-p', '--mode', 'ask', '--output-format', 'stream-json', '--trust'];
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

// Chats run with --setting-sources '' (no user settings), so Claude Code would ignore the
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

export function reportedModel(events) {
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
  let result;
  try { result = JSON.parse(stdout); } catch { result = events.findLast(e => e.type === 'result'); }
  if (result?.is_error || (result?.subtype && result.subtype !== 'success')) throw new Error(String(result.result || result.errors?.join('; ') || 'Agent request failed').slice(0, 500));
  if (typeof result?.result !== 'string' || !result.result.trim()) throw new Error('Agent returned no readable answer. Check the CLI version and sign-in.');
  return { content: result.result, usage: result.usage || null, model: reportedModel([...events, result]), rateLimitEvents: id === 'claude' ? events.filter(event => event.type === 'rate_limit_event') : [] };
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

export function createLocalRunner({ spawnImpl = spawn, timeoutMs = 180000, maxOutputBytes = 2 * 1024 * 1024 } = {}) {
  const active = new Set();
  let reservations = 0;
  function terminate(child) {
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => child.kill());
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  }
  return {
    cancelAll() { for (const child of active) terminate(child); },
    async run({ runtime, messages, env = process.env, signal, onMetadata }) {
      if (reservations >= 3) throw new Error('Local agents are busy. Wait for a running chat to finish.');
      reservations++;
      let cwd;
      try {
        cwd = await mkdtemp(path.join(os.tmpdir(), 'teammates-chat-'));
        const args = agentArguments(runtime.id, { webSearch: Boolean(runtime.webSearch) });
        const model = runtime.model || (runtime.id === 'claude' && !env.ANTHROPIC_MODEL ? (await readClaudeDefaultModel({ env }))?.id : '');
        if (model) args.push('--model', model);
        args.push(...effortArguments(runtime.id, runtime.effort));
        const command = agentCommand(runtime.executablePath, args);
        const childEnv = { ...env, NO_COLOR: '1' };
        // Do not inherit Electron's Node mode or a parent CLI's nested-session marker.
        delete childEnv.ELECTRON_RUN_AS_NODE;
        delete childEnv.CLAUDECODE;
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
          const timeout = setTimeout(() => stop('Local agent timed out after 3 minutes. Check its sign-in and try again.'), timeoutMs);
          signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) abort();
          child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
          child.stdout.on('data', chunk => {
            bytes += Buffer.byteLength(chunk);
            if (bytes > maxOutputBytes) return stop('Local agent output exceeded the limit. Try a shorter request.');
            stdout += chunk;
            pendingLine += chunk;
            const lines = pendingLine.split(/\r?\n/); pendingLine = lines.pop();
            for (const line of lines) {
              try {
                const event = JSON.parse(line);
                const model = reportedModel([event]); if (model) onMetadata?.({ model });
                if (runtime.id === 'claude' && event.type === 'rate_limit_event') onMetadata?.({ rateLimitEvent: event });
              } catch {}
            }
          });
          child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
          child.on('error', error => { failure = new Error(`Could not start ${runtime.name}: ${error.message}`); });
          child.stdin.on('error', error => { if (error.code !== 'EPIPE') stop('Could not send the prompt to the local agent.'); });
          child.once('close', code => {
            clearTimeout(timeout); signal?.removeEventListener('abort', abort); active.delete(child);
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
        result.model ||= output.stderr.match(/^model:\s*(\S[^\r\n]*)/mi)?.[1]?.trim() || null;
        // Store messages have a 10,000 character bound; avoid losing a successful turn.
        const content = result.content.length > 10000 ? result.content.slice(0, 9940) + '\n\n[Response shortened to fit the conversation.]' : result.content;
        return { ...result, content, requestedModel: runtime.model || null, runtimeId: runtime.id, runtimeName: runtime.name };
      } finally {
        reservations--;
        if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}
