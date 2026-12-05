import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createTerminalManager } from '../src/terminals.js';
import { inspectRemoteFolder, parseStatus, posixScript, probeMachine, remoteCd, remoteGitDiff, remoteGitStatus, remoteTerminalLaunch, shellQuote, sshArgs, validateMachines, validateRemotePath } from '../src/remote-machines.js';
import { machineFilterMatches, remoteLabel, statusText } from '../public/remote-machines.js';
import { seededData } from './fixtures.js';

const box = { id: 'devbox', name: 'Dev box', host: 'dev@build-box' };

// A POSIX shell to run the remote scripts against a real repository, when one is installed.
const posixShell = ['sh', 'C:\\Program Files\\Git\\usr\\bin\\sh.exe', 'C:\\Program Files\\Git\\bin\\sh.exe'].find(candidate => {
  try { execFileSync(candidate, ['-c', 'exit 0'], { stdio: 'ignore' }); return true; } catch { return false; }
});
const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const runLocally = (_machine, script) => new Promise(resolve => {
  const shellScript = process.platform === 'win32' ? 'export PATH="/usr/bin:$PATH"\n' + script : script;
  const child = spawn(posixShell, ['-c', shellScript], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('close', code => resolve({ code, stdout, stderr }));
});

test('machines are validated so SSH destinations can never become options', () => {
  assert.deepEqual(validateMachines([{ id: 'devbox', name: ' Dev box ', host: 'dev@build-box', port: '2222', identityFile: ' ~/.ssh/id_ed25519 ' }]), [{ id: 'devbox', name: 'Dev box', host: 'dev@build-box', port: 2222, identityFile: '~/.ssh/id_ed25519' }]);
  assert.deepEqual(validateMachines([{ id: 'v6', name: 'IPv6', host: '[::1]' }]), [{ id: 'v6', name: 'IPv6', host: '[::1]' }]);
  for (const [machine, message] of [
    [{ id: 'devbox', name: 'x', host: '-oProxyCommand=calc' }, /SSH destination/],
    [{ id: 'devbox', name: 'x', host: 'host;rm -rf /' }, /SSH destination/],
    [{ id: 'devbox', name: 'x', host: 'a b' }, /SSH destination/],
    [{ id: 'devbox', name: 'x', host: 'ok', identityFile: '-oProxyCommand=calc' }, /key file/],
    [{ id: 'devbox', name: 'x', host: 'ok', port: 70000 }, /port/],
    [{ id: 'Dev', name: 'x', host: 'ok' }, /unique ID/],
    [{ id: 'local', name: 'x', host: 'ok' }, /unique ID/],
    [{ id: 'devbox', name: '', host: 'ok' }, /name/],
  ]) assert.throws(() => validateMachines([machine]), message);
  assert.throws(() => validateMachines([box, box]), /unique ID/);
});

test('remote paths and commands are quoted for POSIX shells', () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(validateRemotePath(' /srv/app/ '), '/srv/app');
  assert.equal(validateRemotePath('~/code/app'), '~/code/app');
  for (const bad of ['relative/path', 'C:\\repo', '/srv/a\nrm -rf /', '']) assert.throws(() => validateRemotePath(bad), /absolute folder path/);
  assert.equal(remoteCd('/srv/my app'), `cd '/srv/my app'`);
  assert.equal(remoteCd('~/my app'), `cd ~/'my app'`);
  assert.equal(remoteCd('~'), 'cd ~');
  assert.deepEqual(sshArgs({ ...box, port: 2222, identityFile: '/k' }), ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-p', '2222', '-i', '/k', '--', 'dev@build-box']);
  const launch = remoteTerminalLaunch(box, '/srv/app', { env: { CONVOKE_SSH: '/usr/bin/ssh' }, agent: 'claude', prompt: "Fix the 'login' bug" });
  assert.equal(launch.file, '/usr/bin/ssh');
  assert.deepEqual(launch.args.slice(0, 5), ['-t', '-o', 'ServerAliveInterval=30', '--', 'dev@build-box']);
  assert.equal(launch.args[5], posixScript(`cd '/srv/app' && claude 'Fix the '\\''login'\\'' bug'; exec "\${SHELL:-/bin/sh}" -l`));
  assert.equal(launch.title, 'Claude Code · Dev box');
  assert.equal(launch.agentCommand, `claude 'Fix the '\\''login'\\'' bug'`);
  assert.equal(remoteTerminalLaunch(box, '/srv/app').agentCommand, undefined);
  assert.throws(() => remoteTerminalLaunch(box, '/srv/app', { agent: 'claude', prompt: ' --help' }), /CLI option/);
  assert.throws(() => remoteTerminalLaunch(box, '/srv/app', { agent: 'rm' }), /supported agent/);
});

test('git status output becomes a branch summary', () => {
  assert.deepEqual(parseStatus('## main...origin/main [ahead 2, behind 1]\n M src/app.js\n?? notes.md\n'), { branch: 'main', ahead: 2, behind: 1, files: [{ status: 'M', path: 'src/app.js' }, { status: '??', path: 'notes.md' }], changed: 2 });
  assert.equal(parseStatus('## No commits yet on trunk\n').branch, 'trunk');
  assert.equal(parseStatus('## HEAD (no branch)\n').branch, 'detached HEAD');
  assert.equal(parseStatus('## feature/x.y\n').branch, 'feature/x.y');
});

test('connection checks report sign-in problems and the agents on the machine', async () => {
  const ok = await probeMachine(box, { runImpl: async () => ({ code: 0, stdout: 'convoke-ok\nLinux\nhome:/home/dev\ngit\nagent:claude\nagent:codex\n', stderr: '' }) });
  assert.deepEqual({ ...ok, checkedAt: undefined }, { ok: true, os: 'Linux', home: '/home/dev', git: true, agents: ['claude', 'codex'], checkedAt: undefined });
  const denied = await probeMachine(box, { runImpl: async () => ({ code: 255, stdout: '', stderr: 'dev@build-box: Permission denied (publickey).' }) });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /key-based sign-in/);
  assert.match((await probeMachine(box, { runImpl: async () => ({ code: null, stdout: '', stderr: '', timedOut: true }) })).error, /did not answer/);
  assert.equal(statusText(ok), 'Connected · Linux · agents: claude, codex');
  assert.equal(statusText(null), 'Not checked yet');
});

test('remote folder scripts work in a real POSIX shell and Git repository', { skip: !posixShell || !hasGit }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "convoke remote '")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'my repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'two\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n');
  const folder = (await runLocally(box, `cd ${shellQuote(repo.replace(/\\/g, '/'))} && pwd -P`)).stdout.trim();
  const inspected = await inspectRemoteFolder(box, folder, { runImpl: runLocally });
  assert.equal(inspected.path, folder);
  assert.ok(inspected.gitRoot);
  const status = await remoteGitStatus(box, folder, { runImpl: runLocally });
  assert.equal(status.branch, 'main');
  assert.deepEqual(status.files.map(file => [file.status, file.path]), [['M', 'app.txt'], ['??', 'new.txt']]);
  const diff = await remoteGitDiff(box, folder, { runImpl: runLocally });
  assert.match(diff, /-one\n\+two/);
  assert.match(diff, /Untracked: new\.txt/);
  await assert.rejects(inspectRemoteFolder(box, folder + '/missing', { runImpl: runLocally }), /does not exist/);
  const plain = path.join(dir, 'plain');
  fs.mkdirSync(plain);
  const plainFolder = (await runLocally(box, `cd ${shellQuote(plain.replace(/\\/g, '/'))} && pwd -P`)).stdout.trim();
  assert.equal((await inspectRemoteFolder(box, plainFolder, { runImpl: runLocally })).gitRoot, null);
});

test('the sidebar filter groups conversations by machine', () => {
  const local = { id: 'a' };
  const remote = { id: 'b', remote: { machineId: 'devbox', path: '/srv/app' } };
  assert.deepEqual([local, remote].filter(item => machineFilterMatches('local', item)), [local]);
  assert.deepEqual([local, remote].filter(item => machineFilterMatches('devbox', item)), [remote]);
  assert.equal([local, remote].filter(item => machineFilterMatches('all', item)).length, 2);
  assert.equal(remoteLabel(remote.remote, [box]), 'Dev box: app');
});

test('the API saves machines, attaches remote folders, and opens SSH terminals there', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-remote-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  const local = path.join(dir, 'local');
  fs.mkdirSync(local);
  store.data.conversations.push({ id: 'remote-room', title: 'Remote', type: 'chat', project: { path: local, access: 'edit' }, createdAt: new Date().toISOString() });
  const scripts = [];
  const runRemoteImpl = async (machine, script) => {
    scripts.push([machine.id, script]);
    if (script.includes('convoke-ok')) return { code: 0, stdout: 'convoke-ok\nLinux\nhome:/home/dev\ngit\nagent:codex\n', stderr: '' };
    if (script.includes('/missing')) return { code: 3, stdout: '', stderr: "sh: cd: can't cd to /missing" };
    if (script.includes('pwd -P')) return { code: 0, stdout: 'path:/srv/app\nroot:/srv/app\n', stderr: '' };
    if (script.includes('git status')) return { code: 0, stdout: '## main\n M app.js\n', stderr: '' };
    if (script.includes('git --no-pager diff')) return { code: 0, stdout: 'diff --git a/app.js b/app.js\n', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const spawned = [];
  const terminalManager = createTerminalManager({ env: {}, spawnImpl: (file, args, options) => { const pty = { file, args, options, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; spawned.push(pty); return pty; }, shellImpl: () => ({ file: '/bin/sh', args: [] }) });
  const app = createApp({ store, env: { CONVOKE_SSH: '/usr/bin/ssh' }, runRemoteImpl, terminalManager });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => { terminalManager.closeAll(); app.close(); });
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (url, method = 'GET', body) => { const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };

  assert.equal((await call('/api/settings/machines', 'PUT', { machines: [{ id: 'devbox', name: 'Dev box', host: '-oProxyCommand=x' }] })).status, 400);
  assert.equal((await call('/api/settings/machines', 'PUT', { machines: [box] })).status, 200);
  const checked = await call('/api/machines/devbox/check', 'POST', {});
  assert.deepEqual(checked.body.machine.status.agents, ['codex']);
  assert.equal((await call('/api/state')).body.machines[0].status.ok, true);

  assert.match((await call('/api/conversations/remote-room/remote', 'PUT', { remote: { machineId: 'devbox', path: '/missing' } })).body.error, /does not exist/);
  assert.equal((await call('/api/conversations/remote-room/remote', 'PUT', { remote: { machineId: 'nope', path: '/srv/app' } })).status, 400);
  const attached = await call('/api/conversations/remote-room/remote', 'PUT', { remote: { machineId: 'devbox', path: '/srv/app/' } });
  assert.equal(attached.status, 200);
  assert.deepEqual(attached.body.remote, { machineId: 'devbox', path: '/srv/app', git: true });
  const room = store.data.conversations.find(item => item.id === 'remote-room');
  assert.equal(room.project, undefined, 'a remote folder replaces the local one');

  assert.deepEqual((await call('/api/conversations/remote-room/remote/status')).body.status.files, [{ status: 'M', path: 'app.js' }]);
  assert.match((await call('/api/conversations/remote-room/remote/diff')).body.diff, /diff --git/);

  const opened = await call('/api/conversations/remote-room/terminals', 'POST', { cols: 80, rows: 24, agent: 'codex', prompt: 'add tests' });
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.body.terminal.machine, { id: 'devbox', name: 'Dev box' });
  assert.equal(opened.body.terminal.title, 'Codex · Dev box 1');
  assert.equal(spawned[0].file, '/usr/bin/ssh');
  assert.deepEqual(spawned[0].args.slice(0, 5), ['-t', '-o', 'ServerAliveInterval=30', '--', 'dev@build-box']);
  assert.match(spawned[0].args[5], /codex/);
  const [tracked] = terminalManager.agents();
  assert.deepEqual([tracked.terminalId, tracked.agent.name, tracked.agent.state], [opened.body.terminal.id, 'Codex', 'working'], 'an agent started over SSH is followed for the Attention Inbox');
  assert.equal((await call('/api/conversations/remote-room/terminals', 'POST', { agent: 'bash' })).status, 400);

  assert.equal((await call('/api/settings/machines', 'PUT', { machines: [] })).status, 409, 'a machine in use cannot be removed');
  assert.equal((await call('/api/conversations/remote-room/remote', 'PUT', { remote: null })).status, 200);
  assert.equal(room.remote, undefined);
  assert.deepEqual(terminalManager.list('remote-room'), [], 'remote terminals close with the folder');
  assert.equal((await call('/api/settings/machines', 'PUT', { machines: [] })).status, 200);
});
