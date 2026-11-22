import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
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

// Fingerprints are backend-only. Read the file on every cache lookup so external
// sign-in changes cannot keep a previous account's measurements on screen.
export async function quotaCredentialIdentity(files, extra = '', readFileImpl = readFile) {
  const contents = await Promise.all(files.map(file => readFileImpl(file, 'utf8').catch(() => '<unreadable>')));
  return hash(JSON.stringify([extra, ...contents]));
}

async function requestJSON(url, { fetchImpl, signal, token, body, form = false, cursor = false }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', signal,
      headers: { Accept: 'application/json', 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cursor ? { 'connect-protocol-version': '1', 'x-cursor-client-type': 'cli' } : {}) },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body || {}),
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
  return { runtimeId: 'cursor-agent', status: windows.length ? 'available' : 'unavailable', windows, updatedAt: now.toISOString(), source: 'Connected Cursor account quota',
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

export function normalizeAntigravityQuota(data, { models = false, requestedAt = Date.now(), now = new Date() } = {}) {
  const windows = new Map();
  const add = (id, bucket, label, quota, duration) => {
    const remaining = percent(typeof quota?.remainingFraction === 'number' ? quota.remainingFraction * 100 : null);
    if (remaining === null) return;
    let resetsAt = iso(quota.resetTime);
    // A full, untouched window has no meaningful reset countdown yet.
    if (!models && remaining === 100 && !quota.description && duration && resetsAt && Math.abs(Date.parse(resetsAt) - requestedAt - duration * 60000) <= 60000) resetsAt = null;
    const window = { id, bucket, label, usedPercent: 100 - remaining, resetsAt };
    if (!windows.has(id) || window.usedPercent > windows.get(id).usedPercent) windows.set(id, window);
  };
  if (models) {
    for (const [id, model] of Object.entries(data?.models || {})) {
      const family = model?.modelProvider === 'MODEL_PROVIDER_GOOGLE' || id.startsWith('gemini-') ? 'Gemini'
        : model?.modelProvider === 'MODEL_PROVIDER_ANTHROPIC' || id.startsWith('claude-') ? 'Claude'
          : model?.modelProvider === 'MODEL_PROVIDER_OPENAI' || id.startsWith('gpt-') ? 'GPT' : null;
      if (!family) continue;
      add(`${family}-quota`, family, 'Reported quota', model.quotaInfo);
      add(`${family}-weekly`, family, 'Weekly', model.weeklyQuotaInfo);
    }
  } else {
    const groups = Array.isArray(data?.groups) && data.groups.some(group => Array.isArray(group?.buckets) && group.buckets.length) ? data.groups : [{ buckets: data?.buckets }];
    for (const group of groups) for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      if (bucket?.disabled || typeof bucket?.bucketId !== 'string') continue;
      const id = bucket.bucketId;
      const family = /^gemini-(argon|carbon)-/.test(id) ? group.displayName || `Gemini ${id.split('-')[1]}` : id.startsWith('gemini-') ? 'Gemini' : id.startsWith('3p-') ? 'Claude & GPT (shared)' : group.displayName || id;
      add(id, String(family).slice(0, 120), bucket.window === 'weekly' ? 'Weekly' : bucket.window === '5h' ? '5-hour' : String(bucket.displayName || 'Reported quota').slice(0, 120), bucket, bucket.window === 'weekly' ? 10080 : bucket.window === '5h' ? 300 : null);
    }
  }
  return { runtimeId: 'antigravity', status: windows.size ? 'available' : 'unavailable', windows: [...windows.values()], updatedAt: now.toISOString(), source: 'Connected Google account quota',
    ...(windows.size ? {} : { reason: 'Google did not return usable Antigravity quota information for this account.' }) };
}

export function createAntigravityQuotaReader({ profileDirectory, fetchImpl = fetch, readFileImpl = readFile, timeoutMs = 30000, platform = process.platform, arch = process.arch } = {}) {
  const tokenPath = path.join(profileDirectory, 'antigravity-acp', 'acp_token.json');
  const nativeTokenPath = path.join(profileDirectory, 'antigravity-acp', 'antigravity-oauth-token');
  let cachedToken, generation = 0;
  return {
    clear() { generation++; cachedToken = null; },
    identity(auth, native = false) { return quotaCredentialIdentity([native ? nativeTokenPath : tokenPath], JSON.stringify([auth.method, auth.project || '', generation]), readFileImpl); },
    async read(auth, { native = false } = {}) {
      if (!['oauth-personal', 'oauth-business'].includes(auth.method)) return unavailableUsage('antigravity', 'Google account quota requires Google sign-in. API-key and Vertex connections use separate billing.');
      let token;
      try { token = JSON.parse(await readFileImpl(native ? nativeTokenPath : tokenPath, 'utf8')); }
      catch { throw failure('credentials', 'Sign in with Google in Antigravity Settings to see its quota.'); }
      const nativeToken = native ? token?.token : null;
      if (native) {
        if (!token?.auth_method || (token.auth_method === 'consumer') !== (auth.method === 'oauth-personal')) throw failure('credentials', 'Sign in with the selected Google account method to see its quota.');
        if (!validSecret(nativeToken?.access_token) || !Number.isFinite(Date.parse(nativeToken.expiry))) throw failure('credentials', 'Google sign-in could not be read. Sign in again in Settings.');
        if (Date.parse(nativeToken.expiry) <= Date.now()) throw failure('credentials', 'Refresh models in Antigravity Settings to renew the Google session for quota.');
      } else if (![token?.client_id, token?.client_secret, token?.refresh_token].every(validSecret) || (token.project_id !== undefined && typeof token.project_id !== 'string')) throw failure('credentials', 'Google sign-in could not be read. Sign in again in Settings.');
      const project = native ? auth.project : token.project_id;
      const accountKey = hash(JSON.stringify([native ? token.id_token_email : token.client_id, nativeToken?.refresh_token || token.refresh_token, project || '', auth.method, auth.project || '']));
      const startedGeneration = generation;
      const options = { fetchImpl, signal: AbortSignal.timeout(timeoutMs) };
      try {
        if (!native && (!cachedToken || cachedToken.accountKey !== accountKey || cachedToken.expiresAt <= Date.now() + 60000)) {
          cachedToken = null;
          const refreshed = await requestJSON('https://oauth2.googleapis.com/token', { ...options, form: true, body: { client_id: token.client_id, client_secret: token.client_secret, refresh_token: token.refresh_token, grant_type: 'refresh_token' } });
          if (!validSecret(refreshed?.access_token) || typeof refreshed.expires_in !== 'number' || !Number.isFinite(refreshed.expires_in) || refreshed.expires_in <= 0) throw failure('response', 'Google returned an unreadable session renewal. Sign in again in Settings.');
          if (generation !== startedGeneration) throw failure('credentials', 'Google connection changed. Refresh quota.');
          cachedToken = { accountKey, token: refreshed.access_token, expiresAt: Date.now() + refreshed.expires_in * 1000 };
        }
        const accessToken = native ? nativeToken.access_token : cachedToken.token;
        const daily = 'https://daily-cloudcode-pa.googleapis.com', prod = 'https://cloudcode-pa.googleapis.com';
        const endpoints = auth.method === 'oauth-business' ? [prod, daily] : [daily, prod];
        const fetchWindows = async (operation, models = false) => {
          const results = await Promise.allSettled(endpoints.map(async endpoint => {
            const requestedAt = Date.now();
            const data = await requestJSON(`${endpoint}/v1internal:${operation}`, { ...options, token: accessToken, body: project ? { project } : {},
              // The quota service uses the same client identity as the ACP runtime.
              fetchImpl: (url, init) => fetchImpl(url, { ...init, headers: { ...init.headers, 'User-Agent': `antigravity/hub/2.24.0 (aidev_client; os_type=${platform}; arch=${arch}; cl=963137146)` } }) });
            return normalizeAntigravityQuota(data, { models, requestedAt }).windows;
          }));
          const merged = new Map();
          for (const result of results) if (result.status === 'fulfilled') for (const window of result.value) if (!merged.has(window.id)) merged.set(window.id, window);
          return { windows: [...merged.values()], errors: results.filter(result => result.status === 'rejected').map(result => result.reason) };
        };
        let result = await fetchWindows('retrieveUserQuotaSummary');
        if (!result.windows.length) {
          const fallback = await fetchWindows('fetchAvailableModels', true);
          result = { windows: fallback.windows, errors: [...result.errors, ...fallback.errors] };
        }
        if (!result.windows.length && result.errors.length) throw result.errors.find(cause => cause.code === 'auth') || result.errors[0];
        return { ...normalizeAntigravityQuota({}), status: result.windows.length ? 'available' : 'unavailable', windows: result.windows, ...(result.windows.length ? { reason: undefined } : {}), accountKey };
      } catch (cause) {
        if (cause.code === 'auth') cachedToken = null;
        cause.accountKey = accountKey; throw cause;
      }
    },
  };
}
