import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { unavailableUsage } from './usage.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const failure = (code, message) => Object.assign(new Error(message), { code });
const validSecret = value => typeof value === 'string' && value.length > 0 && value.length <= 16384 && !/[\r\n\0]/.test(value);
const percent = value => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
const iso = value => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const time = typeof value === 'number' || /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return time > 0 && time <= 8640000000000000 ? new Date(time).toISOString() : null;
};

// Cursor documents no whole-plan quota API. Like T3 Code, this exchanges the user's own SDK key
// and calls Cursor's undocumented dashboard RPC, so it can stop working without notice. It never
// reads the Cursor app or CLI sign-in. Settings can turn it off.

// Fingerprints are backend-only. Read the file on every cache lookup so external
// sign-in changes cannot keep a previous account's measurements on screen.
export async function quotaCredentialIdentity(files, extra = '', readFileImpl = readFile) {
  const contents = await Promise.all(files.map(file => readFileImpl(file, 'utf8').catch(() => '<unreadable>')));
  return hash(JSON.stringify([extra, ...contents]));
}

async function requestJSON(url, { fetchImpl, signal, token, body, cursor = false }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cursor ? { 'connect-protocol-version': '1', 'x-cursor-client-type': 'cli' } : {}) },
      body: JSON.stringify(body || {}),
    });
  } catch { throw failure('network', 'Could not reach the quota service. Try Refresh when connected.'); }
  if ([400, 401, 403].includes(response.status)) throw failure('auth', 'Quota access was rejected. Check the connected account in Settings, then Refresh.');
  if (response.status === 429) throw failure('rate_limit', 'The quota service is rate limited. Try Refresh later.');
  if (!response.ok) throw failure('network', 'The quota service is temporarily unavailable. Try Refresh later.');
  try {
    let raw = '';
    for await (const chunk of response.body) {
      raw += Buffer.from(chunk).toString('utf8');
      if (raw.length > 1024 * 1024) throw new Error('oversized');
    }
    return JSON.parse(raw);
  } catch { throw failure('response', 'The quota service returned an unreadable response. Try Refresh later.'); }
}

export function normalizeCursorSdkQuota(data, now = new Date()) {
  const resetsAt = iso(data?.billingCycleEnd);
  // Use dashboard percentages, including bonus usage; spend/limit is not equivalent.
  const windows = [['totalPercentUsed', 'Monthly included'], ['autoPercentUsed', 'Monthly Auto'], ['apiPercentUsed', 'Monthly API models']].flatMap(([id, label]) => {
    const usedPercent = percent(data?.planUsage?.[id]);
    return usedPercent === null ? [] : [{ id, label, bucket: 'Cursor', usedPercent, resetsAt, startsAt: iso(data?.billingCycleStart) }];
  });
  return { runtimeId: 'cursor-agent', status: windows.length ? 'available' : 'unavailable', windows, updatedAt: now.toISOString(), source: 'Cursor account quota (unofficial endpoint)',
    ...(windows.length ? {} : { reason: 'Cursor did not report subscription quota percentages for this account.' }) };
}

export async function readCursorSdkQuota({ apiKey, backendUrl = 'https://api2.cursor.sh', fetchImpl = fetch, timeoutMs = 12000 } = {}) {
  if (backendUrl.replace(/\/$/, '') !== 'https://api2.cursor.sh') return unavailableUsage('cursor-agent', 'Cursor account quota is available only for the default Cursor service.');
  if (!validSecret(apiKey)) throw failure('credentials', 'Sign in to Cursor in Settings, or set CURSOR_API_KEY, to see its quota.');
  const accountKey = hash(apiKey);
  try {
    const options = { fetchImpl, signal: AbortSignal.timeout(timeoutMs) };
    const exchanged = await requestJSON('https://api2.cursor.sh/auth/exchange_user_api_key', { ...options, token: apiKey });
    if (!validSecret(exchanged?.accessToken)) throw failure('response', 'Cursor did not return a usable account session. Sign in again in Settings.');
    const data = await requestJSON('https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage', { ...options, token: exchanged.accessToken, cursor: true });
    return { ...normalizeCursorSdkQuota(data), accountKey };
  } catch (cause) { cause.accountKey = accountKey; throw cause; }
}
