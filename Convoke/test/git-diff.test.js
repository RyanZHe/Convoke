import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { parsePorcelainStatus, readGitDiff } from '../src/git-projects.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const git = (repo, ...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });

test('porcelain status parses modified, untracked, and renamed entries', () => {
  const files = parsePorcelainStatus(' M src/a.js\0?? notes.txt\0R  new.js\0old.js\0');
  assert.deepEqual(files, [
    { path: 'src/a.js', index: ' ', worktree: 'M' },
    { path: 'notes.txt', index: '?', worktree: '?' },
    { path: 'new.js', index: 'R', worktree: ' ', from: 'old.js' },
  ]);
  assert.deepEqual(parsePorcelainStatus(''), []);
});

test('git diff covers staged, unstaged, and untracked changes', async t => {
  if (!hasGit) return t.skip('git not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-diff-'));
  try {
    assert.deepEqual(await readGitDiff(dir), { repo: false });
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(dir, 'gone.txt'), 'bye\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'init');

    let result = await readGitDiff(dir);
    assert.equal(result.repo, true);
    assert.equal(result.branch, 'main');
    assert.deepEqual(result.files, []);
    assert.equal(result.diff, '');

    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
    fs.rmSync(path.join(dir, 'gone.txt'));
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'new.txt'), 'hello\n');
    fs.writeFileSync(path.join(dir, 'staged.txt'), 'staged\n');
    git(dir, 'add', 'staged.txt');

    result = await readGitDiff(dir);
    const byPath = Object.fromEntries(result.files.map(file => [file.path, file]));
    assert.equal(byPath['a.txt'].worktree, 'M');
    assert.equal(byPath['gone.txt'].worktree, 'D');
    assert.equal(byPath['staged.txt'].index, 'A');
    assert.equal(byPath['sub/new.txt'].index, '?');
    assert.match(result.diff, /^-two$/m);
    assert.match(result.diff, /^\+TWO$/m);
    assert.match(result.diff, /^-bye$/m);
    assert.match(result.diff, /^\+staged$/m);
    assert.match(result.diff, /^\+\+\+ b\/sub\/new\.txt$/m);
    assert.match(result.diff, /^\+hello$/m);
    assert.equal(result.truncated, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a repository with no commits shows staged files', async t => {
  if (!hasGit) return t.skip('git not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-diff-empty-'));
  try {
    git(dir, 'init', '-q');
    fs.writeFileSync(path.join(dir, 'first.txt'), 'first\n');
    git(dir, 'add', '.');
    const result = await readGitDiff(dir);
    assert.equal(result.files[0].index, 'A');
    assert.match(result.diff, /^\+first$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('diff API reads the conversation project, and layout saves a right panel width', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-diff-api-'));
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  store.data.conversations.find(c => c.id === 'test-room').project = { path: dir, access: 'read' };
  store.save();
  const seen = [];
  const readGitDiffImpl = async folder => { seen.push(folder); return { repo: true, branch: 'main', files: [{ path: 'a.txt', index: ' ', worktree: 'M' }], diff: 'diff --git a/a.txt b/a.txt\n', truncated: false }; };
  const app = createApp({ store, env: {}, repoNameImpl: async () => null, readGitDiffImpl });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port;
  const put = body => fetch(`${base}/api/settings/layout`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const attached = await (await fetch(`${base}/api/conversations/test-room/diff`)).json();
    assert.equal(attached.project, true);
    assert.equal(attached.files[0].path, 'a.txt');
    assert.deepEqual(seen, [dir]);

    const detached = await (await fetch(`${base}/api/conversations/test-chat/diff`)).json();
    assert.deepEqual(detached, { repo: false, project: false });
    assert.equal(seen.length, 1);
    assert.equal((await fetch(`${base}/api/conversations/missing/diff`)).ok, false);

    assert.equal((await put({ leftCollapsed: false, rightCollapsed: false, rightWidth: 480.4 })).status, 200);
    assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).uiSettings, { leftCollapsed: false, rightCollapsed: false, rightWidth: 480 });
    assert.equal((await put({ leftCollapsed: false, rightCollapsed: false, rightWidth: 50 })).status, 400);
    assert.equal((await put({ leftCollapsed: false, rightCollapsed: false, rightWidth: '500' })).status, 400);
    assert.equal((await put({ leftCollapsed: false, rightCollapsed: false, rightWidth: 480, leftWidth: 320.6 })).status, 200);
    assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).uiSettings, { leftCollapsed: false, rightCollapsed: false, rightWidth: 480, leftWidth: 321 });
    assert.equal((await put({ leftCollapsed: false, rightCollapsed: false, leftWidth: 100 })).status, 400);
  } finally {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
