// Remote dev machines reached over the system's OpenSSH client. A conversation can attach a folder
// on a machine; its terminals open over SSH, CLI agents run there, and Git status and diffs are read
// with non-interactive SSH commands. Key-based sign-in (or an SSH agent) is needed for the background
// reads; terminals can also answer password prompts.
import { spawn } from 'node:child_process';

const ID = /^[a-z][a-z0-9-]{0,39}$/;
// user@host, a host alias from ~/.ssh/config, or [v6]; never anything that looks like an option.
const HOST = /^(?:[A-Za-z0-9._-]{1,64}@)?(?:[A-Za-z0-9._-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\])$/;
const MAX_MACHINES = 16;
const MAX_OUTPUT = 512 * 1024;
export const REMOTE_AGENTS = Object.freeze({
  claude: { name: 'Claude Code', command: 'claude' },
  codex: { name: 'Codex', command: 'codex' },
  opencode: { name: 'OpenCode', command: 'opencode' },
  gemini: { name: 'Gemini CLI', command: 'gemini' },
  aider: { name: 'Aider', command: 'aider' },
});

export function validateMachines(items) {
  if (!Array.isArray(items) || items.length > MAX_MACHINES) throw new Error(`Add up to ${MAX_MACHINES} remote machines.`);
  const ids = new Set();
  return items.map(item => {
    const id = item?.id;
    if (typeof id !== 'string' || !ID.test(id) || ids.has(id) || id === 'local') throw new Error('Give each machine a unique ID of lowercase letters, numbers, and hyphens, starting with a letter.');
    ids.add(id);
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : '';
    if (!name) throw new Error('Give the machine a name.');
    const host = typeof item.host === 'string' ? item.host.trim() : '';
    if (!HOST.test(host) || host.startsWith('-')) throw new Error('Enter an SSH destination such as dev@build-box, a host alias from your SSH config, or [::1].');
    const port = item.port === undefined || item.port === null || item.port === '' ? null : Number(item.port);
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Enter an SSH port from 1 to 65535.');
    const identityFile = typeof item.identityFile === 'string' ? item.identityFile.trim() : '';
    if (identityFile && (identityFile.length > 1024 || identityFile.startsWith('-') || /[\r\n\0]/.test(identityFile))) throw new Error('Enter the full path of an SSH key file.');
    return { id, name, host, ...(port ? { port } : {}), ...(identityFile ? { identityFile } : {}) };
  });
}

// POSIX single quotes; works in sh, bash, zsh, and fish.
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function validateRemotePath(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 1024 || /[\r\n\0]/.test(text) || !(text.startsWith('/') || text === '~' || text.startsWith('~/'))) throw new Error('Enter an absolute folder path on the remote machine, such as /home/dev/app or ~/app.');
  return text.replace(/\/+$/, '') || '/';
}

// A path for `cd`: the home-relative part stays outside the quotes so the remote shell expands it.
export function remoteCd(folder) {
  if (folder === '~') return 'cd ~';
  if (folder.startsWith('~/')) return `cd ~/${shellQuote(folder.slice(2))}`;
  return `cd ${shellQuote(folder)}`;
}

export function sshCommand(env = process.env) {
  return env.CONVOKE_SSH || (process.platform === 'win32' ? 'ssh.exe' : 'ssh');
}

// Options for a machine. Background reads never prompt; terminals get a TTY instead.
export function sshArgs(machine, { tty = false } = {}) {
  const args = tty ? ['-t', '-o', 'ServerAliveInterval=30'] : ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
  if (machine.port) args.push('-p', String(machine.port));
  if (machine.identityFile) args.push('-i', machine.identityFile);
  args.push('--', machine.host);
  return args;
}

// Scripts run under sh so they behave the same whatever the account's login shell is.
export const posixScript = script => `sh -c ${shellQuote(script)}`;

// Runs a shell script on the machine. `runImpl` replaces SSH in tests.
// `input` is written to the script's standard input, for sending files without a second channel.
export function runRemote(machine, script, { env = process.env, timeoutMs = 20000, runImpl, input } = {}) {
  if (runImpl) return runImpl(machine, script, { timeoutMs, ...(input !== undefined ? { input } : {}) });
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(sshCommand(env), [...sshArgs(machine), posixScript(script)], { windowsHide: true, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish({ code: null, stdout, stderr: stderr || 'The SSH command timed out.', timedOut: true }); }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < MAX_OUTPUT) stdout += chunk; });
    child.stderr.on('data', chunk => { if (stderr.length < 64 * 1024) stderr += chunk; });
    child.on('error', error => finish({ code: null, stdout, stderr: error.code === 'ENOENT' ? 'OpenSSH was not found. Install the OpenSSH client or set CONVOKE_SSH to its path.' : error.message }));
    child.on('close', code => finish({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? undefined : input);
  });
}

function sshProblem(result) {
  const text = String(result.stderr || '').trim();
  if (result.timedOut) return 'The machine did not answer in time.';
  if (/Permission denied|publickey|password/i.test(text)) return 'SSH sign-in failed. Background checks need key-based sign-in or a running SSH agent.';
  if (/Could not resolve hostname|Name or service not known/i.test(text)) return 'The host name could not be resolved.';
  if (/Connection refused|timed out|No route to host/i.test(text)) return 'The machine could not be reached.';
  if (/Host key verification failed/i.test(text)) return 'The host key is not trusted yet. Connect once from a terminal to confirm it.';
  return text.split('\n').filter(Boolean).at(-1)?.slice(0, 300) || `SSH exited with code ${result.code}.`;
}

// Connection check: confirms sign-in and lists Git and the agent CLIs on the machine's PATH.
export async function probeMachine(machine, options = {}) {
  const script = `printf 'convoke-ok\\n'; uname -s 2>/dev/null; printf 'home:%s\\n' "$HOME"; command -v git >/dev/null 2>&1 && printf 'git\\n'; for a in ${Object.values(REMOTE_AGENTS).map(agent => agent.command).join(' ')}; do command -v "$a" >/dev/null 2>&1 && printf 'agent:%s\\n' "$a"; done; true`;
  const result = await runRemote(machine, script, options);
  const lines = String(result.stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (result.code !== 0 || lines[0] !== 'convoke-ok') return { ok: false, error: sshProblem(result), checkedAt: new Date().toISOString() };
  return {
    ok: true,
    os: lines[1] && !lines[1].includes(':') ? lines[1].slice(0, 40) : '',
    home: lines.find(line => line.startsWith('home:'))?.slice(5) || '',
    git: lines.includes('git'),
    agents: lines.filter(line => line.startsWith('agent:')).map(line => line.slice(6)).filter(id => Object.hasOwn(REMOTE_AGENTS, id)),
    checkedAt: new Date().toISOString(),
  };
}

// Confirms the folder exists and reports whether it is in a Git work tree.
export async function inspectRemoteFolder(machine, folder, options = {}) {
  const script = `${remoteCd(folder)} || exit 3; printf 'path:%s\\n' "$(pwd -P)"; root=$(git rev-parse --show-toplevel 2>/dev/null) && printf 'root:%s\\n' "$root"; true`;
  const result = await runRemote(machine, script, options);
  if (result.code === 3 || (result.code !== 0 && /No such file|not a directory|can't cd|cd:/i.test(result.stderr))) throw new Error('That folder does not exist on the remote machine.');
  const lines = String(result.stdout).split(/\r?\n/);
  const resolved = lines.find(line => line.startsWith('path:'))?.slice(5).trim();
  if (result.code !== 0 || !resolved) throw new Error(sshProblem(result));
  const root = lines.find(line => line.startsWith('root:'))?.slice(5).trim() || null;
  return { path: resolved, gitRoot: root };
}

// Branch and changed files, from `git status --porcelain=v1 --branch`.
export function parseStatus(text) {
  const lines = String(text).split(/\r?\n/).filter(Boolean);
  const head = lines[0]?.startsWith('## ') ? lines.shift().slice(3) : '';
  const branchMatch = head.match(/^(?:No commits yet on )?([^.\s]+(?:\.(?!\.)[^.\s]*)*)/);
  const ahead = Number(head.match(/ahead (\d+)/)?.[1] || 0);
  const behind = Number(head.match(/behind (\d+)/)?.[1] || 0);
  const files = lines.slice(0, 500).map(line => ({ status: line.slice(0, 2).trim() || '?', path: line.slice(3) }));
  return { branch: head.startsWith('HEAD') ? 'detached HEAD' : branchMatch?.[1] || '', ahead, behind, files, changed: lines.length };
}

export async function remoteGitStatus(machine, folder, options = {}) {
  const result = await runRemote(machine, `${remoteCd(folder)} || exit 3; git status --porcelain=v1 --branch --untracked-files=normal`, options);
  if (result.code !== 0) throw new Error(result.code === 3 ? 'The remote folder is no longer available.' : /not a git repository/i.test(result.stderr) ? 'The remote folder is not a Git repository.' : sshProblem(result));
  return parseStatus(result.stdout);
}

export async function remoteGitDiff(machine, folder, options = {}) {
  const result = await runRemote(machine, `${remoteCd(folder)} || exit 3; git --no-pager diff --no-color --no-ext-diff HEAD -- 2>/dev/null || git --no-pager diff --no-color --no-ext-diff --cached; git ls-files --others --exclude-standard | head -n 200 | sed 's/^/Untracked: /'`, { ...options, timeoutMs: 30000 });
  if (result.code !== 0) throw new Error(result.code === 3 ? 'The remote folder is no longer available.' : sshProblem(result));
  const text = String(result.stdout);
  return text.length >= MAX_OUTPUT ? text.slice(0, MAX_OUTPUT) + '\n… (diff truncated)' : text;
}

// The command a remote terminal runs: the folder, then an optional agent, then a login shell.
export function remoteTerminalLaunch(machine, folder, { env = process.env, agent, prompt } = {}) {
  let script = `${remoteCd(folder)} && `;
  let title = machine.name;
  let agentCommand;
  if (agent) {
    if (!Object.hasOwn(REMOTE_AGENTS, agent)) throw new Error('Choose a supported agent.');
    const known = REMOTE_AGENTS[agent];
    if (typeof prompt === 'string' && prompt.trimStart().startsWith('-')) throw new Error('Start the agent task with a description so it cannot be interpreted as a CLI option.');
    const task = typeof prompt === 'string' && prompt.trim() ? ` ${shellQuote(prompt.trim().slice(0, 20000))}` : '';
    agentCommand = `${known.command}${task}`;
    script += `${agentCommand}; `;
    title = `${known.name} · ${machine.name}`;
  }
  script += 'exec "${SHELL:-/bin/sh}" -l';
  // `agentCommand` lets the terminal's agent detector follow the agent it was started with.
  return { file: sshCommand(env), args: [...sshArgs(machine, { tty: true }), posixScript(script)], title, ...(agentCommand ? { agentCommand } : {}) };
}
