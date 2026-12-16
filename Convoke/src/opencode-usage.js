import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { agentCommand } from './local-agents.js';
import { withoutControlSecrets } from './child-env.js';

const goWindows = [
  ['rolling', '5-hour', 300],
  ['weekly', 'Weekly', 10080],
  ['monthly', 'Monthly', null],
];

const nonnegative = value => Number.isFinite(value) && value >= 0;
const resetTime = value => nonnegative(value) && value <= 8.64e15 ? new Date(value).toISOString() : null;
const budgetModelId = model => typeof model?.providerID === 'string' && model.providerID !== 'opencode-go'
  && model.providerID !== 'openrouter' && typeof model.modelID === 'string' && model.modelID
  ? `${model.providerID}/${model.modelID}` : null;

export function normalizeOpenCodeUsage(data, now = new Date()) {
  const windows = goWindows.flatMap(([id, label, windowDurationMins]) => {
    const value = data?.go?.[id];
    if (!nonnegative(value?.percent) || value.percent > 100) return [];
    return [{ id: `go-${id}`, label, bucket: 'OpenCode Go',
      windowDurationMins, usedPercent: value.limited ? 100 : value.percent, resetsAt: resetTime(value.resetsAt) }];
  });
  for (const budget of Array.isArray(data?.budgets) ? data.budgets : []) {
    if (typeof budget?.id !== 'string' || !nonnegative(budget.limit) || !nonnegative(budget.spent)) continue;
    const models = (Array.isArray(budget.models) ? budget.models : []).filter(budgetModelId);
    const common = { bucket: 'OpenCode Zen', resetsAt: resetTime(budget.resetsAt) };
    const label = budget.shared ? 'Monthly shared budget' : 'Monthly budget';
    const usedPercent = spent => budget.limit > 0 ? Math.min(100, spent / budget.limit * 100) : 100;
    if (budget.per === 'model' && models.length) {
      for (const model of models) {
        if (!nonnegative(model.spent)) continue;
        const id = budgetModelId(model);
        windows.push({ ...common, id: `budget-${budget.id}-${id}`, label: `${label} (${model.name || id})`, modelIds: [id], usedPercent: usedPercent(model.spent) });
      }
    } else {
      // The console can report a workspace budget without identifying the models it covers.
      const scope = budget.coverage === 'all' ? {} : { modelIds: models.map(budgetModelId) };
      windows.push({ ...common, ...scope, id: `budget-${budget.id}`, label, usedPercent: usedPercent(budget.spent) });
    }
  }
  return {
    runtimeId: 'opencode',
    status: windows.length ? 'available' : 'unavailable',
    windows,
    updatedAt: now.toISOString(),
    source: 'OpenCode account usage',
    ...(windows.length || data?.workspace ? {} : { reason: 'Connect your OpenCode account in the CLI, then refresh Usage.' }),
  };
}

const PARTS = [
  ['opencode-go', 'go-', 'OpenCode reported no Go limits for this account.'],
  ['opencode-zen', 'budget-', 'No OpenCode Zen budgets are set. Add one in the OpenCode console to track spending here.'],
];
// OpenCode Go and Zen are separate agents, so each gets its own part of the account report.
export function splitOpenCodeUsage(report) {
  const { reason, stale, ...rest } = report || {};
  const all = Array.isArray(report?.windows) ? report.windows : [];
  return PARTS.map(([runtimeId, prefix, empty]) => {
    const windows = all.filter(window => String(window.id).startsWith(prefix));
    if (windows.length) return { ...rest, runtimeId, windows, status: 'available', ...(stale ? { stale, reason } : {}) };
    // An account report with limits only for the other part says nothing went wrong here.
    return { ...rest, runtimeId, windows, status: 'unavailable', reason: all.length ? empty : reason || empty };
  });
}

// Runs a read-only OpenCode command on a private server, outside any project folder.
export async function runOpenCodeCli(runtime, args, { env = process.env, execFileImpl = promisify(execFile) } = {}) {
  const cwd = os.tmpdir();
  const childEnv = { ...withoutControlSecrets(env), PWD: cwd, NO_COLOR: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const command = agentCommand(runtime.executablePath, [...args, '--standalone']);
  const { stdout } = await execFileImpl(command.file, command.args, {
    cwd, env: childEnv, timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments,
  });
  return stdout;
}

export async function readOpenCodePlanUsage({ runtime, env = process.env, execFileImpl }) {
  try {
    // Let OpenCode resolve its active workspace and renew its own sign-in.
    const response = JSON.parse(await runOpenCodeCli(runtime, ['api', 'experimental.usage.limits'], { env, execFileImpl }));
    if (!Object.hasOwn(response, 'data') || (response.data !== null && (!response.data?.workspace || !Array.isArray(response.data.budgets)))) throw new Error('Unexpected usage response');
    return normalizeOpenCodeUsage(response.data);
  } catch {
    throw Object.assign(new Error('Could not check OpenCode usage. Update OpenCode or check its sign-in, then refresh Usage.'), { code: 'response' });
  }
}
