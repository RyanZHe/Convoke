import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store, addMessage, newConversation, newFolder } from '../src/core.js';
import { createFeature, decideFeature } from '../src/features.js';
import { createApp } from '../src/server.js';

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

function makeRepo() {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-e2e-repo-')));
  gitIn(repo, 'init', '-q', '-b', 'main');
  gitIn(repo, 'config', 'user.name', 'Test Owner');
  gitIn(repo, 'config', 'user.email', 'owner@example.test');
  fs.writeFileSync(path.join(repo, 'tasks.js'), `export function lastActiveTask(tasks) {
  return null;
}
`);
  fs.writeFileSync(path.join(repo, 'test.mjs'), `import assert from 'node:assert/strict';
import { lastActiveTask } from './tasks.js';

const sample = [
  { id: 't1', title: 'Write spec', status: 'done', updatedAt: '2026-12-01T10:00:00Z' },
  { id: 't2', title: 'Build widget', status: 'running', updatedAt: '2026-12-01T11:00:00Z' },
  { id: 't3', title: 'Ship build', status: 'done', updatedAt: '2026-12-01T12:00:00Z' },
];
const active = lastActiveTask(sample);
assert.equal(active?.id, 't2', 'should return the latest unfinished task, not a completed one');
assert.equal(lastActiveTask([{ id: 't1', title: 'Done', status: 'done', updatedAt: '2026-12-01T12:00:00Z' }]), null, 'completed tasks must not remain displayed as active');
console.log('REGRESSION_SUITE_OK');
`);
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'Initial repo with test suite');
  return repo;
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('first end-to-end acceptance test: discover -> scope & prioritize -> implement -> restart -> test -> fix -> retest -> evidence', async t => {
  const repo = makeRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-lifecycle-e2e-'));
  const filename = path.join(dir, 'state.json');

  // 1. Seed two feedback messages asking to resume unfinished work, plus a second deferred proposal.
  const seed = new Store(filename);
  const folder = newFolder(seed.data, 'Convoke App');
  const chat1 = newConversation(seed.data, 'Morning session', { folderId: folder.id });
  chat1.project = { path: repo, access: 'ask' };
  const msg1 = addMessage(seed.data, chat1.id, 'you', 'When I reopen the app I lose track of my unfinished task and want to resume it quickly.');
  const chat2 = newConversation(seed.data, 'Afternoon session', { folderId: folder.id });
  chat2.project = { path: repo, access: 'ask' };
  const msg2 = addMessage(seed.data, chat2.id, 'you', 'Hard to pick up unfinished work after restarting — please let me resume where I left off.');

  const deferredProp = createFeature(seed.data, {
    folderId: folder.id,
    title: 'Export activity log',
    problem: 'Hard to share logs.',
    scope: 'Export logs as CSV.',
    criteria: ['Downloads a CSV file.'],
  });
  decideFeature(seed.data, deferredProp.id, { action: 'defer', revision: deferredProp.revision, note: 'Later' });
  seed.save();

  const token = 'e2e-host-token';
  const verifyGate = deferred();
  const verifyArrived = deferred();
  let testerPasses = 0;
  let repaired = false;

  const stubAgent = async options => {
    const [system, user] = options.messages.map(m => m.content);

    // Discovery friction scan
    if (system.includes('product discovery') || system.includes('repeated user friction')) {
      return {
        content: JSON.stringify({
          proposals: [{
            title: 'Resume unfinished work',
            problem_key: 'resume-unfinished-work',
            problem: 'Users lose track of unfinished tasks after reopening the app.',
            affected_users: 'Returning project owners',
            scope: 'Show a resume banner with the last unfinished task and open chats.',
            exclusions: 'Do not auto-start agents.',
            success_measure: 'Users click resume within 10 seconds of launch.',
            effort: 'small',
            acceptance_criteria: [
              'Project page shows the last active task.',
              'Completing a task removes it from the active display.',
            ],
            observations: [`msg:${msg1.id}`, `msg:${msg2.id}`],
          }],
        }),
      };
    }

    // Planner
    if (system.includes('You are the planner for one approved feature')) {
      return {
        content: JSON.stringify({
          tasks: [
            { key: 'T1', title: 'Implement lastActiveTask selector', details: 'Return the latest task from tasks.js.', criteria: ['AC-1', 'AC-2'], after: [] },
          ],
          test_plan: [
            { criterion: 'AC-1', check: 'Run node test.mjs and verify lastActiveTask returns the running task.' },
            { criterion: 'AC-2', check: 'Complete the task and verify lastActiveTask does not display it as active.' },
          ],
        }),
      };
    }

    // Worker: initial implementation has a bug (returns the last task even when completed!).
    if (system.includes('You are implementing one task of an approved feature')) {
      fs.writeFileSync(path.join(options.project.path, 'tasks.js'), `export function lastActiveTask(tasks) {
  return [...tasks].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] || null;
}
`);
      return { content: 'Implemented lastActiveTask sorted by updatedAt.\nTASK_STATUS: done' };
    }

    // Worker repair: filters out completed tasks.
    if (system.includes('You are fixing bugs found during independent testing')) {
      repaired = true;
      assert.match(user, /BUG-1/);
      fs.writeFileSync(path.join(options.project.path, 'tasks.js'), `export function lastActiveTask(tasks) {
  return tasks.filter(task => task.status !== 'done').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] || null;
}
`);
      return { content: 'Filtered completed tasks out of lastActiveTask.\nTASK_STATUS: done' };
    }

    // Tester: fresh clean checkout + real `node test.mjs` output.
    if (system.includes('You are the independent tester for one approved feature')) {
      testerPasses += 1;
      if (testerPasses === 1) {
        verifyArrived.resolve();
        await verifyGate.promise;
        // On pass 1 (after restart!), real `node test.mjs` ran and failed!
        assert.match(user, /Status: failed/);
        assert.match(user, /should return the latest unfinished task/);
        return {
          content: JSON.stringify({
            classification: 'product_failure',
            summary: 'Completing a task still leaves it displayed as active.',
            criteria: [
              { criterion: 'AC-1', status: 'passed', steps: ['Seed active task', 'Call lastActiveTask'], expected: 'Returns active task', actual: 'Returns latest task' },
              { criterion: 'AC-2', status: 'failed', steps: ['Complete a task with newer timestamp', 'Call lastActiveTask'], expected: 'Completed task is not displayed as active', actual: 'Completed task t3 is still displayed as active', excerpt: 'AssertionError: should return the latest unfinished task, not a completed one' },
            ],
            bugs: [{
              title: 'Completing a task still leaves it displayed as active',
              severity: 'blocker',
              criterion: 'AC-2',
              steps: ['Complete task t3 after t2', 'Run node test.mjs'],
              expected: 'lastActiveTask returns t2 (or null if all done)',
              actual: 'lastActiveTask returns completed task t3',
              excerpt: 'should return the latest unfinished task, not a completed one',
            }],
          }),
        };
      }
      // Retest on the fixing commit: real `node test.mjs` passed!
      assert.match(user, /Status: passed/);
      assert.match(user, /REGRESSION_SUITE_OK/);
      assert.match(user, /BUG-1/);
      return {
        content: JSON.stringify({
          classification: 'pass',
          summary: 'Bug fixed and regression suite passed.',
          criteria: [
            { criterion: 'AC-1', status: 'passed', steps: ['Run node test.mjs'], expected: 'Returns latest unfinished task t2', actual: 'Returns t2', excerpt: 'REGRESSION_SUITE_OK' },
            { criterion: 'AC-2', status: 'passed', steps: ['Complete all tasks', 'Run node test.mjs'], expected: 'Completed task is hidden', actual: 'Returns null when all tasks are done', excerpt: 'REGRESSION_SUITE_OK' },
          ],
          bug_retests: [{ bug: 'BUG-1', status: 'passed', actual: 'Completed task t3 is no longer returned as active', excerpt: 'REGRESSION_SUITE_OK' }],
        }),
      };
    }

    throw new Error('Unexpected agent call: ' + system);
  };

  const claude = { id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath };
  const start = store => createApp({
    store,
    // The approved check runs `node` through /bin/sh, which needs PATH to find it on macOS.
    env: { DATA_FILE: filename, PATH: process.env.PATH },
    accessToken: token,
    detectRuntimesImpl: async () => ({ runtimes: [claude] }),
    runLocalAgentImpl: stubAgent,
  });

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

  const api = async (url, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': token },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 600; i++) {
      const { body } = await api('/api/state');
      if (predicate(body)) return body;
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const restart = async () => {
    const snapshot = fs.readFileSync(filename);
    await new Promise(resolve => app.close(resolve));
    fs.writeFileSync(filename, snapshot);
    app = start(new Store(filename));
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  };

  // Step 1: Configure discovery on folder chats and run discovery -> one proposal citing both messages.
  assert.equal((await api(`/api/folders/${folder.id}/discovery`, 'PUT', {
    revision: 0,
    sources: { chats: true, file: null },
    lenses: ['friction'],
    runtimeId: 'claude',
    schedule: { enabled: false, everyHours: 24 },
  })).status, 200);
  assert.equal((await api(`/api/folders/${folder.id}/discovery/runs`, 'POST', {})).status, 202);
  let current = await waitFor(s => s.featureDiscovery?.[folder.id]?.runs?.[0]?.status === 'done', 'discovery to finish');
  const discovered = current.features.find(f => f.title === 'Resume unfinished work');
  assert.ok(discovered, 'discovered one proposal');
  assert.deepEqual(discovered.sources.map(s => s.observationId).sort(), [`msg:${msg1.id}`, `msg:${msg2.id}`].sort());

  // Step 2: Owner narrows scope to "show the last active task", accepts it, and places it first.
  const narrowed = await api(`/api/features/${discovered.id}`, 'PATCH', {
    revision: discovered.revision,
    scope: 'Show the last active task.',
  });
  assert.equal(narrowed.status, 200);
  const accepted = await api(`/api/features/${discovered.id}/decision`, 'POST', {
    action: 'accept',
    revision: narrowed.body.feature.revision,
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body.state.featureRoadmaps[folder.id].order, [discovered.id]);

  // Step 3: Headless runtime plans and implements; restart right between implementation and testing!
  assert.equal((await api(`/api/folders/${folder.id}/execution`, 'PUT', {
    revision: 0,
    enabled: true,
    repository: repo,
    runtimeId: 'claude',
    maxRepairs: 3,
    checks: ['node test.mjs'],
  })).status, 200);

  // Wait until implementation finishes and the first verification turn enters, then restart the runtime!
  await verifyArrived.promise;
  // Reset testerPasses so the post-restart fresh verification runs pass 1 cleanly without blocking.
  testerPasses = 0;
  verifyGate.resolve();
  await restart();

  // Step 4: After restart, tester finds the bug, worker fixes it, tester reruns reproduction + real regression suite.
  current = await waitFor(s => s.features.find(f => f.id === discovered.id)?.execution?.status === 'done', 'feature to become ready for delivery');
  assert.equal(repaired, true);

  // Step 5: Reopen Feature Detail data after another restart — verify complete evidence & untouched deferred proposal.
  await restart();
  const { body: finalState } = await api('/api/state');
  const finalFeature = finalState.features.find(f => f.id === discovered.id);
  const finalDeferred = finalState.features.find(f => f.id === deferredProp.id);

  assert.equal(finalFeature.scope, 'Show the last active task.');
  assert.equal(finalFeature.stage, 'ready');
  assert.equal(finalFeature.execution.status, 'done');
  assert.equal(finalFeature.execution.bugs.length, 1);
  const [bug] = finalFeature.execution.bugs;
  assert.equal(bug.key, 'BUG-1');
  assert.equal(bug.status, 'verified');
  assert.match(bug.title, /displayed as active/);
  assert.ok(bug.foundAtCommit && bug.fixCommit && bug.verifiedAtCommit);
  assert.notEqual(bug.foundAtCommit, bug.fixCommit);
  assert.equal(bug.fixCommit, finalFeature.execution.candidateCommit);

  // Original failing check & criterion results plus fresh passing results on the fixing commit are all persisted.
  assert.ok(finalFeature.execution.checkResults.some(r => r.commit === bug.foundAtCommit && r.status === 'failed'));
  assert.ok(finalFeature.execution.checkResults.some(r => r.commit === bug.fixCommit && r.status === 'passed' && r.excerpt.includes('REGRESSION_SUITE_OK')));
  assert.ok(finalFeature.execution.criterionResults.some(r => r.commit === bug.foundAtCommit && r.criterionId === 'AC-2' && r.status === 'failed'));
  assert.ok(finalFeature.execution.criterionResults.some(r => r.commit === bug.fixCommit && r.criterionId === 'AC-1' && r.status === 'passed'));
  assert.ok(finalFeature.execution.criterionResults.some(r => r.commit === bug.fixCommit && r.criterionId === 'AC-2' && r.status === 'passed'));

  // Worktree diff includes the fixing commit and code change.
  const diffRes = await api(`/api/features/${discovered.id}/execution/diff`);
  assert.equal(diffRes.status, 200);
  assert.equal(diffRes.body.diff.commit, bug.fixCommit);
  assert.match(diffRes.body.diff.diff, /task\.status !== 'done'/);
  assert.ok(diffRes.body.diff.commits.some(c => c.sha === bug.fixCommit));

  // The deferred proposal consumed zero implementation time.
  assert.equal(finalDeferred.decision, 'deferred');
  assert.equal(finalDeferred.stage, null);
  assert.equal(finalDeferred.execution, undefined);
  assert.equal(finalState.projectTasks.filter(task => task.featureId === deferredProp.id).length, 0);
});
