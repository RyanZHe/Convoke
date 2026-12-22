import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, newConversation, seededData } from '../src/core.js';
import { createApp } from '../src/server.js';
import { MAX_WATCH_WAKES, baselineWatch, createPullRequestWatcher, watchEvents, watchPrompt } from '../src/pr-watch.js';
import { localRepositoryRoots, remoteRepository } from '../src/pr-queue.js';
import { pullRequestSelector } from '../src/ask-workspace.js';

function git(folder, ...args) {
  return execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=tests@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();

const snapshot = (overrides = {}) => ({
  number: '7', title: 'Add feature', prState: 'OPEN', headSha: 'a'.repeat(40), reviewDecision: '',
  checks: [{ name: 'Tests', workflow: 'CI', state: 'SUCCESS', canReadLog: false, url: '' }],
  feedback: [], ...overrides,
});

test('watch events report new failures and others’ feedback once, and the prompt carries the evidence', () => {
  const before = snapshot({ feedback: [{ kind: 'Review', author: 'old', state: 'COMMENTED', date: '2026-01-01', body: 'Earlier note', url: 'https://github.com/o/r/pull/7#r1', path: '', line: null }] });
  const watch = { seen: baselineWatch(before) };
  assert.deepEqual(watchEvents(watch, before), { checks: [], feedback: [] });
  const after = snapshot({
    checks: [{ name: 'Tests', workflow: 'CI', state: 'FAILURE', canReadLog: true, url: 'https://github.com/o/r/actions/runs/1/job/2' }],
    feedback: [
      ...before.feedback,
      { kind: 'Inline comment', author: 'Reviewer', state: '', date: '2026-01-02', body: 'Rename this helper', url: 'https://github.com/o/r/pull/7#r2', path: 'src/app.js', line: 12 },
      { kind: 'Conversation comment', author: 'Me', state: '', date: '2026-01-03', body: 'Note to self', url: 'https://github.com/o/r/pull/7#r3', path: '', line: null },
    ],
  });
  const events = watchEvents(watch, after, 'me');
  assert.deepEqual(events.checks.map(check => check.state), ['FAILURE']);
  assert.deepEqual(events.feedback.map(item => item.author), ['Reviewer']);
  const prompt = watchPrompt({ url: 'https://github.com/o/r/pull/7', head: 'feature' }, after, events, new Map([[after.checks[0].url, 'AssertionError: expected 2']]));
  assert.match(prompt, /git push origin HEAD:feature/);
  assert.match(prompt, /Failed check: CI \/ Tests \(failure\)/);
  assert.match(prompt, /AssertionError: expected 2/);
  assert.match(prompt, /src\/app\.js:12/);
  assert.doesNotMatch(prompt, /Note to self|Earlier note/);
  // The same failure on a new commit is new evidence.
  assert.equal(watchEvents(watch, { ...after, headSha: 'b'.repeat(40) }).checks.length, 1);
  assert.equal(watchPrompt({ url: 'u', head: 'feature', pushUrl: 'https://github.com/fork/r.git' }, after, events).includes('git push https://github.com/fork/r.git HEAD:feature'), true);
});

test('the watcher waits for an idle room, stops after repeated wakes on one commit, and ends on merge', async () => {
  let current = snapshot();
  let time = 0;
  let idle = false;
  const wakes = [];
  const notices = [];
  const reader = { status: async () => structuredClone(current), log: async () => ({ excerpt: 'log' }) };
  const room = { id: 'room', project: { path: '/repo' }, pullRequests: [{ id: 'link', url: 'https://github.com/o/r/pull/7', head: 'feature', projectPath: '/repo' }] };
  const link = room.pullRequests[0];
  const watcher = createPullRequestWatcher({
    reader, gh: async () => 'me', rooms: () => [room], canRun: () => idle, now: () => time,
    wake: (_room, _link, body) => wakes.push(body), notice: (_room, text) => notices.push(text), save() {},
  });
  await assert.rejects(watcher.start(room, link, {}), /Choose the agent/);
  await watcher.start(room, link, { runtimeId: 'codex' });
  assert.equal(link.watch.status, 'watching');
  const comment = n => ({ kind: 'Review', author: 'reviewer', state: 'CHANGES_REQUESTED', date: '2026-01-0' + n, body: 'Fix ' + n, url: 'https://github.com/o/r/pull/7#c' + n, path: '', line: null });
  current = snapshot({ feedback: [comment(1)] });
  await watcher.poll({ force: true });
  assert.equal(link.watch.status, 'waiting');
  assert.equal(wakes.length, 0);
  idle = true;
  time += 6000; // a waiting watch checks again within seconds
  await watcher.poll();
  assert.equal(wakes.length, 1);
  assert.match(wakes[0], /Fix 1/);
  await watcher.poll({ force: true });
  assert.equal(wakes.length, 1, 'seen feedback does not wake the agent again');
  for (let n = 2; n <= MAX_WATCH_WAKES + 1; n++) {
    current = snapshot({ feedback: [...current.feedback, comment(n)] });
    await watcher.poll({ force: true });
  }
  assert.equal(wakes.length, MAX_WATCH_WAKES);
  assert.equal(link.watch.status, 'paused');
  current = snapshot({ headSha: 'c'.repeat(40), feedback: current.feedback });
  await watcher.poll({ force: true });
  assert.equal(wakes.length, MAX_WATCH_WAKES + 1, 'a new commit resumes a paused watch');
  current = snapshot({ prState: 'MERGED', headSha: 'c'.repeat(40), feedback: current.feedback });
  await watcher.poll({ force: true });
  assert.equal(link.watch.enabled, false);
  assert.equal(link.watch.note, 'Merged');
  assert.match(notices.at(-1), /was merged/);
});

test('pull request selectors and repository matching for the review queue', () => {
  assert.equal(pullRequestSelector('#12'), '12');
  assert.equal(pullRequestSelector(' 9 '), '9');
  assert.equal(pullRequestSelector('https://github.com/o/r/pull/3'), 'https://github.com/o/r/pull/3');
  for (const bad of ['--repo=x', '0', 'https://github.com/o/r/issues/3', 'http://github.com/o/r/pull/3']) assert.throws(() => pullRequestSelector(bad), /pull request number/);
  assert.deepEqual(remoteRepository('git@github.com:Org/Repo.git'), { host: 'github.com', slug: 'org/repo' });
  assert.deepEqual(remoteRepository('https://github.com/o/r'), { host: 'github.com', slug: 'o/r' });
  assert.equal(remoteRepository('/local/path'), null);
  const roots = localRepositoryRoots([
    { project: { path: '/a', access: 'read' } },
    { project: { path: '/wt/1', access: 'auto' }, askWorkspace: { source: '/a' } },
    { remote: { path: '/r' }, project: { path: '/r' } },
  ]);
  assert.deepEqual(roots, [{ path: '/a', access: 'auto' }]);
});

test('a worktree from a pull request links it, pushes to its branch, wakes the agent on new feedback, and merges the reviewed commit', async t => {
  if (!hasGit) return t.skip('git not installed');
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-pr-watch-')));
  const remote = path.join(root, 'upstream.git');
  const repo = path.join(root, 'repo');
  git(root, 'init', '--bare', '-b', 'main', remote);
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  // Detached auto-maintenance after fetch or push can hold the folders open on Windows.
  for (const folder of [repo, remote]) {
    git(folder, 'config', 'gc.auto', '0');
    git(folder, 'config', 'maintenance.auto', 'false');
    git(folder, 'config', 'receive.autogc', 'false');
  }
  fs.writeFileSync(path.join(repo, 'app.txt'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'Initial');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', 'origin', 'main');
  git(repo, 'checkout', '-b', 'feature');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'feature\n');
  git(repo, 'commit', '-am', 'Add feature');
  const featureHead = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'push', 'origin', 'feature', 'feature:refs/pull/7/head');
  git(repo, 'checkout', 'main');
  git(repo, 'branch', '-D', 'feature');

  const prUrl = 'https://github.com/example/repo/pull/7';
  const jobUrl = 'https://github.com/example/repo/actions/runs/5/job/9';
  const status = { title: 'Add feature', state: 'OPEN', isDraft: false, headRefOid: featureHead, headRefName: 'feature', baseRefName: 'main', isCrossRepository: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '', statusCheckRollup: [{ name: 'Tests', conclusion: 'SUCCESS', detailsUrl: jobUrl }], reviews: [], comments: [] };
  const ghCalls = [];
  const agentCalls = [];
  const store = new Store(path.join(root, 'data', 'state.json'));
  store.data = seededData();
  const app = createApp({
    store, env: {}, pullRequestWatchMs: 0,
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: 'codex' }] }),
    discoverChatModelsImpl: async () => ({}),
    runLocalAgentImpl: async options => { agentCalls.push(options); return { content: 'Fixed', runtimeId: 'codex' }; },
    ghImpl: async (cwd, args) => {
      ghCalls.push({ cwd, args });
      if (args[0] === 'pr' && args[1] === 'view' && args.includes('--')) {
        assert.equal(cwd, repo);
        assert.equal(args.at(-1), '7');
        return JSON.stringify({ number: 7, url: prUrl, title: 'Add feature', state: 'OPEN', headRefName: 'feature', headRefOid: status.headRefOid, baseRefName: 'main', isCrossRepository: false });
      }
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(status);
      if (args[0] === 'api' && args[1] === 'user') return 'me';
      if (args[0] === 'api' && args.includes('DELETE')) return '';
      if (args[0] === 'api') return '[]';
      if (args[0] === 'run') return 'Error: expected 2 to equal 3';
      if (args[0] === 'pr' && args[1] === 'merge') { status.state = 'MERGED'; return ''; }
      throw new Error('Unexpected gh call ' + args.join(' '));
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    // Git processes started by the finished turn can hold the worktree briefly on Windows.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const base = 'http://127.0.0.1:' + app.address().port;
  async function json(route, body, status = 200) {
    const response = await fetch(base + route, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, result.error || route);
    return result;
  }
  const project = { path: repo, access: 'auto' };
  await json('/api/project/ask-worktree', { project, pullRequest: '--help' }, 400);
  const info = await json('/api/project/ask-worktree', { project, pullRequest: '#7' });
  assert.equal(info.commit, featureHead);
  assert.equal(info.pullRequest.headRef, 'feature');
  const { room } = await json('/api/conversations', { title: 'New chat', autoTitle: true, project, askWorktree: { pullRequest: '#7', fingerprint: info.fingerprint } }, 201);
  assert.equal(room.title, 'PR #7: Add feature');
  assert.equal(git(room.project.path, 'rev-parse', 'HEAD'), featureHead);
  const [link] = room.pullRequests;
  assert.equal(link.head, 'feature');
  assert.equal(link.projectPath, room.project.path);
  const route = '/api/conversations/' + room.id;

  // A commit in the worktree goes to the pull request's branch.
  fs.writeFileSync(path.join(room.project.path, 'app.txt'), 'reviewed\n');
  git(room.project.path, 'commit', '-am', 'Address review');
  const pushed = git(room.project.path, 'rev-parse', 'HEAD');
  const push = await json(route + '/diff', { action: 'push', expectedBranch: room.askWorkspace.branch });
  assert.match(push.message, /pull request #7 \(feature\)/);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/feature'), pushed);
  status.headRefOid = pushed;

  await json(route + '/pull-requests/' + link.id + '/watch', { runtimeId: 'codex' });
  status.statusCheckRollup = [{ name: 'Tests', conclusion: 'FAILURE', detailsUrl: jobUrl }];
  status.reviews = [{ author: { login: 'reviewer' }, body: 'Please cover the empty case.', state: 'CHANGES_REQUESTED', submittedAt: '2026-12-14T10:00:00Z' }];
  status.comments = [{ author: { login: 'me' }, body: 'My own note', createdAt: '2026-12-14T10:01:00Z' }];
  await app.pullRequestWatcher.poll({ force: true });
  // Wait for the whole turn, including its after-turn workspace snapshot, not just the reply.
  const settled = async () => {
    const state = await fetch(base + '/api/state').then(response => response.json());
    return state.messages.some(message => message.conversationId === room.id && message.body === 'Fixed') && !state.operations?.some(item => item.conversationId === room.id);
  };
  for (let i = 0; i < 300 && !await settled(); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(agentCalls.length, 1);
  assert.equal(agentCalls[0].project.path, room.project.path);
  const prompt = agentCalls[0].messages.map(message => message.content).join('\n');
  assert.match(prompt, /expected 2 to equal 3/);
  assert.match(prompt, /cover the empty case/);
  assert.doesNotMatch(prompt, /My own note/);
  const wake = store.data.messages.find(message => message.pullRequestWatch === link.id);
  assert.equal(wake.requestOptions.reviewPullRequest, link.id);
  await app.pullRequestWatcher.poll({ force: true });
  assert.equal(agentCalls.length, 1);

  await json(route + '/pull-requests/' + link.id + '/merge', { method: 'squash', headSha: featureHead }, 400);
  await json(route + '/pull-requests/' + link.id + '/merge', { method: 'fast', headSha: pushed }, 400);
  const merged = await json(route + '/pull-requests/' + link.id + '/merge', { method: 'squash', headSha: pushed, deleteBranch: true });
  assert.equal(merged.prState, 'MERGED');
  assert.equal(merged.branchDeleted, true);
  const mergeCall = ghCalls.find(call => call.args[1] === 'merge').args;
  assert.deepEqual(mergeCall.slice(-3), ['--squash', '--match-head-commit', pushed]);
  assert.match(ghCalls.find(call => call.args.includes('DELETE')).args.at(-1), /repos\/example\/repo\/git\/refs\/heads\/feature$/);
  const saved = store.data.conversations.find(item => item.id === room.id).pullRequests[0];
  assert.equal(saved.watch.enabled, false);
});

test('snoozing hides a conversation until a time within the next year', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-snooze-')));
  const store = new Store(path.join(root, 'state.json'));
  store.data = seededData();
  const room = newConversation(store.data, 'Later');
  const app = createApp({ store, env: {}, pullRequestWatchMs: 0, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const patch = async body => (await fetch('http://127.0.0.1:' + app.address().port + '/api/conversations/' + room.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;
  assert.equal(await patch({ snoozedUntil: new Date(Date.now() - 1000).toISOString() }), 400);
  assert.equal(await patch({ snoozedUntil: new Date(Date.now() + 400 * 86400_000).toISOString() }), 400);
  assert.equal(await patch({ snoozedUntil: 'tomorrow' }), 400);
  assert.equal(await patch({ snoozedUntil: new Date(Date.now() + 1500).toISOString() }), 200);
  assert.ok(room.snoozedUntil);
  for (let i = 0; i < 60 && room.snoozedUntil; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(room.snoozedUntil, undefined, 'the snooze ends on its own');
  assert.equal(await patch({ snoozedUntil: new Date(Date.now() + 3600_000).toISOString() }), 200);
  assert.equal(await patch({ snoozedUntil: null }), 200);
  assert.equal(room.snoozedUntil, undefined);
});
