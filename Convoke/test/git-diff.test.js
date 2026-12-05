import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { parsePorcelainStatus, readGitDiff } from '../src/git-projects.js';
import { createCandidate, projectBase, reviewAction } from '../src/git-review.js';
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

test('project Git status recognizes working trees without loading their diffs', async t => {
  if (!hasGit) return t.skip('git not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-git-status-'));
  const app = createApp({ store: { data: seededData(), save() {} }, env: {}, readGitDiffImpl: () => assert.fail('Unexpected diff read') });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const status = folder => fetch(`http://127.0.0.1:${app.address().port}/api/project/git-status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: folder }),
  });
  const isRepo = async folder => {
    const response = await status(folder);
    assert.equal(response.status, 200);
    return (await response.json()).repo;
  };
  try {
    const repo = path.join(dir, 'repo');
    const subfolder = path.join(repo, 'src');
    fs.mkdirSync(subfolder, { recursive: true });
    assert.equal(await isRepo(repo), false);
    git(repo, 'init', '-q', '-b', 'main');
    assert.equal(await isRepo(repo), true);
    assert.equal(await isRepo(subfolder), true);
    assert.equal(await isRepo(dir), false);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    const worktree = path.join(dir, 'worktree');
    git(repo, 'worktree', 'add', '-q', '--detach', worktree);
    assert.equal(await isRepo(worktree), true);
    assert.equal((await status(path.join(dir, 'missing'))).status, 400);
  } finally {
    await new Promise(resolve => app.close(resolve));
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

test('project comparison isolates edits, synthesizes actual diffs and applies the reviewed candidate', async t => {
  if (!hasGit) return t.skip('git not installed');
  // Attached projects are stored resolved, and macOS and Windows temp paths may not be.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-review-api-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'commit', '--allow-empty', '-m', 'base');
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  const room = store.data.conversations[0];
  room.project = { path: repo, access: 'edit' };
  const ids = ['codex', 'claude'];
  const runs = [];
  const app = createApp({ store, env: {}, backgroundRuntime: {},
    detectRuntimesImpl: async () => ({ runtimes: ids.map(id => ({ id, name: id, enabled: true, installed: true, executablePath: id })) }),
    discoverChatModelsImpl: async () => ({}),
    runLocalAgentImpl: async options => {
      if (options.discussion) {
        runs.push(options);
        return { content: '[pass]', runtimeId: options.runtime.id };
      }
      if (!options.project) {
        assert.match(options.messages[1].content, /\+combined/);
        return { content: 'Implement combined answer', runtimeId: options.runtime.id };
      }
      runs.push(options);
      const content = runs.length <= 2 ? options.runtime.id : 'combined';
      fs.writeFileSync(path.join(options.project.path, 'answer.txt'), content + '\n');
      return { content, runtimeId: options.runtime.id, runtimeName: options.runtime.id };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const url = 'http://127.0.0.1:' + app.address().port + '/api/conversations/test-room/';
  const post = async (route, body) => {
    const response = await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.ok, true, result.error);
    return result;
  };
  await post('messages', { body: 'Implement answer', mode: 'compare', worktrees: true, compareRuntimeIds: ids });
  assert.equal(runs.length, 2);
  assert.notEqual(runs[0].project.path, runs[1].project.path);
  assert.equal(fs.existsSync(path.join(repo, 'answer.txt')), false);
  const verificationRoute = 'verification/' + room.worktrees[0].turnId;
  const command = `"${process.execPath}" -e "const value=require('node:fs').readFileSync('answer.txt','utf8').trim(); console.log(value); process.exitCode=value==='claude'?1:0"`;
  const { verification } = await post(verificationRoute, { command });
  assert.equal(verification.running, false);
  assert.equal(verification.command, command);
  for (const result of verification.results) {
    const tree = room.worktrees.find(item => item.id === result.candidateId);
    assert.equal(result.log.trim(), tree.label);
    assert.equal(result.outcome, tree.label === 'claude' ? 'Failed' : 'Passed');
  }
  assert.equal(verification.results.length, 2);
  assert.deepEqual((await (await fetch(url + verificationRoute)).json()).verification, verification);
  await post('messages/' + room.worktrees[0].turnId + '/synthesize-compare', {});
  assert.equal(runs.length, 3);
  assert.match(runs[2].messages[1].content, /\+codex/);
  assert.match(runs[2].messages[1].content, /\+claude/);
  const synthesis = room.worktrees.find(item => item.label === 'synthesis');
  const route = 'diff?candidate=' + synthesis.id;
  await post(route, { action: 'stage', file: 'answer.txt' });
  await post(route, { action: 'unstage', file: 'answer.txt' });
  await post(route, { action: 'stage-all' });
  const remote = path.join(dir, 'upstream.git');
  git(dir, 'init', '--bare', remote);
  git(repo, 'remote', 'add', 'origin', remote);
  await post(route, { action: 'commit-push', message: '  ', expectedBranch: synthesis.branch });
  assert.equal(git(remote, 'log', '-1', '--format=%s', synthesis.branch).toString().trim(), 'Implement combined answer');
  await post(route, { action: 'merge' });
  assert.equal(fs.readFileSync(path.join(repo, 'answer.txt'), 'utf8').trimEnd(), 'combined');
  assert.match(git(repo, 'diff', '--cached').toString(), /\+combined/);
  const failedMerge = await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'merge' }) });
  assert.equal(failedMerge.ok, false);
  await post('diff', { action: 'revert', file: 'answer.txt' });
  assert.equal(fs.existsSync(path.join(repo, 'answer.txt')), false);
  git(repo, 'commit', '--allow-empty', '-m', 'advance base');
  fs.writeFileSync(path.join(repo, 'local.txt'), 'local edit');
  fs.writeFileSync(path.join(synthesis.path, 'notes.txt'), 'candidate note');
  fs.writeFileSync(path.join(synthesis.path, 'answer.txt'), 'updated candidate');
  git(synthesis.path, 'add', 'answer.txt');
  const rootStatus = git(repo, 'status', '--porcelain').toString();
  const candidateStatus = git(synthesis.path, 'status', '--porcelain').toString();
  const rootHead = git(repo, 'rev-parse', 'HEAD').toString();
  const candidateHead = git(synthesis.path, 'rev-parse', 'HEAD').toString();
  const recovery = await post(route, { action: 'recover' });
  const recoveredBranch = recovery.message.match(/convoke\/recovery-[\w-]+/)?.[0];
  assert.ok(recoveredBranch);
  assert.equal(git(repo, 'show', recoveredBranch + ':notes.txt').toString(), 'candidate note');
  assert.equal(git(repo, 'show', recoveredBranch + ':answer.txt').toString(), 'updated candidate');
  assert.equal(git(repo, 'rev-parse', recoveredBranch + '^').toString(), candidateHead);
  assert.equal(git(repo, 'rev-parse', 'HEAD').toString(), rootHead);
  assert.equal(git(repo, 'status', '--porcelain').toString(), rootStatus);
  assert.equal(git(synthesis.path, 'status', '--porcelain').toString(), candidateStatus);
  await post('messages', { body: 'Discuss the implementation.', mode: 'discuss', worktrees: true, compareRuntimeIds: ids });
  const discussionTrees = Object.fromEntries(runs.slice(3).map(run => [run.runtime.id, run.project.path]));
  assert.notEqual(discussionTrees.codex, discussionTrees.claude);
  await post('messages', { body: 'Continue in the same checkouts.', mode: 'discuss' });
  assert.equal(runs.length, 7);
  for (const run of runs.slice(5)) {
    assert.equal(run.project.path, discussionTrees[run.runtime.id]);
    assert.equal(run.persistent, true);
  }
  const { room: child } = await post('isolated-agent', { title: 'CLI candidate' });
  const response = await fetch(url.replace('test-room/', child.id + '/messages'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'ask', worktrees: true, runtimeId: 'codex', body: 'Implement in isolation', background: true }),
  });
  assert.equal(response.status, 202);
  const { turnId } = await response.json();
  for (let i = 0; i < 60 && !store.data.messages.some(message => message.replyToId === turnId); i++) await new Promise(resolve => setTimeout(resolve, 30));
  const worktree = store.data.conversations.find(item => item.id === child.id).worktrees?.[0];
  assert.ok(worktree);
  assert.equal(runs.at(-1).project.path, worktree.path);
  assert.notEqual(worktree.path, repo);
  assert.equal(fs.existsSync(path.join(repo, 'answer.txt')), false);
  assert.equal(store.data.messages.find(message => message.replyToId === turnId)?.kind, 'message');
});


test('publishing default-branch commits uses a separate remote review branch and reuses an open PR', async t => {
  if (!hasGit) return t.skip('git not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-review-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'upstream.git');
  const repo = path.join(dir, 'repo');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'init', '-b', 'main', repo);
  git(repo, 'commit', '--allow-empty', '-m', 'initial');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', 'origin', 'main');
  const original = git(remote, 'rev-parse', 'main').toString();
  git(repo, 'commit', '--allow-empty', '-m', 'review me');
  const pr = 'https://github.com/example/repo/pull/1';
  let creates = 0;
  const ghImpl = async (_, args) => {
    if (args[0] === 'repo') return JSON.stringify({ defaultBranchRef: { name: 'main' }, url: 'https://github.com/example/repo' });
    if (args[1] === 'list') return JSON.stringify(creates ? [{ url: pr }] : []);
    assert.deepEqual(args.slice(0, 2), ['pr', 'create']);
    assert.match(args[args.indexOf('--head') + 1], /^convoke\/review-/);
    creates++;
    return pr;
  };
  const project = { path: repo, access: 'edit' };
  await assert.rejects(reviewAction({ ...project, access: 'read' }, null, { action: 'pr' }, { ghImpl }), /edit access/);
  for (let i = 0; i < 2; i++) assert.equal(await reviewAction(project, null, { action: 'pr' }, { ghImpl }), pr);
  assert.equal(creates, 1);
  assert.equal(git(remote, 'rev-parse', 'main').toString(), original);
  assert.match(git(remote, 'branch', '--list').toString(), /convoke\/review-/);
});

test('a candidate PR stays linked, refreshes checks and reviews, and sends feedback to its worktree', async t => {
  if (!hasGit) return t.skip('git not installed');
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-pull-request-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'upstream.git');
  const repo = path.join(dir, 'repo');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'init', '-b', 'main', repo);
  git(repo, 'commit', '--allow-empty', '-m', 'Initial');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', 'origin', 'main');
  const project = { path: repo, access: 'edit' };
  const candidate = await createCandidate(path.join(dir, 'worktrees'), project, await projectBase(repo), 'codex');
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  const room = store.data.conversations[0];
  Object.assign(room, { project, worktrees: [candidate] });
  const repoUrl = 'https://github.com/example/repo';
  const prUrl = repoUrl + '/pull/15';
  const jobUrl = repoUrl + '/actions/runs/230/job/412';
  const foreignUrl = 'https://github.com/other/repo/actions/runs/230/job/999';
  const commands = [];
  const agentCalls = [];
  let creates = 0;
  let conclusion = 'FAILURE';
  const server = createApp({
    store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: 'codex' }] }),
    runLocalAgentImpl: async options => { agentCalls.push(options); return { content: 'Feedback received', runtimeId: 'codex' }; },
    ghImpl: async (cwd, args) => {
      commands.push(args);
      if (args[0] === 'repo') return JSON.stringify({ defaultBranchRef: { name: 'main' }, url: repoUrl });
      if (args[1] === 'list') return JSON.stringify(creates ? [{ url: prUrl }] : []);
      if (args[1] === 'create') { assert.equal(cwd, candidate.path); creates++; return prUrl; }
      if (args[0] === 'api') {
        assert.match(args.at(-1), /^repos\/example\/repo\/pulls\/15\/comments\?/);
        return JSON.stringify([{ body: 'Use a stable key', path: 'app.js', line: 29, commit_id: candidate.base, user: { login: 'reviewer' } }]);
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({ title: 'Candidate', state: 'OPEN', headRefOid: candidate.base, reviewDecision: 'CHANGES_REQUESTED',
          statusCheckRollup: [{ name: 'Tests', conclusion, detailsUrl: jobUrl }, { name: 'External check', conclusion: 'FAILURE', detailsUrl: foreignUrl }],
          reviews: [{ author: { login: 'reviewer' }, body: 'Please address the inline note.', state: 'CHANGES_REQUESTED' }] });
      }
      assert.deepEqual(args, ['run', 'view', '--job', '412', '--repo', 'github.com/example/repo', '--log-failed']);
      return '\u001b[31mTest failed\u001b[0m';
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/conversations/' + room.id;
  async function request(route, body) {
    const response = await fetch(base + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  const publish = () => request('/diff?candidate=' + candidate.id, { action: 'pr', expectedBranch: candidate.branch, projectPath: repo });
  const created = await publish();
  assert.equal(created.status, 200, created.data.error);
  const link = created.data.pullRequest;
  assert.equal(link.url, prUrl);
  assert.equal(link.candidateId, candidate.id);
  assert.equal((await publish()).data.pullRequest.id, link.id);
  assert.equal(creates, 1);
  assert.equal(room.pullRequests.length, 1);
  assert.deepEqual(new Store(store.filename).data.conversations.find(item => item.id === room.id).pullRequests, [link]);

  const route = '/pull-requests/' + link.id;
  const result = await request(route);
  assert.equal(result.status, 200, result.data.error);
  assert.equal(result.data.prState, 'OPEN');
  assert.equal(result.data.reviewDecision, 'CHANGES_REQUESTED');
  assert.deepEqual(result.data.checks.map(item => item.canReadLog), [true, false]);
  assert.ok(result.data.feedback.some(item => item.kind === 'Inline comment' && item.line === 29));
  assert.ok(result.data.feedback.some(item => item.kind === 'Review' && item.body.includes('inline note')));
  assert.equal((await request(route + '/log', { url: foreignUrl, headSha: candidate.base })).status, 400);
  assert.equal((await request(route + '/log', { url: jobUrl, headSha: 'stale' })).status, 400);
  assert.equal((await request(route + '/log', { url: jobUrl, headSha: candidate.base })).data.excerpt, 'Test failed');
  assert.equal(commands.filter(args => args[0] === 'run').length, 1);
  conclusion = 'SUCCESS';
  assert.equal((await request(route + '?refresh=1')).data.checks[0].state, 'SUCCESS');
  assert.equal((await request(route + '/log', { url: jobUrl, headSha: candidate.base })).status, 400);

  const feedback = 'Address the inline note on app.js:29 in ' + prUrl;
  const sent = await request('/messages', { body: feedback, runtimeId: 'codex', reviewPullRequest: link.id });
  assert.equal(sent.status, 200, sent.data.error);
  assert.equal(agentCalls.at(-1).project.path, candidate.path);
  assert.match(agentCalls.at(-1).messages[1].content, /app\.js:29/);
  assert.equal(store.data.messages.find(message => message.body === feedback).requestOptions.reviewTree, candidate.id);
  assert.equal((await request('/messages', { body: feedback, runtimeId: 'codex', reviewPullRequest: 'unlinked' })).status, 400);
});
