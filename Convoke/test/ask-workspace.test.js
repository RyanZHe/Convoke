import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, seededData } from '../src/core.js';
import { createApp } from '../src/server.js';
import { captureWorkspace, turnImports, workspaceRevisionDiff } from '../src/turn-changes.js';

function git(folder, ...args) {
  return execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=tests@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
}

test('Ask worktrees keep their checkout, review turns and commits, and restore a prompt checkpoint', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-ask-workspace-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'project.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.txt\n');
  fs.writeFileSync(path.join(repo, 'convoke.json'), JSON.stringify({ scripts: { setup: 'setup command', cleanup: 'cleanup command' } }));
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'Initial project');
  git(repo, 'branch', 'start-here');
  const store = new Store(path.join(root, 'data', 'state.json'));
  store.data = seededData();
  const scripts = [];
  const runs = [];
  const app = createApp({
    store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: 'codex' }] }),
    discoverChatModelsImpl: async () => ({}),
    runCommandImpl: async (command, { cwd }) => {
      scripts.push({ command, cwd });
      return { code: 0, stdout: command };
    },
    runLocalAgentImpl: async ({ project, messages }) => {
      const file = name => path.join(project.path, name);
      const content = messages.at(-1).content;
      runs.push(project.path);
      if (content.includes('Edited request')) {
        assert.equal(fs.readFileSync(file('project.txt'), 'utf8'), 'preexisting edit\n');
        assert.equal(fs.existsSync(file('agent.txt')), false);
        assert.equal(fs.readFileSync(file('ignored.txt'), 'utf8'), 'keep ignored file\n');
        assert.equal(git(project.path, 'show', ':project.txt'), 'staged separately\n');
      } else if (content.includes('Follow-up request')) {
        git(project.path, 'merge', '--ff-only', 'upstream-update');
        fs.writeFileSync(file('second.txt'), 'second turn only\n');
      } else {
        fs.writeFileSync(file('project.txt'), 'first turn edit\n');
        fs.writeFileSync(file('agent.txt'), 'agent added this\n');
      }
      return { content: 'Done', runtimeId: 'codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port;
  async function json(route, body, method = 'POST', status = 200) {
    const response = await fetch(base + route, body === undefined ? {} : {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error || route);
    return result;
  }
  try {
    const project = { path: repo, access: 'auto' };
    const info = await json('/api/project/ask-worktree', { project, ref: 'refs/heads/start-here' });
    assert.equal(info.ref, 'refs/heads/start-here');
    assert.equal(info.scripts.setup, 'setup command');
    await json('/api/conversations', { title: 'Rejected', project, askWorktree: { ref: info.ref, fingerprint: 'stale' } }, 'POST', 400);
    const { room } = await json('/api/conversations', { title: 'Isolated task', project, askWorktree: {
      ref: info.ref, fingerprint: info.fingerprint, enableScripts: true,
    } }, 'POST', 201);
    const cwd = room.project.path;
    const route = '/api/conversations/' + room.id;
    const file = name => path.join(cwd, name);
    assert.notEqual(cwd, repo);
    assert.equal(git(cwd, 'branch', '--show-current').trim(), room.askWorkspace.branch);
    fs.writeFileSync(file('project.txt'), 'staged separately\n');
    git(cwd, 'add', 'project.txt');
    fs.writeFileSync(file('project.txt'), 'preexisting edit\n');
    fs.writeFileSync(file('ignored.txt'), 'keep ignored file\n');
    const first = await json(route + '/messages', { body: 'First request', runtimeId: 'codex', webSearch: false });
    const prompt = first.state.messages.find(message => message.conversationId === room.id && message.senderId === 'you');
    assert.ok(prompt.workspaceChanges?.before.indexTree);
    assert.deepEqual(scripts, [{ command: 'setup command', cwd }]);
    const importedBranch = 'upstream-update';
    git(repo, 'switch', '-c', importedBranch);
    fs.writeFileSync(path.join(repo, 'upstream.txt'), 'upstream file\n');
    git(repo, 'add', 'upstream.txt');
    git(repo, 'commit', '-m', 'Upstream update');
    const updatedHead = git(repo, 'rev-parse', 'HEAD').trim();
    git(repo, 'switch', 'main');
    const firstDiff = await json(route + '/diff?source=turn&revision=' + prompt.id);
    assert.deepEqual(firstDiff.files.map(item => item.path), ['agent.txt', 'project.txt']);
    assert.match(firstDiff.diff, /-preexisting edit/);
    assert.doesNotMatch(firstDiff.diff, /staged separately/);
    const followUp = await json(route + '/messages', { body: 'Follow-up request', runtimeId: 'codex', webSearch: false });
    const second = followUp.state.messages.find(message => message.conversationId === room.id && message.body === 'Follow-up request');
    assert.deepEqual((await json(route + '/diff?source=turn&revision=' + second.id)).files.map(item => item.path), ['second.txt']);
    assert.deepEqual(runs, [cwd, cwd]);
    assert.equal((await json(route + '/diff?source=turn&revision=' + prompt.id)).diff, firstDiff.diff);
    assert.match((await json(route + '/diff?source=commit&revision=' + info.commit)).diff, /\+base/);
    assert.deepEqual((await json(route + '/workspace-files')).files, ['.gitignore', 'agent.txt', 'convoke.json', 'project.txt', 'second.txt', 'upstream.txt']);
    assert.equal((await json(route + '/workspace-files?file=agent.txt')).content, 'agent added this\n');
    await json(route + '/workspace-files?file=ignored.txt', undefined, 'GET', 400);
    await json(route + '/workspace-files?file=..%2Fstate.json', undefined, 'GET', 400);
    assert.equal(fs.readFileSync(path.join(repo, 'project.txt'), 'utf8'), 'base\n');

    const edit = await json(route + '/messages/' + prompt.id + '/edit', { body: 'Edited request', restoreFiles: true });
    assert.ok(edit.state.conversations.some(item => item.branchedFromId === room.id && item.project.path === repo && item.project.access === 'read'));
    assert.equal(fs.existsSync(file('second.txt')), false);
    assert.equal(git(cwd, 'rev-parse', 'HEAD').trim(), updatedHead);
    await json(route, { archived: true }, 'PATCH');
    assert.deepEqual(scripts, [{ command: 'setup command', cwd }, { command: 'cleanup command', cwd }]);
    assert.equal(fs.existsSync(cwd), true);
  } finally { await new Promise(resolve => app.close(resolve)); }
});

test('a turn diff keeps local edits and omits files brought in unchanged by a rebase', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-turn-rebase-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const objects = path.join(root, 'objects');
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'commit', '--allow-empty', '-m', 'Base');
  git(repo, 'switch', '-c', 'feature');
  fs.writeFileSync(path.join(repo, 'feature.txt'), 'existing feature\n');
  git(repo, 'add', 'feature.txt');
  git(repo, 'commit', '-m', 'Existing feature');
  git(repo, 'switch', 'main');
  fs.writeFileSync(path.join(repo, 'upstream.txt'), 'upstream change\n');
  git(repo, 'add', 'upstream.txt');
  git(repo, 'commit', '-m', 'Advance main');
  git(repo, 'switch', 'feature');
  const before = await captureWorkspace(repo, objects);
  git(repo, 'rebase', 'main');
  fs.appendFileSync(path.join(repo, 'feature.txt'), 'edit from the current turn\n');
  const after = await captureWorkspace(repo, objects);
  const imports = await turnImports(repo, before, after);
  const result = await workspaceRevisionDiff(repo, 'turn', { objects, turn: { before, after, imports } });
  assert.deepEqual(result.files.map(item => item.path), ['feature.txt']);
  assert.match(result.diff, /\+edit from the current turn/);
  assert.doesNotMatch(result.diff, /upstream.txt/);
});
