import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createTerminalManager } from '../src/terminals.js';
import { decodeWslOutput, listWslDistros, parseWslDistros, parseWslPath, wslGitRoot, wslTerminalLaunch, wslWindowsPath } from '../src/wsl.js';
import { seededData } from './fixtures.js';

const WSL_REPO = '\\\\wsl.localhost\\Ubuntu-22.04\\home\\me\\repo';

test('WSL distro lists decode UTF-16 and UTF-8 output and skip Docker Desktop', async () => {
  const listing = 'Ubuntu-22.04\r\ndocker-desktop\r\nDebian\r\n\r\nUbuntu-22.04\r\n';
  assert.equal(decodeWslOutput(Buffer.from('\uFEFF' + listing, 'utf16le')), listing);
  assert.equal(decodeWslOutput(Buffer.from(listing, 'utf8')), listing);
  assert.deepEqual(parseWslDistros(listing), ['Ubuntu-22.04', 'Debian']);
  assert.deepEqual(parseWslDistros('bad name\n-rf\n'), []);

  const calls = [];
  const execFileImpl = async (file, args, options) => { calls.push([file, args, options.env.WSL_UTF8]); return { stdout: Buffer.from(listing, 'utf16le') }; };
  assert.deepEqual(await listWslDistros({ platform: 'win32', execFileImpl, env: {} }), { available: true, distros: ['Ubuntu-22.04', 'Debian'] });
  assert.deepEqual(calls, [['wsl.exe', ['-l', '-q'], '1']]);
  assert.equal((await listWslDistros({ platform: 'linux', execFileImpl })).available, false);
  const missing = await listWslDistros({ platform: 'win32', execFileImpl: async () => { throw Object.assign(new Error('spawn wsl.exe ENOENT'), { code: 'ENOENT' }); } });
  assert.match(missing.reason, /not installed/);
  const empty = await listWslDistros({ platform: 'win32', execFileImpl: async () => { throw Object.assign(new Error('exit 1'), { code: 1 }); } });
  assert.match(empty.reason, /wsl --install/);
});

test('WSL folders round-trip between Windows and Linux paths and refuse traversal', async () => {
  assert.deepEqual(parseWslPath(WSL_REPO), { distro: 'Ubuntu-22.04', linuxPath: '/home/me/repo' });
  assert.deepEqual(parseWslPath('\\\\wsl$\\Debian\\srv\\app\\'), { distro: 'Debian', linuxPath: '/srv/app' });
  assert.deepEqual(parseWslPath('\\\\WSL.LOCALHOST\\Debian'), { distro: 'Debian', linuxPath: '/' });
  for (const value of ['C:\\code\\repo', '\\\\server\\share\\repo', '\\\\wsl.localhost\\Ubuntu\\home\\..\\etc', '\\\\wsl.localhost\\bad name\\x', '\\\\wsl.localhost\\Ubuntu\\home\\a\0b', '\\\\wsl.localhost\\Ubuntu\\home\\a\nb', '', null]) {
    assert.equal(parseWslPath(value), null, String(value));
  }
  assert.equal(wslWindowsPath('Ubuntu-22.04', '/home/me/repo/'), WSL_REPO);
  assert.throws(() => wslWindowsPath('Ubuntu', 'home/me'), /absolute Linux path/);
  assert.throws(() => wslWindowsPath('Ubuntu', '/home/../etc'), /absolute Linux path/);
  assert.throws(() => wslWindowsPath('-d', '/home'), /installed WSL distribution/);
  assert.throws(() => wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '--exec' }), /absolute Linux path/);
  assert.throws(() => wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '/home/../etc' }), /absolute Linux path/);
  assert.throws(() => wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '/home/me\nwhoami' }), /absolute Linux path/);
  assert.equal(await wslGitRoot({ distro: '-d', linuxPath: '/home/me' }, { execFileImpl: async () => { throw new Error('must not run'); } }), null);
  assert.equal(await wslGitRoot({ distro: 'Ubuntu', linuxPath: '--flag' }, { execFileImpl: async () => { throw new Error('must not run'); } }), null);
});

test('WSL terminals start a login shell or a Linux agent CLI in the distro', async () => {
  assert.deepEqual(wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '/home/me/repo' }), { file: 'wsl.exe', args: ['-d', 'Ubuntu', '--cd', '/home/me/repo'], title: 'WSL · Ubuntu' });
  const agent = wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '/home/me/repo', agent: 'claude', prompt: "fix the 'login' bug; rm -rf /" });
  assert.deepEqual(agent.args.slice(0, 7), ['-d', 'Ubuntu', '--cd', '/home/me/repo', '--', 'bash', '-lc']);
  assert.match(agent.args[7], /^claude 'fix the '\\''login'\\'' bug; rm -rf \/'; exec "\$\{SHELL:-bash\}" -l$/, 'the task is one quoted argument');
  assert.throws(() => wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '/x', agent: 'bash' }), /supported agent/);
  assert.throws(() => wslTerminalLaunch({ distro: 'Ubuntu', linuxPath: '/x', agent: 'codex', prompt: '--yolo' }), /description/);

  const calls = [];
  const root = await wslGitRoot({ distro: 'Ubuntu', linuxPath: '/home/me/repo/src' }, { execFileImpl: async (file, args) => { calls.push([file, ...args]); return { stdout: '/home/me/repo\n' }; } });
  assert.equal(root, '/home/me/repo');
  assert.deepEqual(calls[0], ['wsl.exe', '-d', 'Ubuntu', '--cd', '/home/me/repo/src', '--', 'git', 'rev-parse', '--show-toplevel']);
  assert.equal(await wslGitRoot({ distro: 'Ubuntu', linuxPath: '/tmp' }, { execFileImpl: async () => { throw new Error('not a git repository'); } }), null);
});

test('the API lists WSL distros and opens project terminals inside the distro', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-wsl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  store.data.conversations.push({ id: 'wsl-room', title: 'WSL', type: 'chat', project: { path: WSL_REPO, access: 'edit' }, createdAt: new Date().toISOString() });
  const spawned = [];
  const terminalManager = createTerminalManager({ env: {}, spawnImpl: (file, args, options) => { const pty = { file, args, options, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; spawned.push(pty); return pty; }, shellImpl: () => ({ file: '/bin/sh', args: [] }) });
  const roots = [];
  const wslImpl = {
    list: async () => ({ available: true, distros: ['Ubuntu-22.04'] }),
    gitRoot: async folder => { roots.push(folder); return folder.linuxPath === '/home/me/repo' ? '/home/me/repo' : null; },
  };
  const app = createApp({ store, env: {}, terminalManager, wslImpl });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => { terminalManager.closeAll(); app.close(); });
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (url, method = 'GET', body) => { const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };

  const listed = await call('/api/wsl');
  assert.deepEqual(listed.body.distros, ['Ubuntu-22.04']);
  assert.ok(listed.body.agents.claude, 'the agent CLIs a WSL terminal can start');
  assert.equal((await call('/api/state')).body.capabilities.wsl, process.platform === 'win32');

  const opened = await call('/api/conversations/wsl-room/terminals', 'POST', { cols: 80, rows: 24, agent: 'codex', prompt: 'add tests' });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.deepEqual(opened.body.terminal.machine, { id: 'wsl-ubuntu-22.04', name: 'WSL · Ubuntu-22.04' });
  assert.equal(spawned[0].file, 'wsl.exe');
  assert.deepEqual(spawned[0].args.slice(0, 5), ['-d', 'Ubuntu-22.04', '--cd', '/home/me/repo', '--']);
  assert.match(spawned[0].args.at(-1), /^codex 'add tests'/);
  assert.deepEqual(roots[0], { distro: 'Ubuntu-22.04', linuxPath: '/home/me/repo' });

  const shell = await call('/api/conversations/wsl-room/terminals', 'POST', { cols: 80, rows: 24 });
  assert.equal(shell.status, 200);
  assert.deepEqual(spawned[1].args, ['-d', 'Ubuntu-22.04', '--cd', '/home/me/repo']);
  assert.equal((await call('/api/conversations/wsl-room/terminals', 'POST', { agent: 'bash' })).status, 400);
  assert.equal((await call('/api/conversations/wsl-room/terminals', 'POST', { candidateId: 'missing' })).status, 400);

  store.data.conversations.find(item => item.id === 'wsl-room').project.path = '\\\\wsl.localhost\\Ubuntu-22.04\\tmp';
  const notGit = await call('/api/conversations/wsl-room/terminals', 'POST', {});
  assert.equal(notGit.status, 400);
  assert.match(notGit.body.error, /not a Git repository inside Ubuntu-22.04/);
});
