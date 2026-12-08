import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../src/core.js';
import {
  createTeammate,
  readRunLineage,
  readTeammateDraft,
  readTeammateFile,
  teammatesRoot,
} from '../src/teammates.js';
import { buildBrief } from '../src/teammate-decisions.js';
import { createTeammateRunner, resolveRuntimeForStep } from '../src/teammate-runner.js';

const RUNTIMES = [
  { id: 'codex', name: 'Codex', enabled: true, installed: true, transport: 'native' },
  { id: 'claude', name: 'Claude', enabled: true, installed: true, transport: 'native' },
  { id: 'opencode-go', name: 'OpenCode Go', enabled: true, installed: true, transport: 'native' },
];

test('FIFO queue serializes runs per teammate and routes multi-provider observe + draft steps', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-runner-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate } = createTeammate(store.data, root, {
      name: 'Release Scout',
      summary: 'Drafts release notes.',
      instruction: 'Check commits and draft release notes.',
      repoPath: dir,
      routing: {
        defaultRuntimeId: 'codex',
        stepOverrides: { observe: 'codex', draft: 'claude' },
        executionMode: 'api-or-pty',
      },
    });
    store.save();

    const callOrder = [];
    let inFlight = 0;
    let maxConcurrentSeen = 0;
    const events = [];

    const runner = createTeammateRunner({
      store,
      root,
      env: { ANTHROPIC_API_KEY: 'test-key' },
      detectRuntimes: async () => ({ runtimes: RUNTIMES }),
      runGitImpl: async (_repo, args) => args[0] === 'rev-parse' ? '3b45c83' : '3b45c83 Add Today Brief',
      onEvent: (name, payload) => events.push({ name, payload }),
      run: async options => {
        inFlight++;
        maxConcurrentSeen = Math.max(maxConcurrentSeen, inFlight);
        callOrder.push({ turnId: options.turnId, runtimeId: options.runtime.id, unattended: options.unattended, purpose: options.purpose });
        // Verify SOUL/RULES/MEMORY are injected in system prompt.
        const sys = options.messages[0].content;
        assert.match(sys, /=== SOUL\.md ===/);
        assert.match(sys, /=== RULES\.md ===/);
        assert.match(sys, /=== MEMORY\.md ===/);

        await new Promise(resolve => setTimeout(resolve, 15));
        inFlight--;

        if (options.turnId.endsWith(':observe')) {
          return { content: 'Found 1 user-visible commit: 3b45c83 Add Today Brief.', usage: { input_tokens: 100, output_tokens: 50 } };
        }
        return {
          content: '```convoke-teammate\n' + JSON.stringify({
            summary: 'Drafted notes for v0.2.4',
            noChanges: false,
            draft: { filename: 'v0.2.4.md', content: '# v0.2.4\n- Added Today Brief' },
            memoryUpdate: 'Checked up to commit 3b45c83.',
            proposedAction: {
              actionType: 'github.release.publish',
              destination: 'github.com/convoke/convoke/releases (v0.2.4)',
              title: 'Publish v0.2.4 release notes?',
              question: 'Ready to publish v0.2.4?',
            },
          }) + '\n```',
          usage: { input_tokens: 200, output_tokens: 120 },
        };
      },
    });

    const first = runner.enqueueRun(teammate.id, { triggerReason: 'manual' });
    const second = runner.enqueueRun(teammate.id, { triggerReason: 'manual', instruction: 'Second queued check' });
    const [r1, r2] = await Promise.all([first.promise, second.promise]);

    assert.equal(maxConcurrentSeen, 1, 'FIFO queue must never overlap runs for the same teammate');
    assert.equal(r1.status, 'waiting_decision');
    assert.deepEqual(r1.providersUsed, ['codex', 'claude']);
    assert.equal(r1.checkpoint.lastCommitSha, '3b45c83');
    assert.deepEqual(r1.artifactPaths, ['drafts/v0.2.4.md']);
    assert.equal(r1.decisionIds.length, 1);
    assert.equal(readTeammateDraft(root, teammate.id, 'drafts/v0.2.4.md'), '# v0.2.4\n- Added Today Brief');
    assert.match(readTeammateFile(root, teammate.id, 'MEMORY.md'), /Checked up to commit 3b45c83/);

    // Verify all calls passed unattended: true and purpose: 'teammate'.
    assert.ok(callOrder.every(call => call.unattended === true && call.purpose === 'teammate'));
    // First run's observe+draft ran strictly before second run's observe+draft.
    assert.ok(callOrder[0].turnId.includes(r1.id) && callOrder[1].turnId.includes(r1.id));
    assert.ok(callOrder[2].turnId.includes(r2.id));

    const lineage = readRunLineage(root, teammate.id, r1.id);
    assert.ok(lineage.length >= 5, 'lineage records git.log, observe, draft, draft.write, memory.update, decision pause');
    assert.ok(events.some(e => e.name === 'decision:created'));
    assert.ok(events.some(e => e.name === 'brief:updated'));
    runner.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('quiet-skip stays silent in Brief, budgets stop cleanly, and restart recovery marks interrupted without re-running', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-runner-quiet-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate, assignment } = createTeammate(store.data, root, {
      name: 'Quiet Watcher',
      instruction: 'Check for changes and stay quiet if none.',
      trigger: { kind: 'interval', everyMinutes: 30 },
      quietIfNoChange: true,
      budget: { maxTokensPerRun: 1000, maxStepsPerRun: 10, maxConcurrentRuns: 1 },
      routing: { defaultRuntimeId: 'codex' },
    });

    // Make assignment overdue to test dispatchDue + misfire coalescing.
    assignment.nextAt = new Date(Date.now() - 60_000).toISOString();
    store.save();

    let mode = 'quiet';
    const runner = createTeammateRunner({
      store,
      root,
      detectRuntimes: async () => ({ runtimes: RUNTIMES }),
      run: async () => {
        if (mode === 'quiet') {
          return {
            content: JSON.stringify({ summary: 'No user-visible commits.', noChanges: true }),
            usage: { input_tokens: 50, output_tokens: 20 },
          };
        }
        return {
          content: JSON.stringify({ summary: 'Huge response', noChanges: false }),
          usage: { input_tokens: 900, output_tokens: 300 },
        };
      },
    });

    const launched = runner.dispatchDue(Date.now());
    assert.equal(launched.length, 1);
    assert.equal(runner.dispatchDue(Date.now()).length, 0, 'misfire coalescing dispatches only once');

    // Wait for quiet run to finish.
    await new Promise(resolve => setTimeout(resolve, 60));
    const quietRun = store.data.teammateRuns.find(r => r.id === launched[0].id);
    assert.equal(quietRun.quiet, true);
    assert.equal(quietRun.status, 'completed');
    assert.equal(teammate.status, 'idle');

    const brief = buildBrief(store.data);
    assert.equal(brief.counts.totalActionable, 0);
    assert.equal(brief.quietSummary.count, 1);

    // Budget cap enforcement.
    mode = 'huge';
    const overBudget = await runner.enqueueRun(teammate.id, { triggerReason: 'manual' }).promise;
    assert.equal(overBudget.status, 'budget_exceeded');

    // Crash/restart reconciliation: simulate a mid-run crash persisted in state.json.
    store.data.teammateRuns.push({
      id: 'run_crashed_01',
      teammateId: teammate.id,
      assignmentId: assignment.id,
      triggerReason: 'cron',
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      summary: '',
      quiet: false,
      checkpoint: { stepIndex: 2, lastCommitSha: 'abc1234' },
      providersUsed: ['codex'],
      artifactPaths: ['drafts/partial.md'],
      decisionIds: [],
      lineageCount: 2,
    });
    store.save();

    const recovered = runner.recover();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, 'run_crashed_01');
    assert.equal(recovered[0].status, 'interrupted');
    assert.equal(recovered[0].checkpoint.lastCommitSha, 'abc1234');
    assert.equal(buildBrief(store.data).interruptedRuns.length, 1);

    // Provider TOS guardrail: api-only mode blocks native Claude without API key; api-or-pty falls back to CLI.
    assert.throws(
      () => resolveRuntimeForStep(RUNTIMES, { routing: { defaultRuntimeId: 'claude', executionMode: 'api' } }, 'draft', {}),
      /ANTHROPIC_API_KEY/,
    );
    const cliFallback = resolveRuntimeForStep(RUNTIMES, { routing: { defaultRuntimeId: 'claude', executionMode: 'api-or-pty' } }, 'draft', {});
    assert.equal(cliFallback.transport, 'cli');

    runner.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
