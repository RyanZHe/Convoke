import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createCandidate, projectBase } from '../src/git-review.js';
import { clampSize, createTerminalManager, defaultShell, MAX_TERMINALS_PER_CONVERSATION } from '../src/terminals.js';
import { seededData } from './fixtures.js';

const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const hasPty = (() => { try { createRequire(import.meta.url)('@lydell/node-pty'); return true; } catch { return false; } })();

function fakePty() {
  const spawned = [];
  const spawnImpl = (file, args, options) => {
    const handlers = { data: [], exit: [] };
    const pty = {
      file, args, options, written: [], size: [options.cols, options.rows], killed: false,
      onData: fn => handlers.data.push(fn), onExit: fn => handlers.exit.push(fn),
      write: data => pty.written.push(data), resize: (cols, rows) => { pty.size = [cols, rows]; },
      kill: () => { pty.killed = true; },
      emit: data => handlers.data.forEach(fn => fn(data)), exit: exitCode => handlers.exit.forEach(fn => fn({ exitCode })),
    };
    spawned.push(pty);
    return pty;
  };
  return { spawned, spawnImpl };
}

test('default shell prefers PowerShell on Windows and the login shell elsewhere', () => {
  assert.deepEqual(defaultShell({ CONVOKE_TERMINAL_SHELL: '/usr/bin/fish' }, 'linux'), { file: '/usr/bin/fish', args: [] });
  assert.deepEqual(defaultShell({ SHELL: '/bin/zsh' }, 'linux'), { file: '/bin/zsh', args: ['-l'] });
  const pwsh = defaultShell({ PATH: 'C:\\Tools;C:\\PS7', SystemRoot: 'C:\\Windows' }, 'win32', file => file === 'C:\\PS7\\pwsh.exe');
  assert.equal(pwsh.file, 'C:\\PS7\\pwsh.exe');
  const legacy = defaultShell({ PATH: 'C:\\Tools', SystemRoot: 'C:\\Windows' }, 'win32', () => false);
  assert.equal(legacy.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(clampSize(2, 9999), { cols: 10, rows: 200 });
  assert.deepEqual(clampSize('x', undefined), { cols: 100, rows: 24 });
});

test('terminal sessions replay scrollback, forward input, and close with their chat', () => {
  const { spawned, spawnImpl } = fakePty();
  const manager = createTerminalManager({ env: { PATH: '/bin', CONVOKE_SECRET: 'x' }, spawnImpl, shellImpl: () => ({ file: '/bin/sh', args: [] }) });
  const terminal = manager.create({ conversationId: 'chat-a', cwd: '/repo', cols: 90, rows: 30 });
  assert.equal(terminal.title, 'Terminal 1');
  assert.equal(spawned[0].options.cwd, '/repo');
  assert.equal(spawned[0].options.env.TERM, 'xterm-256color');
  assert.equal(spawned[0].options.env.CONVOKE_SECRET, undefined, 'app-only settings stay out of the shell');

  spawned[0].emit('hello ');
  const events = [];
  const unsubscribe = manager.subscribe(terminal.id, event => events.push(event));
  spawned[0].emit('world');
  assert.deepEqual(events.map(event => event.data), ['hello ', 'world']);

  manager.write(terminal.id, 'ls\r');
  manager.resize(terminal.id, 120, 40);
  assert.deepEqual(spawned[0].written, ['ls\r']);
  assert.deepEqual(spawned[0].size, [120, 40]);
  assert.throws(() => manager.write(terminal.id, 'x'.repeat(70000)), /64 KB/);

  spawned[0].exit(3);
  assert.deepEqual(events.at(-1), { type: 'exit', exitCode: 3 });
  assert.equal(manager.get(terminal.id).exited, true);
  unsubscribe();

  const other = manager.create({ conversationId: 'chat-b', cwd: '/other' });
  assert.deepEqual(manager.list('chat-a').map(item => item.id), [terminal.id]);
  manager.closeConversation('chat-a');
  assert.deepEqual(manager.list('chat-a'), []);
  assert.throws(() => manager.write(terminal.id, 'x'), /closed/);
  assert.equal(manager.list('chat-b')[0].id, other.id);
  manager.closeAll();
  assert.equal(spawned[1].killed, true);
});

test('a chat has a limit on running terminals', () => {
  const { spawnImpl } = fakePty();
  const manager = createTerminalManager({ spawnImpl, shellImpl: () => ({ file: 'sh', args: [] }) });
  for (let i = 0; i < MAX_TERMINALS_PER_CONVERSATION; i++) manager.create({ conversationId: 'chat', cwd: '/' });
  assert.throws(() => manager.create({ conversationId: 'chat', cwd: '/' }), /up to/);
  manager.closeAll();
});

async function withServer(options, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-terminal-state-'));
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  const server = createApp({ store, env: { ...process.env, DATA_FILE: path.join(dir, 'state.json') }, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await run({ base, store, server }); }
  finally { server.cancelRuns(); await new Promise(resolve => server.close(resolve)); server.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const json = (base, url, init = {}) => fetch(base + url, { headers: { 'Content-Type': 'application/json' }, ...init }).then(async response => ({ status: response.status, body: await response.json() }));

test('terminals only open for chats attached to a Git project', async t => {
  if (!hasGit) return t.skip('git not installed');
  const { spawnImpl } = fakePty();
  // The native form also expands Windows short names, as project validation does.
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-terminal-repo-')));
  const plain = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-terminal-plain-')));
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Convoke', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Base', '--allow-empty']);
  fs.mkdirSync(path.join(repo, 'sub'));
  try {
    await withServer({ terminalManager: createTerminalManager({ spawnImpl, shellImpl: () => ({ file: 'sh', args: [] }) }) }, async ({ base, store }) => {
      const room = store.data.conversations[0];
      delete room.project;
      let result = await json(base, `/api/conversations/${room.id}/terminals`, { method: 'POST', body: '{}' });
      assert.equal(result.status, 400);
      assert.match(result.body.error, /Git project/);

      room.project = { path: plain, access: 'auto' };
      result = await json(base, `/api/conversations/${room.id}/terminals`, { method: 'POST', body: '{}' });
      assert.match(result.body.error, /not a Git repository/);

      // A folder inside the repository opens the terminal at the repository root.
      room.project = { path: path.join(repo, 'sub'), access: 'auto' };
      result = await json(base, `/api/conversations/${room.id}/terminals`, { method: 'POST', body: JSON.stringify({ cols: 80, rows: 20 }) });
      assert.equal(result.status, 200);
      assert.equal(fs.realpathSync(result.body.terminal.cwd), repo);
      const list = await json(base, `/api/conversations/${room.id}/terminals`);
      assert.deepEqual(list.body.terminals.map(item => item.id), [result.body.terminal.id]);

      const frame = await fetch(`${base}/terminal-frame?id=${result.body.terminal.id}`);
      assert.match(frame.headers.get('content-security-policy'), /style-src 'self' 'unsafe-inline'/);
      assert.match(frame.headers.get('content-security-policy'), /frame-ancestors 'self'/);
      const app = await fetch(`${base}/`);
      assert.doesNotMatch(app.headers.get('content-security-policy'), /unsafe-inline/, 'the app page keeps its strict style policy');

      room.project.path = repo;
      const tree = await createCandidate(plain, room.project, await projectBase(repo), 'codex');
      room.worktrees = [tree];
      const openCandidate = (candidateId, projectPath = repo) => json(base, `/api/conversations/${room.id}/terminals`, {
        method: 'POST', body: JSON.stringify({ cols: 80, rows: 20, candidateId, projectPath }),
      });
      const candidateTerminal = await openCandidate(tree.id);
      assert.equal(candidateTerminal.status, 200);
      assert.equal(candidateTerminal.body.terminal.cwd, tree.path);
      assert.equal((await openCandidate('missing')).status, 400);
      assert.equal((await openCandidate(tree.id, plain)).status, 400);
      execFileSync('git', ['-C', tree.path, 'checkout', '-q', '--detach']);
      assert.equal((await openCandidate(tree.id)).status, 400);

      await json(base, `/api/conversations/${room.id}`, { method: 'DELETE' });
      assert.equal((await json(base, `/api/terminals/${result.body.terminal.id}`)).status, 404);
    });
  } finally {
    // Async: node-pty finishes killing the shell on the event loop, which a sync retry would block.
    await fs.promises.rm(repo, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

test('a real shell runs commands in the project and streams its output', async t => {
  if (!hasGit) return t.skip('git not installed');
  if (!hasPty) return t.skip('node-pty prebuilt binary unavailable');
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-terminal-live-')));
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, 'marker-file.txt'), 'x');
  try {
    await withServer({}, async ({ base, store }) => {
      const room = store.data.conversations[0];
      room.project = { path: repo, access: 'auto' };
      const { body } = await json(base, `/api/conversations/${room.id}/terminals`, { method: 'POST', body: JSON.stringify({ cols: 120, rows: 30 }) });
      const id = body.terminal.id;
      const controller = new AbortController();
      const response = await fetch(`${base}/api/terminals/${id}/stream`, { signal: controller.signal });
      assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let output = '';
      const waitFor = async (pattern, ms = 20000) => {
        const deadline = Date.now() + ms;
        while (!pattern.test(output)) {
          if (Date.now() > deadline) throw new Error(`Timed out waiting for ${pattern}; got: ${output.slice(-500)}`);
          const { value, done } = await Promise.race([reader.read(), new Promise(resolve => setTimeout(() => resolve({}), 500))]);
          if (done) break;
          if (value) for (const chunk of decoder.decode(value, { stream: true }).split('\n')) if (chunk.startsWith('data: ')) output += JSON.parse(chunk.slice(6)).data || '';
        }
      };
      const listing = process.platform === 'win32' ? 'Get-ChildItem -Name\r' : 'ls\r';
      await json(base, `/api/terminals/${id}/input`, { method: 'POST', body: JSON.stringify({ data: listing }) });
      await waitFor(/marker-file\.txt/);
      await json(base, `/api/terminals/${id}/resize`, { method: 'POST', body: JSON.stringify({ cols: 90, rows: 20 }) });
      assert.equal((await json(base, `/api/terminals/${id}`, { method: 'DELETE' })).body.closed, true);
      controller.abort();
    });
  } finally {
    // Async: node-pty finishes killing the shell on the event loop, which a sync retry would block.
    await fs.promises.rm(repo, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
  }
});
