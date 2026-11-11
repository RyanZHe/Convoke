import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createAntigravityQuotaReader, normalizeAntigravityQuota, normalizeCursorSdkQuota, quotaCredentialIdentity, readCursorSdkQuota } from '../src/native-quota.js';
import { runCursorSdk } from '../src/sdk-worker.js';
import { createSdkProvider } from '../src/native-sdk.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const response = data => Response.json(data);
const token = { client_id: 'client-id', client_secret: 'client-secret', refresh_token: 'google-refresh', project_id: 'project-a' };
const summary = remainingFraction => ({ groups: [{ buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction, resetTime: '2026-12-01T12:00:00Z' }, { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.8 }] }] });

test('native Cursor uses reported bonus-inclusive percentages and epoch-ms reset times', () => {
  const report = normalizeCursorSdkQuota({ billingCycleEnd: '1796083200000', planUsage: { totalPercentUsed: 0.36, autoPercentUsed: 0, apiPercentUsed: 125, used: 10, limit: 100 } });
  assert.deepEqual(report.windows.map(window => window.usedPercent), [0.36, 0, 100]);
  assert.equal(report.windows[0].resetsAt, '2026-12-01T00:00:00.000Z');
  assert.equal(normalizeCursorSdkQuota({ planUsage: { used: 10, limit: 100, totalPercentUsed: '10' } }).status, 'unavailable');
  assert.equal(normalizeCursorSdkQuota({ billingCycleEnd: 'garbage', planUsage: { totalPercentUsed: 5 } }).windows[0].resetsAt, null);
});

test('Cursor exchanges only the connected SDK key and reads the dashboard RPC', async () => {
  const requests = [];
  const report = await readCursorSdkQuota({ apiKey: 'sdk-key', fetchImpl: async (url, init) => {
    requests.push(url);
    assert.equal(init.redirect, 'error'); assert.equal(init.method, 'POST');
    assert.equal(init.body, '{}');
    if (url.endsWith('exchange_user_api_key')) { assert.equal(init.headers.Authorization, 'Bearer sdk-key'); return response({ accessToken: 'account-token' }); }
    assert.equal(init.headers.Authorization, 'Bearer account-token');
    assert.equal(init.headers['connect-protocol-version'], '1');
    return response({ planUsage: { totalPercentUsed: 12 } });
  } });
  assert.deepEqual(requests, ['https://api2.cursor.sh/auth/exchange_user_api_key', 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage']);
  assert.equal(report.windows[0].usedPercent, 12);
  assert.match(report.accountKey, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(report).includes('sdk-key')); assert.ok(!JSON.stringify(report).includes('account-token'));
});

test('Cursor quota errors are safe and custom backends never send their keys to production', async () => {
  for (const [status, code] of [[401, 'auth'], [403, 'auth'], [429, 'rate_limit'], [503, 'network']]) {
    await assert.rejects(readCursorSdkQuota({ apiKey: 'sdk-key', fetchImpl: async () => new Response('secret-response', { status }) }), cause => cause.code === code && !cause.message.includes('secret') && /^[a-f0-9]{64}$/.test(cause.accountKey));
  }
  await assert.rejects(readCursorSdkQuota({ apiKey: 'sdk-key', fetchImpl: async () => { throw new Error('sdk-key'); } }), cause => cause.code === 'network' && !cause.message.includes('sdk-key'));
  await assert.rejects(readCursorSdkQuota({ apiKey: 'sdk-key', fetchImpl: async () => response({ accessToken: null }) }), cause => cause.code === 'response');
  await assert.rejects(readCursorSdkQuota({ apiKey: '' }), cause => cause.code === 'credentials');
  const unsupported = await readCursorSdkQuota({ apiKey: 'private-key', backendUrl: 'https://custom.example', fetchImpl: () => assert.fail('must not request production') });
  assert.equal(unsupported.status, 'unavailable');
});

test('Cursor worker quota uses SDK credential precedence without creating an agent', async t => {
  const previous = process.env.CURSOR_API_KEY;
  const previousBackend = process.env.CURSOR_BACKEND_URL;
  delete process.env.CURSOR_API_KEY; delete process.env.CURSOR_BACKEND_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.CURSOR_API_KEY; else process.env.CURSOR_API_KEY = previous;
    if (previousBackend === undefined) delete process.env.CURSOR_BACKEND_URL; else process.env.CURSOR_BACKEND_URL = previousBackend;
  });
  let key;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('exchange_user_api_key')) { key = init.headers.Authorization; return response({ accessToken: 'account-token' }); }
    return response({ planUsage: { totalPercentUsed: 4 } });
  });
  const sdk = { FileCredentialStore: class { async load() { return { apiKey: 'saved-sdk-key', backendUrl: 'https://api2.cursor.sh' }; } } };
  const packet = { action: 'usage', runtime: { id: 'cursor-agent' }, authPath: '/private/auth.json' };
  assert.equal((await runCursorSdk(packet, () => assert.fail('no events expected'), sdk)).windows[0].usedPercent, 4);
  assert.equal(key, 'Bearer saved-sdk-key');
  process.env.CURSOR_API_KEY = 'environment-sdk-key';
  await runCursorSdk(packet, () => {}, sdk); assert.equal(key, 'Bearer environment-sdk-key');
});

test('Google normalizes shared windows, untouched resets, disabled buckets, and older model quotas', () => {
  const requestedAt = Date.parse('2026-11-10T00:00:00Z');
  const data = summary(0.6);
  data.groups[0].buckets.push({ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 1, resetTime: new Date(requestedAt + 10080 * 60000).toISOString() }, { bucketId: 'disabled', disabled: true, remainingFraction: 0 }, { bucketId: 'unknown', remainingFraction: '0.2' });
  const report = normalizeAntigravityQuota(data, { requestedAt });
  assert.deepEqual(report.windows.map(window => [window.bucket, window.label, window.usedPercent]), [['Gemini', '5-hour', 40], ['Claude & GPT (shared)', 'Weekly', 20], ['Gemini', 'Weekly', 0]]);
  assert.equal(report.windows[2].resetsAt, null);
  const models = normalizeAntigravityQuota({ models: { 'gemini-a': { quotaInfo: { remainingFraction: 0.7 } }, 'gemini-b': { quotaInfo: { remainingFraction: 0.3 }, weeklyQuotaInfo: { remainingFraction: 0.8 } } } }, { models: true });
  assert.equal(models.windows[0].usedPercent, 70); assert.equal(models.windows[0].label, 'Reported quota');
  assert.equal(models.windows[1].label, 'Weekly');
  assert.equal(normalizeAntigravityQuota({}).status, 'unavailable');
});

test('Google refreshes the private ACP token, merges hosts by metered-host priority, and renews on account changes', async () => {
  let saved = token, renewals = 0;
  const hosts = [];
  const reader = createAntigravityQuotaReader({ profileDirectory: '/private/profile', readFileImpl: async file => {
    assert.equal(file, path.join('/private/profile', 'antigravity-acp', 'acp_token.json')); return JSON.stringify(saved);
  }, fetchImpl: async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url === 'https://oauth2.googleapis.com/token') {
      renewals++; assert.equal(new URLSearchParams(init.body).get('refresh_token'), saved.refresh_token);
      return response({ access_token: 'google-access', expires_in: 3600 });
    }
    hosts.push(url);
    assert.equal(init.headers.Authorization, 'Bearer google-access'); assert.match(init.headers['User-Agent'], /antigravity\/hub/);
    assert.deepEqual(JSON.parse(init.body), { project: 'project-a' });
    const data = summary(url.includes('daily-') ? 0.7 : 0.2);
    if (!url.includes('daily-')) data.groups[0].buckets.push({ bucketId: 'prod-extra', remainingFraction: 0.5 });
    return response(data);
  } });
  const firstIdentity = await reader.identity({ method: 'oauth-personal' });
  const personal = await reader.read({ method: 'oauth-personal' });
  assert.equal(personal.windows[0].usedPercent, 30); assert.equal(personal.windows.length, 3);
  const business = await reader.read({ method: 'oauth-business' });
  assert.equal(business.windows[0].usedPercent, 80);
  await reader.read({ method: 'oauth-business' }); assert.equal(renewals, 2);
  saved = { ...token, refresh_token: 'another-google-account' };
  assert.notEqual(await reader.identity({ method: 'oauth-personal' }), firstIdentity);
  assert.notEqual((await reader.read({ method: 'oauth-business' })).accountKey, business.accountKey);
  assert.equal(renewals, 3); assert.equal(hosts.length, 8);
  assert.ok(!JSON.stringify(personal).includes('google-access')); assert.ok(!JSON.stringify(personal).includes('google-refresh'));
  reader.clear(); await reader.read({ method: 'oauth-business' }); assert.equal(renewals, 4);
});

test('Google falls back to model quotas and handles partial host failures', async () => {
  let modelCalls = 0;
  const reader = createAntigravityQuotaReader({ profileDirectory: '/private', readFileImpl: async () => JSON.stringify(token), fetchImpl: async url => {
    if (url.includes('oauth2')) return response({ access_token: 'access', expires_in: 3600 });
    if (url.includes('daily-')) return new Response('', { status: 503 });
    if (url.endsWith('retrieveUserQuotaSummary')) return response({ groups: [] });
    modelCalls++; return response({ models: { 'gemini-a': { quotaInfo: { remainingFraction: 0.25 } } } });
  } });
  const report = await reader.read({ method: 'oauth-personal' });
  assert.equal(report.windows[0].usedPercent, 75); assert.equal(modelCalls, 1);
});

test('Google API-key modes do not read OAuth credentials; auth and malformed responses stay safe', async () => {
  const unsupported = createAntigravityQuotaReader({ profileDirectory: '/private', readFileImpl: () => assert.fail('must not read token'), fetchImpl: () => assert.fail('must not request quota') });
  assert.equal((await unsupported.read({ method: 'gemini-api-key' })).status, 'unavailable');
  assert.equal((await unsupported.read({ method: 'agent-platform' })).status, 'unavailable');
  for (const data of [null, {}, { ...token, client_secret: '\r\n' }]) {
    const reader = createAntigravityQuotaReader({ profileDirectory: '/private', readFileImpl: async () => JSON.stringify(data) });
    await assert.rejects(reader.read({ method: 'oauth-personal' }), cause => cause.code === 'credentials');
  }
  const reader = createAntigravityQuotaReader({ profileDirectory: '/private', readFileImpl: async () => JSON.stringify(token), fetchImpl: async () => new Response('secret-provider-details', { status: 401 }) });
  await assert.rejects(reader.read({ method: 'oauth-personal' }), cause => cause.code === 'auth' && !cause.message.includes('secret-provider') && /^[a-f0-9]{64}$/.test(cause.accountKey));
});

test('quota cache fingerprints detect file replacement and environment key changes', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-quota-'));
  try {
    const file = path.join(directory, 'auth.json');
    const absent = await quotaCredentialIdentity([file]);
    await writeFile(file, 'first'); const first = await quotaCredentialIdentity([file]);
    await writeFile(file, 'other'); const second = await quotaCredentialIdentity([file]);
    assert.notEqual(absent, first); assert.notEqual(first, second);
    assert.notEqual(await quotaCredentialIdentity([], 'env-key-a'), await quotaCredentialIdentity([], 'env-key-b'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

async function quotaServer(t, { cursorRead, googleRead, cursorIdentity, googleIdentity, legacyRead = () => assert.fail('native must not read CLI credentials') }) {
  const runtimes = [{ id: 'cursor-agent', enabled: true, transport: 'native' }, { id: 'antigravity', enabled: true }];
  const server = createApp({ store: { data: seededData(), save() {} }, env: {}, detectRuntimesImpl: async () => ({ runtimes }), readCursorPlanUsageImpl: legacyRead,
    providerHubImpl: { cursorAccount: cursorRead, cursorUsageIdentity: cursorIdentity, close() {} },
    antigravityImpl: { usage: googleRead, usageIdentity: googleIdentity },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = async (refresh = false) => {
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api/usage${refresh ? '?refresh=1' : ''}`);
    assert.equal(result.status, 200); return result.json();
  };
  return { get, runtimes };
}
const report = (runtimeId, usedPercent, accountKey) => ({ runtimeId, status: 'available', windows: [{ id: 'quota', label: 'Reported quota', bucket: runtimeId, usedPercent }], updatedAt: '2026-11-10T10:00:00Z', accountKey });

test('usage API includes both native quotas, deduplicates requests, hides identity, and clears externally switched accounts', async t => {
  let account = 'account-a', cursorCalls = 0, googleCalls = 0, mode = 'success';
  const read = id => async () => {
    if (id === 'cursor-agent') cursorCalls++; else googleCalls++;
    if (mode !== 'success') throw Object.assign(new Error('Quota service offline.'), { code: mode, accountKey: account });
    return report(id, account === 'account-a' ? 30 : 80, account);
  };
  const { get } = await quotaServer(t, { cursorRead: read('cursor-agent'), googleRead: read('antigravity'), cursorIdentity: async () => account, googleIdentity: async () => account });
  const first = await get(); assert.equal(first.agents[2].windows[0].usedPercent, 30); assert.equal(first.agents[3].windows[0].usedPercent, 30);
  assert.ok(!JSON.stringify(first).includes('account-a'));
  await Promise.all([get(), get()]); assert.equal(cursorCalls, 1); assert.equal(googleCalls, 1);
  mode = 'network'; const stale = await get(true); assert.equal(stale.agents[2].stale, true); assert.equal(stale.agents[3].stale, true);
  account = 'account-b'; const changed = await get(); assert.equal(changed.agents[2].windows.length, 0); assert.equal(changed.agents[3].windows.length, 0);
  mode = 'success'; assert.equal((await get(true)).agents[2].windows[0].usedPercent, 80);
  mode = 'auth'; const rejected = await get(true); assert.equal(rejected.agents[2].windows.length, 0); assert.equal(rejected.agents[3].windows.length, 0);
});

test('usage API discards in-flight quota responses when credentials change', async t => {
  let account = 'account-a', release, markStarted;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { markStarted = resolve; });
  const { get } = await quotaServer(t, { cursorRead: async () => { markStarted(); await pending; return report('cursor-agent', 30, 'account-a'); }, googleRead: async () => report('antigravity', 20, account), cursorIdentity: async () => account, googleIdentity: async () => account });
  const request = get();
  // Wait until the reader has started, then switch before its response is received.
  await started; account = 'account-b'; release();
  const result = await request;
  assert.equal(result.agents[2].windows.length, 0); assert.match(result.agents[2].reason, /connection changed/);
});

test('switching Cursor transport and disabling Google drops native quota caches', async t => {
  let legacyCalls = 0;
  const { get, runtimes } = await quotaServer(t, { cursorRead: async () => report('cursor-agent', 10, 'native'), googleRead: async () => report('antigravity', 20, 'google'), cursorIdentity: async () => 'native', googleIdentity: async () => 'google', legacyRead: async () => { legacyCalls++; return report('cursor-agent', 90, 'cli'); } });
  await get(); runtimes[0].transport = 'cli'; runtimes[1].enabled = false;
  const changed = await get(); assert.equal(changed.agents[2].windows[0].usedPercent, 90); assert.equal(changed.agents[3].windows.length, 0); assert.equal(legacyCalls, 1);
});

test('SDK worker preserves safe quota error metadata for same-account stale handling', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-quota-worker-'));
  try {
    const file = path.join(directory, 'worker.mjs');
    await writeFile(file, `for await (const chunk of process.stdin) {}\nprocess.stdout.write(JSON.stringify({type:'error',message:'Quota unavailable.',code:'network',accountKey:'${'a'.repeat(64)}'})+'\\n');`);
    const { spawn } = await import('node:child_process');
    const sdk = createSdkProvider({ spawnImpl: (exec, args, options) => spawn(exec, [file], options) });
    await assert.rejects(sdk.execute({ action: 'usage', runtime: { id: 'cursor-agent' }, cwd: directory }, { env: {} }), cause => cause.code === 'network' && cause.accountKey === 'a'.repeat(64));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('real Cursor SDK quota worker returns a complete network result and exits normally on Windows', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-quota-exit-'));
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    const exchange = req.url.endsWith('exchange_user_api_key');
    assert.equal(req.headers.authorization, exchange ? 'Bearer fixture-sdk-key' : 'Bearer fixture-access-token');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(exchange ? { accessToken: 'fixture-access-token' } : { planUsage: { totalPercentUsed: 17 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const shim = path.join(directory, 'fetch-shim.mjs');
    await writeFile(shim, `const request = globalThis.fetch; globalThis.fetch = (url, init) => request(new URL(new URL(url).pathname, 'http://127.0.0.1:${server.address().port}'), init);`);
    const sdk = createSdkProvider({ spawnImpl: (exec, args, options) => spawn(exec, ['--import', pathToFileURL(shim).href, ...args], options) });
    const result = await sdk.execute({ action: 'usage', runtime: { id: 'cursor-agent' }, cwd: directory, authPath: path.join(directory, 'absent.json') }, { env: { ...process.env, CURSOR_API_KEY: 'fixture-sdk-key', CURSOR_BACKEND_URL: '' }, timeoutMs: 10000 });
    assert.equal(result.windows[0].usedPercent, 17); assert.equal(calls, 2);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
