import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createPullRequestBadges, discoverChildRepos, multiRepoStatus, parseBranchStatus, removeRepoWorktrees, validWorktreeBranch } from '../src/multi-repo.js';
import { repoBadges, suggestBranch } from '../public/multi-repo.js';
import { seededData } from './fixtures.js';

const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

function makeRepo(folder, files = { 'README.md': '# repo\n' }) {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, 'init', '-q');
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), content);
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '-m', 'init');
}

test('branch status, branch names, and badges', () => {
  const status = parseBranchStatus([
    '# branch.oid 0123', '# branch.head feature/x', '# branch.upstream origin/feature/x', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b src/app.js', '2 R. N... 100644 100644 100644 a b R100 new.js\told.js', 'u UU N... 1 2 3 4 a b c conflict.js', '? notes.txt', '',
  ].join('\n'));
  assert.deepEqual(status, { branch: 'feature/x', detached: false, upstream: 'origin/feature/x', ahead: 2, behind: 1, changed: 3, untracked: 1, conflicted: 1 });
  assert.equal(parseBranchStatus('# branch.head (detached)\n').detached, true);

  assert.equal(validWorktreeBranch(' feature/login '), 'feature/login');
  for (const bad of ['', '-x', 'a..b', 'a//b', 'a/', 'a.lock', 'a/.hidden', 'a b', 'x'.repeat(101), 'a~1', 'a^', 'a:b', null]) assert.equal(validWorktreeBranch(bad), null, String(bad));

  const badges = repoBadges({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, changed: 2, untracked: 1, conflicted: 0, pullRequest: { number: 7, state: 'OPEN', url: 'https://github.com/x/y/pull/7', title: 'Add login' } });
  assert.deepEqual(badges.map(badge => badge.text), ['main', '↑1', '3 changed', '#7 open']);
  assert.deepEqual(repoBadges({ error: 'bad' }).map(badge => badge.tone), ['error']);
  assert.equal(suggestBranch([{ branch: 'main' }, { branch: 'main' }]), 'feature/');
});

test('child repositories are found two levels deep, skipping dependencies and links', { skip: !hasGit }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-multi-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  makeRepo(path.join(dir, 'web'));
  makeRepo(path.join(dir, 'services', 'api'));
  makeRepo(path.join(dir, 'node_modules', 'dep'));
  makeRepo(path.join(dir, '.cache', 'hidden'));
  fs.mkdirSync(path.join(dir, 'a', 'b', 'c'), { recursive: true });
  makeRepo(path.join(dir, 'a', 'b', 'c', 'too-deep'));
  try { fs.symlinkSync(path.join(dir, 'web'), path.join(dir, 'linked'), 'junction'); } catch { /* links need extra rights on some systems */ }
  const found = await discoverChildRepos(dir);
  assert.deepEqual(found.repos.map(repo => repo.name), ['services/api', 'web']);
  assert.equal((await discoverChildRepos(path.join(dir, 'web'))).root, true, 'a repository is not a multi-repo folder');

  fs.writeFileSync(path.join(dir, 'web', 'new.txt'), 'x');
  const calls = [];
  const runGh = async (cwd, args) => { calls.push([path.basename(cwd), ...args]); if (cwd.endsWith('web')) return JSON.stringify({ number: 12, state: 'OPEN', isDraft: true, url: 'https://github.com/o/web/pull/12', title: 'Login' }); throw new Error('no pull requests found'); };
  const status = await multiRepoStatus(dir, { pullRequestBadge: createPullRequestBadges(runGh) });
  assert.equal(status.multi, true);
  const web = status.repos.find(repo => repo.name === 'web');
  assert.equal(web.branch, 'main');
  assert.equal(web.untracked, 1);
  assert.deepEqual(web.pullRequest, { number: 12, state: 'DRAFT', url: 'https://github.com/o/web/pull/12', title: 'Login' });
  assert.equal(status.repos.find(repo => repo.name === 'services/api').pullRequest, null);
  assert.deepEqual(calls.find(call => call[0] === 'web').slice(1), ['pr', 'view', '--json', 'number,state,isDraft,url,title', '--', 'main']);
  await multiRepoStatus(dir, { pullRequestBadge: createPullRequestBadges(runGh) });
});

test('the API shows per-repo status and creates and removes coordinated worktrees', { skip: !hasGit }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-multi-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = path.join(dir, 'workspace');
  makeRepo(path.join(workspace, 'web'));
  makeRepo(path.join(workspace, 'api'));
  makeRepo(path.join(workspace, 'infra'));
  git(path.join(workspace, 'infra'), 'branch', 'feature/login');
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  store.data.conversations.push({ id: 'multi-room', title: 'Workspace', type: 'chat', project: { path: fs.realpathSync.native(workspace), access: 'auto' }, createdAt: new Date().toISOString() });
  const app = createApp({ store, env: { DATA_FILE: path.join(dir, 'state.json') }, ghImpl: async () => { throw new Error('gh missing'); } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (url, method = 'GET', body) => { const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };

  const status = await call('/api/conversations/multi-room/repos');
  assert.equal(status.status, 200);
  assert.deepEqual(status.body.repos.map(repo => [repo.name, repo.branch, repo.changed, repo.pullRequest]), [['api', 'main', 0, null], ['infra', 'main', 0, null], ['web', 'main', 0, null]]);
  assert.deepEqual(status.body.worktrees, []);

  assert.equal((await call('/api/conversations/multi-room/repos/worktrees', 'POST', { branch: 'bad..name' })).status, 400);
  assert.equal((await call('/api/conversations/multi-room/repos/worktrees', 'POST', { branch: 'feature/x', repos: ['nope'] })).status, 400);

  // infra already has feature/login, so the set is rolled back in every repository.
  const conflict = await call('/api/conversations/multi-room/repos/worktrees', 'POST', { branch: 'feature/login' });
  assert.equal(conflict.status, 400);
  assert.match(conflict.body.error, /^infra: /);
  assert.equal(git(path.join(workspace, 'api'), 'branch', '--list', 'feature/login'), '', 'the branch created before the failure was removed');
  assert.equal(git(path.join(workspace, 'api'), 'worktree', 'list').split('\n').length, 1);

  const created = await call('/api/conversations/multi-room/repos/worktrees', 'POST', { branch: 'feature/signup', repos: ['web', 'api'] });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const set = created.body.worktree;
  assert.deepEqual(set.repos.map(repo => repo.name), ['api', 'web']);
  assert.equal(git(set.repos[1].path, 'branch', '--show-current'), 'feature/signup');
  assert.equal(created.body.state.repoWorktrees.length, 1);
  // The set is a multi-repo folder too, and knows where it came from.
  const setRoom = { id: 'set-room', title: 'Set', type: 'chat', project: { path: set.path, access: 'auto' }, createdAt: new Date().toISOString() };
  store.data.conversations.push(setRoom);
  const setStatus = await call('/api/conversations/set-room/repos?pr=0');
  assert.deepEqual(setStatus.body.repos.map(repo => [repo.name, repo.branch]), [['api', 'feature/signup'], ['web', 'feature/signup']]);
  assert.equal(setStatus.body.partOf.id, set.id);

  // Read-only folders cannot create or remove worktrees.
  store.data.conversations.find(item => item.id === 'multi-room').project.access = 'read';
  assert.equal((await call(`/api/conversations/multi-room/repos/worktrees/${set.id}`, 'DELETE')).status, 403);
  store.data.conversations.find(item => item.id === 'multi-room').project.access = 'auto';

  fs.writeFileSync(path.join(set.repos[1].path, 'draft.txt'), 'work in progress');
  const dirty = await call(`/api/conversations/multi-room/repos/worktrees/${set.id}`, 'DELETE');
  assert.equal(dirty.status, 409);
  assert.deepEqual(dirty.body.dirty, ['web']);
  const removed = await call(`/api/conversations/multi-room/repos/worktrees/${set.id}?force=1`, 'DELETE');
  assert.equal(removed.status, 200);
  assert.equal(fs.existsSync(set.path), false);
  assert.equal(git(path.join(workspace, 'web'), 'branch', '--list', 'feature/signup').replace('*', '').trim(), 'feature/signup', 'the branch stays');
  assert.deepEqual(store.data.repoWorktrees, []);
});

test('multi-repo folders support git-status, terminals (root and per child repo), and aggregated Git diff', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-multirepo-diff-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace);
  makeRepo(path.join(workspace, 'web'));
  makeRepo(path.join(workspace, 'api'));
  fs.writeFileSync(path.join(workspace, 'web', 'README.md'), '# web updated\n');
  fs.writeFileSync(path.join(workspace, 'api', 'new-file.txt'), 'hello api\n');

  const createdTerminals = [];
  const fakeTerminals = {
    list: () => [],
    create: opts => {
      const term = { id: `term_${createdTerminals.length + 1}`, cwd: opts.cwd, title: path.basename(opts.cwd), exited: false };
      createdTerminals.push(term);
      return term;
    },
    closeAll() {},
    agents: () => [],
  };

  const store = new Store(path.join(dir, 'state.json'));
  store.data.conversations.push({ id: 'multi-diff-room', title: 'Multi', type: 'chat', project: { path: workspace, access: 'auto' }, createdAt: new Date().toISOString() });
  const server = createApp({ store, env: { DATA_FILE: store.filename }, terminalManager: fakeTerminals });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (urlPath, method = 'GET', body) => {
    const res = await fetch(base + urlPath, { method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };

  // git-status reports repo: false, multi: true so Terminal and Git diff tabs activate without mislabeling the container as a single repo.
  const gs = await call('/api/project/git-status', 'POST', { path: workspace });
  assert.equal(gs.status, 200);
  assert.equal(gs.body.repo, false);
  assert.equal(gs.body.multi, true);
  assert.equal(gs.body.repoCount, 2);

  // Terminal at workspace root and at a specific child repo both succeed; unknown child repo is rejected.
  const rootTerm = await call('/api/conversations/multi-diff-room/terminals', 'POST', { projectPath: workspace });
  assert.equal(rootTerm.status, 200);
  assert.equal(path.resolve(rootTerm.body.terminal.cwd), path.resolve(workspace));

  const childTerm = await call('/api/conversations/multi-diff-room/terminals', 'POST', { projectPath: workspace, repo: 'web' });
  assert.equal(childTerm.status, 200);
  assert.equal(path.resolve(childTerm.body.terminal.cwd), path.resolve(path.join(workspace, 'web')));

  const badTerm = await call('/api/conversations/multi-diff-room/terminals', 'POST', { projectPath: workspace, repo: '../escape' });
  assert.equal(badTerm.status, 400);

  // Aggregated diff includes prefixed files and hunks from both repos, and ?repo= filters cleanly.
  const diffAll = await call('/api/conversations/multi-diff-room/diff');
  assert.equal(diffAll.status, 200);
  assert.equal(diffAll.body.repo, true);
  assert.equal(diffAll.body.multi, true);
  assert.deepEqual(diffAll.body.files.map(f => f.path).sort(), ['api/new-file.txt', 'web/README.md']);
  assert.match(diffAll.body.diff, /diff --git a\/web\/README\.md b\/web\/README\.md/);
  assert.match(diffAll.body.diff, /diff --git a\/api\/new-file\.txt b\/api\/new-file\.txt/);

  const diffWeb = await call('/api/conversations/multi-diff-room/diff?repo=web');
  assert.equal(diffWeb.status, 200);
  assert.deepEqual(diffWeb.body.files.map(f => f.path), ['web/README.md']);
});

test('multi-repo security: blocks gh flag injection from branch names and refuses worktree removal outside managed root', async () => {
  const ghCalls = [];
  const badge = createPullRequestBadges(async (cwd, args) => {
    ghCalls.push({ cwd, args });
    return JSON.stringify({ number: 7, state: 'OPEN', isDraft: false, url: 'https://github.com/org/repo/pull/7', title: 'Safe PR' });
  });
  assert.equal(await badge('/repo', '--web'), null, 'branch starting with - must never reach gh');
  assert.equal(ghCalls.length, 0);
  const validPr = await badge('/repo', 'feature/safe');
  assert.equal(validPr.number, 7);
  assert.deepEqual(ghCalls[0].args, ['pr', 'view', '--json', 'number,state,isDraft,url,title', '--', 'feature/safe']);

  await assert.rejects(
    removeRepoWorktrees({ path: path.resolve(os.tmpdir(), 'outside-root'), repos: [] }, { root: path.resolve(os.tmpdir(), 'managed-worktrees') }),
    /outside the managed worktrees directory/,
  );
});
