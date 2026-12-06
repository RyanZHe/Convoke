import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, newFolder, deleteFolder, newConversation } from '../src/core.js';
import {
  MAX_TASKS_PER_FOLDER,
  validateFolderBrief,
  normalizeRecipe,
  createProjectTask,
  updateProjectTask,
  deleteProjectTask,
  unlinkConversationTasks,
  migrateProjectTasks,
  buildTaskDispatchPrompt,
  buildProjectTaskContext,
  hasDependencyCycle,
  wouldCreateCycle,
  unresolvedBlockers,
  isTaskBlocked,
  deriveTaskAttention,
  taskAttentionAgent,
} from '../src/project-tasks.js';
import { petActivity } from '../src/pet.js';
import { avatarMood } from '../public/pet-mood.js';
import {
  TASK_AGENT_POLICIES,
  TODO_MCP_SERVER,
  TODO_MCP_TOOL_IDS,
  MAX_TODO_ACTIONS_PER_TURN,
  readTodoDirectives,
  resolveFolderTask,
  processAgentTodoAction,
  decideTodoUpdate,
  todoAgentInstructions,
  createTodoBroker,
} from '../src/project-task-agent.js';
import { codexTodoConfig } from '../src/native-codex.js';
import { claudeSdkOptions } from '../src/sdk-worker.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('project task validation, CRUD, blockedBy cleanup, and folder limits', () => {
  const data = seededData();
  const folderA = newFolder(data, 'Convoke');
  const folderB = newFolder(data, 'Other');

  assert.equal(validateFolderBrief(null), '');
  assert.equal(validateFolderBrief('  Keep tests fast  '), 'Keep tests fast');
  assert.throws(() => validateFolderBrief(42), /text/);
  assert.throws(() => validateFolderBrief('x'.repeat(4001)), /4000/);

  assert.deepEqual(normalizeRecipe(), {
    mode: 'ask',
    useWorktrees: false,
    runtimeId: 'auto',
    agents: [],
    goalBudget: null,
    loopReviewer: null,
  });
  assert.equal(normalizeRecipe({ mode: 'ask', useWorktrees: true }).useWorktrees, false);
  assert.equal(normalizeRecipe({ mode: 'goal', useWorktrees: true, goalBudget: 25000 }).useWorktrees, false);
  assert.equal(normalizeRecipe({ mode: 'goal', goalBudget: 25000 }).goalBudget, 25000);
  assert.equal(normalizeRecipe({ mode: 'loop', loopReviewer: 'Claude' }).loopReviewer, 'claude');
  assert.equal(normalizeRecipe({ mode: 'compare', useWorktrees: true, agents: ['codex', 'claude', 'codex'] }).useWorktrees, true);
  assert.deepEqual(normalizeRecipe({ mode: 'compare', agents: ['codex', 'claude', 'codex'] }).agents, ['codex', 'claude']);
  assert.throws(() => normalizeRecipe({ mode: 'kanban' }), /task mode/);
  assert.throws(() => normalizeRecipe({ mode: 'goal', goalBudget: 0 }), /positive integer/);
  assert.throws(() => normalizeRecipe({ mode: 'loop', loopReviewer: 'unknown' }), /reviewer/);

  assert.throws(() => createProjectTask(data, { folderId: 'missing', title: 'Nope' }), /Folder not found/);
  assert.throws(() => createProjectTask(data, { folderId: folderA.id, title: '   ' }), /task title/);
  assert.throws(() => createProjectTask(data, { folderId: folderA.id, title: 'x'.repeat(241) }), /240/);

  const t1 = createProjectTask(data, {
    folderId: folderA.id,
    title: '  Ship tasks UI  ',
    notes: '  Keep CSP strict  ',
    recipe: { mode: 'compare', useWorktrees: true, agents: ['codex', 'claude'] },
  });
  const t2 = createProjectTask(data, {
    folderId: folderA.id,
    title: 'Follow-up tests',
  });
  const tOther = createProjectTask(data, {
    folderId: folderB.id,
    title: 'Separate project task',
  });

  assert.equal(t1.title, 'Ship tasks UI');
  assert.equal(t1.notes, 'Keep CSP strict');
  assert.equal(t1.status, 'queued');
  assert.equal(t1.completedAt, null);

  assert.throws(() => updateProjectTask(data, t2.id, { blockedBy: [t2.id] }), /same folder/);
  assert.throws(() => updateProjectTask(data, t2.id, { blockedBy: [tOther.id] }), /same folder/);
  updateProjectTask(data, t2.id, { blockedBy: [t1.id] });
  assert.deepEqual(t2.blockedBy, [t1.id]);

  updateProjectTask(data, t1.id, { status: 'done' });
  assert.ok(t1.completedAt);
  updateProjectTask(data, t1.id, { status: 'queued' });
  assert.equal(t1.completedAt, null);

  assert.equal(updateProjectTask(data, 'missing', { title: 'X' }), null);
  assert.equal(deleteProjectTask(data, t1.id), true);
  assert.deepEqual(t2.blockedBy, []);
  assert.equal(deleteProjectTask(data, t1.id), false);

  for (let i = data.projectTasks.filter(t => t.folderId === folderA.id).length; i < MAX_TASKS_PER_FOLDER; i++) {
    createProjectTask(data, { folderId: folderA.id, title: `Task ${i}` });
  }
  assert.throws(() => createProjectTask(data, { folderId: folderA.id, title: 'Overflow' }), /Task limit reached/);
});

test('deleteFolder, unlinkConversationTasks, and Store migration clean projectTasks without disturbing legacy data.tasks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-project-tasks-store-'));
  const filename = path.join(dir, 'state.json');
  try {
    const store = new Store(filename);
    const folder = newFolder(store.data, 'Convoke');
    const keepFolder = newFolder(store.data, 'Keep');
    const room = newConversation(store.data, 'Linked room', { folderId: folder.id });
    store.data.tasks.push({ id: 'legacy-task', conversationId: room.id });

    const task = createProjectTask(store.data, {
      folderId: folder.id,
      title: 'Running task',
      conversationId: room.id,
    });
    updateProjectTask(store.data, task.id, { status: 'running' });
    const orphan = createProjectTask(store.data, {
      folderId: keepFolder.id,
      title: 'Keep task',
    });
    store.save();

    unlinkConversationTasks(store.data, room.id);
    assert.equal(task.conversationId, null);
    assert.equal(task.status, 'queued');
    assert.equal(store.data.tasks.length, 1);

    deleteFolder(store.data, folder.id);
    assert.deepEqual(store.data.projectTasks.map(t => t.id), [orphan.id]);

    // Simulate corrupt/dangling entries on disk during Store load
    store.data.projectTasks.push({ id: 'dangling-folder', folderId: 'gone', title: 'Drop me' });
    store.data.projectTasks[0].conversationId = 'missing-room';
    store.data.projectTasks[0].status = 'running';
    store.data.folders[0].brief = '   ';
    store.save();

    const reloaded = new Store(filename);
    assert.equal(reloaded.data.projectTasks.length, 1);
    assert.equal(reloaded.data.projectTasks[0].id, orphan.id);
    assert.equal(reloaded.data.projectTasks[0].conversationId, null);
    assert.equal(reloaded.data.projectTasks[0].status, 'queued');
    assert.equal(reloaded.data.folders[0].brief, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildTaskDispatchPrompt and buildProjectTaskContext format all 6 recipe modes cleanly', () => {
  assert.deepEqual(buildTaskDispatchPrompt({ title: 'Audit auth', notes: 'Check tokens', recipe: { mode: 'ask' } }), {
    mode: 'ask',
    body: 'Audit auth\n\nCheck tokens',
    worktrees: false,
  });
  assert.deepEqual(buildTaskDispatchPrompt({ title: 'Fix diff', recipe: { mode: 'compare', useWorktrees: true } }), {
    mode: 'compare',
    body: 'Fix diff',
    worktrees: true,
  });
  assert.deepEqual(buildTaskDispatchPrompt({ title: 'Merge ideas', recipe: { mode: 'fusion', useWorktrees: true } }), {
    mode: 'fusion',
    body: 'Merge ideas',
    worktrees: true,
  });
  assert.deepEqual(buildTaskDispatchPrompt({ title: 'Debate API', recipe: { mode: 'discuss', useWorktrees: false } }), {
    mode: 'discuss',
    body: 'Debate API',
    worktrees: false,
  });
  assert.deepEqual(buildTaskDispatchPrompt({ title: 'Ship tests', recipe: { mode: 'goal', goalBudget: 50000 } }), {
    mode: 'ask',
    body: '/goal --budget 50000 Ship tests',
    worktrees: false,
  });
  assert.deepEqual(buildTaskDispatchPrompt({ title: 'Harden CSP', recipe: { mode: 'loop', loopReviewer: 'claude' } }), {
    mode: 'ask',
    body: '/loop --reviewer claude Harden CSP',
    worktrees: false,
  });

  const emptyFolder = { id: 'f1', name: 'Empty' };
  assert.equal(buildProjectTaskContext(emptyFolder, [], 'r1'), '');

  const folder = { id: 'f2', name: 'Convoke', brief: 'Vanilla JS frontend.' };
  const ctx = buildProjectTaskContext(folder, [
    { id: '1', folderId: 'f2', title: 'Other open', status: 'queued', conversationId: null },
    { id: '2', folderId: 'f2', title: 'Active item', status: 'running', conversationId: 'r1' },
    { id: '3', folderId: 'f2', title: 'Finished item', status: 'done', conversationId: null },
  ], 'r1');
  assert.match(ctx, /Workspace context for folder "Convoke"/);
  assert.match(ctx, /Project brief: Vanilla JS frontend\./);
  assert.match(ctx, /- \[active\] Active item/);
  assert.match(ctx, /- \[queued\] Other open/);
  assert.doesNotMatch(ctx, /Finished item/);
});

test('Project Tasks HTTP API supports brief, CRUD, dispatch, turn lifecycle, context injection, and unlinking', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-project-tasks-api-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const folder = newFolder(store.data, 'Convoke');
  const seenPrompts = [];

  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({
      runtimes: [
        { id: 'codex', name: 'Codex', enabled: true, executablePath: process.execPath },
        { id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath },
      ],
    }),
    runLocalAgentImpl: async ({ messages, runtime }) => {
      seenPrompts.push(messages[0].content);
      return { content: 'Done checking.', runtimeId: runtime.id };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + app.address().port;
  const api = (url, method = 'GET', body) => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  // Serves /project-tasks.js asset
  const assetRes = await fetch(base + '/project-tasks.js');
  assert.equal(assetRes.status, 200);
  assert.match(assetRes.headers.get('content-type'), /javascript/);
  assert.match(await assetRes.text(), /export function renderTasksWorkbench/);

  // Folder brief update preserves name
  assert.equal((await api(`/api/folders/${folder.id}`, 'PATCH', {})).status, 400);
  const briefRes = await api(`/api/folders/${folder.id}`, 'PATCH', { brief: '  Local-first desktop app.  ' });
  assert.equal(briefRes.status, 200);
  assert.equal((await briefRes.json()).state.folders[0].brief, 'Local-first desktop app.');

  // Create task (404 on missing folder, 201 on valid)
  assert.equal((await api('/api/folders/missing/tasks', 'POST', { title: 'Test' })).status, 404);
  const createRes = await api(`/api/folders/${folder.id}/tasks`, 'POST', {
    title: 'Implement worktree preview',
    recipe: { mode: 'compare', useWorktrees: true, agents: ['codex', 'claude'] },
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()).task;
  assert.equal(created.status, 'queued');

  // Worktree dispatch fails when folder has no attached project path yet
  const noRepoDispatch = await api(`/api/tasks/${created.id}/dispatch`, 'POST', {});
  assert.equal(noRepoDispatch.status, 400);
  assert.match((await noRepoDispatch.json()).error, /Attach a Git repository/);

  // Attach a chat with a project path to the folder so latestFolderProject inherits it
  const seedRoom = newConversation(store.data, 'Existing project chat', { folderId: folder.id });
  seedRoom.project = { path: repoDir, access: 'ask' };
  store.save();

  // Dispatch worktree task -> creates room inheriting folder project with write access
  const dispatchRes = await api(`/api/tasks/${created.id}/dispatch`, 'POST', {});
  assert.equal(dispatchRes.status, 201);
  const dispatched = await dispatchRes.json();
  assert.equal(dispatched.task.status, 'running');
  assert.equal(dispatched.task.conversationId, dispatched.room.id);
  assert.equal(dispatched.room.folderId, folder.id);
  assert.equal(fs.realpathSync.native(dispatched.room.project.path), fs.realpathSync.native(repoDir));
  assert.equal(dispatched.room.project.access, 'approve-all');

  // Create an Ask task, dispatch it, and run a turn to verify running -> needs_you + context injection
  const askRes = await api(`/api/folders/${folder.id}/tasks`, 'POST', {
    title: 'Verify brief injection',
    notes: 'Check system prompt',
    recipe: { mode: 'ask', runtimeId: 'codex' },
  });
  const askTask = (await askRes.json()).task;
  const askDispatch = await (await api(`/api/tasks/${askTask.id}/dispatch`, 'POST', {})).json();
  assert.equal(askDispatch.task.status, 'running');

  const msgRes = await api(`/api/conversations/${askDispatch.room.id}/messages`, 'POST', {
    mode: 'ask',
    runtimeId: 'codex',
    body: askDispatch.dispatch.body,
  });
  assert.equal(msgRes.status, 200);
  assert.match(seenPrompts.at(-1), /Project brief: Local-first desktop app\./);
  assert.match(seenPrompts.at(-1), /- \[active\] Verify brief injection/);

  const afterTurnState = await (await api('/api/state')).json();
  const updatedAskTask = afterTurnState.projectTasks.find(t => t.id === askTask.id);
  assert.equal(updatedAskTask.status, 'needs_you');

  // Deleting linked conversation unlinks projectTask without deleting it
  store.data.tasks.push({ id: 'legacy-to-delete', conversationId: askDispatch.room.id });
  const delRoomRes = await api(`/api/conversations/${askDispatch.room.id}`, 'DELETE');
  assert.equal(delRoomRes.status, 200);
  const afterDeleteState = (await delRoomRes.json()).state;
  const unlinked = afterDeleteState.projectTasks.find(t => t.id === askTask.id);
  assert.ok(unlinked);
  assert.equal(unlinked.conversationId, null);
  assert.equal(afterDeleteState.tasks.length, 0);

  // PATCH & DELETE task endpoints
  const patchRes = await api(`/api/tasks/${askTask.id}`, 'PATCH', { status: 'done' });
  assert.equal(patchRes.status, 200);
  assert.ok((await patchRes.json()).task.completedAt);

  assert.equal((await api(`/api/tasks/${askTask.id}`, 'DELETE')).status, 200);
  assert.equal((await api(`/api/tasks/${askTask.id}`, 'DELETE')).status, 404);
});

test('active /goal task stays running until goal completes, and empty folders inject no extra context', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-project-tasks-goal-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const folder = newFolder(store.data, 'GoalProject');
  const emptyFolder = newFolder(store.data, 'EmptyFolder');
  const plainRoom = newConversation(store.data, 'Empty room', { folderId: emptyFolder.id });
  const task = createProjectTask(store.data, {
    folderId: folder.id,
    title: 'Multi-step verification',
    recipe: { mode: 'goal', runtimeId: 'codex' },
  });
  store.save();

  let calls = 0;
  let plainSystemPrompt = '';
  const statusesDuringCalls = [];
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({
      runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: process.execPath }],
    }),
    runLocalAgentImpl: async ({ conversationId, messages, runtime }) => {
      if (conversationId === plainRoom.id) {
        plainSystemPrompt = messages[0].content;
        return { content: 'Plain reply.', runtimeId: runtime.id };
      }
      calls++;
      statusesDuringCalls.push(store.data.projectTasks.find(item => item.id === task.id)?.status);
      return {
        content: calls === 1 ? 'Step 1 done.\nGOAL_STATUS: continue' : 'All verified.\nGOAL_STATUS: complete',
        runtimeId: runtime.id,
      };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + app.address().port;
  const api = (url, method = 'GET', body) => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  // Empty folder injects nothing
  assert.equal((await api(`/api/conversations/${plainRoom.id}/messages`, 'POST', { mode: 'ask', runtimeId: 'codex', body: 'hi' })).status, 200);
  assert.doesNotMatch(plainSystemPrompt, /Workspace context for folder/);

  // Dispatch /goal task
  const dispatched = await (await api(`/api/tasks/${task.id}/dispatch`, 'POST', {})).json();
  const goalRes = await api(`/api/conversations/${dispatched.room.id}/messages`, 'POST', {
    mode: 'ask',
    runtimeId: 'codex',
    body: dispatched.dispatch.body,
  });
  assert.equal(goalRes.status, 200);

  const liveRoom = store.data.conversations.find(c => c.id === dispatched.room.id);
  for (let i = 0; i < 80 && liveRoom?.goal?.status === 'active'; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(calls, 2);
  assert.deepEqual(statusesDuringCalls, ['running', 'running']);
  assert.equal(store.data.projectTasks.find(item => item.id === task.id)?.status, 'needs_you');
});

test('frontend project-tasks helpers compute status counts and recipe labels cleanly', async () => {
  const mod = await import('../public/project-tasks.js');
  const state = {
    operations: [{ conversationId: 'r-live' }],
    projectTasks: [
      { id: '1', folderId: 'f1', title: 'A', status: 'queued', conversationId: null, recipe: { mode: 'compare', useWorktrees: true } },
      { id: '2', folderId: 'f1', title: 'B', status: 'needs_you', conversationId: 'r-live', recipe: { mode: 'goal', goalBudget: 5000 } },
      { id: '3', folderId: 'f1', title: 'C', status: 'needs_you', conversationId: 'r-idle', recipe: { mode: 'loop', loopReviewer: 'claude' } },
      { id: '4', folderId: 'f1', title: 'D', status: 'done', conversationId: null, recipe: { mode: 'ask' } },
    ],
  };
  assert.deepEqual(mod.folderTaskSummary(state, 'f1'), { open: 3, needsYou: 1, running: 1, queued: 1, done: 1, total: 4 });
  assert.equal(mod.recipeLabel(state.projectTasks[0].recipe), 'Compare · Worktrees');
  assert.equal(mod.recipeLabel(state.projectTasks[1].recipe), '/goal · 5000 tok');
  assert.equal(mod.recipeLabel(state.projectTasks[2].recipe), '/loop · claude');
});

test('task dependency cycles are rejected, repaired on migration, and block dispatch until done', async t => {
  const data = { folders: [], conversations: [], messages: [], projectTasks: [] };
  const folder = newFolder(data, 'Repo');
  const taskA = createProjectTask(data, { folderId: folder.id, title: 'Task A' });
  const taskB = createProjectTask(data, { folderId: folder.id, title: 'Task B' });
  const taskC = createProjectTask(data, { folderId: folder.id, title: 'Task C' });

  updateProjectTask(data, taskB.id, { blockedBy: [taskA.id] });
  updateProjectTask(data, taskC.id, { blockedBy: [taskB.id] });

  assert.equal(hasDependencyCycle(data.projectTasks, taskC.id, [taskA.id]), false);
  assert.equal(hasDependencyCycle(data.projectTasks, taskA.id, [taskC.id]), true);
  assert.equal(wouldCreateCycle(data.projectTasks, taskA.id, taskA.id), true);
  assert.equal(wouldCreateCycle(data.projectTasks, taskA.id, taskB.id), true);
  assert.equal(wouldCreateCycle(data.projectTasks, taskA.id, taskC.id), true);
  assert.equal(wouldCreateCycle(data.projectTasks, taskC.id, taskA.id), false);

  assert.throws(() => updateProjectTask(data, taskA.id, { blockedBy: [taskA.id] }), /cannot reference this task/);
  assert.throws(() => updateProjectTask(data, taskA.id, { blockedBy: [taskB.id] }), /Circular task dependency is not allowed/);
  assert.throws(() => updateProjectTask(data, taskA.id, { blockedBy: [taskC.id] }), /Circular task dependency is not allowed/);

  assert.deepEqual(unresolvedBlockers(data.projectTasks, taskC).map(b => b.id), [taskB.id]);
  assert.equal(isTaskBlocked(data.projectTasks, taskC), true);
  assert.equal(isTaskBlocked(data.projectTasks, taskA), false);

  const corruptedData = {
    folders: [folder],
    conversations: [],
    projectTasks: [
      { id: 'c1', folderId: folder.id, title: 'C1', status: 'queued', blockedBy: ['c2'] },
      { id: 'c2', folderId: folder.id, title: 'C2', status: 'queued', blockedBy: ['c3'] },
      { id: 'c3', folderId: folder.id, title: 'C3', status: 'queued', blockedBy: ['c1'] },
    ],
  };
  migrateProjectTasks(corruptedData);
  assert.equal(corruptedData.projectTasks.length, 3);
  assert.deepEqual(corruptedData.projectTasks.map(t => t.blockedBy), [['c2'], ['c3'], []]);
  for (const item of corruptedData.projectTasks) {
    assert.equal(hasDependencyCycle(corruptedData.projectTasks, item.id, item.blockedBy), false);
  }

  const seed = seededData();
  const appFolder = newFolder(seed, 'Repo');
  const blocker = createProjectTask(seed, { folderId: appFolder.id, title: 'Blocker task' });
  const dependent = createProjectTask(seed, { folderId: appFolder.id, title: 'Dependent task' });
  updateProjectTask(seed, dependent.id, { blockedBy: [blocker.id] });
  const store = { data: seed, save() {} };
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({
      runtimes: [
        { id: 'codex', name: 'Codex', enabled: true, executablePath: process.execPath },
      ],
    }),
    runLocalAgentImpl: async ({ runtime }) => ({ content: 'Done', runtimeId: runtime.id }),
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
  });
  const base = `http://127.0.0.1:${app.address().port}`;
  const blockedRes = await fetch(`${base}/api/tasks/${dependent.id}/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(blockedRes.status, 409);

  const patchRes = await fetch(`${base}/api/tasks/${blocker.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'done' }),
  });
  assert.equal(patchRes.status, 200);

  const dispatchRes = await fetch(`${base}/api/tasks/${dependent.id}/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(dispatchRes.status, 201);
});

test('deriveTaskAttention and frontend taskAttention match across attention states', async () => {
  const mod = await import('../public/project-tasks.js');
  const baseTask = { id: 't1', folderId: 'f1', title: 'Check states', status: 'needs_you', conversationId: 'r1', recipe: { mode: 'ask' } };
  const baseRoom = { id: 'r1', folderId: 'f1', project: { path: '/repo' }, worktrees: [] };

  const approvalOps = [{ conversationId: 'r1', agents: [{ runtimeId: 'codex', approvals: [{ id: 'ap1' }] }] }];
  const approvalData = { conversations: [baseRoom], messages: [], projectTasks: [{ ...baseTask, status: 'running' }] };
  const approvalState = { ...approvalData, operations: approvalOps };
  const approvalDerived = deriveTaskAttention(approvalData, { ...baseTask, status: 'running' }, approvalOps);
  const approvalUi = mod.taskAttention(approvalState, { ...baseTask, status: 'running' });
  assert.equal(approvalDerived.kind, 'approval');
  assert.equal(approvalDerived.status, 'needs_you');
  assert.deepEqual(approvalUi, approvalDerived);

  for (const [goalStatus, expectedKind] of [
    ['blocked', 'goal_blocked'],
    ['budget-limited', 'goal_budget'],
    ['paused', 'goal_paused'],
    ['complete', 'goal_complete'],
  ]) {
    const room = { ...baseRoom, goal: { id: 'g1', status: goalStatus, turns: 2 } };
    const msgs = [{ id: 'm1', conversationId: 'r1', senderId: 'local:codex', kind: 'text', body: 'ok' }];
    const data = { conversations: [room], messages: msgs, projectTasks: [baseTask] };
    const derived = deriveTaskAttention(data, baseTask, []);
    const ui = mod.taskAttention({ ...data, operations: [] }, baseTask);
    assert.equal(derived.kind, expectedKind);
    assert.deepEqual(ui, derived);
  }

  const errorMsgs = [
    { id: 'm1', conversationId: 'r1', senderId: 'local:codex', kind: 'text', body: 'First' },
    { id: 'm2', conversationId: 'r1', senderId: 'local:codex', kind: 'error', body: 'Boom' },
  ];
  const errorRoom = { ...baseRoom, worktrees: [{ source: '/repo', path: '/wt1', runtimeId: 'codex' }] };
  const errData = { conversations: [errorRoom], messages: errorMsgs, projectTasks: [baseTask] };
  const errorDerived = deriveTaskAttention(errData, baseTask, []);
  const errorUi = mod.taskAttention({ ...errData, operations: [] }, baseTask);
  assert.equal(errorDerived.kind, 'error');
  assert.equal(errorDerived.label, 'Turn failed');
  assert.deepEqual(errorUi, errorDerived);

  const okMsgs = [{ id: 'm1', conversationId: 'r1', senderId: 'local:codex', kind: 'text', body: 'Implemented', project: { path: '/repo' }, activity: { entries: [] } }];
  const wtData = { conversations: [errorRoom], messages: okMsgs, projectTasks: [baseTask] };
  const wtDerived = deriveTaskAttention(wtData, baseTask, []);
  const wtUi = mod.taskAttention({ ...wtData, operations: [] }, baseTask);
  assert.equal(wtDerived.kind, 'worktrees_ready');
  assert.equal(wtDerived.openDiff, true);
  assert.deepEqual(wtUi, wtDerived);

  const diffMsgs = [{
    id: 'm1',
    conversationId: 'r1',
    senderId: 'local:codex',
    kind: 'text',
    body: 'Edited files',
    project: { path: '/repo' },
    activity: { entries: [{ kind: 'step', label: 'Edit src/app.js' }] },
  }];
  const diffData = { conversations: [baseRoom], messages: diffMsgs, projectTasks: [baseTask] };
  const diffDerived = deriveTaskAttention(diffData, baseTask, []);
  const diffUi = mod.taskAttention({ ...diffData, operations: [] }, baseTask);
  assert.equal(diffDerived.kind, 'diff_ready');
  assert.equal(diffDerived.openDiff, true);
  assert.deepEqual(diffUi, diffDerived);
});

test('petActivity emits attention state without overriding waiting/working and avatarMood ranks alert cleanly', () => {
  assert.deepEqual(petActivity({ operations: [], conversations: [], outcomes: {}, projectTasks: [], messages: [] }), { agents: {}, outcomes: {} });

  const wtRoom = { id: 'r-wt', folderId: 'f1', project: { path: '/repo' }, worktrees: [{ source: '/repo', path: '/wt1', runtimeId: 'codex' }] };
  const goalRoom = { id: 'r-goal', folderId: 'f1', goal: { id: 'g1', status: 'blocked', turns: 1 } };
  const errRoom = { id: 'r-err', folderId: 'f1' };
  const messages = [
    { id: 'm1', conversationId: 'r-wt', senderId: 'local:codex', kind: 'text', body: 'Ready' },
    { id: 'm2', conversationId: 'r-err', senderId: 'local:cursor-agent', kind: 'error', body: 'Failed' },
  ];
  const projectTasks = [
    { id: 't1', folderId: 'f1', title: 'WT Task', status: 'needs_you', conversationId: 'r-wt', recipe: { mode: 'compare', runtimeId: 'codex' } },
    { id: 't2', folderId: 'f1', title: 'Goal Task', status: 'needs_you', conversationId: 'r-goal', recipe: { mode: 'goal', runtimeId: 'claude' } },
    { id: 't3', folderId: 'f1', title: 'Error Task', status: 'needs_you', conversationId: 'r-err', recipe: { mode: 'ask', runtimeId: 'cursor-agent' } },
  ];
  assert.equal(taskAttentionAgent({ conversations: [wtRoom, goalRoom, errRoom], messages, projectTasks }, projectTasks[0]), 'codex');

  const { agents } = petActivity({
    operations: [],
    conversations: [wtRoom, goalRoom, errRoom],
    outcomes: {},
    projectTasks,
    messages,
  });
  assert.equal(agents.codex?.state, 'attention');
  assert.equal(agents.claude?.state, 'attention');
  assert.equal(agents['cursor-agent']?.state, 'attention');

  const withWorking = petActivity({
    operations: [{ conversationId: 'r-other', agents: [{ runtimeId: 'codex', approvals: [] }] }],
    conversations: [wtRoom],
    outcomes: {},
    projectTasks: [projectTasks[0]],
    messages,
  });
  assert.equal(withWorking.agents.codex?.state, 'working');

  const withWaiting = petActivity({
    operations: [{ conversationId: 'r-other', agents: [{ runtimeId: 'codex', approvals: [{ id: 'ap1' }] }] }],
    conversations: [wtRoom],
    outcomes: {},
    projectTasks: [projectTasks[0]],
    messages,
  });
  assert.equal(withWaiting.agents.codex?.state, 'waiting');

  const now = 1_000_000;
  const alertMood = avatarMood({
    activity: { state: 'attention', label: 'Review diff!', detail: '1 worktree ready in “WT Task”', title: 'WT Task' },
    lastActiveAt: now,
  }, now);
  assert.equal(alertMood.pose, 'alert');
  assert.equal(alertMood.bubble?.text, 'Review diff!');
  assert.equal(alertMood.bubble?.sticky, false);

  const alertBeatsSleep = avatarMood({
    activity: { state: 'attention', label: 'Review diff!', title: 'WT Task' },
    lastActiveAt: 0,
  }, now);
  assert.equal(alertBeatsSleep.pose, 'alert');

  const reactionWins = avatarMood({
    activity: { state: 'attention', label: 'Review diff!' },
    reaction: { outcome: 'done', title: 'Other', at: now },
    lastActiveAt: now,
  }, now);
  assert.equal(reactionWins.pose, 'done');

  const workingWins = avatarMood({
    activity: { state: 'working', title: 'Chat' },
    lastActiveAt: now,
  }, now);
  assert.equal(workingWins.pose, 'working');

  const pettedWins = avatarMood({
    activity: { state: 'attention', label: 'Review diff!' },
    pettedAt: now,
    lastActiveAt: now,
  }, now);
  assert.equal(pettedWins.pose, 'petted');

  const waitingMood = avatarMood({
    activity: { state: 'waiting', title: 'Chat' },
    lastActiveAt: now,
  }, now);
  assert.equal(waitingMood.pose, 'alert');
  assert.equal(waitingMood.bubble?.sticky, true);
  assert.equal(waitingMood.bubble?.text, 'Needs you!');
});

test('app.js initializes project task state before top-level await boot render', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const bootIndex = source.indexOf("state = await request('/api/state')");
  assert.ok(bootIndex > 0, 'expected top-level await /api/state boot block');
  for (const decl of [
    'let selectedProjectTaskId',
    'let editingProjectBrief',
    'let lastTasksFolderId',
    'let tasksViewMode',
    'let tasksPageKey',
    'let tasksInspectorKey',
    'let featureInboxFilter',
    'let composingFeatureFolderId',
    'let editingFeatureId',
    'let featureDraft',
    'let discoverySettingsFolderId',
    'let discoveryDraft',
    'let executionSettingsFolderId',
    'let executionDraft',
  ]) {
    const idx = source.indexOf(decl);
    assert.ok(idx > 0 && idx < bootIndex, `expected "${decl}" before top-level await boot render`);
  }
});

test('readTodoDirectives parses trailing directives, ignores quoted examples, and respects cap', () => {
  const quoted = 'Use `<!--todo add="Example only"-->` inside prose.\nAll good.';
  assert.deepEqual(readTodoDirectives(quoted), { content: quoted, actions: [] });

  const reply = [
    'Implemented OAuth callback.',
    '<!--todo add="Write auth unit tests" notes="Cover expired token" mode=loop-->',
    '<!--todo note="Callback handler wired" task="abcd1234"-->',
    '<!--todo done reason="Tests pass"-->',
  ].join('\n');
  const parsed = readTodoDirectives(reply);
  assert.equal(parsed.content, 'Implemented OAuth callback.');
  assert.deepEqual(parsed.actions, [
    { op: 'add', title: 'Write auth unit tests', notes: 'Cover expired token', mode: 'loop' },
    { op: 'note', taskRef: 'abcd1234', note: 'Callback handler wired' },
    { op: 'done', taskRef: '', reason: 'Tests pass' },
  ]);

  const unfinished = 'Streaming reply\n<!--todo add="Half-typed';
  assert.deepEqual(readTodoDirectives(unfinished), { content: 'Streaming reply', actions: [] });

  const many = ['Body', ...Array.from({ length: 12 }, (_, i) => `<!--todo add="Task ${i}"-->`)].join('\n');
  assert.equal(readTodoDirectives(many).actions.length, MAX_TODO_ACTIONS_PER_TURN);
});

test('processAgentTodoAction and decideTodoUpdate enforce policies, folder scoping, and 1-click undo', () => {
  assert.deepEqual(TASK_AGENT_POLICIES, ['hybrid', 'suggest', 'auto', 'off']);
  const data = { folders: [], conversations: [], messages: [], projectTasks: [] };
  const folderA = newFolder(data, 'Alpha');
  const folderB = newFolder(data, 'Beta');
  const roomA = newConversation(data, 'Alpha chat', { folderId: folderA.id });
  const taskA = createProjectTask(data, { folderId: folderA.id, title: 'Fix auth', notes: 'Initial' });
  updateProjectTask(data, taskA.id, { conversationId: roomA.id, status: 'needs_you' });
  const taskB = createProjectTask(data, { folderId: folderB.id, title: 'Secret Beta task' });

  // Strict folder scoping: Alpha turn cannot target Beta task by ID or title.
  assert.equal(resolveFolderTask(data.projectTasks, folderA.id, roomA.id, taskB.id), null);
  assert.equal(resolveFolderTask(data.projectTasks, folderA.id, roomA.id, 'Secret Beta task'), null);
  assert.equal(resolveFolderTask(data.projectTasks, folderA.id, roomA.id, '')?.id, taskA.id);
  assert.equal(resolveFolderTask(data.projectTasks, folderA.id, roomA.id, taskA.id.slice(0, 8))?.id, taskA.id);

  // Off policy blocks everything.
  const offRes = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'off', action: { op: 'add', title: 'Nope' } });
  assert.equal(offRes.skipped, true);
  assert.equal(todoAgentInstructions({ policy: 'off', hasMcp: true }), '');

  // Hybrid policy: add & note auto-apply; done stays pending.
  const seenKeys = new Set();
  const addRes = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'hybrid', action: { op: 'add', title: 'Add tests', notes: 'Edge cases' }, seenKeys });
  assert.equal(addRes.applied, true);
  assert.equal(addRes.update.status, 'applied');
  assert.equal(data.projectTasks.some(t => t.id === addRes.task.id), true);

  // Duplicate add in same turn is skipped.
  const dupRes = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'hybrid', action: { op: 'add', title: 'Add tests' }, seenKeys });
  assert.equal(dupRes.skipped, true);

  const noteRes = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'hybrid', action: { op: 'note', taskRef: '', note: 'Verified token refresh' }, seenKeys });
  assert.equal(noteRes.applied, true);
  assert.match(taskA.notes, /Initial\n• Verified token refresh/);

  const doneRes = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'hybrid', action: { op: 'done', taskRef: '', reason: 'Green CI' }, seenKeys });
  assert.equal(doneRes.pending, true);
  assert.equal(doneRes.update.status, 'pending');
  assert.equal(taskA.status, 'needs_you');

  // Suggest policy keeps add pending too.
  const suggestAdd = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'suggest', action: { op: 'add', title: 'Doc update' } });
  assert.equal(suggestAdd.pending, true);

  const msg = { id: 'm1', conversationId: roomA.id, todoUpdates: [addRes.update, noteRes.update, doneRes.update, suggestAdd.update] };

  // Apply all pending proposals (done + suggested add).
  decideTodoUpdate(data, msg, { decision: 'apply_all' });
  assert.equal(doneRes.update.status, 'applied');
  assert.equal(taskA.status, 'done');
  assert.equal(suggestAdd.update.status, 'applied');
  assert.equal(data.projectTasks.some(t => t.title === 'Doc update'), true);

  // Undo each applied change restores exact prior state.
  decideTodoUpdate(data, msg, { updateId: doneRes.update.id, decision: 'undo' });
  assert.equal(taskA.status, 'needs_you');
  assert.equal(doneRes.update.status, 'undone');

  decideTodoUpdate(data, msg, { updateId: noteRes.update.id, decision: 'undo' });
  assert.equal(taskA.notes, 'Initial');
  assert.equal(noteRes.update.status, 'undone');

  decideTodoUpdate(data, msg, { updateId: addRes.update.id, decision: 'undo' });
  assert.equal(data.projectTasks.some(t => t.id === addRes.task.id), false);
  assert.equal(addRes.update.status, 'undone');

  // Auto policy applies done immediately.
  const autoDone = processAgentTodoAction(data, { folderId: folderA.id, roomId: roomA.id, policy: 'auto', action: { op: 'done', taskRef: '' } });
  assert.equal(autoDone.applied, true);
  assert.equal(taskA.status, 'done');
});

test('codexTodoConfig and claudeSdkOptions attach convoke_todos only for valid loopback URLs', () => {
  const validUrl = 'http://127.0.0.1:3788/mcp/todos/0123456789abcdef';
  const codexCfg = codexTodoConfig({ url: validUrl });
  assert.equal(codexCfg[`mcp_servers.${TODO_MCP_SERVER}.url`], validUrl);
  assert.equal(codexCfg[`mcp_servers.${TODO_MCP_SERVER}.default_tools_approval_mode`], 'approve');
  assert.deepEqual(codexTodoConfig({ url: 'https://evil.example/mcp/todos/abc' }), {});

  const claudeOpts = claudeSdkOptions({
    cwd: process.cwd(),
    systemPrompt: 'Hi',
    runtime: { id: 'claude', webSearch: false },
    todoMcp: { url: validUrl },
  });
  assert.equal(claudeOpts.mcpServers[TODO_MCP_SERVER]?.url, validUrl);
  for (const toolId of TODO_MCP_TOOL_IDS) {
    assert.ok(claudeOpts.allowedTools.includes(toolId), `expected ${toolId} in allowedTools`);
  }

  const rejectedOpts = claudeSdkOptions({
    cwd: process.cwd(),
    systemPrompt: 'Hi',
    runtime: { id: 'claude', webSearch: false },
    todoMcp: { url: 'http://example.com/mcp/todos/0123456789abcdef' },
  });
  assert.equal(rejectedOpts.mcpServers[TODO_MCP_SERVER], undefined);
});

test('Hybrid MCP broker + reply directives + settings + apply/undo HTTP workflow works end-to-end', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-todo-agent-e2e-'));
  const store = new Store(path.join(dir, 'state.json'));
  const folder = newFolder(store.data, 'Convoke');
  const existing = createProjectTask(store.data, { folderId: folder.id, title: 'Ship hybrid TODOs', notes: 'Phase 3' });
  const room = newConversation(store.data, 'Phase 3 chat', { folderId: folder.id });
  updateProjectTask(store.data, existing.id, { conversationId: room.id, status: 'needs_you' });
  store.save();

  let receivedTodoUrl = null;
  let mcpListResult = null;
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({
      runtimes: [
        { id: 'codex', name: 'Codex', enabled: true, executablePath: process.execPath },
      ],
    }),
    runLocalAgentImpl: async ({ runtime, todoMcp }) => {
      receivedTodoUrl = todoMcp?.url || null;
      if (receivedTodoUrl) {
        const initRes = await fetch(receivedTodoUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        assert.equal(initRes.status, 200);
        const toolsRes = await (await fetch(receivedTodoUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        })).json();
        assert.equal(toolsRes.result.tools.length, 4);

        const listRes = await (await fetch(receivedTodoUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'todo_list', arguments: {} } }),
        })).json();
        mcpListResult = listRes.result.content[0].text;

        const addRes = await (await fetch(receivedTodoUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'todo_add', arguments: { title: 'Add E2E coverage', notes: 'MCP + directives' } },
          }),
        })).json();
        assert.match(addRes.result.content[0].text, /Added TODO/);
      }
      return {
        runtimeId: runtime.id,
        content: [
          'Finished wiring hybrid updates.',
          '<!--todo add="Add E2E coverage"-->',
          '<!--todo note="Wired MCP and fallback parser"-->',
          '<!--todo done reason="All checks pass"-->',
          '<!--avatar look=cheer say="Shipped!"-->',
        ].join('\n'),
      };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${app.address().port}`;
  const api = (url, method = 'GET', body) => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  // Validate policy endpoint.
  const badPolicy = await api('/api/settings/task-agent-policy', 'PUT', { policy: 'bogus' });
  assert.equal(badPolicy.status, 400);
  const okPolicy = await api('/api/settings/task-agent-policy', 'PUT', { policy: 'hybrid' });
  assert.equal(okPolicy.status, 200);
  assert.equal((await okPolicy.json()).taskAgentPolicy, 'hybrid');

  // Send message in folder chat; triggers live MCP call + trailing directive fallback.
  const msgRes = await api(`/api/conversations/${room.id}/messages`, 'POST', { mode: 'ask', runtimeId: 'codex', body: 'Finish phase 3' });
  assert.equal(msgRes.status, 200);
  const { state } = await msgRes.json();

  assert.ok(receivedTodoUrl, 'expected per-turn todoMcp URL');
  assert.match(mcpListResult, /Ship hybrid TODOs/);

  // Per-turn MCP URL is closed after the turn ends.
  const staleRes = await fetch(receivedTodoUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }),
  });
  assert.equal(staleRes.status, 404);

  const reply = state.messages.findLast(m => m.conversationId === room.id && m.senderId === 'local:codex');
  assert.equal(reply.body, 'Finished wiring hybrid updates.');
  assert.equal(reply.todoUpdates.length, 3); // duplicate directive add was deduped against MCP add
  assert.deepEqual(reply.todoUpdates.map(u => [u.op, u.status, u.channel]), [
    ['add', 'applied', 'mcp'],
    ['note', 'applied', 'directive'],
    ['done', 'pending', 'directive'],
  ]);

  // Existing task is still open until user confirms the pending done proposal.
  const beforeApply = state.projectTasks.find(item => item.id === existing.id);
  assert.notEqual(beforeApply.status, 'done');
  assert.match(beforeApply.notes, /Wired MCP and fallback parser/);
  assert.equal(state.projectTasks.filter(item => item.title === 'Add E2E coverage').length, 1);

  // Confirm pending done proposal via HTTP endpoint.
  const doneUpdate = reply.todoUpdates.find(u => u.op === 'done');
  const applyRes = await api(`/api/conversations/${room.id}/messages/${reply.id}/todo-updates`, 'POST', {
    updateId: doneUpdate.id,
    decision: 'apply',
  });
  assert.equal(applyRes.status, 200);
  const afterApply = (await applyRes.json()).state;
  assert.equal(afterApply.projectTasks.find(item => item.id === existing.id).status, 'done');

  // Undo the MCP-created task via HTTP endpoint.
  const addUpdate = reply.todoUpdates.find(u => u.op === 'add');
  const undoRes = await api(`/api/conversations/${room.id}/messages/${reply.id}/todo-updates`, 'POST', {
    updateId: addUpdate.id,
    decision: 'undo',
  });
  assert.equal(undoRes.status, 200);
  const afterUndo = (await undoRes.json()).state;
  assert.equal(afterUndo.projectTasks.some(item => item.title === 'Add E2E coverage'), false);
});
