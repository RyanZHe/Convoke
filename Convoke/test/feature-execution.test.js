import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store, newFolder, newConversation } from '../src/core.js';
import { createFeature, decideFeature, editFeature, reorderRoadmap } from '../src/features.js';
import { createProjectTask } from '../src/project-tasks.js';
import {
  activeFeature,
  commitTask,
  createFeatureExecutor,
  createWorktree,
  eligibleFeature,
  findTurnCommit,
  inspectWorktree,
  migrateFeatureExecution,
  parsePlan,
  parseTaskStatus,
  updateExecutionSettings,
  worktreeIntent,
} from '../src/feature-execution.js';
import { createApp } from '../src/server.js';
import { deriveAttentionItems } from '../public/attention-inbox.js';
import { executionSummary, historyText } from '../public/features.js';
import { seededData } from './fixtures.js';

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

function makeRepo() {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-repo-')));
  gitIn(repo, 'init', '-q', '-b', 'main');
  gitIn(repo, 'config', 'user.name', 'Test Owner');
  gitIn(repo, 'config', 'user.email', 'owner@example.test');
  fs.writeFileSync(path.join(repo, 'README.md'), '# App\n');
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'Initial commit');
  return repo;
}

function projectFolder(data, repo, name = 'App') {
  const folder = newFolder(data, name);
  const chat = newConversation(data, 'Setup', { folderId: folder.id });
  chat.project = { path: repo, access: 'ask' };
  return folder;
}

function acceptedFeature(data, folderId, title, criteria = ['It works.']) {
  const feature = createFeature(data, { folderId, title, problem: `${title} is missing.`, scope: `Build ${title}.`, criteria });
  return decideFeature(data, feature.id, { action: 'accept', revision: feature.revision });
}

const PLAN = feature => JSON.stringify({
  tasks: [
    { key: 'T1', title: 'Store the data', details: 'Add the model.', criteria: [feature.criteria[0].id], after: [] },
    { key: 'T2', title: 'Show it', criteria: feature.criteria.map(item => item.id), after: ['T1'] },
  ],
  test_plan: feature.criteria.map(item => ({ criterion: item.id, check: `npm test -- ${item.id}` })),
});

// ─── Planner and worker replies ─────────────────────────────────────────────

test('parsePlan orders tasks by their dependencies and requires every criterion to be served', () => {
  const data = seededData();
  const folder = newFolder(data, 'App');
  const feature = createFeature(data, { folderId: folder.id, title: 'Resume work', scope: 'Show the last task.', criteria: ['Shows the last task.', 'Links to its chat.'] });

  const plan = parsePlan('Here is the plan:\n```json\n' + JSON.stringify({
    tasks: [
      { key: 'ui', title: 'Render the banner', criteria: ['AC-1', 'ac-2'], after: ['model'] },
      { key: 'model', title: 'Track the last task', criteria: ['AC-1'], after: [] },
    ],
    test_plan: [{ criterion: 'AC-1', check: 'Open the project and see the banner.' }, { criterion: 'AC-9', check: 'ignored' }],
  }) + '\n```', feature);
  assert.deepEqual(plan.tasks.map(task => task.key), ['model', 'ui'], 'a task runs after the tasks it waits for');
  assert.deepEqual(plan.tasks[1].criteria, ['AC-1', 'AC-2']);
  assert.deepEqual(plan.testPlan, [{ criterionId: 'AC-1', check: 'Open the project and see the banner.' }]);

  assert.throws(() => parsePlan(JSON.stringify({ tasks: [{ title: 'Only one', criteria: ['AC-1'] }] }), feature), /No task serves AC-2/);
  assert.throws(() => parsePlan(JSON.stringify({ tasks: [{ title: 'Nothing', criteria: ['AC-7'] }] }), feature), /does not name a criterion/);
  assert.throws(() => parsePlan(JSON.stringify({ tasks: [
    { key: 'a', title: 'A', criteria: ['AC-1'], after: ['b'] },
    { key: 'b', title: 'B', criteria: ['AC-2'], after: ['a'] },
  ] }), feature), /cycle/);
  assert.throws(() => parsePlan(JSON.stringify({ tasks: [{ key: 'a', title: 'A', criteria: ['AC-1', 'AC-2'], after: ['z'] }] }), feature), /waits for z/);
  assert.throws(() => parsePlan('I could not read the repository.', feature), /did not contain the plan JSON/);

  const asked = parsePlan(JSON.stringify({
    questions: [
      { question: 'Show the banner on every launch or only after a week away?', options: ['Every launch', 'After a week away'], criterion: 'AC-1' },
      { question: 'No options given', options: [] },
    ],
    tasks: [{ title: 'ignored while asking', criteria: ['AC-1'] }],
  }), feature);
  assert.deepEqual(asked, { questions: [{ question: 'Show the banner on every launch or only after a week away?', options: ['Every launch', 'After a week away'], criterionId: 'AC-1' }] });
});

test('parseTaskStatus reads the closing status line', () => {
  assert.deepEqual(parseTaskStatus('Added the model.\nTASK_STATUS: done'), { status: 'done', reason: '', body: 'Added the model.' });
  const blocked = parseTaskStatus('Tried the migration.\n**TASK_STATUS: blocked: the database password is missing**');
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'the database password is missing');
  assert.equal(parseTaskStatus('Finished without the line.').status, 'done');
});

// ─── Settings and eligibility ───────────────────────────────────────────────

test('enabling execution binds the exact repository, agent, operations, and attempt limit', () => {
  const data = seededData();
  const repo = '/repos/app';
  const folder = projectFolder(data, repo);
  const other = projectFolder(data, repo, 'Other');

  assert.throws(() => updateExecutionSettings(data, folder.id, { enabled: true, repository: '/repos/elsewhere', runtimeId: 'claude' }, { revision: 0 }), /attached to a chat in this project folder/);
  assert.throws(() => updateExecutionSettings(data, folder.id, { enabled: true, repository: repo, runtimeId: 'antigravity-desktop' }, { revision: 0 }), /can work in a project folder/);
  assert.throws(() => updateExecutionSettings(data, folder.id, { enabled: true, repository: repo, runtimeId: 'claude', maxAttempts: 9 }, { revision: 0 }), /between 1 and 5/);
  assert.throws(() => updateExecutionSettings(data, folder.id, { enabled: true }, { revision: 0 }), /Choose the repository/);

  const settings = updateExecutionSettings(data, folder.id, { enabled: true, repository: repo, runtimeId: 'claude', maxAttempts: 2 }, { revision: 0 });
  assert.equal(settings.revision, 1);
  assert.deepEqual(settings.policy.repository, { path: repo });
  assert.equal(settings.policy.access, 'approve-all');
  assert.equal(settings.policy.maxAttempts, 2);
  assert.ok(settings.policy.operations.includes('commit-feature-branch'));
  assert.throws(() => updateExecutionSettings(data, folder.id, { paused: true }, { revision: 0 }), error => error.stale === true);
  assert.throws(() => updateExecutionSettings(data, other.id, { enabled: true, repository: repo, runtimeId: 'codex' }, { revision: 0 }), /already builds features in this repository/);

  const paused = updateExecutionSettings(data, folder.id, { paused: true }, { revision: 1 });
  assert.equal(paused.pause.by, 'owner');
  assert.equal(paused.enabled, true);
  assert.equal(updateExecutionSettings(data, folder.id, { paused: false }, { revision: 2 }).pause, null);

  // A restart keeps the binding; unknown agents and stray folders are dropped.
  data.featureExecution.ghost = { enabled: true };
  data.featureExecution[other.id] = { enabled: true, policy: { repository: { path: repo }, runtimeId: 'not-an-agent' } };
  migrateFeatureExecution(data);
  assert.equal(data.featureExecution.ghost, undefined);
  assert.equal(data.featureExecution[other.id].enabled, false, 'no valid binding, so it cannot run');
  assert.deepEqual(data.featureExecution[folder.id].policy.repository, { path: repo });
});

test('only accepted, approved, queued roadmap features in the bound repository are eligible', () => {
  const data = seededData();
  const repo = '/repos/app';
  const folder = projectFolder(data, repo);
  const chat = newConversation(data, 'Other repo', { folderId: folder.id });
  chat.project = { path: '/repos/other', access: 'ask' };
  const policy = { repository: { path: repo } };

  const draft = createFeature(data, { folderId: folder.id, title: 'Draft idea', scope: 'Something.', criteria: ['Works.'] });
  // Even a draft forced into the roadmap order cannot be claimed.
  data.featureRoadmaps[folder.id] = { order: [draft.id], revision: 0 };
  assert.equal(eligibleFeature(data, folder.id, policy), null);
  data.featureRoadmaps[folder.id].order = [];

  const elsewhere = createFeature(data, { folderId: folder.id, title: 'Other repo work', scope: 'x', criteria: ['y'], repository: '/repos/other' });
  decideFeature(data, elsewhere.id, { action: 'accept', revision: elsewhere.revision });
  const a = acceptedFeature(data, folder.id, 'A');
  const b = acceptedFeature(data, folder.id, 'B');
  assert.equal(eligibleFeature(data, folder.id, policy).id, a.id, 'the first feature in this repository');

  reorderRoadmap(data, folder.id, { order: [elsewhere.id, b.id, a.id], revision: data.featureRoadmaps[folder.id].revision });
  assert.equal(eligibleFeature(data, folder.id, policy).id, b.id, 'priority order decides');

  // An owner edit approves its new revision; a pending approval would hold the feature back.
  editFeature(data, b.id, { scope: 'Build B differently.' }, { revision: b.revision });
  assert.equal(eligibleFeature(data, folder.id, policy).id, b.id);
  b.approval.scopeRevision -= 1;
  assert.equal(eligibleFeature(data, folder.id, policy).id, a.id, 'a revision waiting for approval is skipped');
  assert.equal(activeFeature(data, folder.id), null);
});

// ─── Worktrees and recovery ─────────────────────────────────────────────────

test('worktree inspection adopts a matching worktree and reports partial or conflicting state', async t => {
  const repo = makeRepo();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-trees-'));
  t.after(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  const base = gitIn(repo, 'rev-parse', 'HEAD');
  const intent = worktreeIntent(root, { title: 'Resume unfinished work!' }, base);
  assert.match(intent.branch, /^convoke\/feature-resume-unfinished-work-[0-9a-f]{8}$/);
  assert.equal((await inspectWorktree(repo, intent)).state, 'absent', 'nothing exists yet, so creation may be retried');

  await createWorktree(repo, intent);
  let check = await inspectWorktree(repo, intent);
  assert.equal(check.state, 'ok');
  assert.equal(check.head, base);

  fs.writeFileSync(path.join(intent.path, 'feature.txt'), 'built\n');
  const commit = await commitTask(intent.path, { feature: { id: 'f1', title: 'Resume' }, task: { id: 't1', title: 'Store it' }, turnId: 'turn-1' });
  assert.equal(await findTurnCommit(intent.path, base, 'turn-1'), commit);
  assert.equal(await findTurnCommit(intent.path, base, 'turn-2'), null);
  assert.match(gitIn(intent.path, 'log', '-1', '--format=%B'), /Convoke-Task: t1/);
  assert.equal(gitIn(repo, 'rev-parse', 'HEAD'), base, 'the main checkout is untouched');
  assert.equal((await inspectWorktree(repo, intent, { commit })).state, 'ok');

  // Rewritten history no longer contains the recorded commit.
  gitIn(intent.path, 'reset', '-q', '--hard', base);
  check = await inspectWorktree(repo, intent, { commit });
  assert.equal(check.state, 'conflict');
  assert.match(check.detail, /last recorded commit/);

  gitIn(intent.path, 'switch', '-q', '-c', 'someone-else');
  check = await inspectWorktree(repo, intent);
  assert.equal(check.state, 'conflict');
  assert.match(check.detail, /instead of convoke\/feature-/);

  // A branch without its folder is partial: the owner inspects it.
  const orphan = worktreeIntent(root, { title: 'Orphan' }, base);
  gitIn(repo, 'branch', orphan.branch, base);
  check = await inspectWorktree(repo, orphan);
  assert.equal(check.state, 'partial');
  assert.match(check.detail, /folder is missing/);
});

test('recovery adopts a commit made before the restart instead of running the task again', async t => {
  const repo = makeRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-recover-'));
  t.after(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const store = new Store(path.join(dir, 'state.json'));
  const folder = projectFolder(store.data, repo);
  const feature = acceptedFeature(store.data, folder.id, 'Recovered feature');
  const base = gitIn(repo, 'rev-parse', 'HEAD');
  const worktree = { ...worktreeIntent(path.join(dir, 'trees'), feature, base), status: 'ready' };
  await createWorktree(repo, worktree);
  const task = createProjectTask(store.data, { folderId: folder.id, title: 'Only task', recipe: { mode: 'ask' }, featureId: feature.id });
  task.status = 'running';
  const worker = newConversation(store.data, 'Build', { folderId: folder.id });
  feature.stage = 'implementing';
  feature.execution = {
    runId: 'run-1', scopeRevision: feature.scopeRevision, status: 'implementing', attempt: 0, policy: { repository: { path: repo }, runtimeId: 'claude', access: 'approve-all', maxAttempts: 3 },
    taskIds: [task.id], testPlan: [], questions: [], previous: [], worktree, candidateCommit: null, blocked: null,
    plannerConversationId: null, workerConversationId: worker.id,
    turn: { id: 'turn-done', kind: 'implement', taskId: task.id, conversationId: worker.id },
  };
  // The worker finished and Convoke committed, then the runtime stopped before saving the result.
  fs.writeFileSync(path.join(worktree.path, 'done.txt'), 'done\n');
  const commit = await commitTask(worktree.path, { feature, task, turnId: 'turn-done' });
  store.save();

  const reopened = new Store(path.join(dir, 'state.json'));
  const launched = [];
  const executor = createFeatureExecutor({ store: reopened, env: { DATA_FILE: reopened.filename }, detectRuntimes: async () => ({ runtimes: [] }), launchTurn: (room, turn) => launched.push(turn) });
  await executor.recover();
  const saved = reopened.data.features.find(item => item.id === feature.id);
  const savedTask = reopened.data.projectTasks.find(item => item.id === task.id);
  assert.equal(saved.execution.turn, null);
  assert.equal(savedTask.status, 'done');
  assert.equal(savedTask.commit, commit);
  assert.equal(saved.execution.candidateCommit, commit);
  assert.ok(saved.history.some(entry => entry.action === 'execution-recovered' && entry.outcome === 'committed'));
  assert.equal(launched.length, 0, 'nothing ran again');
  executor.close();
});

// ─── End to end through the runtime ─────────────────────────────────────────

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('the runtime builds the first approved feature, survives restarts, and frees the repository when ready', async t => {
  const repo = makeRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-e2e-'));
  const filename = path.join(dir, 'state.json');
  const seed = new Store(filename);
  const folder = projectFolder(seed.data, repo, 'Product');
  const a = acceptedFeature(seed.data, folder.id, 'Resume unfinished work', ['Reopening shows the last active task.', 'The banner links to its chat.']);
  const b = acceptedFeature(seed.data, folder.id, 'Export chats');
  const draft = createFeature(seed.data, { folderId: folder.id, title: 'Draft only', scope: 'Not approved.', criteria: ['Never runs.'] });
  seed.save();
  const repoHead = gitIn(repo, 'rev-parse', 'HEAD');

  const token = 'execution-host-session';
  const sessions = [];
  const gates = new Map();
  const arrivals = new Map();
  const arrived = title => {
    if (!arrivals.has(title)) arrivals.set(title, deferred());
    return arrivals.get(title).promise;
  };
  const stubAgent = async options => {
    const [system, user] = options.messages.map(message => message.content);
    sessions.push({ options, system, user });
    const featureTitle = /^Feature: (.+) \(scope revision/m.exec(user)?.[1];
    if (system.includes('You are the planner for one approved feature')) {
      assert.equal(options.project.access, 'read');
      assert.equal(options.project.path, repo);
      if (featureTitle === 'Export chats' && !user.includes('The owner answered')) {
        return { content: JSON.stringify({ questions: [{ question: 'Export as Markdown or as HTML?', options: ['Markdown', 'HTML'], criterion: 'AC-1' }] }) };
      }
      const feature = seed.data.features.find(item => item.title === featureTitle);
      return { content: '```json\n' + PLAN(feature) + '\n```' };
    }
    assert.match(system, /You are implementing one task of an approved feature/);
    assert.equal(options.project.access, 'approve-all');
    const task = /^Current task: (.+)$/m.exec(user)[1];
    if (!arrivals.has(`${featureTitle}/${task}`)) arrivals.set(`${featureTitle}/${task}`, deferred());
    arrivals.get(`${featureTitle}/${task}`).resolve(options);
    const gate = gates.get(`${featureTitle}/${task}`);
    if (gate) {
      gates.delete(`${featureTitle}/${task}`);
      await gate;
    }
    fs.writeFileSync(path.join(options.project.path, `${task.replace(/\W+/g, '-')}.txt`), `${featureTitle}\n`);
    return { content: `Implemented ${task}.\nTASK_STATUS: done` };
  };
  const claude = { id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath };
  const start = store => createApp({ store, env: { DATA_FILE: filename }, accessToken: token, detectRuntimesImpl: async () => ({ runtimes: [claude] }), runLocalAgentImpl: stubAgent });
  let app = start(seed);
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    for (const tree of gitIn(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9)).slice(1)) {
      fs.rmSync(tree, { recursive: true, force: true });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });
  const base = () => 'http://127.0.0.1:' + app.address().port;
  const api = (url, method = 'GET', body, headers = { 'X-Convoke-Token': token }) => fetch(base() + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const state = async () => (await api('/api/state')).json();
  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 600; attempt++) {
      const current = await state();
      const value = predicate(current);
      if (value) return { state: current, value };
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const featureIn = (current, id) => current.features.find(item => item.id === id);
  // Simulates the runtime stopping at this instant: later writes from the old process are lost.
  const restart = async () => {
    const snapshot = fs.readFileSync(filename);
    await new Promise(resolve => app.close(resolve));
    fs.writeFileSync(filename, snapshot);
    app = start(new Store(filename));
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  };

  // Only the host session may enable execution, and enabling binds the policy.
  assert.equal((await api(`/api/folders/${folder.id}/execution`, 'PUT', { revision: 0, enabled: true, repository: repo, runtimeId: 'claude' }, {})).status, 403);
  gates.set('Resume unfinished work/Store the data', new Promise(() => {}));
  const enabled = await api(`/api/folders/${folder.id}/execution`, 'PUT', { revision: 0, enabled: true, repository: repo, runtimeId: 'claude', maxAttempts: 2 });
  assert.equal(enabled.status, 200);

  // A runs first. Nobody has a window open: the runtime plans, creates the worktree, and starts work.
  await arrived('Resume unfinished work/Store the data');
  let current = await state();
  let featureA = featureIn(current, a.id);
  assert.equal(featureA.stage, 'implementing');
  assert.equal(featureA.execution.status, 'implementing');
  assert.equal(featureA.execution.worktree.status, 'ready');
  assert.equal(featureIn(current, b.id).stage, 'queued');
  assert.equal(featureIn(current, b.id).execution, undefined, 'B waits for A');
  assert.equal(featureIn(current, draft.id).execution, undefined, 'a draft never enters the queue');
  const { worktree, taskIds, runId } = featureA.execution;
  const tasks = taskIds.map(id => current.projectTasks.find(task => task.id === id));
  assert.deepEqual(tasks.map(task => task.title), ['Store the data', 'Show it']);
  assert.deepEqual(tasks.map(task => task.criteria), [['AC-1'], ['AC-1', 'AC-2']], 'every task names the criteria it serves');
  assert.deepEqual(tasks[1].blockedBy, [tasks[0].id]);
  assert.equal(featureA.execution.testPlan.length, 2);
  assert.equal(tasks[0].status, 'running');
  assert.equal(tasks[0].conversationId, featureA.execution.workerConversationId);
  assert.equal(featureA.execution.turn.taskId, tasks[0].id);
  const worker = current.conversations.find(room => room.id === featureA.execution.workerConversationId);
  assert.equal(worker.project.path, worktree.path, 'owner messages in the worker chat also work in the worktree');

  // The manual dispatch route does not start a task the coordinator owns.
  assert.equal((await api(`/api/tasks/${tasks[1].id}/dispatch`, 'POST', {})).status, 409);

  // Restart after the worktree was created, while the first task is in flight.
  gates.set('Resume unfinished work/Show it', new Promise(() => {}));
  await restart();
  await arrived('Resume unfinished work/Show it');
  current = await state();
  featureA = featureIn(current, a.id);
  assert.equal(featureA.execution.runId, runId, 'the same run continues');
  assert.deepEqual(featureA.execution.worktree, worktree, 'the same worktree is adopted');
  assert.deepEqual(featureA.execution.taskIds, taskIds);
  const firstTask = current.projectTasks.find(task => task.id === taskIds[0]);
  assert.equal(firstTask.status, 'done');
  assert.ok(firstTask.commit);
  assert.ok(featureA.history.some(entry => entry.action === 'execution-recovered' && entry.outcome === 'restarted'));
  const retried = sessions.filter(session => session.user.includes('Current task: Store the data'));
  assert.equal(retried.length, 2);
  assert.match(retried[1].user, /Convoke restarted during the previous attempt/);

  // Restart again after the first implementation commit, while the second task is in flight.
  await restart();
  ({ state: current } = await waitFor(next => featureIn(next, a.id).execution.status === 'verifying' && next, 'A to finish implementing'));
  featureA = featureIn(current, a.id);
  assert.equal(featureA.stage, 'testing');
  assert.deepEqual(featureA.execution.worktree, worktree);
  assert.deepEqual(featureA.execution.taskIds, taskIds);
  const finished = taskIds.map(id => current.projectTasks.find(task => task.id === id));
  assert.ok(finished.every(task => task.status === 'done'));
  assert.equal(finished[0].commit, firstTask.commit, 'the first task keeps its commit');
  assert.equal(featureA.execution.candidateCommit, finished[1].commit);
  assert.equal(gitIn(worktree.path, 'merge-base', '--is-ancestor', firstTask.commit, featureA.execution.candidateCommit), '');
  assert.equal(gitIn(worktree.path, 'rev-list', '--count', `${worktree.base}..HEAD`), '2', 'one commit per task');
  assert.ok(fs.existsSync(path.join(worktree.path, 'Store-the-data.txt')));
  assert.equal(gitIn(repo, 'rev-parse', 'HEAD'), repoHead, 'the main checkout never moves');
  assert.equal(gitIn(repo, 'status', '--porcelain'), '');
  assert.equal(featureIn(current, b.id).execution, undefined, 'A still holds the repository while it is tested');
  assert.match(historyText(featureA.history.at(-1)), /Implementation finished/);
  assert.match(executionSummary(featureA, current.projectTasks), /verification/i);

  // A stale confirmation is refused; the current one marks A ready and frees the repository for B.
  assert.equal((await api(`/api/features/${a.id}/execution/ready`, 'POST', { runId, commit: worktree.base })).status, 409);
  const ready = await api(`/api/features/${a.id}/execution/ready`, 'POST', { runId, commit: featureA.execution.candidateCommit });
  assert.equal(ready.status, 200);
  ({ state: current } = await waitFor(next => featureIn(next, b.id).execution?.status === 'question' && next, 'B to ask a question'));
  assert.equal(featureIn(current, a.id).stage, 'ready');
  const featureB = featureIn(current, b.id);
  const [question] = featureB.execution.questions;
  assert.equal(question.criterionId, 'AC-1');
  assert.deepEqual(question.options, ['Markdown', 'HTML']);
  const inbox = deriveAttentionItems({ state: current }).items.filter(item => item.kind === 'feature_question');
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].featureId, b.id);
  assert.match(inbox[0].summary, /Markdown or as HTML/);
  assert.match(inbox[0].detail, /AC-1/);

  // The owner's answer resumes the same feature run.
  assert.equal((await api(`/api/features/${b.id}/execution/answer`, 'POST', { runId: 'other', questionId: question.id, answer: 'Markdown' })).status, 409);
  assert.equal((await api(`/api/features/${b.id}/execution/answer`, 'POST', { runId: featureB.execution.runId, questionId: question.id, answer: 'Markdown' })).status, 200);
  ({ state: current } = await waitFor(next => featureIn(next, b.id).execution.status === 'verifying' && next, 'B to finish implementing'));
  assert.equal(featureIn(current, b.id).execution.runId, featureB.execution.runId);
  const replan = sessions.filter(session => session.user.includes('Feature: Export chats') && session.system.includes('planner'));
  assert.equal(replan.length, 2);
  assert.match(replan[1].user, /Export as Markdown or as HTML\?\n {2}Answer: Markdown/);
  assert.equal(featureIn(current, draft.id).execution, undefined);
  assert.equal(featureIn(current, draft.id).decision, 'proposed');
});

test('a provider that cannot enforce the policy pauses execution with the reason', async t => {
  const repo = makeRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-pause-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const folder = projectFolder(store.data, repo);
  const feature = acceptedFeature(store.data, folder.id, 'Needs edits');
  store.save();
  const cursorCli = { id: 'cursor-agent', name: 'Cursor', enabled: true, transport: 'cli', executablePath: process.execPath };
  const calls = [];
  const app = createApp({ store, env: { DATA_FILE: filename }, detectRuntimesImpl: async () => ({ runtimes: [cursorCli] }), runLocalAgentImpl: async options => { calls.push(options); return { content: '{}' }; } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });
  const api = (url, method, body) => fetch(`http://127.0.0.1:${app.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await api(`/api/folders/${folder.id}/execution`, 'PUT', { revision: 0, enabled: true, repository: repo, runtimeId: 'cursor-agent' })).status, 200);
  const run = await (await api(`/api/folders/${folder.id}/execution/run`, 'POST', {})).json();
  assert.equal(run.result.status, 'paused');
  const settings = run.state.featureExecution[folder.id];
  assert.equal(settings.pause.by, 'system');
  assert.match(settings.pause.reason, /Cursor cannot edit a project folder through its CLI connection/);
  assert.equal(calls.length, 0, 'no agent ran');
  const claimed = run.state.features.find(item => item.id === feature.id);
  assert.equal(claimed.stage, 'planning', 'the feature keeps its place while paused');
  const items = deriveAttentionItems({ state: run.state }).items.filter(item => item.kind === 'feature_paused');
  assert.equal(items.length, 1);
  assert.equal(items[0].folderId, folder.id);
});

test('a failed or blocked step waits for the owner, and deferring the feature stops its run', async t => {
  const repo = makeRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-block-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const folder = projectFolder(store.data, repo);
  const feature = acceptedFeature(store.data, folder.id, 'Sync settings', ['Settings sync across devices.']);
  store.save();

  let planReplies = ['I looked around but have no plan yet.'];
  let workerReplies = [];
  const arrivals = [];
  const stubAgent = async options => {
    const system = options.messages[0].content;
    if (system.includes('You are the planner')) return { content: planReplies.shift() ?? PLAN(feature) };
    arrivals.push(options);
    const reply = workerReplies.shift();
    if (reply) return { content: reply };
    // Hold the turn until it is stopped.
    return new Promise((resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }));
  };
  const claude = { id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath };
  const app = createApp({ store, env: { DATA_FILE: filename }, detectRuntimesImpl: async () => ({ runtimes: [claude] }), runLocalAgentImpl: stubAgent });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    for (const tree of gitIn(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9)).slice(1)) {
      fs.rmSync(tree, { recursive: true, force: true });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });
  const api = async (url, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const { body: current } = await api('/api/state');
      if (predicate(current)) return current;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const run = current => current.features.find(item => item.id === feature.id).execution;

  // With one attempt allowed, an unusable plan blocks the run and lands in the Attention Inbox.
  assert.equal((await api(`/api/folders/${folder.id}/execution`, 'PUT', { revision: 0, enabled: true, repository: repo, runtimeId: 'claude', maxAttempts: 1 })).status, 200);
  let current = await waitFor(next => run(next)?.status === 'blocked', 'the plan to be rejected');
  assert.equal(run(current).blocked.kind, 'plan');
  assert.match(run(current).blocked.detail, /did not contain the plan JSON/);
  let items = deriveAttentionItems({ state: current }).items.filter(item => item.kind === 'feature_blocked');
  assert.equal(items.length, 1);
  assert.equal(items[0].dismissible, false);

  // Retrying plans again; the worker then reports that it needs the owner.
  workerReplies = ['I need credentials for the sync service.\nTASK_STATUS: blocked: add SYNC_API_KEY to .env'];
  assert.equal((await api(`/api/features/${feature.id}/execution/retry`, 'POST', { runId: run(current).runId })).status, 200);
  current = await waitFor(next => run(next)?.status === 'blocked' && run(next).blocked.kind === 'worker', 'the worker to block');
  assert.equal(run(current).blocked.reason, 'add SYNC_API_KEY to .env');
  const firstTask = current.projectTasks.find(task => task.id === run(current).taskIds[0]);
  assert.equal(firstTask.status, 'needs_you');
  assert.equal(firstTask.commit, undefined, 'nothing is committed for a blocked task');
  items = deriveAttentionItems({ state: current }).items.filter(item => item.kind === 'feature_blocked');
  assert.match(items[0].summary, /SYNC_API_KEY/);

  // Retry, and while the worker is busy the owner defers the feature: the run stops without pausing the project.
  assert.equal((await api(`/api/features/${feature.id}/execution/retry`, 'POST', { runId: run(current).runId })).status, 200);
  current = await waitFor(next => run(next)?.turn && arrivals.length === 2 && next, 'the worker to start again');
  const latest = current.features.find(item => item.id === feature.id);
  assert.equal((await api(`/api/features/${feature.id}/decision`, 'POST', { action: 'defer', revision: latest.revision })).status, 200);
  current = await waitFor(next => run(next)?.status === 'stopped' && !next.operations?.length, 'the run to stop');
  const stopped = current.features.find(item => item.id === feature.id);
  assert.equal(stopped.stage, 'queued');
  assert.equal(stopped.execution.turn, null);
  assert.equal(current.featureExecution[folder.id].pause, null);
  assert.ok(stopped.history.some(entry => entry.action === 'execution-stopped' && /deferred/.test(entry.reason)));
  assert.equal(deriveAttentionItems({ state: current }).items.filter(item => item.featureId === feature.id).length, 0);
});

test('a scope change after implementation blocks confirmation until the owner starts over', async t => {
  const repo = makeRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-exec-scope-'));
  t.after(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const store = new Store(path.join(dir, 'state.json'));
  const folder = projectFolder(store.data, repo);
  const feature = acceptedFeature(store.data, folder.id, 'Dark mode');
  updateExecutionSettings(store.data, folder.id, { enabled: true, repository: repo, runtimeId: 'claude' }, { revision: 0 });
  const head = gitIn(repo, 'rev-parse', 'HEAD');
  feature.stage = 'testing';
  feature.execution = {
    runId: 'run-1', scopeRevision: feature.scopeRevision, status: 'verifying', attempt: 0, policy: store.data.featureExecution[folder.id].policy,
    taskIds: [], testPlan: [], questions: [], previous: [], worktree: null, candidateCommit: head, blocked: null, turn: null,
  };
  store.save();
  const launched = [];
  const executor = createFeatureExecutor({
    store, env: { DATA_FILE: store.filename },
    detectRuntimes: async () => ({ runtimes: [{ id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath }] }),
    launchTurn: (room, turn) => launched.push(turn),
  });
  t.after(() => executor.close());

  assert.equal((await executor.advance(folder.id)).status, 'verifying', 'the run waits for verification');
  editFeature(store.data, feature.id, { scope: 'Dark mode, including charts.' }, { revision: feature.revision });
  assert.throws(() => executor.markReady(feature.id, { runId: 'run-1', commit: head }), /scope is now revision 2/);
  assert.equal((await executor.advance(folder.id)).status, 'blocked');
  assert.equal(feature.execution.blocked.kind, 'scope');

  // Starting over keeps the old run for reference and plans the new revision.
  executor.retry(feature.id, { runId: 'run-1' });
  assert.equal(feature.execution.status, 'stopped');
  assert.equal(feature.stage, 'queued');
  const result = await executor.advance(folder.id);
  assert.equal(result.status, 'running');
  assert.notEqual(feature.execution.runId, 'run-1');
  assert.equal(feature.execution.scopeRevision, 2);
  assert.equal(feature.execution.previous[0].runId, 'run-1');
  assert.equal(launched.length, 1);
  assert.equal(launched[0].featureRun.kind, 'plan');
  const planner = store.data.conversations.find(room => room.id === feature.execution.plannerConversationId);
  assert.deepEqual(planner.project, { path: repo, access: 'read' });
  assert.equal(planner.folderId, folder.id);
});
