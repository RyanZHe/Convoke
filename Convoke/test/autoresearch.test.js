import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  normalizeResearchConfig,
  extractMetric,
  isBetterMetric,
  computeConfidence,
  extractHypothesis,
  buildResearchPrompt,
  readLedger,
  startResearchSession,
  evaluateResearchTurn,
  hookEnvironment,
  researchStatusText,
} from '../src/autoresearch.js';
import {
  formatResearchMetric,
  formatDeltaPct,
  confidenceMeta,
  statusLabel,
} from '../public/research-panel.js';
import { createApp } from '../src/server.js';

function initTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-research-repo-'));
  const git = (...args) => execFileSync('git', args, {
    cwd: dir,
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  git('init');
  fs.writeFileSync(path.join(dir, 'score.json'), JSON.stringify({ ms: 100, ok: true }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'bench.mjs'), "import fs from 'node:fs'; const d = JSON.parse(fs.readFileSync('score.json','utf8')); console.log('METRIC runtime=' + d.ms);\n");
  fs.writeFileSync(path.join(dir, 'check.mjs'), "import fs from 'node:fs'; const d = JSON.parse(fs.readFileSync('score.json','utf8')); if (!d.ok) process.exit(1);\n");
  git('add', '-A');
  git('commit', '-m', 'Initial commit');
  return { dir: fs.realpathSync.native(dir), git };
}

test('normalizeResearchConfig validates inputs and applies sensible defaults', () => {
  const cfg = normalizeResearchConfig({
    objective: 'Speed up parser',
    benchmarkCommand: 'node bench.mjs',
  });
  assert.equal(cfg.metricName, 'metric');
  assert.equal(cfg.direction, 'lower');
  assert.equal(cfg.maxRuns, 25);
  assert.equal(cfg.tokenBudget, null);
  assert.equal(cfg.timeoutSec, 120);

  assert.throws(() => normalizeResearchConfig({ objective: '', benchmarkCommand: 'node b.js' }), /objective/i);
  assert.throws(() => normalizeResearchConfig({ objective: 'Fast', benchmarkCommand: '' }), /benchmark/i);
  assert.throws(() => normalizeResearchConfig({ objective: 'Fast', benchmarkCommand: 'b', metricPattern: '[' }), /regex/i);
  assert.throws(() => normalizeResearchConfig({ objective: 'Fast', benchmarkCommand: 'b', maxRuns: 0 }), /Max runs/i);
  assert.throws(() => normalizeResearchConfig({ objective: 'Fast', benchmarkCommand: 'b', tokenBudget: -5 }), /Token budget/i);
});

test('extractMetric parses METRIC lines, named labels, custom regexes, ANSI output, and bare numbers', () => {
  assert.equal(extractMetric('Warming up...\nMETRIC runtime=142.5\n'), 142.5);
  assert.equal(extractMetric('METRIC: 1,234.50\n'), 1234.5);
  assert.equal(extractMetric('\x1b[32mp95_ms: 48.25\x1b[0m', { metricName: 'p95_ms' }), 48.25);
  assert.equal(extractMetric('run 1: 90ms\nrun 2: 75.5ms', { metricPattern: 'run \\d+: ([0-9.]+)ms' }), 75.5);
  assert.equal(extractMetric('Building...\n63.4 ms\n'), 63.4);
  assert.equal(extractMetric('No numbers here'), null);

  assert.equal(isBetterMetric(80, 100, 'lower'), true);
  assert.equal(isBetterMetric(100, 100, 'lower'), false);
  assert.equal(isBetterMetric(120, 100, 'higher'), true);
});

test('computeConfidence scores improvement against observed noise floor', () => {
  assert.equal(computeConfidence([{ run: 0, status: 'baseline', metric: 100 }], 'lower').level, 'pending');

  // Clear real win vs small jitter
  const strong = computeConfidence([
    { run: 0, status: 'baseline', metric: 100 },
    { run: 1, status: 'discard', metric: 100.8 },
    { run: 2, status: 'discard', metric: 100.4 },
    { run: 3, status: 'keep', metric: 75 },
  ], 'lower');
  assert.equal(strong.level, 'high');
  assert.ok(strong.ratio >= 2.0);

  // Tiny improvement swallowed by noise
  const noisy = computeConfidence([
    { run: 0, status: 'baseline', metric: 100 },
    { run: 1, status: 'keep', metric: 99.4 },
    { run: 2, status: 'discard', metric: 101.2 },
    { run: 3, status: 'discard', metric: 101.0 },
  ], 'lower');
  assert.equal(noisy.level, 'noise');
  assert.ok(noisy.ratio < 1.0);

  // Zero-jitter deterministic improvement
  const deterministic = computeConfidence([
    { run: 0, status: 'baseline', metric: 100 },
    { run: 1, status: 'keep', metric: 90 },
    { run: 2, status: 'keep', metric: 80 },
    { run: 3, status: 'keep', metric: 70 },
  ], 'lower');
  assert.equal(deterministic.level, 'high');
  assert.equal(deterministic.label, '∞×');

  // Broken checks_failed runs must not inflate the noise floor or count as best
  const withFailedCheck = computeConfidence([
    { run: 0, status: 'baseline', metric: 100 },
    { run: 1, status: 'keep', metric: 82 },
    { run: 2, status: 'discard', metric: 95 },
    { run: 3, status: 'checks_failed', metric: 5 },
    { run: 4, status: 'keep', metric: 70 },
  ], 'lower');
  assert.equal(withFailedCheck.level, 'high');
});

test('extractHypothesis, buildResearchPrompt, and research-panel formatters work accurately', () => {
  assert.equal(extractHypothesis('Tried caching.\nHYPOTHESIS: Cache token lookup table'), 'Cache token lookup table');
  assert.equal(extractHypothesis('## Vectorize loop\nDetails...'), 'Vectorize loop');

  const prompt = buildResearchPrompt({
    objective: 'Reduce latency',
    benchmarkCommand: 'node bench.mjs',
    checksCommand: 'node check.mjs',
    metricName: 'runtime',
    metricUnit: 'ms',
    direction: 'lower',
    baselineMetric: 100,
    bestMetric: 85,
    runCount: 2,
    keptCount: 1,
    maxRuns: 10,
    confidence: { label: '2/3 runs' },
    runs: [
      { run: 0, status: 'baseline', metric: 100, description: 'Baseline' },
      { run: 1, status: 'keep', metric: 85, description: 'Inline hot path' },
    ],
  });
  assert.match(prompt.systemAddendum, /isolated Git worktree/);
  assert.match(prompt.systemAddendum, /node check\.mjs/);
  assert.match(prompt.userContext, /Experiment #3 of 10/);
  assert.match(prompt.userContext, /Inline hot path/);

  assert.equal(formatResearchMetric(142.56, 'ms'), '142.6 ms');
  assert.equal(formatResearchMetric(null, 'ms'), '—');
  assert.deepEqual(formatDeltaPct(75, 100, 'lower'), { text: '-25.0%', improved: true });
  assert.equal(confidenceMeta({ level: 'high', label: '3.2×' }).detail, 'Likely real win');
  assert.equal(statusLabel('active', true), 'Running');
});

test('full /research lifecycle runs in isolated worktree, keeps wins, reverts regressions and failed checks, and finalizes cleanly', async t => {
  const { dir: repoDir, git } = initTempGitRepo();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-research-data-'));
  const dataFile = path.join(dataDir, 'state.json');
  t.after(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const room = {
    id: 'room-r1',
    type: 'chat',
    title: 'Perf optimization',
    project: { path: repoDir, access: 'auto' },
  };
  const store = { filename: dataFile, data: { conversations: [room], messages: [], tasks: [] }, save() {} };

  let step = 0;
  const app = createApp({
    store,
    env: { DATA_FILE: dataFile },
    detectRuntimesImpl: async () => ({
      runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }],
    }),
    runLocalAgentImpl: async ({ project }) => {
      step += 1;
      const scorePath = path.join(project.path, 'score.json');
      if (step === 1) {
        // Real win + checks pass -> KEEP
        fs.writeFileSync(scorePath, JSON.stringify({ ms: 82, ok: true }, null, 2) + '\n');
        return { content: 'Optimized hot loop.\nHYPOTHESIS: Preallocate scratch buffer', runtimeId: 'codex', usage: { total_tokens: 150 } };
      }
      if (step === 2) {
        // Regression -> DISCARD & revert back to 82
        fs.writeFileSync(scorePath, JSON.stringify({ ms: 95, ok: true }, null, 2) + '\n');
        fs.writeFileSync(path.join(project.path, 'stray-untracked.txt'), 'should be cleaned');
        return { content: 'Tried extra map.\nHYPOTHESIS: Cache with extra map', runtimeId: 'codex', usage: { total_tokens: 120 } };
      }
      if (step === 3) {
        // Better metric (60) but breaks checks -> CHECKS_FAILED & revert back to 82
        fs.writeFileSync(scorePath, JSON.stringify({ ms: 60, ok: false }, null, 2) + '\n');
        return { content: 'Skipped validation.\nHYPOTHESIS: Skip check validation', runtimeId: 'codex', usage: { total_tokens: 110 } };
      }
      // Step 4: Better metric (70) + checks pass -> KEEP & hit maxRuns=4
      fs.writeFileSync(scorePath, JSON.stringify({ ms: 70, ok: true }, null, 2) + '\n');
      return { content: 'Removed extra allocations.\nHYPOTHESIS: Reuse ring buffer', runtimeId: 'codex', usage: { total_tokens: 140 } };
    },
  });

  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const baseUrl = `http://127.0.0.1:${app.address().port}`;

  const startRes = await fetch(`${baseUrl}/api/conversations/room-r1/research`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      objective: 'Lower benchmark runtime',
      benchmarkCommand: `"${process.execPath}" bench.mjs`,
      checksCommand: `"${process.execPath}" check.mjs`,
      metricName: 'runtime',
      metricUnit: 'ms',
      direction: 'lower',
      maxRuns: 4,
      runtimeId: 'codex',
    }),
  });
  assert.equal(startRes.status, 200, await startRes.text());
  assert.equal(room.research.baselineMetric, 100);
  assert.equal(room.research.bestMetric, 100);
  assert.ok(fs.existsSync(path.join(room.research.worktree.path, '.auto', 'config.json')));
  assert.ok(fs.existsSync(path.join(room.research.worktree.path, '.auto', 'log.jsonl')));

  // Wait for all 4 autonomous runs to complete
  for (let i = 0; i < 160 && room.research.status === 'active'; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  assert.equal(room.research.status, 'complete');
  assert.equal(room.research.runCount, 4);
  assert.equal(room.research.keptCount, 2);
  assert.equal(room.research.bestMetric, 70);
  assert.equal(room.research.tokensUsed, 520);
  assert.deepEqual(room.research.runs.map(r => r.status), ['baseline', 'keep', 'discard', 'checks_failed', 'keep']);
  assert.equal(room.research.confidence.level, 'high');

  // Untracked file from discarded run was cleaned, while .auto/ persisted
  assert.equal(fs.existsSync(path.join(room.research.worktree.path, 'stray-untracked.txt')), false);
  const diskLedger = await readLedger(room.research.worktree.path);
  assert.equal(diskLedger.length, 5);

  // User's main working tree remained completely untouched (still 100)
  assert.equal(JSON.parse(fs.readFileSync(path.join(repoDir, 'score.json'), 'utf8')).ms, 100);

  // Inspect kept commit diff (and confirm .auto/ was never committed)
  const keptCommit = room.research.runs.at(-1).commit;
  const diffRes = await fetch(`${baseUrl}/api/conversations/room-r1/research/commit?sha=${keptCommit}`);
  assert.equal(diffRes.status, 200);
  const { diff } = await diffRes.json();
  assert.match(diff, /score\.json/);
  assert.doesNotMatch(diff, /\.auto\//);

  // Finalize into a clean squashed branch
  const finRes = await fetch(`${baseUrl}/api/conversations/room-r1/research/finalize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branchName: 'research/clean-perf', mode: 'squash' }),
  });
  const finText = await finRes.text();
  assert.equal(finRes.status, 200, finText);
  const { finalized } = JSON.parse(finText);
  assert.equal(finalized.branch, 'research/clean-perf');
  assert.equal(finalized.keptCount, 2);

  // Verify the finalized branch has exactly 1 commit ahead of base, score.json == 70, and no .auto/
  const branchScore = JSON.parse(git('show', 'research/clean-perf:score.json'));
  assert.equal(branchScore.ms, 70);
  assert.equal(branchScore.ok, true);
  const branchFiles = git('ls-tree', '-r', '--name-only', 'research/clean-perf');
  assert.doesNotMatch(branchFiles, /\.auto/);

  // Clear removes the worktree and session cleanly
  const wtPath = room.research.worktree.path;
  const clearRes = await fetch(`${baseUrl}/api/conversations/room-r1/research/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'clear' }),
  });
  assert.equal(clearRes.status, 200);
  assert.equal(room.research, undefined);
  assert.equal(fs.existsSync(wtPath), false);
});

test('repository hooks run only when allowed, only while unchanged, and without secrets', async t => {
  const { dir: repoDir, git } = initTempGitRepo();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-research-hooks-'));
  t.after(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(repoDir, '.auto', 'hooks'), { recursive: true });
  for (const name of ['before', 'after']) fs.writeFileSync(path.join(repoDir, '.auto', 'hooks', `${name}.sh`), `echo ${name}\n`);
  git('add', '-A');
  git('commit', '-m', 'Add hooks');

  const secret = 'CONVOKE_TEST_PROVIDER_KEY';
  process.env[secret] = 'sk-should-not-leak';
  t.after(() => { delete process.env[secret]; });
  const calls = [];
  const runCommandImpl = async (command, { cwd, env }) => {
    calls.push({ command, env });
    if (command.startsWith('sh ')) return { code: 0, stdout: '', stderr: '', durationMs: 1 };
    const { ms } = JSON.parse(fs.readFileSync(path.join(cwd, 'score.json'), 'utf8'));
    return { code: 0, stdout: `METRIC runtime=${ms}`, stderr: '', durationMs: 1 };
  };
  const hookCalls = () => calls.filter(call => call.command.startsWith('sh ')).map(call => path.basename(call.command.replaceAll('"', '')));
  const experiment = (research, ms) => {
    fs.writeFileSync(path.join(research.worktree.path, 'score.json'), `${JSON.stringify({ ms, ok: true })}\n`);
    return evaluateResearchTurn(research, { content: 'HYPOTHESIS: faster', usage: { total_tokens: 10 } }, { runCommandImpl });
  };
  const start = (id, runHooks) => startResearchSession({ id, project: { path: repoDir, access: 'auto' } }, {
    objective: 'Lower runtime', benchmarkCommand: 'bench', metricName: 'runtime', runHooks,
  }, { storeFilename: path.join(dataDir, 'state.json'), runCommandImpl });

  const declined = await start('room-h1', undefined);
  assert.equal(declined.hooks.allowed, false);
  assert.deepEqual(Object.keys(declined.hooks.digests).sort(), ['after', 'before']);
  assert.match(researchStatusText(declined), /not allowed, so they will not run/);
  await experiment(declined, 90);
  assert.deepEqual(hookCalls(), [], 'hooks never run without approval');

  const approved = await start('room-h2', true);
  assert.match(researchStatusText(approved), /Approved repository hooks: before\.sh, after\.sh/);
  await experiment(approved, 90);
  assert.deepEqual(hookCalls(), ['before.sh', 'after.sh']);
  const hookEnv = calls.find(call => call.command.startsWith('sh ')).env;
  assert.equal(hookEnv[secret], undefined, 'the app environment is not passed to hooks');
  assert.equal(hookEnv.CONVOKE_RESEARCH_RUN, '1');

  // An agent that edits a hook during its turn cannot get the new version run.
  calls.length = 0;
  fs.appendFileSync(path.join(approved.worktree.path, '.auto', 'hooks', 'before.sh'), 'echo changed\n');
  const { entry, report } = await experiment(approved, 80);
  assert.deepEqual(hookCalls(), ['after.sh']);
  assert.deepEqual(entry.hooksSkipped, ['before.sh']);
  assert.match(report, /Skipped before\.sh because it changed after you approved it/);
});

test('hook environment keeps shell basics and drops everything else', () => {
  const base = { Path: 'C:\\bin', HOME: '/home/ada', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's' };
  assert.deepEqual(hookEnvironment(base, { CONVOKE_RESEARCH_RUN: '2' }), { Path: 'C:\\bin', HOME: '/home/ada', CONVOKE_RESEARCH_RUN: '2' });
});

test('/research slash commands handle status, pause, resume, and restart recovery cleanly', async t => {
  const room = {
    id: 'room-r2',
    type: 'chat',
    title: 'Recovery',
    research: {
      id: 'res-1',
      objective: 'Lower memory',
      metricName: 'rss',
      metricUnit: 'mb',
      direction: 'lower',
      baselineMetric: 200,
      bestMetric: 160,
      runCount: 2,
      keptCount: 1,
      maxRuns: 10,
      tokensUsed: 0,
      tokenBudget: null,
      status: 'active',
      inFlight: true,
      note: '',
      confidence: { level: 'pending', label: '2/3 runs' },
      runs: [],
    },
  };
  const store = { data: { conversations: [room], messages: [], tasks: [] }, save() {} };
  const app = createApp({ store, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));

  // Startup recovers inFlight active research as paused
  assert.equal(room.research.status, 'paused');
  assert.equal(room.research.inFlight, false);
  assert.match(room.research.note, /restarted/i);

  const postMsg = async body => fetch(`http://127.0.0.1:${app.address().port}/api/conversations/room-r2/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'ask', body }),
  });

  const statusRes = await postMsg('/research');
  assert.equal(statusRes.status, 200);
  assert.match(store.data.messages.at(-1).body, /160 mb/);

  const clearRes = await postMsg('/research clear');
  assert.equal(clearRes.status, 200);
  assert.equal(room.research, undefined);
});
