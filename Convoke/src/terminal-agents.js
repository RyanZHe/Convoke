// Recognizes CLI coding agents running in a Convoke terminal and estimates whether each one is
// working, waiting for an answer (blocked), done with its last request, or idle. The signals are
// heuristics: the command the person typed, the agent's banner, and the status text it draws.

export const TERMINAL_AGENTS = Object.freeze([
  { id: 'claude', name: 'Claude Code', commands: ['claude'], banner: /\bClaude Code\b/ },
  { id: 'codex', name: 'Codex', commands: ['codex'], banner: /\bOpenAI Codex\b/ },
  { id: 'opencode', name: 'OpenCode', commands: ['opencode'], banner: null },
  { id: 'gemini', name: 'Gemini CLI', commands: ['gemini'], banner: /\bGemini CLI\b/ },
  { id: 'cursor-agent', name: 'Cursor Agent', commands: ['cursor-agent'], banner: /\bCursor Agent\b/ },
  { id: 'aider', name: 'Aider', commands: ['aider'], banner: /(?:^|\n)Aider v\d/ },
  { id: 'amp', name: 'Amp', commands: ['amp'], banner: null },
  { id: 'qwen', name: 'Qwen Code', commands: ['qwen'], banner: /\bQwen Code\b/ },
  { id: 'goose', name: 'Goose', commands: ['goose'], banner: null },
  { id: 'crush', name: 'Crush', commands: ['crush'], banner: null },
]);

const BY_COMMAND = new Map(TERMINAL_AGENTS.flatMap(agent => agent.commands.map(command => [command, agent])));
const RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'uvx']);
// Package names that start a known agent through a package runner.
const PACKAGES = new Map([
  ['@anthropic-ai/claude-code', 'claude'],
  ['@openai/codex', 'codex'],
  ['opencode-ai', 'opencode'],
  ['@google/gemini-cli', 'gemini'],
  ['@qwen-code/qwen-code', 'qwen'],
  ['aider-chat', 'aider'],
]);
// Subcommands that only print and exit, so they do not start an agent session.
const NOT_SESSIONS = new Set(['--version', '-v', '-V', '--help', '-h', 'help', 'version', 'login', 'logout', 'auth', 'config', 'mcp', 'update', 'doctor', 'completion']);

// Questions that need an answer before the agent continues.
const BLOCKED = [
  /\bDo you want to (?:proceed|make this edit|make these edits|create|run|allow|continue|overwrite|delete)\b/i,
  /\bWould you like to (?:run|make|apply|allow|proceed)\b/i,
  /\bAllow (?:this|command|edit|execution|tool|once|always|access)\b.{0,60}\??/i,
  /\bApprove (?:this|command|edit|changes|tool)\b/i,
  /\((?:y\/n|Y\/n|y\/N|yes\/no)\)\s*[:?]?\s*$|\[(?:y\/N|Y\/n|y\/n)\]\s*[:?]?\s*$/,
  /\bPress enter to (?:confirm|continue)\b/i,
  /\bwaiting for (?:your )?(?:approval|confirmation|permission)\b/i,
  /\bPermission (?:required|needed)\b/i,
];
// Status text that agents redraw while they work.
const WORKING = [
  /\besc to (?:interrupt|cancel)\b/i,
  /\bctrl\+c to (?:interrupt|cancel|stop)\b/i,
  /\bWorking\b.{0,16}\(\d+s/i,
  /\b(?:Thinking|Reasoning|Generating|Analyzing|Searching)(?:…|\.\.\.)/,
];
// Shell prompts that show the agent has returned to the shell. Prompts end in a space (cmd excepted).
const SHELL_PROMPTS = [
  /^PS [^\n>]{1,240}> $/,
  /^[A-Za-z]:\\[^\n>]{0,240}>$/,
  /^[^\s│|]{0,120}(?:@|:|~|\/|\]|bash|zsh)[^\n│]{0,160}[$#%] $/,
];

export const QUIET_MS = 2500;
const WORKING_HOLD_MS = 3000;
const MAX_TAIL = 8000;
const MIN_WORK_CHARS = 200;

// Removes terminal control sequences so the text can be matched. Window titles are returned separately.
export function stripAnsi(text) {
  const titles = [];
  const plain = String(text || '')
    .replace(/\x1b\][012];([^\x07\x1b]*)(?:\x07|\x1b\\)/g, (_, title) => { titles.push(title); return ''; })
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, '')
    // Cursor moves usually start a new screen line, so they become line breaks.
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, match => /^\x1b\[[\d;]*[ABEFHf]$/.test(match) ? '\n' : '')
    .replace(/\x1b[()*+][0-9A-Za-z]/g, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  return { text: plain, titles };
}

function words(line) {
  return String(line).trim().split(/\s+/).filter(Boolean).map(word => word.replace(/^['"]+|['"]+$/g, ''));
}

// The agent a typed command line starts, and whether the line already gives it a task.
export function agentForCommand(line) {
  const parts = words(line);
  let index = 0;
  // Skip leading environment assignments such as FOO=1 claude.
  while (index < parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[index])) index++;
  if (parts[index] === '&' || parts[index] === '.') index++;
  const command = parts[index];
  if (!command) return null;
  const base = command.replace(/\\/g, '/').split('/').pop().replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
  let agent = BY_COMMAND.get(base) || null;
  let rest = parts.slice(index + 1);
  if (!agent) {
    const dlx = (base === 'pnpm' || base === 'yarn' || base === 'bun') && ['dlx', 'x'].includes(parts[index + 1]);
    if (!RUNNERS.has(base) && !dlx) return null;
    rest = parts.slice(index + (dlx ? 2 : 1));
    while (rest[0]?.startsWith('-')) rest.shift();
    const target = (rest.shift() || '').replace(/(.)@[^@/]*$/, '$1');
    const id = PACKAGES.get(target) || (BY_COMMAND.has(target) ? target : '');
    agent = id ? TERMINAL_AGENTS.find(item => item.id === id) : null;
    if (!agent) return null;
  }
  if (rest.some(word => NOT_SESSIONS.has(word)) && !rest.some(word => !word.startsWith('-') && !NOT_SESSIONS.has(word))) return null;
  if (NOT_SESSIONS.has(rest[0])) return null;
  const task = rest.filter(word => !word.startsWith('-')).length > 0;
  return { agent, task };
}

function shellPromptLine(text) {
  const last = text.slice(text.lastIndexOf('\n') + 1);
  return last.length > 0 && last.length <= 260 && SHELL_PROMPTS.some(pattern => pattern.test(last));
}

function tidy(line) {
  return line.replace(/^[\s│┃|>❯›▌*•]+|[\s│┃|]+$/g, '').replace(/\s{2,}/g, ' ').slice(0, 160);
}

// One detector per terminal session. Feed it the person's input and the terminal's output; read `snapshot()`.
export function createAgentDetector({ now = Date.now, onChange = () => {} } = {}) {
  let line = '';
  let escape = '';
  let agent = null;
  let exited = false;
  let tail = '';
  let lastOutputAt = 0;
  let lastWorkAt = 0;
  let workChars = 0;
  let awaitingWork = false;
  let state = null;
  let seq = 0;
  let changedAt = 0;
  let detail = '';

  function snapshot() {
    return agent ? { id: agent.id, name: agent.name, state, seq, changedAt, detail } : null;
  }

  function set(next, nextDetail = '') {
    if (next === state && nextDetail === detail) return;
    const previous = state;
    if (next === 'blocked' && previous === 'blocked') { detail = nextDetail; onChange(snapshot(), previous); return; }
    state = next;
    detail = nextDetail;
    changedAt = now();
    if (next === 'blocked' || next === 'done') seq++;
    onChange(snapshot(), previous);
  }

  function begin(found, task) {
    agent = found;
    exited = false;
    tail = '';
    workChars = 0;
    awaitingWork = task;
    lastWorkAt = task ? now() : 0;
    state = null;
    set(task ? 'working' : 'idle');
  }

  function clear() {
    agent = null;
    exited = false;
    tail = '';
    awaitingWork = false;
    if (state !== null) { const previous = state; state = null; detail = ''; changedAt = now(); onChange(null, previous); }
  }

  // The question on the last screen lines, unless the agent has drawn a working status after it.
  function pendingQuestion() {
    const lines = tail.split('\n').map(item => item.trim()).filter(Boolean).slice(-14);
    for (let index = lines.length - 1; index >= 0; index--) {
      if (WORKING.some(pattern => pattern.test(lines[index]))) return '';
      if (BLOCKED.some(pattern => pattern.test(lines[index]))) return tidy(lines[index]);
    }
    return '';
  }

  function evaluate() {
    if (!agent || exited) return;
    const time = now();
    const question = time - lastOutputAt >= 300 ? pendingQuestion() : '';
    if (question) return set('blocked', question);
    const streaming = time - lastOutputAt < QUIET_MS;
    if ((lastWorkAt && time - lastWorkAt < WORKING_HOLD_MS) || (streaming && awaitingWork)) return set('working');
    if (state === 'working' || state === 'blocked') {
      const worked = workChars >= MIN_WORK_CHARS;
      awaitingWork = false;
      return set(worked ? 'done' : 'idle', worked ? 'Ready for your next request' : '');
    }
  }

  return {
    // An agent the terminal was started with, such as one launched over SSH.
    launched(commandLine) {
      const found = agentForCommand(commandLine);
      if (found) begin(found.agent, found.task);
      return Boolean(found);
    },
    // Keystrokes and pasted text the person sent to the terminal.
    input(data) {
      let submitted = false;
      for (const char of String(data)) {
        if (escape) {
          escape += char;
          if (escape.length > 1 && /[@-~]/.test(char) && !(escape.length === 2 && (char === '[' || char === 'O'))) escape = '';
          if (escape.length > 32) escape = '';
          continue;
        }
        if (char === '\x1b') { escape = char; continue; }
        if (char === '\r' || char === '\n') {
          const entered = line;
          line = '';
          submitted = true;
          if (agent && exited) clear();
          if (!agent) {
            const found = agentForCommand(entered);
            if (found) begin(found.agent, found.task);
          } else {
            // A request or answer for the running agent.
            tail = '';
            workChars = 0;
            awaitingWork = true;
            lastWorkAt = now();
            set('working');
          }
          continue;
        }
        if (char === '\x7f' || char === '\b') { line = line.slice(0, -1); continue; }
        if (char === '\x03' || char === '\x15' || char === '\x04') { line = ''; continue; }
        if (char >= ' ' && line.length < 2000) line += char;
      }
      if (!submitted && agent && !exited && state === 'done') set('idle');
    },
    // Text the terminal drew.
    output(data) {
      const { text, titles } = stripAnsi(data);
      lastOutputAt = now();
      if (!agent) {
        const found = TERMINAL_AGENTS.find(item => item.banner && (item.banner.test(text) || titles.some(title => item.banner.test(title))));
        if (!found) return;
        begin(found, false);
      }
      if (exited) return;
      tail = (tail + text).slice(-MAX_TAIL);
      if (WORKING.some(pattern => pattern.test(text))) lastWorkAt = now();
      workChars += text.replace(/\s+/g, '').length;
      if (shellPromptLine(tail)) {
        // The shell prompt came back, so the agent has exited. Finished work stays visible until the next command.
        exited = true;
        awaitingWork = false;
        if (state === 'done') return;
        if (state === 'working' && workChars >= MIN_WORK_CHARS) set('done', 'Exited after finishing');
        else clear();
        return;
      }
      evaluate();
    },
    // Called on a timer so quiet terminals move on from working.
    tick() { evaluate(); },
    // The shell itself exited.
    ended() { clear(); },
    snapshot,
    get active() { return Boolean(agent) && !exited; },
  };
}
