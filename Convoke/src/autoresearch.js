import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, appendFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { canEditProject } from './projects.js';
import { projectsRoot, normalizeGitBranch } from './git-projects.js';
import { projectBase, createCandidate, checkCandidate } from './git-review.js';
import { normalizeTokenUsage } from './token-usage.js';
import { withoutControlSecrets } from './child-env.js';

const execFileAsync = promisify(execFile);
export const AUTO_DIR = '.auto';
const MAX_OUTPUT_CAPTURE = 64 * 1024;
const ANSI_PATTERN = /\x1b\[[0-9;]*[a-zA-Z]/g;

async function git(cwd, args, { literal = true, ...options } = {}) {
  const fullArgs = literal ? ['--literal-pathspecs', ...args] : args;
  const { stdout } = await execFileAsync('git', fullArgs, {
    cwd,
    timeout: 60000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
  return String(stdout || '').trimEnd();
}

async function gitCommitEnv(cwd) {
  const name = await git(cwd, ['config', 'user.name']).catch(() => '');
  const email = await git(cwd, ['config', 'user.email']).catch(() => '');
  if (name && email) return process.env;
  return {
    ...process.env,
    GIT_AUTHOR_NAME: name || 'Convoke Research',
    GIT_AUTHOR_EMAIL: email || 'research@convoke.local',
    GIT_COMMITTER_NAME: name || 'Convoke Research',
    GIT_COMMITTER_EMAIL: email || 'research@convoke.local',
  };
}

export function normalizeResearchConfig(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Provide research session configuration.');
  }
  const objective = String(input.objective ?? '').trim();
  if (!objective || objective.length > 10000) {
    throw new Error('Supply a research objective of 1–10,000 characters.');
  }
  const benchmarkCommand = String(input.benchmarkCommand ?? '').trim();
  if (!benchmarkCommand || benchmarkCommand.length > 2000) {
    throw new Error('Supply a benchmark command of 1–2,000 characters.');
  }
  const metricName = String(input.metricName ?? 'metric').trim().slice(0, 80) || 'metric';
  const metricUnit = String(input.metricUnit ?? '').trim().slice(0, 24);
  const direction = String(input.direction ?? 'lower').toLowerCase() === 'higher' ? 'higher' : 'lower';
  const metricPattern = String(input.metricPattern ?? '').trim();
  if (metricPattern.length > 200) throw new Error('Metric regex must be 200 characters or fewer.');
  if (metricPattern) {
    try { new RegExp(metricPattern, 'gim'); }
    catch (err) { throw new Error(`Invalid metric regex: ${err.message}`); }
  }
  const checksCommand = String(input.checksCommand ?? '').trim();
  if (checksCommand.length > 2000) throw new Error('Checks command must be 2,000 characters or fewer.');
  const targetFiles = String(input.targetFiles ?? '').trim().slice(0, 1000);

  let maxRuns = 25;
  if (input.maxRuns !== undefined && input.maxRuns !== null && input.maxRuns !== '') {
    const parsed = Number(input.maxRuns);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 500) {
      throw new Error('Max runs must be a whole number between 1 and 500.');
    }
    maxRuns = parsed;
  }

  let tokenBudget = null;
  if (input.tokenBudget !== undefined && input.tokenBudget !== null && input.tokenBudget !== '') {
    const parsed = Number(input.tokenBudget);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new Error('Token budget must be a positive whole number.');
    }
    tokenBudget = parsed;
  }

  let timeoutSec = 120;
  if (input.timeoutSec !== undefined && input.timeoutSec !== null && input.timeoutSec !== '') {
    const parsed = Number(input.timeoutSec);
    if (!Number.isSafeInteger(parsed) || parsed < 5 || parsed > 1800) {
      throw new Error('Timeout must be between 5 and 1800 seconds.');
    }
    timeoutSec = parsed;
  }

  return {
    objective,
    benchmarkCommand,
    metricName,
    metricUnit,
    direction,
    metricPattern,
    checksCommand,
    targetFiles,
    maxRuns,
    tokenBudget,
    timeoutSec,
    runHooks: input.runHooks === true,
  };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseNumberToken(raw) {
  if (raw == null) return null;
  const cleaned = String(raw).replace(/,/g, '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function extractMetric(output, { metricPattern = '', metricName = 'metric' } = {}) {
  const clean = String(output ?? '').replace(ANSI_PATTERN, '');
  if (!clean.trim()) return null;

  if (metricPattern) {
    const regex = new RegExp(metricPattern, 'gim');
    let last = null;
    for (const match of clean.matchAll(regex)) {
      const num = parseNumberToken(match[1] ?? match[0]);
      if (num !== null) last = num;
    }
    return last;
  }

  // 1. Explicit METRIC line (pi-autoresearch convention): "METRIC runtime=142.5" or "METRIC: 142.5" or "METRIC 142.5"
  const metricLineRegex = /\bMETRIC(?:\s+[a-z0-9_.-]+)?\s*(?:[:=]|\s)\s*([-+]?\d[\d,]*(?:\.\d+)?)/gi;
  let lastMetric = null;
  for (const match of clean.matchAll(metricLineRegex)) {
    const num = parseNumberToken(match[1]);
    if (num !== null) lastMetric = num;
  }
  if (lastMetric !== null) return lastMetric;

  // 2. Named metric label: "<metricName>: 142.5" or "<metricName>=142.5"
  if (metricName && metricName.toLowerCase() !== 'metric') {
    const namedRegex = new RegExp(`\\b${escapeRegExp(metricName)}\\s*[:=]\\s*([-+]?\\d[\\d,]*(?:\\.\\d+)?)`, 'gi');
    let lastNamed = null;
    for (const match of clean.matchAll(namedRegex)) {
      const num = parseNumberToken(match[1]);
      if (num !== null) lastNamed = num;
    }
    if (lastNamed !== null) return lastNamed;
  }

  // 3. Fallback: last non-empty line containing a standalone numeric reading (with optional trailing unit)
  const lines = clean.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^([-+]?\d[\d,]*(?:\.\d+)?)(?:\s*[a-z%/]+)?$/i.exec(lines[i]);
    if (m) {
      const num = parseNumberToken(m[1]);
      if (num !== null) return num;
    }
  }
  return null;
}

export function isBetterMetric(candidate, best, direction = 'lower') {
  if (!Number.isFinite(candidate)) return false;
  if (!Number.isFinite(best)) return true;
  return direction === 'higher' ? candidate > best : candidate < best;
}

export function formatMetricValue(value, unit = '') {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  let formatted;
  if (Number.isInteger(value)) formatted = value.toLocaleString('en-US');
  else if (abs >= 100) formatted = value.toLocaleString('en-US', { maximumFractionDigits: 1 });
  else if (abs >= 1) formatted = value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  else formatted = value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatMetricDelta(value, baseline, direction = 'lower') {
  if (!Number.isFinite(value) || !Number.isFinite(baseline)) return { delta: null, deltaPct: null, improved: false };
  const delta = value - baseline;
  const deltaPct = baseline !== 0 ? (delta / Math.abs(baseline)) * 100 : null;
  const improved = direction === 'higher' ? delta > 0 : delta < 0;
  return { delta, deltaPct, improved };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeConfidence(runs = [], direction = 'lower') {
  const numeric = runs.filter(r => Number.isFinite(r?.metric) && r.status !== 'checks_failed' && r.status !== 'crash');
  if (numeric.length < 3) {
    return {
      status: 'pending',
      runsNeeded: Math.max(0, 3 - numeric.length),
      ratio: null,
      noiseFloor: null,
      level: 'pending',
      label: `${numeric.length}/3 runs`,
    };
  }

  const baseline = numeric[0].metric;
  const best = numeric.reduce(
    (acc, r) => (isBetterMetric(r.metric, acc, direction) ? r.metric : acc),
    baseline,
  );
  const improvement = direction === 'higher' ? (best - baseline) : (baseline - best);
  if (improvement <= 0) {
    return { status: 'ready', ratio: 0, noiseFloor: null, level: 'noise', label: '0.0×' };
  }

  // Estimate noise floor from non-improving observations relative to the running frontier.
  const frontierResiduals = [];
  let runningBest = baseline;
  for (let i = 1; i < numeric.length; i++) {
    const r = numeric[i];
    if (r.status === 'keep' && isBetterMetric(r.metric, runningBest, direction)) {
      runningBest = r.metric;
    } else {
      frontierResiduals.push(Math.abs(r.metric - runningBest));
    }
  }

  let sigma;
  if (frontierResiduals.length >= 2) {
    sigma = 1.4826 * median(frontierResiduals);
  } else {
    const stepDeltas = [];
    for (let i = 1; i < numeric.length; i++) {
      stepDeltas.push(Math.abs(numeric[i].metric - numeric[i - 1].metric));
    }
    const medStep = median(stepDeltas);
    const madStep = median(stepDeltas.map(d => Math.abs(d - medStep)));
    sigma = 1.4826 * madStep;
  }

  if (sigma === 0) {
    return { status: 'ready', ratio: null, deterministic: true, noiseFloor: 0, level: 'high', label: '∞×' };
  }

  const ratio = improvement / sigma;
  const level = ratio >= 2.0 ? 'high' : ratio >= 1.0 ? 'marginal' : 'noise';
  const label = ratio >= 100 ? '>99×' : `${ratio.toFixed(1)}×`;
  return {
    status: 'ready',
    ratio: Number(ratio.toFixed(2)),
    noiseFloor: Number(sigma.toFixed(4)),
    level,
    label,
  };
}

function appendCapped(current, chunk) {
  const next = current + chunk;
  return next.length > MAX_OUTPUT_CAPTURE ? next.slice(next.length - MAX_OUTPUT_CAPTURE) : next;
}

export function runShellCommand(command, { cwd, timeoutMs = 120000, signal, env = process.env } = {}) {
  if (signal?.aborted) return Promise.resolve({ code: 1, stdout: '', stderr: '', durationMs: 0, timedOut: false, aborted: true });
  return new Promise(resolve => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...withoutControlSecrets(env), CI: '1', GIT_TERMINAL_PROMPT: '0' },
    });

    const killTree = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      }
    };

    const done = code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({
        code: code ?? (timedOut || aborted ? 1 : 0),
        stdout,
        stderr,
        durationMs: Math.max(0, Date.now() - startedAt),
        timedOut,
        aborted,
      });
    };

    const onAbort = () => {
      aborted = true;
      killTree();
      done(1);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      done(124);
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { stdout = appendCapped(stdout, chunk); });
    child.stderr?.on('data', chunk => { stderr = appendCapped(stderr, chunk); });
    child.on('error', err => {
      stderr = appendCapped(stderr, String(err?.message || err));
      done(1);
    });
    child.on('close', code => done(code));
  });
}

function autoPaths(worktreePath) {
  const dir = path.join(worktreePath, AUTO_DIR);
  return {
    dir,
    hooksDir: path.join(dir, 'hooks'),
    config: path.join(dir, 'config.json'),
    notes: path.join(dir, 'research.md'),
    ledger: path.join(dir, 'log.jsonl'),
  };
}

export async function writeAutoState(worktreePath, research) {
  const paths = autoPaths(worktreePath);
  await mkdir(paths.hooksDir, { recursive: true });
  const configPayload = {
    id: research.id,
    objective: research.objective,
    benchmarkCommand: research.benchmarkCommand,
    checksCommand: research.checksCommand || '',
    metricName: research.metricName,
    metricUnit: research.metricUnit,
    direction: research.direction,
    metricPattern: research.metricPattern || '',
    targetFiles: research.targetFiles || '',
    maxRuns: research.maxRuns,
    tokenBudget: research.tokenBudget,
    timeoutSec: research.timeoutSec,
    baseCommit: research.worktree?.base || null,
    branch: research.worktree?.branch || null,
    createdAt: research.createdAt,
  };
  await writeFile(paths.config, JSON.stringify(configPayload, null, 2) + '\n', 'utf8');

  const lines = [
    `# Autoresearch Session`,
    '',
    `- **Objective:** ${research.objective}`,
    `- **Metric:** \`${research.metricName}\` (${research.direction === 'higher' ? 'higher is better' : 'lower is better'}${research.metricUnit ? `, unit: ${research.metricUnit}` : ''})`,
    `- **Benchmark:** \`${research.benchmarkCommand}\``,
    ...(research.checksCommand ? [`- **Checks:** \`${research.checksCommand}\``] : []),
    ...(research.targetFiles ? [`- **Target files:** ${research.targetFiles}`] : []),
    `- **Baseline:** ${formatMetricValue(research.baselineMetric, research.metricUnit)}`,
    `- **Best:** ${formatMetricValue(research.bestMetric, research.metricUnit)} (${research.keptCount} kept / ${research.runCount} runs)`,
    `- **Confidence:** ${research.confidence?.label || 'pending'}`,
    '',
    '## Experiment Ledger',
    '',
    ...(research.runs || []).map(r => {
      const m = Number.isFinite(r.metric) ? formatMetricValue(r.metric, research.metricUnit) : 'n/a';
      const commit = r.commit ? ` [${r.commit.slice(0, 7)}]` : '';
      return `- #${r.run} **${r.status}** · ${m}${commit} — ${r.description || ''}`;
    }),
    '',
  ];
  await writeFile(paths.notes, lines.join('\n'), 'utf8');
}

export async function appendLedgerEntry(worktreePath, entry) {
  const paths = autoPaths(worktreePath);
  await mkdir(paths.dir, { recursive: true });
  await appendFile(paths.ledger, JSON.stringify(entry) + '\n', 'utf8');
}

export async function readLedger(worktreePath) {
  const paths = autoPaths(worktreePath);
  try {
    const raw = await readFile(paths.ledger, 'utf8');
    return raw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  } catch {
    return [];
  }
}

export async function hasWorkingChanges(worktreePath) {
  const status = await git(worktreePath, ['status', '--porcelain', '--', '.', ':(exclude).auto'], { literal: false });
  return Boolean(status.trim());
}

export async function revertExperiment(worktreePath) {
  await git(worktreePath, ['reset', '--hard', 'HEAD']);
  await git(worktreePath, ['clean', '-fd', '-e', AUTO_DIR]);
}

export async function commitExperiment(worktreePath, { run, description, metric, metricName, metricUnit }) {
  await git(worktreePath, ['add', '-A', '--', '.', ':(exclude).auto'], { literal: false });
  const staged = await git(worktreePath, ['diff', '--cached', '--name-only']);
  if (!staged.trim()) return null;
  const summary = String(description || 'Experiment improvement').replace(/[\r\n]+/g, ' ').trim().slice(0, 72);
  const metricText = formatMetricValue(metric, metricUnit);
  const subject = `research(#${run}): ${summary} (${metricName}=${metricText})`;
  const env = await gitCommitEnv(worktreePath);
  await git(worktreePath, ['commit', '-m', subject], { env });
  return git(worktreePath, ['rev-parse', 'HEAD']);
}

export const RESEARCH_HOOKS = Object.freeze(['before', 'after']);

// Hooks get only what a shell needs to start, so provider keys and other secrets stay out of them.
const HOOK_ENV_KEYS = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL', 'USER', 'USERNAME', 'LOGNAME',
]);

export function hookEnvironment(base = process.env, extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (HOOK_ENV_KEYS.has(key.toUpperCase())) env[key] = value;
  }
  return { ...env, ...extra };
}

function hookFile(worktreePath, hookName) {
  return path.join(worktreePath, AUTO_DIR, 'hooks', `${hookName}.sh`);
}

async function hookDigest(worktreePath, hookName) {
  try {
    return createHash('sha256').update(await readFile(hookFile(worktreePath, hookName))).digest('hex');
  } catch {
    return null;
  }
}

// Fingerprints the hook scripts present when the session starts, so a later edit can be detected.
export async function researchHookDigests(worktreePath) {
  const digests = {};
  for (const hookName of RESEARCH_HOOKS) {
    const digest = await hookDigest(worktreePath, hookName);
    if (digest) digests[hookName] = digest;
  }
  return digests;
}

// A hook may run only when the user allowed hooks and the script still matches what they approved.
async function checkResearchHooks(research) {
  const runnable = new Set();
  const skipped = [];
  if (!research.hooks?.allowed) return { runnable, skipped };
  for (const hookName of RESEARCH_HOOKS) {
    const digest = await hookDigest(research.worktree.path, hookName);
    if (!digest) continue;
    if (digest === research.hooks.digests?.[hookName]) runnable.add(hookName);
    else skipped.push(`${hookName}.sh`);
  }
  return { runnable, skipped };
}

async function runResearchHook(worktreePath, hookName, extraEnv, { runCommandImpl, signal }) {
  try {
    await runCommandImpl(`sh "${hookFile(worktreePath, hookName)}"`, {
      cwd: worktreePath,
      timeoutMs: 30000,
      signal,
      env: hookEnvironment(process.env, extraEnv),
    });
  } catch {
    // Lifecycle hooks are best-effort and never break the experiment harness.
  }
}

function hookStatusText(research) {
  const found = Object.keys(research.hooks?.digests || {}).map(hookName => `${hookName}.sh`);
  if (!found.length) return '';
  return research.hooks.allowed
    ? `Approved repository hooks: ${found.join(', ')}. A hook that changes after approval is skipped.`
    : `Repository hooks found (${found.join(', ')}) but not allowed, so they will not run.`;
}

export async function startResearchSession(room, rawConfig, {
  env = process.env,
  storeFilename,
  options = {},
  runCommandImpl = runShellCommand,
  signal,
} = {}) {
  if (!room.project?.path) throw new Error('Attach a Git repository before starting /research.');
  if (!canEditProject(room.project)) throw new Error('Enable edit permissions on the project folder to run /research.');
  if (room.research && ['active', 'paused'].includes(room.research.status)) {
    throw new Error('Clear the existing research session before starting a new one.');
  }

  const { runHooks, ...config } = normalizeResearchConfig(rawConfig);
  const base = await projectBase(room.project.path);
  const worktreesDir = path.join(projectsRoot(env, storeFilename), 'worktrees');
  const worktree = await createCandidate(worktreesDir, room.project, base, 'research');

  const research = {
    id: randomUUID(),
    ...config,
    hooks: { allowed: runHooks, digests: await researchHookDigests(worktree.path) },
    status: 'active',
    note: '',
    projectPath: room.project.path,
    worktree,
    options,
    baselineMetric: null,
    bestMetric: null,
    bestCommit: base,
    runCount: 0,
    keptCount: 0,
    consecutiveNoChange: 0,
    tokensUsed: 0,
    inFlight: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    confidence: computeConfidence([], config.direction),
    runs: [],
    finalized: null,
  };

  try {
    await writeAutoState(worktree.path, research);

    // Run 0: deterministic baseline measurement on the clean base commit.
    const bench = await runCommandImpl(config.benchmarkCommand, {
      cwd: worktree.path,
      timeoutMs: config.timeoutSec * 1000,
      signal,
    });
    const combinedOutput = [bench.stdout, bench.stderr].filter(Boolean).join('\n');
    const metric = bench.code === 0 ? extractMetric(combinedOutput, config) : null;

    if (bench.code !== 0 || metric === null) {
      const snippet = combinedOutput.trim().split(/\r?\n/).slice(-6).join('\n');
      throw new Error(
        bench.timedOut
          ? `Baseline benchmark timed out after ${config.timeoutSec}s.`
          : bench.code !== 0
            ? `Baseline benchmark failed (exit ${bench.code}).${snippet ? `\n${snippet}` : ''}`
            : `Could not parse a numeric "${config.metricName}" metric from the baseline benchmark output.${snippet ? `\n${snippet}` : ''}`,
      );
    }

    let checksPassed = null;
    if (config.checksCommand) {
      const checkRes = await runCommandImpl(config.checksCommand, {
        cwd: worktree.path,
        timeoutMs: config.timeoutSec * 1000,
        signal,
      });
      checksPassed = checkRes.code === 0;
      if (!checksPassed) {
        const snippet = [checkRes.stdout, checkRes.stderr].filter(Boolean).join('\n').trim().split(/\r?\n/).slice(-6).join('\n');
        throw new Error(`Baseline checks failed (exit ${checkRes.code}). Fix checks before optimizing.${snippet ? `\n${snippet}` : ''}`);
      }
    }

    const baselineEntry = {
      run: 0,
      timestamp: new Date().toISOString(),
      status: 'baseline',
      metric,
      delta: 0,
      deltaPct: 0,
      durationMs: bench.durationMs,
      commit: base,
      description: 'Baseline measurement',
      checksPassed,
      tokensUsed: 0,
    };
    research.baselineMetric = metric;
    research.bestMetric = metric;
    research.runs.push(baselineEntry);
    research.confidence = computeConfidence(research.runs, research.direction);

    await appendLedgerEntry(worktree.path, baselineEntry);
    await writeAutoState(worktree.path, research);
    room.research = research;
    return research;
  } catch (error) {
    await removeResearchWorktree(room.project.path, worktree.path).catch(() => {});
    throw error;
  }
}

export function extractHypothesis(content = '') {
  const text = String(content || '').trim();
  const marker = /(?:^|\n)HYPOTHESIS:\s*(.+)$/im.exec(text);
  if (marker?.[1]?.trim()) return marker[1].trim().slice(0, 120);
  const firstLine = text.split(/\r?\n/).map(l => l.replace(/^#+\s*|^\*+|\*+$/g, '').trim()).find(Boolean) || '';
  return (firstLine || 'Experiment iteration').slice(0, 120);
}

export function buildResearchPrompt(research) {
  const recent = (research.runs || []).slice(-12);
  const ledgerLines = recent.map(r => {
    const m = Number.isFinite(r.metric) ? formatMetricValue(r.metric, research.metricUnit) : 'n/a';
    const err = r.error ? ` (${r.error})` : '';
    return `- #${r.run} [${r.status}] ${research.metricName}=${m} — ${r.description || ''}${err}`;
  }).join('\n');

  const systemAddendum = [
    'You are running one autonomous optimization experiment inside an isolated Git worktree.',
    `Objective: ${research.objective}`,
    `Primary metric: ${research.metricName} (${research.direction === 'higher' ? 'higher is better' : 'lower is better'}${research.metricUnit ? `, unit: ${research.metricUnit}` : ''}).`,
    `Convoke's harness will deterministically run the benchmark (\`${research.benchmarkCommand}\`)${research.checksCommand ? ` and checks (\`${research.checksCommand}\`)` : ''} after your turn, commit improvements, and automatically revert regressions.`,
    'Rules:',
    '1. Propose and implement ONE focused, testable code change aimed at improving the metric without breaking correctness.',
    '2. Do NOT run git commit, git reset, or edit files inside `.auto/` — the harness manages Git state and `.auto/log.jsonl`.',
    '3. Avoid repeating hypotheses that already failed or regressed in the ledger below.',
    '4. End your reply with a single line `HYPOTHESIS: <concise description of what you changed>` (max 100 chars).',
    '5. Only if you believe no further meaningful improvements exist, make no edits and end with `RESEARCH_STATUS: done`.',
  ].join('\n');

  const userContext = [
    `Experiment #${research.runCount + 1}${research.maxRuns ? ` of ${research.maxRuns}` : ''}`,
    `Baseline ${research.metricName}: ${formatMetricValue(research.baselineMetric, research.metricUnit)}`,
    `Current best ${research.metricName}: ${formatMetricValue(research.bestMetric, research.metricUnit)} (${research.keptCount} kept, confidence: ${research.confidence?.label || 'pending'})`,
    ...(research.targetFiles ? [`Target files / scope: ${research.targetFiles}`] : []),
    '',
    'Recent experiment ledger:',
    ledgerLines || '(none yet)',
    '',
    'Inspect the code as needed, implement your next experiment, and summarize the hypothesis.',
  ].join('\n');

  return { systemAddendum, userContext };
}

export async function evaluateResearchTurn(research, agentResult, {
  runCommandImpl = runShellCommand,
  signal,
} = {}) {
  const worktreePath = research.worktree.path;
  const tokens = normalizeTokenUsage(agentResult).totalTokens;
  research.tokensUsed += tokens ?? 0;
  research.runCount += 1;
  research.updatedAt = new Date().toISOString();

  const runNum = research.runCount;
  const content = String(agentResult?.content || '').trim();
  const description = extractHypothesis(content);
  const doneMarker = /(?:^|\n)RESEARCH_STATUS:\s*(done|blocked)\s*$/i.exec(content);

  const changed = await hasWorkingChanges(worktreePath);
  if (!changed) {
    research.consecutiveNoChange = (research.consecutiveNoChange || 0) + 1;
    const entry = {
      run: runNum,
      timestamp: new Date().toISOString(),
      status: 'discard',
      metric: null,
      delta: null,
      deltaPct: null,
      durationMs: 0,
      commit: null,
      description: description || 'No file changes produced',
      checksPassed: null,
      tokensUsed: tokens ?? 0,
      error: 'No code changes were made',
    };
    research.runs.push(entry);
    await appendLedgerEntry(worktreePath, entry);

    if (doneMarker) {
      research.status = doneMarker[1].toLowerCase() === 'done' ? 'complete' : 'blocked';
      research.note = research.status === 'complete'
        ? 'The agent reported no further viable improvements.'
        : 'The agent reported a blocker.';
    } else if (research.consecutiveNoChange >= 2) {
      research.status = 'paused';
      research.note = 'Paused after two consecutive runs with no code changes.';
    }
    applyLimits(research, tokens);
    await writeAutoState(worktreePath, research);
    return { entry, report: formatRunReport(research, entry, content) };
  }

  research.consecutiveNoChange = 0;

  const hooks = await checkResearchHooks(research);
  if (hooks.runnable.has('before')) {
    await runResearchHook(worktreePath, 'before', {
      CONVOKE_RESEARCH_RUN: String(runNum),
      CONVOKE_RESEARCH_OBJECTIVE: research.objective,
    }, { runCommandImpl, signal });
  }

  const bench = await runCommandImpl(research.benchmarkCommand, {
    cwd: worktreePath,
    timeoutMs: research.timeoutSec * 1000,
    signal,
  });
  const combinedBench = [bench.stdout, bench.stderr].filter(Boolean).join('\n');
  const metric = bench.code === 0 ? extractMetric(combinedBench, research) : null;

  let status;
  let commit = null;
  let checksPassed = null;
  let errorDetail = null;

  if (bench.aborted) {
    await revertExperiment(worktreePath);
    throw new Error('Stopped during benchmark.');
  }

  if (bench.code !== 0 || metric === null) {
    status = 'crash';
    errorDetail = bench.timedOut
      ? `Benchmark timed out after ${research.timeoutSec}s`
      : bench.code !== 0
        ? `Benchmark exited with code ${bench.code}`
        : `Could not parse ${research.metricName} from benchmark output`;
    await revertExperiment(worktreePath);
  } else if (!isBetterMetric(metric, research.bestMetric, research.direction)) {
    status = 'discard';
    await revertExperiment(worktreePath);
  } else {
    // Metric improved! Run correctness checks if configured.
    if (research.checksCommand) {
      const checkRes = await runCommandImpl(research.checksCommand, {
        cwd: worktreePath,
        timeoutMs: research.timeoutSec * 1000,
        signal,
      });
      if (checkRes.aborted) {
        await revertExperiment(worktreePath);
        throw new Error('Stopped during correctness checks.');
      }
      checksPassed = checkRes.code === 0;
      if (!checksPassed) {
        status = 'checks_failed';
        errorDetail = checkRes.timedOut
          ? `Checks timed out after ${research.timeoutSec}s`
          : `Checks failed (exit ${checkRes.code})`;
        await revertExperiment(worktreePath);
      }
    }
    if (!status) {
      commit = await commitExperiment(worktreePath, {
        run: runNum,
        description,
        metric,
        metricName: research.metricName,
        metricUnit: research.metricUnit,
      });
      status = 'keep';
      research.bestMetric = metric;
      if (commit) research.bestCommit = commit;
      research.keptCount += 1;
    }
  }

  const { delta, deltaPct } = formatMetricDelta(metric, research.baselineMetric, research.direction);
  const entry = {
    run: runNum,
    timestamp: new Date().toISOString(),
    status,
    metric,
    delta: delta !== null ? Number(delta.toFixed(6)) : null,
    deltaPct: deltaPct !== null ? Number(deltaPct.toFixed(2)) : null,
    durationMs: bench.durationMs,
    commit,
    description,
    checksPassed,
    tokensUsed: tokens ?? 0,
    ...(errorDetail ? { error: errorDetail } : {}),
    ...(hooks.skipped.length ? { hooksSkipped: hooks.skipped } : {}),
  };

  research.runs.push(entry);
  research.confidence = computeConfidence(research.runs, research.direction);
  applyLimits(research, tokens);

  await appendLedgerEntry(worktreePath, entry);
  await writeAutoState(worktreePath, research);
  if (hooks.runnable.has('after')) {
    await runResearchHook(worktreePath, 'after', {
      CONVOKE_RESEARCH_RUN: String(runNum),
      CONVOKE_RESEARCH_STATUS: status,
      CONVOKE_RESEARCH_METRIC: metric === null ? '' : String(metric),
    }, { runCommandImpl, signal });
  }

  return { entry, report: formatRunReport(research, entry, content) };
}

function applyLimits(research, tokens) {
  if (research.status !== 'active') return;
  if (research.tokenBudget && research.tokensUsed >= research.tokenBudget) {
    research.status = 'budget-limited';
    research.note = 'The research session reached its token budget.';
  } else if (research.tokenBudget && tokens === null) {
    research.status = 'paused';
    research.note = 'The provider did not report usage for this budgeted experiment.';
  } else if (research.maxRuns && research.runCount >= research.maxRuns) {
    research.status = 'complete';
    research.note = `Completed ${research.maxRuns} experiment runs.`;
  }
}

function formatRunReport(research, entry, agentContent) {
  const badge = {
    keep: 'KEPT',
    discard: 'DISCARDED',
    crash: 'CRASH',
    checks_failed: 'CHECKS FAILED',
  }[entry.status] || entry.status.toUpperCase();

  const metricPart = Number.isFinite(entry.metric)
    ? `${research.metricName}: **${formatMetricValue(entry.metric, research.metricUnit)}**`
      + (entry.deltaPct !== null ? ` (${entry.deltaPct > 0 ? '+' : ''}${entry.deltaPct.toFixed(1)}% vs baseline)` : '')
    : `${research.metricName}: n/a`;

  const bestPart = `Best: **${formatMetricValue(research.bestMetric, research.metricUnit)}** · Confidence: **${research.confidence?.label || 'pending'}**`;
  const commitPart = entry.commit ? ` · Commit \`${entry.commit.slice(0, 7)}\`` : '';
  const errPart = entry.error ? `\n\n> ${entry.error}` : '';
  const hookPart = entry.hooksSkipped?.length
    ? `\n\n> Skipped ${entry.hooksSkipped.join(' and ')} because ${entry.hooksSkipped.length > 1 ? 'they' : 'it'} changed after you approved ${entry.hooksSkipped.length > 1 ? 'them' : 'it'}. Start a new session to approve the new version.`
    : '';
  const summaryBody = agentContent.replace(/(?:^|\n)(?:HYPOTHESIS|RESEARCH_STATUS):.*$/gim, '').trim();
  const statusFooter = research.status !== 'active' ? `\n\nResearch **${research.status}**${research.note ? ` — ${research.note}` : ''}` : '';

  return [
    `**Experiment #${entry.run} · ${badge}**${commitPart}`,
    `${metricPart} · ${bestPart}`,
    summaryBody ? `\n${summaryBody}` : '',
    errPart,
    hookPart,
    statusFooter,
  ].filter(Boolean).join('\n');
}

export function researchStatusText(research) {
  if (!research) return 'No research session in this conversation. Run `/research setup` or `/research <objective>` to start one.';
  const pct = formatMetricDelta(research.bestMetric, research.baselineMetric, research.direction).deltaPct;
  const pctText = pct !== null ? ` (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)` : '';
  return [
    `Research **${research.status}** · ${research.keptCount} kept / ${research.runCount} runs · Confidence: ${research.confidence?.label || 'pending'}`,
    research.objective,
    `Baseline: ${formatMetricValue(research.baselineMetric, research.metricUnit)} → Best: ${formatMetricValue(research.bestMetric, research.metricUnit)}${pctText}`,
    research.tokenBudget ? `Token budget: ${research.tokensUsed.toLocaleString('en-US')} / ${research.tokenBudget.toLocaleString('en-US')} reported tokens.` : '',
    research.finalized ? `Finalized branch: \`${research.finalized.branch}\` (${research.finalized.commit.slice(0, 7)})` : '',
    hookStatusText(research),
    research.note || '',
  ].filter(Boolean).join('\n\n');
}

export function researchControlCommand(room, action) {
  const research = room.research;
  const cmd = String(action || '').toLowerCase();
  if (!cmd) return researchStatusText(research);
  if (cmd === 'pause' || cmd === 'resume') {
    if (!research) throw new Error('This conversation has no research session.');
    if (['complete', 'budget-limited'].includes(research.status) && cmd === 'resume') {
      // Allow resuming a completed/maxRuns session by extending maxRuns by 10 if needed.
      if (research.maxRuns && research.runCount >= research.maxRuns) research.maxRuns += 10;
      else if (research.tokenBudget && research.tokensUsed >= research.tokenBudget) {
        throw new Error('Token budget is exhausted. Start a new research session or clear this one.');
      }
    }
    research.status = cmd === 'pause' ? 'paused' : 'active';
    research.note = '';
    research.updatedAt = new Date().toISOString();
    return researchStatusText(research);
  }
  throw new Error(`Unknown research action: ${action}`);
}

function slugifyBranchPart(text) {
  return String(text || 'experiments')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42) || 'experiments';
}

export async function finalizeResearch(room, { branchName = '', mode = 'squash' } = {}) {
  const research = room.research;
  if (!research) throw new Error('This conversation has no research session.');
  if (!room.project?.path) throw new Error('Attach the original Git repository to finalize.');
  await checkCandidate(research.worktree, room.project);

  const worktreePath = research.worktree.path;
  const base = research.worktree.base;
  const head = await git(worktreePath, ['rev-parse', 'HEAD']);
  if (!research.keptCount || head === base) {
    throw new Error('No kept improvements to finalize yet.');
  }

  const cleanMode = mode === 'commits' ? 'commits' : 'squash';
  const requested = normalizeGitBranch(branchName);
  const targetBranch = requested || `research/${slugifyBranchPart(research.objective)}-${research.id.slice(0, 6)}`;

  // Verify branch does not already exist.
  const exists = await git(room.project.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${targetBranch}`]).catch(() => '');
  if (exists) throw new Error(`Branch "${targetBranch}" already exists. Choose another branch name.`);

  let finalCommit;
  if (cleanMode === 'commits') {
    await git(room.project.path, ['branch', targetBranch, head]);
    finalCommit = head;
  } else {
    // Create a clean single-commit branch from `base` with the exact tree of `head` (zero .auto/ files).
    const tree = await git(worktreePath, ['rev-parse', `${head}^{tree}`]);
    const pct = formatMetricDelta(research.bestMetric, research.baselineMetric, research.direction).deltaPct;
    const pctStr = pct !== null ? ` (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)` : '';
    const keptRuns = (research.runs || []).filter(r => r.status === 'keep');
    const messageLines = [
      `research: ${research.objective.replace(/[\r\n]+/g, ' ').slice(0, 62)}`,
      '',
      `Metric (${research.metricName}): ${formatMetricValue(research.baselineMetric, research.metricUnit)} -> ${formatMetricValue(research.bestMetric, research.metricUnit)}${pctStr}`,
      `Kept experiments: ${keptRuns.length} / ${research.runCount} runs (confidence: ${research.confidence?.label || 'n/a'})`,
      '',
      ...keptRuns.map(r => `- #${r.run}: ${r.description} (${formatMetricValue(r.metric, research.metricUnit)})`),
    ];
    const env = await gitCommitEnv(worktreePath);
    finalCommit = await git(worktreePath, ['commit-tree', tree, '-p', base, '-m', messageLines.join('\n')], { env });
    await git(room.project.path, ['branch', targetBranch, finalCommit]);
  }

  research.finalized = {
    branch: targetBranch,
    commit: finalCommit,
    mode: cleanMode,
    keptCount: research.keptCount,
    baseCommit: base,
    at: new Date().toISOString(),
  };
  if (research.status === 'active') research.status = 'paused';
  research.note = `Finalized onto branch ${targetBranch}.`;
  research.updatedAt = new Date().toISOString();
  await writeAutoState(worktreePath, research).catch(() => {});
  return research.finalized;
}

export async function readResearchCommitDiff(worktreePath, sha) {
  if (!/^[0-9a-f]{7,40}$/i.test(String(sha || ''))) throw new Error('Invalid commit hash.');
  const patch = await git(worktreePath, ['show', '--stat', '--patch', '--no-color', sha]);
  return patch.length > 256 * 1024 ? patch.slice(0, 256 * 1024) + '\n[Diff truncated]' : patch;
}

export async function removeResearchWorktree(projectPath, worktreePath) {
  if (!worktreePath) return;
  if (projectPath) {
    await git(projectPath, ['worktree', 'remove', '--force', worktreePath]).catch(() => {});
    await git(projectPath, ['worktree', 'prune']).catch(() => {});
  }
  await rm(worktreePath, { recursive: true, force: true }).catch(() => {});
}
