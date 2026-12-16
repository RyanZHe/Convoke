import { spawn } from 'node:child_process';
import os from 'node:os';
import { agentCommand } from './local-agents.js';
import { withoutControlSecrets } from './child-env.js';

const percentage = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(100, value) : null;
const resetTime = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 8640000000000 ? new Date(value * 1000).toISOString() : null;
const windowLabel = mins => mins === 10080 ? 'Weekly' : mins === 300 ? '5-hour' : mins >= 60 && mins % 60 === 0 ? `${mins / 60}-hour` : mins > 0 ? `${mins}-minute` : 'Usage window';

export function normalizeCodexUsage(result, account = null, now = new Date()) {
  const buckets = result?.rateLimitsByLimitId && Object.keys(result.rateLimitsByLimitId).length
    ? Object.entries(result.rateLimitsByLimitId) : [['codex', result?.rateLimits]];
  const windows = buckets.flatMap(([id, bucket]) => ['primary', 'secondary'].flatMap(key => {
    const value = bucket?.[key];
    const usedPercent = percentage(value?.usedPercent);
    return usedPercent === null ? [] : [{ id: `${id}-${key}`, label: windowLabel(value.windowDurationMins), windowDurationMins: value.windowDurationMins, bucket: bucket.limitName || (id === 'codex' ? 'Codex' : id), usedPercent, resetsAt: resetTime(value.resetsAt) }];
  }));
  return { runtimeId: 'codex', plan: typeof account?.planType === 'string' ? account.planType : null, status: windows.length ? 'available' : 'unavailable', windows, updatedAt: now.toISOString(), source: 'Codex account rate limits', ...(windows.length ? {} : { reason: 'Plan limits are not available for this CLI account.' }) };
}

// Codex pushes `account/rateLimits/updated` while it runs a turn. Merge each push window by
// window: a push names one limit bucket and may omit fields that an account read reported.
export function mergeCodexRateLimitsUpdate(previous, rateLimits, now = new Date()) {
  if (!rateLimits || typeof rateLimits !== 'object') return null;
  const limitId = typeof rateLimits.limitId === 'string' && rateLimits.limitId ? rateLimits.limitId : 'codex';
  const update = normalizeCodexUsage({ rateLimitsByLimitId: { [limitId]: rateLimits } }, null, now).windows;
  if (!update.length) return null;
  const windows = new Map((previous?.windows || []).map(window => [window.id, window]));
  for (const window of update) {
    const existing = windows.get(window.id);
    const knownDuration = Number.isFinite(window.windowDurationMins) && window.windowDurationMins > 0;
    windows.set(window.id, {
      ...window,
      ...(!knownDuration && existing ? { label: existing.label, windowDurationMins: existing.windowDurationMins } : {}),
      ...(!rateLimits.limitName && existing ? { bucket: existing.bucket } : {}),
      resetsAt: window.resetsAt ?? existing?.resetsAt ?? null,
    });
  }
  const plan = typeof rateLimits.planType === 'string' ? rateLimits.planType : previous?.plan ?? null;
  return { runtimeId: 'codex', plan, status: 'available', windows: [...windows.values()], updatedAt: now.toISOString(), source: 'Last Codex reply' };
}

export function normalizeClaudeUsage(events, now = new Date()) {
  const windows = new Map();
  for (const event of events) {
    const info = event.type === 'rate_limit_event' ? event.rate_limit_info : null;
    if (!info) continue;
    const id = info.rateLimitType || 'usage';
    const usedPercent = percentage(typeof info.utilization === 'number' ? info.utilization * 100 : null);
    windows.set(id, { id, label: id === 'five_hour' ? '5-hour' : id === 'seven_day' ? 'Weekly' : id.replaceAll('_', ' '), bucket: 'Claude', usedPercent, resetsAt: resetTime(info.resetsAt), limitStatus: info.status || null });
  }
  return windows.size ? { runtimeId: 'claude', status: 'reported', windows: [...windows.values()], updatedAt: now.toISOString(), source: 'Last Claude CLI reply' } : null;
}

// Read-only account RPCs. No thread, inference, login, or settings changes are requested.
export async function readCodexPlanUsage({ runtime, env = process.env, spawnImpl = spawn, timeoutMs = 12000 }) {
  const command = agentCommand(runtime.executablePath, ['app-server']);
  const childEnv = { ...withoutControlSecrets(env), NO_COLOR: '1' }; delete childEnv.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command.file, command.args, { cwd: os.tmpdir(), env: childEnv, shell: false, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '', bytes = 0, settled = false, account, limits;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timeout);
      child.stdin.end();
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else child.kill();
      if (error) reject(error); else resolve(value);
    };
    const timeout = setTimeout(() => finish(new Error('Usage check timed out.')), timeoutMs);
    const send = payload => child.stdin.write(JSON.stringify(payload) + '\n');
    child.stdin.on('error', () => finish(new Error('Could not read Codex account usage.')));
    child.on('error', () => finish(new Error('Could not start the Codex usage check.')));
    child.on('close', () => finish(new Error('Codex closed before returning plan usage.')));
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 256 * 1024) return finish(new Error('Usage response exceeded its size limit.'));
      buffer += chunk;
      const lines = buffer.split(/\r?\n/); buffer = lines.pop();
      for (const line of lines) {
        if (settled) break;
        let event; try { event = JSON.parse(line); } catch { continue; }
        if (event.error && [1, 2, 3].includes(event.id)) return finish(new Error('Plan usage is unavailable. Check Codex CLI sign-in.'));
        if (event.id === 1 && event.result) {
          send({ method: 'initialized', params: {} });
          send({ id: 2, method: 'account/read', params: { refreshToken: false } });
          send({ id: 3, method: 'account/rateLimits/read' });
        }
        if (event.id === 2 && event.result) account = event.result.account || {};
        if (event.id === 3 && event.result) limits = event.result;
        if (account && limits) finish(null, normalizeCodexUsage(limits, account));
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'convoke', title: 'Convoke', version: '0.1.0' } } });
  });
}

export function unavailableUsage(runtimeId, reason) {
  return { runtimeId, status: 'unavailable', windows: [], reason, updatedAt: null };
}
