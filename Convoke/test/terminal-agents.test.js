import test from 'node:test';
import assert from 'node:assert/strict';
import { agentForCommand, createAgentDetector, stripAnsi } from '../src/terminal-agents.js';
import { createTerminalManager } from '../src/terminals.js';
import { deriveAttentionItems, notificationCategoryFor, normalizeAttentionInbox } from '../public/attention-inbox.js';

function clock(start = 1_000_000) {
  let time = start;
  return { now: () => time, advance: ms => { time += ms; } };
}

function fakePty() {
  const spawned = [];
  const spawnImpl = (file, args, options) => {
    const handlers = { data: [], exit: [] };
    const pty = {
      file, args, options, written: [],
      onData: fn => handlers.data.push(fn), onExit: fn => handlers.exit.push(fn),
      write: data => pty.written.push(data), resize() {}, kill() {},
      emit: data => handlers.data.forEach(fn => fn(data)), exit: exitCode => handlers.exit.forEach(fn => fn({ exitCode })),
    };
    spawned.push(pty);
    return pty;
  };
  return { spawned, spawnImpl };
}

const CLAUDE_WORK = '\x1b[2K\x1b[1G✻ Reticulating… (12s · esc to interrupt)\r\n' + '⏺ Updated src/app.js with the new parser and added tests for the edge cases.\n'.repeat(4);
const CLAUDE_PROMPT = '\x1b[2J\x1b[H╭──────────────────────────────╮\r\n│ Bash command                 │\r\n│   npm test                   │\r\n│ Do you want to proceed?      │\r\n│ ❯ 1. Yes                     │\r\n│   2. No, and tell Claude what to do differently │\r\n╰──────────────────────────────╯\r\n';

test('typed commands identify CLI agents, package runners, and one-off subcommands', () => {
  assert.equal(agentForCommand('claude').agent.id, 'claude');
  assert.equal(agentForCommand('claude').task, false);
  assert.equal(agentForCommand('claude "fix the failing test"').task, true);
  assert.equal(agentForCommand('codex --model o4 "add docs"').agent.id, 'codex');
  assert.equal(agentForCommand('C:\\Tools\\codex.cmd').agent.id, 'codex');
  assert.equal(agentForCommand('DEBUG=1 opencode').agent.id, 'opencode');
  assert.equal(agentForCommand('npx -y @anthropic-ai/claude-code@latest').agent.id, 'claude');
  assert.equal(agentForCommand('pnpm dlx @openai/codex').agent.id, 'codex');
  assert.equal(agentForCommand('& gemini').agent.id, 'gemini');
  assert.equal(agentForCommand('claude --version'), null);
  assert.equal(agentForCommand('codex login'), null);
  assert.equal(agentForCommand('npm test'), null);
  assert.equal(agentForCommand('git commit -m claude'), null);
  assert.equal(agentForCommand(''), null);
});

test('control sequences are removed and window titles kept apart', () => {
  const { text, titles } = stripAnsi('\x1b]0;✳ Claude Code\x07\x1b[1;32mready\x1b[0m\r\n\x1b[3;1Hnext\x1b[?25l');
  assert.deepEqual(titles, ['✳ Claude Code']);
  assert.equal(text, 'ready\n\nnext');
});

test('a Claude Code session moves through working, blocked, working, and done', () => {
  const time = clock();
  const changes = [];
  const detector = createAgentDetector({ now: time.now, onChange: snapshot => changes.push(snapshot?.state ?? null) });
  for (const char of 'claude\r') detector.input(char);
  assert.deepEqual(detector.snapshot(), { id: 'claude', name: 'Claude Code', state: 'idle', seq: 0, changedAt: time.now(), detail: '' });

  detector.output('\x1b[2J╭───╮\r\n│ ✻ Welcome to Claude Code! │\r\n╰───╯\r\n> ');
  time.advance(5000); detector.tick();
  assert.equal(detector.snapshot().state, 'idle', 'opening the agent is not finished work');

  for (const char of 'run the tests and fix failures\r') detector.input(char);
  assert.equal(detector.snapshot().state, 'working');
  detector.output(CLAUDE_WORK);
  time.advance(1000); detector.tick();
  assert.equal(detector.snapshot().state, 'working');

  detector.output(CLAUDE_PROMPT);
  time.advance(400); detector.tick();
  assert.equal(detector.snapshot().state, 'blocked');
  assert.equal(detector.snapshot().detail, 'Do you want to proceed?');
  const blockedSeq = detector.snapshot().seq;

  detector.input('1');
  detector.input('\r');
  assert.equal(detector.snapshot().state, 'working');
  detector.output(CLAUDE_WORK);
  time.advance(1000); detector.tick();
  assert.equal(detector.snapshot().state, 'working');
  detector.output('\x1b[2K\x1b[1G⏺ All 42 tests pass. I fixed the date parsing bug in src/dates.js and added a regression test.\r\n'.repeat(3) + '> ');
  time.advance(3500); detector.tick();
  assert.equal(detector.snapshot().state, 'done');
  assert.ok(detector.snapshot().seq > blockedSeq, 'each new wait gets its own attention key');

  detector.input('n');
  assert.equal(detector.snapshot().state, 'idle', 'typing acknowledges a finished request');
  assert.deepEqual(changes.slice(0, 4), ['idle', 'working', 'blocked', 'working']);
});

test('agents found by banner, exit to the shell, and quiet ends are recognized', () => {
  const time = clock();
  const detector = createAgentDetector({ now: time.now });
  detector.output('>_ OpenAI Codex (v0.50.0)\r\n');
  assert.equal(detector.snapshot().id, 'codex');
  assert.equal(detector.snapshot().state, 'idle');

  for (const char of 'add a README section\r') detector.input(char);
  detector.output('• Working (3s • esc to interrupt)\r\n' + 'Edited README.md to document the setup steps and the test command.\n'.repeat(5));
  time.advance(800); detector.tick();
  detector.output('\r\nWould you like to run the following command?\r\n  $ npm test\r\n› 1. Yes, proceed\r\n');
  time.advance(500); detector.tick();
  assert.equal(detector.snapshot().state, 'blocked');
  assert.match(detector.snapshot().detail, /Would you like to run the following command/);

  detector.input('\x1b');
  detector.input('\r');
  detector.output('Token usage: total=1200\r\nPS C:\\work\\repo> ');
  assert.equal(detector.snapshot(), null, 'returning to PowerShell ends the agent session');
  assert.equal(detector.active, false);

  for (const char of 'npm test\r') detector.input(char);
  detector.output('> test\r\n> node --test\r\n'.repeat(40));
  time.advance(5000); detector.tick();
  assert.equal(detector.snapshot(), null, 'ordinary commands are not agents');

  for (const char of 'claude -p "summarize the diff"\r') detector.input(char);
  assert.equal(detector.snapshot().state, 'working');
  detector.output('The diff renames the parser module, updates its imports, and adds a regression test for empty input.\n'.repeat(3) + 'user@box:~/repo$ ');
  assert.equal(detector.snapshot().state, 'done', 'a print-mode run that exits after its answer is done');
  assert.equal(detector.active, false);
  for (const char of 'ls\r') detector.input(char);
  assert.equal(detector.snapshot(), null, 'the next command clears the finished run');
});

test('terminal managers report agent changes and close them with the terminal', () => {
  const time = clock();
  const { spawned, spawnImpl } = fakePty();
  const heard = [];
  const manager = createTerminalManager({ env: {}, spawnImpl, shellImpl: () => ({ file: '/bin/sh', args: [] }), now: time.now, tickMs: 60_000 });
  manager.onAgents(entry => heard.push(entry));
  const terminal = manager.create({ conversationId: 'chat-a', cwd: '/repo' });
  const events = [];
  manager.subscribe(terminal.id, event => events.push(event));

  manager.write(terminal.id, 'codex\r');
  assert.deepEqual(spawned[0].written, ['codex\r']);
  assert.equal(heard.at(-1).agent.state, 'idle');
  assert.equal(heard.at(-1).conversationId, 'chat-a');
  assert.deepEqual(manager.list('chat-a')[0].agent.name, 'Codex');
  assert.equal(events.at(-1).type, 'agent');

  manager.write(terminal.id, 'fix it\r');
  spawned[0].emit('Working (2s • esc to interrupt)\r\n' + 'Patched the parser.\n'.repeat(30));
  time.advance(6000);
  assert.deepEqual(manager.agents().map(item => [item.terminalId, item.agent.state]), [[terminal.id, 'working']]);

  manager.close(terminal.id);
  assert.equal(heard.at(-1).closed, true);
  assert.deepEqual(manager.agents(), []);
  manager.closeAll();
});

test('the Attention Inbox lists terminal agents that wait or finish and counts working ones', () => {
  const state = {
    conversations: [{ id: 'room-1', title: 'API work' }, { id: 'room-2', title: 'Remote box' }],
    messages: [],
    operations: [],
    terminalAgents: [
      { terminalId: 't-1', conversationId: 'room-1', title: 'Terminal 1', agent: { id: 'claude', name: 'Claude Code', state: 'blocked', seq: 3, changedAt: 2000, detail: 'Do you want to proceed?' } },
      { terminalId: 't-2', conversationId: 'room-2', title: 'devbox 2', machine: { id: 'devbox', name: 'devbox' }, agent: { id: 'codex', name: 'Codex', state: 'done', seq: 1, changedAt: 1000, detail: 'Ready for your next request' } },
      { terminalId: 't-3', conversationId: 'room-1', title: 'Terminal 3', agent: { id: 'codex', name: 'Codex', state: 'working', seq: 0, changedAt: 1000, detail: '' } },
      { terminalId: 't-4', conversationId: 'gone', title: 'Terminal 4', agent: { id: 'codex', name: 'Codex', state: 'blocked', seq: 1, changedAt: 1000, detail: '' } },
    ],
  };
  const result = deriveAttentionItems({ state, now: 5000 });
  assert.deepEqual(result.items.map(item => [item.kind, item.key, item.group]), [
    ['terminal_blocked', 'terminal:t-1:3', 'approval'],
    ['terminal_done', 'terminal:t-2:1', 'finished'],
  ]);
  assert.equal(result.items[0].summary, 'Claude Code needs an answer in Terminal 1');
  assert.equal(result.items[1].summary, 'Codex finished in devbox 2 on devbox');
  assert.equal(result.items[0].terminalId, 't-1');
  assert.equal(result.terminalWorking, 1);
  assert.equal(result.counts.approval, 1);
  assert.equal(result.byRoom['room-1'].kind, 'terminal_blocked');
  assert.equal(notificationCategoryFor('terminal_blocked'), 'approvals');
  assert.equal(notificationCategoryFor('terminal_done'), 'finished');

  const dismissed = deriveAttentionItems({ state, dismissedKeys: ['terminal:t-1:3'], now: 5000 });
  assert.deepEqual(dismissed.items.map(item => item.key), ['terminal:t-2:1']);
  assert.deepEqual(normalizeAttentionInbox({ dismissed: ['terminal:t-1:3'] }).dismissed, ['terminal:t-1:3']);
});
