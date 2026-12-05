import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { createAgentDetector } from './terminal-agents.js';

const require = createRequire(import.meta.url);
export const MAX_TERMINALS_PER_CONVERSATION = 6;
const MAX_SCROLLBACK_CHARS = 256 * 1024;
const MAX_INPUT_CHARS = 64 * 1024;

// The shell a new terminal starts. CONVOKE_TERMINAL_SHELL overrides it.
export function defaultShell(env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (env.CONVOKE_TERMINAL_SHELL) return { file: env.CONVOKE_TERMINAL_SHELL, args: [] };
  if (platform === 'win32') {
    const root = env.SystemRoot || 'C:\\Windows';
    const pwsh = (env.PATH || env.Path || '').split(';').filter(Boolean).map(folder => path.win32.join(folder, 'pwsh.exe')).find(file => exists(file));
    return { file: pwsh || path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] };
  }
  return { file: env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash'), args: ['-l'] };
}

export function clampSize(cols, rows) {
  const clamp = (value, min, max, fallback) => Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
  return { cols: clamp(cols, 10, 500, 100), rows: clamp(rows, 4, 200, 24) };
}

function loadPty() {
  try { return require('@lydell/node-pty'); }
  catch (error) { throw new Error(`Terminals are unavailable on this computer: ${error.message}`); }
}

// Keeps shell sessions per conversation. Sessions outlive the drawer and chat switches;
// they end when the shell exits, the person closes the tab, or the conversation is deleted.
// `onAgentChange` hears when a CLI agent in a terminal starts, changes state, or exits.
export function createTerminalManager({ env = process.env, spawnImpl, shellImpl = () => defaultShell(env), onAgentChange = () => {}, now = Date.now, tickMs = 1000 } = {}) {
  const sessions = new Map();
  let counter = 0;
  let ticker = null;
  const agentListeners = new Set([onAgentChange]);
  const notifyAgent = entry => { for (const listener of agentListeners) { try { listener(entry); } catch {} } };
  const spawn = spawnImpl || ((file, args, options) => loadPty().spawn(file, args, options));

  const summary = session => ({ id: session.id, conversationId: session.conversationId, title: session.title, cwd: session.cwd, shell: path.basename(session.shell), exited: session.exited, exitCode: session.exitCode ?? null, createdAt: session.createdAt, ...(session.machine ? { machine: session.machine } : {}), agent: session.detector.snapshot() });
  const agentEntry = session => ({ terminalId: session.id, conversationId: session.conversationId, title: session.title, cwd: session.cwd, ...(session.machine ? { machine: session.machine } : {}), agent: session.detector.snapshot() });
  // Quiet terminals only change state on a timer, so it runs while any agent is active.
  function syncTicker() {
    const active = [...sessions.values()].some(session => session.detector.active);
    if (active && !ticker) { ticker = setInterval(() => { for (const session of sessions.values()) session.detector.tick(); syncTicker(); }, tickMs); ticker.unref?.(); }
    if (!active && ticker) { clearInterval(ticker); ticker = null; }
  }

  function get(id) {
    const session = sessions.get(id);
    if (!session) throw Object.assign(new Error('That terminal has closed.'), { status: 404 });
    return session;
  }

  function emit(session, event) { for (const listener of session.listeners) { try { listener(event); } catch {} } }

  return {
    list(conversationId) { return [...sessions.values()].filter(s => s.conversationId === conversationId).map(summary); },
    // Adds a listener for agent changes; returns the function that removes it.
    onAgents(listener) { agentListeners.add(listener); return () => agentListeners.delete(listener); },
    // Terminal agent states across every conversation, for the Attention Inbox.
    agents() { return [...sessions.values()].filter(session => session.detector.snapshot()).map(agentEntry); },
    // `launch` replaces the shell, e.g. an SSH session into a remote folder; `machine` labels it.
    create({ conversationId, cwd, cols, rows, launch, machine }) {
      if ([...sessions.values()].filter(s => s.conversationId === conversationId && !s.exited).length >= MAX_TERMINALS_PER_CONVERSATION) throw new Error(`A chat can have up to ${MAX_TERMINALS_PER_CONVERSATION} terminals.`);
      const shell = launch || shellImpl();
      const size = clampSize(cols, rows);
      const termEnv = { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Convoke' };
      for (const key of Object.keys(termEnv)) if (/^CONVOKE_|^ELECTRON_RUN_AS_NODE$/.test(key) && key !== 'CONVOKE_TERMINAL_SHELL') delete termEnv[key];
      let pty;
      try { pty = spawn(shell.file, shell.args, { name: 'xterm-256color', cwd: launch?.cwd || cwd, env: termEnv, ...size }); }
      catch (error) { throw new Error(`Could not start ${path.basename(shell.file)}: ${error.message}`); }
      const session = { id: randomUUID(), conversationId, cwd, shell: shell.file, title: launch?.title ? `${launch.title} ${++counter}` : `Terminal ${++counter}`, machine: machine || null, pty, buffer: '', listeners: new Set(), exited: false, createdAt: new Date().toISOString() };
      session.detector = createAgentDetector({ now, onChange: () => {
        if (!sessions.has(session.id)) return;
        emit(session, { type: 'agent', agent: session.detector.snapshot() });
        syncTicker();
        notifyAgent(agentEntry(session));
      } });
      sessions.set(session.id, session);
      if (launch?.agentCommand) session.detector.launched(launch.agentCommand);
      pty.onData(data => {
        session.buffer += data;
        if (session.buffer.length > MAX_SCROLLBACK_CHARS) session.buffer = session.buffer.slice(-MAX_SCROLLBACK_CHARS);
        emit(session, { type: 'output', data });
        session.detector.output(data);
      });
      pty.onExit(({ exitCode }) => {
        session.exited = true;
        session.exitCode = exitCode;
        session.detector.ended();
        emit(session, { type: 'exit', exitCode });
      });
      return summary(session);
    },
    // Replays the scrollback, then forwards live output. Returns the unsubscribe function.
    subscribe(id, listener) {
      const session = get(id);
      if (session.buffer) listener({ type: 'output', data: session.buffer });
      if (session.exited) listener({ type: 'exit', exitCode: session.exitCode });
      session.listeners.add(listener);
      return () => session.listeners.delete(listener);
    },
    write(id, data) {
      if (typeof data !== 'string' || data.length > MAX_INPUT_CHARS) throw new Error('Terminal input must be text under 64 KB.');
      const session = get(id);
      if (!session.exited) { session.pty.write(data); session.detector.input(data); }
    },
    resize(id, cols, rows) {
      const session = get(id);
      const size = clampSize(cols, rows);
      if (!session.exited) { try { session.pty.resize(size.cols, size.rows); } catch {} }
    },
    get(id) { return summary(get(id)); },
    close(id) {
      const session = sessions.get(id);
      if (!session) return false;
      sessions.delete(id);
      if (!session.exited) { try { session.pty.kill(); } catch {} }
      emit(session, { type: 'closed' });
      session.listeners.clear();
      if (session.detector.snapshot()) notifyAgent({ terminalId: id, conversationId: session.conversationId, title: session.title, cwd: session.cwd, agent: null, closed: true });
      syncTicker();
      return true;
    },
    closeConversation(conversationId) { for (const session of [...sessions.values()]) if (session.conversationId === conversationId) this.close(session.id); },
    closeAll() { for (const id of [...sessions.keys()]) this.close(id); if (ticker) { clearInterval(ticker); ticker = null; } },
  };
}
