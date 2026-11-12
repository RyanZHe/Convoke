import { readFile, writeFile, rename, rm, stat, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

// These are provider account endpoints, following CodexBar's Claude/Cursor adapters.
// Credentials stay in this process; only normalized measurements leave the reader.
const percent = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(100, value) : null;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const fingerprint = value => createHash('sha256').update(value).digest('hex');
const error = (code, message) => Object.assign(new Error(message), { code });
const labels = { five_hour: '5-hour', seven_day: 'Weekly', seven_day_sonnet: 'Sonnet weekly', seven_day_opus: 'Opus weekly', seven_day_cowork: 'Cowork weekly' };

export function normalizeClaudePlanUsage(data, now = new Date()) {
  const windows = Object.entries(labels).flatMap(([id, label]) => {
    const value = data?.[id];
    if (!value || typeof value !== 'object') return [];
    const usedPercent = percent(value.utilization);
    return usedPercent === null ? [] : [{ id, label, bucket: 'Claude', usedPercent, resetsAt: date(value.resets_at) }];
  });
  return { runtimeId: 'claude', status: windows.length ? 'available' : 'unavailable', windows, updatedAt: now.toISOString(), source: 'Claude account usage', ...(windows.length ? {} : { reason: 'Claude did not report subscription quota percentages for this account.' }) };
}

export function normalizeCursorPlanUsage(data, legacy = null, now = new Date()) {
  const windows = [];
  const resetsAt = date(data?.billingCycleEnd);
  const add = (id, label, value) => {
    const usedPercent = percent(value);
    if (usedPercent !== null) windows.push({ id, label, bucket: 'Cursor', usedPercent, resetsAt, startsAt: date(data?.billingCycleStart) });
  };
  const ratio = value => typeof value?.used === 'number' && Number.isFinite(value.used) && value.used >= 0 && typeof value.limit === 'number' && Number.isFinite(value.limit) && value.limit > 0 ? value.used / value.limit * 100 : null;
  const requests = legacy?.gpt4;
  const requestPercent = ratio({ used: requests?.numRequestsTotal ?? requests?.numRequests, limit: requests?.maxRequestUsage });
  const plan = data?.individualUsage?.plan;
  if (requestPercent !== null) add('requests', 'Monthly requests', requestPercent);
  else {
    const total = percent(plan?.totalPercentUsed) ?? ratio(plan) ?? ratio(data?.individualUsage?.overall) ?? ratio(data?.teamUsage?.pooled);
    add('total', data?.teamUsage?.pooled && !plan && !data?.individualUsage?.overall ? 'Monthly shared pool' : 'Monthly included', total);
    // The dashboard's fractional percentages are already percent units (0.36 means 0.36%).
    add('auto', 'Monthly Auto', plan?.autoPercentUsed);
    add('api', 'Monthly API models', plan?.apiPercentUsed);
  }
  return { runtimeId: 'cursor-agent', status: windows.length ? 'available' : 'unavailable', plan: typeof data?.membershipType === 'string' ? data.membershipType : null, windows, updatedAt: now.toISOString(), source: 'Cursor account usage', ...(windows.length ? {} : { reason: 'Cursor did not report a numeric subscription allowance for this account.' }) };
}

async function jsonFile(file, readFileImpl) {
  try { return JSON.parse(await readFileImpl(file, 'utf8')); }
  catch (cause) {
    if (cause.code === 'ENOENT' || cause.code === 'ENOTDIR') return null;
    throw error('credentials', 'The local sign-in file could not be read. Sign in again in the provider app.');
  }
}

async function accountJSON(url, headers, { fetchImpl, signal, method = 'GET', body }) {
  let response;
  try { response = await fetchImpl(url, { method, body, headers: { Accept: 'application/json', ...headers }, redirect: 'error', signal }); }
  catch { throw error('network', 'Could not reach the usage service. Try Refresh when connected.'); }
  if (response.status === 401 || response.status === 403) throw Object.assign(error('auth', response.status === 403 ? 'Usage access was denied. Sign in again with a subscription account that permits usage access.' : 'The provider session was rejected. Sign in again, then Refresh.'), { status: response.status });
  if (response.status === 429) throw error('rate_limit', 'The usage service is rate limited. Wait a few minutes before refreshing.');
  if (method === 'POST' && response.status === 400) throw error('auth', 'Claude could not renew this session. Run claude auth login, then Refresh.');
  if (!response.ok) throw error('network', 'The usage service is temporarily unavailable. Try Refresh later.');
  try {
    // Bound the response without retaining raw account data in logs or application storage.
    let raw = '';
    for await (const chunk of response.body) {
      raw += Buffer.from(chunk).toString('utf8');
      if (raw.length > 1024 * 1024) throw new Error('oversized');
    }
    return JSON.parse(raw);
  } catch { throw error('response', 'The usage service returned an unreadable response. Try Refresh later.'); }
}

export async function writeClaudeCredentials(file, credentials) {
  // Keep the CLI's refresh-token chain usable. Replace atomically and preserve existing permissions.
  const target = await realpath(file);
  const mode = (await stat(target)).mode & 0o777;
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(credentials), { encoding: 'utf8', mode, flag: 'wx' });
    await rename(temporary, target);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}

const claudeRenewals = new Map();
async function renewClaudeCredentials(file, credentials, { readFileImpl, writeCredentialsImpl, fetchImpl, signal }) {
  if (claudeRenewals.has(file)) return claudeRenewals.get(file);
  const task = (async () => {
    // Claude may have already refreshed since our initial read.
    const current = await jsonFile(file, readFileImpl);
    const oauth = current?.claudeAiOauth;
    if (!oauth || oauth.accessToken !== credentials?.claudeAiOauth?.accessToken) return current;
    if (typeof oauth.refreshToken !== 'string' || !oauth.refreshToken || /[\r\n]/.test(oauth.refreshToken)) throw error('auth', 'Claude access token has expired and has no renewable session. Run claude auth login, then Refresh.');
    const renewed = await accountJSON('https://platform.claude.com/v1/oauth/token', { 'Content-Type': 'application/x-www-form-urlencoded' }, {
      fetchImpl, signal, method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: oauth.refreshToken, client_id: '9d1c250a-e61b-44d9-88ed-5944d1962f5e' }).toString(),
    });
    if (typeof renewed?.access_token !== 'string' || !renewed.access_token || /[\r\n]/.test(renewed.access_token) || typeof renewed.expires_in !== 'number' || !Number.isFinite(renewed.expires_in) || renewed.expires_in <= 0 || renewed.expires_in > 31536000 || (renewed.refresh_token !== undefined && (typeof renewed.refresh_token !== 'string' || !renewed.refresh_token))) throw error('response', 'Claude returned an unreadable session renewal. Try Refresh later.');
    // Preserve unrelated fields and a newer login written by Claude during the network call.
    const latest = await jsonFile(file, readFileImpl);
    if (latest?.claudeAiOauth?.accessToken !== oauth.accessToken || latest?.claudeAiOauth?.refreshToken !== oauth.refreshToken) return latest;
    const updated = { ...latest, claudeAiOauth: { ...latest.claudeAiOauth, accessToken: renewed.access_token, refreshToken: renewed.refresh_token || oauth.refreshToken, expiresAt: Date.now() + renewed.expires_in * 1000 } };
    if (typeof renewed.scope === 'string') updated.claudeAiOauth.scopes = renewed.scope.split(/\s+/).filter(Boolean);
    try { await writeCredentialsImpl(file, updated); }
    catch { throw error('credentials', 'Claude renewed its session, but the local credential file could not be updated. Check its write permissions or run claude auth login.'); }
    return updated;
  })();
  claudeRenewals.set(file, task);
  try { return await task; } finally { if (claudeRenewals.get(file) === task) claudeRenewals.delete(file); }
}

export async function readClaudePlanUsage({ env = process.env, home = os.homedir(), readFileImpl = readFile, writeCredentialsImpl = writeClaudeCredentials, fetchImpl = fetch, timeoutMs = 12000 } = {}) {
  const file = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), '.credentials.json');
  let credentials = env.CLAUDE_CODE_OAUTH_TOKEN ? null : await jsonFile(file, readFileImpl);
  let oauth = credentials?.claudeAiOauth;
  let token = env.CLAUDE_CODE_OAUTH_TOKEN || oauth?.accessToken;
  if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) throw error('credentials', 'No Claude subscription sign-in found. Run claude and sign in, then Refresh.');
  // Refresh-token identity survives normal access-token expiry and rotation.
  const accountKey = fingerprint(env.CLAUDE_CODE_OAUTH_TOKEN || oauth?.refreshToken || token);
  const signal = AbortSignal.timeout(timeoutMs);
  const renew = async () => {
    credentials = await renewClaudeCredentials(file, credentials, { readFileImpl, writeCredentialsImpl, fetchImpl, signal });
    oauth = credentials?.claudeAiOauth;
    token = oauth?.accessToken;
    if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) throw error('credentials', 'Claude sign-in changed during renewal. Try Refresh.');
  };
  try {
    if (!env.CLAUDE_CODE_OAUTH_TOKEN && Array.isArray(oauth.scopes) && !oauth.scopes.includes('user:profile')) throw error('auth', 'Claude sign-in lacks usage access (user:profile). Sign in through claude; setup-token alone cannot read subscription usage.');
    const expired = !env.CLAUDE_CODE_OAUTH_TOKEN && typeof oauth.expiresAt === 'number' && oauth.expiresAt <= Date.now() + 60000;
    if (expired) await renew();
    const fetchUsage = () => accountJSON('https://api.anthropic.com/api/oauth/usage', { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' }, { fetchImpl, signal });
    let data;
    try { data = await fetchUsage(); }
    catch (cause) {
      // A server-rejected access token may expire before the local expiry timestamp.
      if (cause.status !== 401 || expired || env.CLAUDE_CODE_OAUTH_TOKEN || !oauth?.refreshToken) throw cause;
      await renew();
      data = await fetchUsage();
    }
    return { ...normalizeClaudePlanUsage(data), accountKey: fingerprint(env.CLAUDE_CODE_OAUTH_TOKEN || oauth?.refreshToken || token) };
  } catch (cause) { cause.accountKey = accountKey; throw cause; }
}

export async function readCursorDatabaseToken(file) {
  // Node 22+ and Electron's bundled Node provide SQLite without an additional native dependency.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const value = db.prepare("SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'").get()?.value;
    if (typeof value === 'string') return value;
    if (value instanceof Uint8Array) {
      const bytes = Buffer.from(value);
      return bytes.length > 1 && bytes[1] === 0 ? bytes.toString('utf16le').replace(/^\uFEFF/, '') : bytes.toString('utf8');
    }
    return null;
  } finally { db.close(); }
}

export function cursorSession(token, now = Date.now()) {
  try {
    if (typeof token !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const user = typeof payload.sub === 'string' ? payload.sub.split('|').at(-1) : '';
    if (!user || !/^[\w-]+$/.test(user) || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp * 1000 <= now + 60000) return null;
    return { cookie: `WorkosCursorSessionToken=${encodeURIComponent(user + '::' + token)}`, user, accountKey: fingerprint(user) };
  } catch { return null; }
}

export async function readCursorPlanUsage({ env = process.env, home = os.homedir(), platform = process.platform, readFileImpl = readFile, readDatabaseTokenImpl = readCursorDatabaseToken, decryptTokenImpl, fetchImpl = fetch, timeoutMs = 12000 } = {}) {
  const config = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home, '.config');
  const appRoot = platform === 'win32' ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Cursor') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Cursor') : path.join(config, 'Cursor');
  const candidates = [];
  let encrypted = false;
  try {
    let token = await readDatabaseTokenImpl(path.join(appRoot, 'User', 'globalStorage', 'state.vscdb'));
    if (typeof token === 'string' && token.startsWith('cursor-safe-storage:')) {
      encrypted = true;
      if (decryptTokenImpl && token.startsWith('cursor-safe-storage:v1:')) token = await decryptTokenImpl(Buffer.from(token.slice('cursor-safe-storage:v1:'.length), 'base64'));
    }
    const session = cursorSession(token);
    if (session) candidates.push(session);
  } catch { /* A CLI-only sign-in remains eligible when the desktop store is missing or locked. */ }
  const agentFiles = [...new Set([platform === 'win32' ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'cursor', 'auth.json') : path.join(config, 'cursor', 'auth.json'), path.join(config, 'cursor', 'auth.json')])];
  for (const file of agentFiles) {
    try {
      const credentials = await jsonFile(file, readFileImpl);
      const session = cursorSession(credentials?.accessToken);
      if (session && !candidates.some(candidate => candidate.cookie === session.cookie)) candidates.push(session);
    } catch { /* Continue to another known local store without exposing its contents. */ }
  }
  if (!candidates.length) throw error('credentials', encrypted ? 'Cursor desktop sign-in is encrypted and could not be read. Sign in with agent login, then Refresh.' : 'No valid Cursor sign-in found. Open Cursor or run agent login, then Refresh.');
  const signal = AbortSignal.timeout(timeoutMs);
  for (let index = 0; index < candidates.length; index++) {
    const session = candidates[index];
    try {
      const options = { fetchImpl, signal };
      const headers = { Cookie: session.cookie };
      const data = await accountJSON('https://cursor.com/api/usage-summary', headers, options);
      let legacy = null;
      // Legacy request plans are exposed by a separate endpoint; its failure must not hide plan data.
      if (!data?.individualUsage?.plan && !data?.individualUsage?.overall && !data?.teamUsage?.pooled) {
        try { legacy = await accountJSON(`https://cursor.com/api/usage?user=${encodeURIComponent(session.user)}`, headers, options); } catch { /* Optional legacy detail. */ }
      }
      return { ...normalizeCursorPlanUsage(data, legacy), accountKey: session.accountKey };
    } catch (cause) {
      cause.accountKey = session.accountKey;
      if (cause.code !== 'auth' || index === candidates.length - 1) throw cause;
    }
  }
}
