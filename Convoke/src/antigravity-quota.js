import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { nativeFilename } from './antigravity-install.js';
import { unavailableUsage } from './usage.js';

export const ANTIGRAVITY_CLI_USAGE_ID = 'antigravity-cli';
const runFile = promisify(execFile);
const minimumVersion = '1.1.11';
const source = 'Antigravity CLI sign-in (separate from Convoke chat)';

function supportsUsage(output) {
  const version = output.trim().match(/^(?:(?:agy|antigravity(?: cli)?)(?: version)?\s+)?v?(\d+)\.(\d+)\.(\d+)$/i);
  if (!version) return false;
  const [major, minor, patch] = version.slice(1).map(Number);
  return major > 1 || (major === 1 && (minor > 1 || (minor === 1 && patch >= 11)));
}

function normalizeUsage(result, now) {
  const windows = new Map();
  const groups = result?.command?.data?.groups;
  if (result.num_turns === 0 && result.command?.name === 'usage' && Array.isArray(groups)) {
    for (const group of groups) {
      if (typeof group?.name !== 'string' || !group.name.trim() || !Array.isArray(group.buckets)) continue;
      for (const bucket of group.buckets) {
        const duration = { '5h': 300, weekly: 10080 }[bucket?.window];
        const remaining = bucket?.remaining_fraction;
        if (!Number.isFinite(duration) || typeof bucket.id !== 'string' || !bucket.id || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) continue;
        const reset = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
        windows.set(bucket.id, {
          id: bucket.id, label: duration === 300 ? '5-hour' : 'Weekly', windowDurationMins: duration,
          bucket: group.name.trim().slice(0, 100), usedPercent: (1 - remaining) * 100,
          resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
        });
      }
    }
  }
  if (!windows.size) return unavailableUsage(ANTIGRAVITY_CLI_USAGE_ID, 'The Antigravity CLI did not report plan limits for its current sign-in.');
  return { runtimeId: ANTIGRAVITY_CLI_USAGE_ID, status: 'available', windows: [...windows.values()], updatedAt: now.toISOString(), source };
}

export async function readAntigravityCliUsage({ runtime, env = process.env, execFileImpl = runFile, now = () => new Date() }) {
  const file = runtime.executablePath;
  const unavailable = reason => unavailableUsage(ANTIGRAVITY_CLI_USAGE_ID, reason);
  if (!file || path.basename(file).toLowerCase() !== nativeFilename()) {
    return unavailable('Select the official Antigravity CLI executable in Settings to check its quota.');
  }
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(ELECTRON_RUN_AS_NODE|AGY_CLI_DISABLE_AUTO_UPDATE|NO_COLOR)$/i.test(key)));
  Object.assign(childEnv, { AGY_CLI_DISABLE_AUTO_UPDATE: '1', NO_COLOR: '1' });
  const run = async (args, timeout) => {
    const running = execFileImpl(file, args, { cwd: os.tmpdir(), env: childEnv, timeout, maxBuffer: 256 * 1024, windowsHide: true });
    running.child?.stdin?.end();
    return running;
  };
  let version;
  try { version = (await run(['--version'], 5000)).stdout; }
  catch { return unavailable('Could not check the Antigravity CLI version. Try Refresh.'); }
  if (!supportsUsage(version)) return unavailable(`Update the Antigravity CLI to stable ${minimumVersion} or newer to check its quota.`);

  let output, failed = false;
  try { output = await run(['-p', '/usage', '--output-format', 'json'], 12000); }
  catch (error) {
    if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return unavailable('The Antigravity CLI quota check timed out or returned too much data. Try Refresh.');
    output = error;
    failed = true;
  }
  let result;
  try { result = JSON.parse(output.stdout); } catch { /* CLI diagnostics can be plain text. */ }
  if (result?.num_turns > 0 || Object.values(result?.usage || {}).some(value => typeof value === 'number' && value > 0)) {
    throw Object.assign(new Error('The Antigravity CLI started a model turn during its quota check. Restart Convoke after updating the CLI.'), { code: 'model_turn' });
  }
  if (!failed && result?.status === 'SUCCESS') return normalizeUsage(result, now());
  if (/not logged in|not signed in|sign in to antigravity|run agy auth login|unauthenticated|authentication required/i.test(`${output.stderr || ''}\n${output.stdout || ''}`)) {
    return unavailable('Sign in to the Antigravity CLI in a terminal, then choose Refresh.');
  }
  return unavailable('Could not read Antigravity CLI quota. Check the CLI sign-in and try Refresh.');
}
