import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeClaudePlanUsage, normalizeCursorPlanUsage, cursorSession, readClaudePlanUsage, readCursorPlanUsage, readCursorDatabaseToken, writeClaudeCredentials } from '../src/subscription-usage.js';
import { normalizeOpenCodeUsage, readOpenCodePlanUsage, splitOpenCodeUsage } from '../src/opencode-usage.js';
import { normalizeOpenRouterUsage, readOpenRouterUsage } from '../src/openrouter-usage.js';
import { candidatePacing } from '../public/model-presets.js';
import { forecastWindowApplies } from '../public/usage-forecast.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const response = data => new Response(JSON.stringify(data));
const token = (user = 'user_test', expires = Date.now() / 1000 + 3600) => `header.${Buffer.from(JSON.stringify({ sub: `auth0|${user}`, exp: expires })).toString('base64url')}.signature`;

test('OpenCode Go windows and Zen budgets go to their own agents and stay scoped to the models they cover', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const reset = now + 3 * 3600000;
  const report = normalizeOpenCodeUsage({
    workspace: { id: 'private-workspace', name: 'Offline fixture' },
    go: { rolling: { percent: 37, resetsAt: reset }, weekly: { percent: 0 }, monthly: { percent: 100, limited: true } },
    budgets: [
      { id: 'general', limit: 40, spent: 5, coverage: 'all', resetsAt: reset },
      { id: 'individual', limit: 20, spent: 12, per: 'model', models: [
        { providerID: 'opencode', modelID: 'test-a', spent: 12 },
        { providerID: 'opencode', modelID: 'test-b', spent: 2 },
      ] },
    ],
  }, new Date(now));
  assert.deepEqual(report.windows.map(window => window.usedPercent), [37, 0, 100, 12.5, 60, 10]);
  assert.equal(report.windows[0].resetsAt, '2026-12-03T15:00:00.000Z');
  assert.ok(!JSON.stringify(report).includes('private-workspace'));
  const parts = splitOpenCodeUsage(report);
  const [go, zen] = parts;
  assert.deepEqual(parts.map(part => [part.runtimeId, part.status, part.windows.map(window => window.usedPercent)]), [['opencode-go', 'available', [37, 0, 100]], ['opencode-zen', 'available', [12.5, 60, 10]]]);
  assert.ok(!('reason' in go) && !('reason' in zen));
  const scoped = zen.windows.filter(window => forecastWindowApplies('opencode-zen', 'opencode/test-b', window));
  assert.deepEqual(scoped.map(window => window.usedPercent), [12.5, 10]);
  assert.equal(candidatePacing(parts, 'opencode-go', 'opencode-go/test', now).exhausted, true);
  assert.equal(candidatePacing(parts, 'opencode-zen', 'opencode/test-b', now).exhausted, false);
  assert.equal(candidatePacing(parts, 'openrouter', 'openrouter/test/model', now), null);
  assert.equal(normalizeOpenCodeUsage(null).status, 'unavailable');
});

test('each OpenCode agent explains its own missing limits', () => {
  const goOnly = splitOpenCodeUsage(normalizeOpenCodeUsage({ workspace: { id: 'w' }, go: { rolling: { percent: 5 } }, budgets: [] }));
  assert.deepEqual(goOnly.map(part => part.status), ['available', 'unavailable']);
  assert.match(goOnly[1].reason, /No OpenCode Zen budgets/);
  const none = splitOpenCodeUsage(normalizeOpenCodeUsage({ workspace: { id: 'w' }, budgets: [] }));
  assert.match(none[0].reason, /no Go limits/);
  const signedOut = splitOpenCodeUsage(normalizeOpenCodeUsage(null));
  assert.deepEqual(signedOut.map(part => part.reason), Array(2).fill('Connect your OpenCode account in the CLI, then refresh Usage.'));
  const stale = splitOpenCodeUsage({ ...goOnly[0], windows: goOnly[0].windows, stale: true, reason: 'Offline. Showing last reported usage.' });
  assert.deepEqual([stale[0].stale, stale[0].reason], [true, 'Offline. Showing last reported usage.']);
  assert.deepEqual([stale[1].stale, stale[1].reason], [undefined, goOnly[1].reason], 'Zen has nothing old to show');
  assert.equal(splitOpenCodeUsage(undefined).length, 2);
});

test('OpenCode reads usage through the installed CLI without issuing a chat turn or exposing raw errors', async () => {
  const runtime = { id: 'opencode-go', executablePath: process.execPath };
  const report = await readOpenCodePlanUsage({ runtime, env: { ELECTRON_RUN_AS_NODE: '1' }, execFileImpl: async (file, args, options) => {
    assert.equal(file, process.execPath);
    assert.deepEqual(args, ['api', 'experimental.usage.limits', '--standalone']);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
    return { stdout: JSON.stringify({ data: { workspace: { id: 'private-id' }, go: { rolling: { percent: 42 } }, budgets: [] } }) };
  } });
  assert.equal(report.windows[0].usedPercent, 42);
  await assert.rejects(readOpenCodePlanUsage({ runtime, execFileImpl: async () => { throw new Error('private CLI output'); } }), error => error.code === 'response' && !error.message.includes('private'));
});

test('OpenRouter free requests and credit budgets apply only to OpenRouter models', () => {
  const now = new Date('2026-12-03T18:00:00Z');
  const report = normalizeOpenRouterUsage({
    label: 'sk-or-v1-private', workspace_id: 'private-workspace',
    free_model_daily_requests: { used: 250, limit: 1000, remaining: 750 },
    budgets: [
      { scope: 'key_limit', budget_id: 'private-budget', limit_usd: 50, spend_usd: 12.5, reset_interval: 'monthly', resets_at: '2027-01-01T00:00:00.000Z' },
      { scope: 'workspace', limit_usd: 10, spend_usd: 9, reset_interval: 'weekly', resets_at: '2026-12-07T00:00:00.000Z' },
      { scope: 'guardrail', limit_usd: null, spend_usd: 1, reset_interval: null },
    ],
  }, now);
  assert.deepEqual(report.windows.map(window => [window.label, window.usedPercent]), [['Daily free requests', 25], ['Monthly key limit', 25], ['Weekly workspace budget', 90]]);
  assert.equal(report.windows[0].resetsAt, '2026-12-04T00:00:00.000Z');
  assert.equal(report.windows[1].startsAt, '2026-12-01T00:00:00.000Z');
  assert.ok(!JSON.stringify(report).includes('private'));
  assert.equal(report.runtimeId, 'openrouter');
  const applies = model => report.windows.filter(window => forecastWindowApplies('openrouter', model, window)).map(window => window.id);
  assert.deepEqual(applies('openrouter/test/model:free'), ['free-daily', 'budget-0', 'budget-1']);
  assert.deepEqual(applies('openrouter/test/model'), ['budget-0', 'budget-1']);
  assert.equal(candidatePacing([report], 'openrouter', 'openrouter/test/model', now.getTime()).label, 'Weekly workspace budget');
  assert.equal(candidatePacing([report], 'opencode-go', 'opencode-go/test', now.getTime()), null);
  const spent = normalizeOpenRouterUsage({ budgets: [{ scope: 'key_limit', limit_usd: 5, spend_usd: 5, reset_interval: 'daily', resets_at: '2026-12-04T00:00:00Z' }] }, now);
  assert.equal(candidatePacing([spent], 'openrouter', 'openrouter/test/model:free', now.getTime()).exhausted, true);
  assert.equal(normalizeOpenRouterUsage({}).status, 'unavailable');
});

test('OpenRouter usage reuses the key saved in OpenCode and keeps it out of reports and errors', async () => {
  const runtime = { id: 'openrouter', executablePath: process.execPath };
  const secret = 'sk-or-v1-offline-secret';
  const exported = JSON.stringify([{ id: 'cred_test', integrationID: 'openrouter', label: 'OpenRouter', active: true, value: { type: 'key', key: secret } }]);
  const execFileImpl = async (file, args, options) => {
    assert.deepEqual(args, ['auth', 'export', 'openrouter', '--standalone']);
    assert.equal(options.cwd, os.tmpdir());
    return { stdout: exported };
  };
  const report = await readOpenRouterUsage({ runtime, execFileImpl, fetchImpl: async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/key');
    assert.equal(options.headers.Authorization, `Bearer ${secret}`);
    assert.equal(options.redirect, 'error');
    return response({ data: { free_model_daily_requests: { used: 5, limit: 50, remaining: 45 }, budgets: [] } });
  } });
  assert.equal(report.windows[0].usedPercent, 10);
  assert.match(report.accountKey, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(report).includes(secret));
  const failure = (fetchImpl, exec = execFileImpl) => readOpenRouterUsage({ runtime, execFileImpl: exec, fetchImpl }).then(() => assert.fail('expected a failure'), error => error);
  const rejected = await failure(async () => new Response('{}', { status: 401 }));
  assert.equal(rejected.code, 'auth');
  assert.equal(rejected.accountKey, report.accountKey);
  assert.equal((await failure(async () => { throw new Error(secret); })).code, 'network');
  assert.equal((await failure(async () => new Response('{}', { status: 429 }))).code, 'rate_limit');
  assert.equal((await failure(async () => response({ unexpected: true }))).code, 'response');
  const noRequest = () => assert.fail('no request without a key');
  assert.equal((await failure(noRequest, async () => ({ stdout: '[]' }))).code, 'credentials');
  const broken = await failure(noRequest, async () => { throw Object.assign(new Error(secret), { stdout: exported }); });
  assert.equal(broken.code, 'response');
  for (const error of [rejected, broken]) assert.ok(!error.message.includes(secret));
});

test('the usage API reports OpenCode Go, OpenCode Zen, and OpenRouter separately for the enabled agents', async () => {
  let calls = 0;
  let routerCalls = 0;
  let enabled = new Set(['opencode-go', 'opencode-zen', 'openrouter']);
  const server = createApp({
    store: { data: seededData(), save() {} }, env: {},
    detectRuntimesImpl: async () => ({ runtimes: ['opencode-go', 'opencode-zen', 'openrouter'].map(id => ({ id, transport: 'cli', executablePath: process.execPath, enabled: enabled.has(id) })) }),
    readOpenCodePlanUsageImpl: async () => { calls += 1; return normalizeOpenCodeUsage({ workspace: { id: 'w' }, go: { rolling: { percent: calls } }, budgets: [{ id: 'general', limit: 10, spent: calls, coverage: 'all' }] }); },
    readOpenRouterUsageImpl: async () => ({ ...normalizeOpenRouterUsage({ free_model_daily_requests: { used: ++routerCalls, limit: 100 } }), accountKey: 'private-fingerprint' }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const get = async (refresh = false) => (await (await fetch(`http://127.0.0.1:${server.address().port}/api/usage${refresh ? '?refresh=1' : ''}`)).json()).agents;
  const find = (agents, id) => agents.find(agent => agent.runtimeId === id);
  try {
    const used = (agents, id) => find(agents, id).windows.map(window => window.usedPercent);
    const first = await get();
    assert.deepEqual([used(first, 'opencode-go'), used(first, 'opencode-zen'), used(first, 'openrouter')], [[1], [10], [1]]);
    assert.equal(find(first, 'opencode'), undefined);
    const cached = await get();
    assert.deepEqual([used(cached, 'opencode-go'), used(cached, 'opencode-zen'), used(cached, 'openrouter')], [[1], [10], [1]]);
    assert.ok(!JSON.stringify(cached).includes('private-fingerprint'));
    const refreshed = await get(true);
    assert.deepEqual([used(refreshed, 'opencode-go'), used(refreshed, 'opencode-zen'), used(refreshed, 'openrouter')], [[2], [20], [2]]);
    enabled = new Set(['opencode-zen']);
    const zenOnly = await get();
    assert.deepEqual(zenOnly.filter(agent => /^open/.test(agent.runtimeId)).map(agent => agent.runtimeId), ['opencode-zen']);
    assert.deepEqual(used(zenOnly, 'opencode-zen'), [20], 'one account report serves both OpenCode agents');
    enabled = new Set();
    const disabled = await get();
    assert.deepEqual(disabled.filter(agent => /^open/.test(agent.runtimeId)), []);
    assert.deepEqual([calls, routerCalls], [2, 2]);
    for (const name of ['opencode', 'openrouter']) {
      const icon = await fetch(`http://127.0.0.1:${server.address().port}/icons/${name}.svg`);
      assert.deepEqual([icon.status, icon.headers.get('content-type')], [200, 'image/svg+xml']);
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Claude OAuth quotas use percentages directly and reject unknown values', () => {
  const report = normalizeClaudePlanUsage({ five_hour: { utilization: 0, resets_at: '2026-11-06T10:00:00Z' }, seven_day: { utilization: 32.5 }, seven_day_sonnet: { utilization: '50' }, seven_day_opus: { utilization: null } });
  assert.deepEqual(report.windows.map(w => w.usedPercent), [0, 32.5]);
  assert.equal(report.windows[0].resetsAt, '2026-11-06T10:00:00.000Z');
  assert.equal(report.windows[1].resetsAt, null);
  assert.equal(normalizeClaudePlanUsage({}).status, 'unavailable');
});

test('Claude reads the selected profile without exposing credentials or following redirects', async () => {
  const report = await readClaudePlanUsage({ env: { CLAUDE_CONFIG_DIR: path.join(os.tmpdir(), 'selected-claude') }, readFileImpl: async file => {
    assert.equal(file, path.join(os.tmpdir(), 'selected-claude', '.credentials.json'));
    return JSON.stringify({ claudeAiOauth: { accessToken: 'secret-value', scopes: ['user:profile'], expiresAt: Date.now() + 3600000 } });
  }, fetchImpl: async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/api/oauth/usage');
    assert.equal(options.headers.Authorization, 'Bearer secret-value');
    assert.equal(options.headers['anthropic-beta'], 'oauth-2025-04-20');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return response({ five_hour: { utilization: 27 } });
  } });
  assert.equal(report.windows[0].usedPercent, 27);
  assert.ok(!JSON.stringify(report).includes('secret-value'));
});

test('Claude missing scopes, expired tokens, missing credentials and HTTP errors give safe recovery errors', async () => {
  for (const [credentials, pattern] of [[{ accessToken: 'secret', expiresAt: 1 }, /expired/], [{ accessToken: 'secret', scopes: ['user:inference'] }, /user:profile/], [{}, /No Claude/]]) {
    await assert.rejects(readClaudePlanUsage({ env: {}, readFileImpl: async () => JSON.stringify({ claudeAiOauth: credentials }), fetchImpl: () => { throw new Error('Must not fetch'); } }), pattern);
  }
  for (const [status, code] of [[401, 'auth'], [403, 'auth'], [429, 'rate_limit'], [500, 'network']]) {
    await assert.rejects(readClaudePlanUsage({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'secret' }, readFileImpl: async () => '{}', fetchImpl: async () => new Response('secret must not appear', { status }) }), cause => cause.code === code && !cause.message.includes('secret'));
  }
});

test('Claude renews an expired signed-in session once, preserves fields, and persists rotated credentials', async () => {
  let credentials = { mcpOAuth: { untouched: true }, claudeAiOauth: { accessToken: 'expired-access', refreshToken: 'refresh+reserved&value', expiresAt: 1, scopes: ['user:profile'], subscriptionType: 'pro' } };
  let renewals = 0, writes = 0;
  const options = { env: {}, readFileImpl: async () => JSON.stringify(credentials), writeCredentialsImpl: async (file, value) => { writes++; credentials = value; }, fetchImpl: async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/v1/oauth/token')) {
      renewals++;
      assert.equal(init.method, 'POST');
      const body = new URLSearchParams(init.body);
      assert.equal(body.get('grant_type'), 'refresh_token');
      assert.equal(body.get('refresh_token'), 'refresh+reserved&value');
      assert.equal(body.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
      await new Promise(resolve => setImmediate(resolve));
      return response({ access_token: 'renewed-access', refresh_token: 'rotated-refresh', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer renewed-access');
    return response({ five_hour: { utilization: 31 }, seven_day: { utilization: 14 } });
  } };
  const reports = await Promise.all([readClaudePlanUsage(options), readClaudePlanUsage(options)]);
  assert.equal(renewals, 1); assert.equal(writes, 1);
  assert.deepEqual(reports[0].windows.map(w => w.usedPercent), [31, 14]);
  assert.deepEqual(credentials.mcpOAuth, { untouched: true });
  assert.equal(credentials.claudeAiOauth.subscriptionType, 'pro');
  assert.equal(credentials.claudeAiOauth.refreshToken, 'rotated-refresh');
  assert.ok(credentials.claudeAiOauth.expiresAt > Date.now());
  assert.ok(!JSON.stringify(reports).includes('renewed-access'));
  await readClaudePlanUsage(options); assert.equal(renewals, 1);
});

test('Claude recovers a server-rejected token with one renewal and one usage retry', async () => {
  let credentials = { claudeAiOauth: { accessToken: 'revoked', refreshToken: 'refresh', expiresAt: Date.now() + 3600000 } };
  const calls = [];
  const report = await readClaudePlanUsage({ env: {}, readFileImpl: async () => JSON.stringify(credentials), writeCredentialsImpl: async (file, value) => { credentials = value; }, fetchImpl: async (url, init) => {
    calls.push(url);
    if (url.endsWith('/v1/oauth/token')) return response({ access_token: 'renewed', expires_in: 3600 });
    return init.headers.Authorization === 'Bearer revoked' ? new Response('', { status: 401 }) : response({ five_hour: { utilization: 9 } });
  } });
  assert.equal(report.windows[0].usedPercent, 9); assert.equal(calls.length, 3);
});

test('Claude never overwrites a newer CLI login made during renewal', async () => {
  let credentials = { mcpOAuth: {}, claudeAiOauth: { accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 1 } };
  const report = await readClaudePlanUsage({ env: {}, readFileImpl: async () => JSON.stringify(credentials), writeCredentialsImpl: async () => { assert.fail('Must preserve newer CLI credentials'); }, fetchImpl: async (url, init) => {
    if (url.endsWith('/v1/oauth/token')) {
      credentials = { claudeAiOauth: { accessToken: 'new-cli-login', refreshToken: 'new-cli-refresh', expiresAt: Date.now() + 3600000 } };
      return response({ access_token: 'renewal-result', refresh_token: 'renewal-refresh', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer new-cli-login');
    return response({ five_hour: { utilization: 4 } });
  } });
  assert.equal(report.windows[0].usedPercent, 4);
});

test('Claude renewal failures leave the credential file intact and do not expose server data', async () => {
  const credentials = { claudeAiOauth: { accessToken: 'expired', refreshToken: 'secret-refresh', expiresAt: 1 } };
  for (const status of [400, 429, 500]) {
    await assert.rejects(readClaudePlanUsage({ env: {}, readFileImpl: async () => JSON.stringify(credentials), writeCredentialsImpl: async () => assert.fail('Must not write on failure'), fetchImpl: async () => new Response('secret-refresh', { status }) }), cause => !cause.message.includes('secret-refresh') && ['auth', 'rate_limit', 'network'].includes(cause.code));
  }
});

test('Claude atomically replaces credentials without dropping unrelated data', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-claude-'));
  const file = path.join(directory, '.credentials.json');
  try {
    await writeFile(file, JSON.stringify({ old: true }), { mode: 0o600 });
    const credentials = { mcpOAuth: { keep: true }, claudeAiOauth: { accessToken: 'new', refreshToken: 'new-refresh' } };
    await writeClaudeCredentials(file, credentials);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), credentials);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Cursor preserves fractional percentages and missing allowance values', () => {
  const report = normalizeCursorPlanUsage({ membershipType: 'pro', billingCycleEnd: '2026-12-01T00:00:00Z', individualUsage: { plan: { totalPercentUsed: 0.36, autoPercentUsed: 0, apiPercentUsed: 12 } } });
  assert.deepEqual(report.windows.map(w => w.usedPercent), [0.36, 0, 12]);
  assert.equal(report.windows[0].resetsAt, '2026-12-01T00:00:00.000Z');
  assert.equal(normalizeCursorPlanUsage({}).status, 'unavailable');
  assert.equal(normalizeCursorPlanUsage({ individualUsage: { plan: { used: 0, limit: null } } }).windows.length, 0);
  assert.equal(normalizeCursorPlanUsage({ individualUsage: { overall: { used: 200, limit: 1000 } } }).windows[0].usedPercent, 20);
  assert.equal(normalizeCursorPlanUsage({ teamUsage: { pooled: { used: 500, limit: 1000 } } }).windows[0].usedPercent, 50);
  assert.equal(normalizeCursorPlanUsage({}, { gpt4: { numRequests: 3, maxRequestUsage: 10 } }).windows[0].usedPercent, 30);
});

test('Cursor rejects expired/malformed JWTs and derives the dashboard session', () => {
  assert.equal(cursorSession('invalid'), null);
  assert.equal(cursorSession(token('user_test', 1)), null);
  const accessToken = token();
  const session = cursorSession(accessToken);
  assert.equal(session.cookie, `WorkosCursorSessionToken=${encodeURIComponent('user_test::' + accessToken)}`);
});

test('Cursor uses Windows CLI auth when desktop auth is unreadable and does not leak tokens', async () => {
  const accessToken = token();
  let calls = 0;
  const report = await readCursorPlanUsage({ env: { APPDATA: 'C:/Test/Roaming' }, home: 'C:/Test', platform: 'win32', readDatabaseTokenImpl: async () => { throw new Error('Locked'); }, readFileImpl: async file => {
    if (file === path.join('C:/Test/Roaming', 'cursor', 'auth.json')) return JSON.stringify({ accessToken });
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  }, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://cursor.com/api/usage-summary');
    assert.equal(options.headers.Cookie, cursorSession(accessToken).cookie);
    assert.equal(options.redirect, 'error');
    return response({ individualUsage: { plan: { used: 100, limit: 1000 } } });
  } });
  assert.equal(calls, 1);
  assert.equal(report.windows[0].usedPercent, 10);
  assert.ok(!JSON.stringify(report).includes(accessToken));
});

test('Cursor decrypts desktop safe-storage tokens through the injected desktop bridge', async () => {
  const report = await readCursorPlanUsage({ env: {}, readDatabaseTokenImpl: async () => 'cursor-safe-storage:v1:' + Buffer.from('encrypted').toString('base64'), decryptTokenImpl: async bytes => {
    assert.equal(bytes.toString(), 'encrypted'); return token();
  }, readFileImpl: async () => '{}', fetchImpl: async () => response({ individualUsage: { plan: { totalPercentUsed: 18 } } }) });
  assert.equal(report.windows[0].usedPercent, 18);
});

test('Cursor only tries another sign-in after authentication rejection, not network failures', async () => {
  let calls = 0;
  const options = { env: {}, readDatabaseTokenImpl: async () => token('desktop'), readFileImpl: async () => JSON.stringify({ accessToken: token('agent') }) };
  const report = await readCursorPlanUsage({ ...options, fetchImpl: async () => ++calls === 1 ? new Response('', { status: 401 }) : response({ individualUsage: { plan: { used: 0, limit: 100 } } }) });
  assert.equal(calls, 2); assert.equal(report.windows[0].usedPercent, 0);
  calls = 0;
  await assert.rejects(readCursorPlanUsage({ ...options, fetchImpl: async () => { calls++; throw new Error('secret'); } }), cause => cause.code === 'network' && !cause.message.includes('secret'));
  assert.equal(calls, 1);
});

test('SQLite token reader handles actual read-only Cursor database and UTF-16 blobs', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-cursor-'));
  const file = path.join(directory, 'state.vscdb');
  try {
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)');
    db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('cursorAuth/accessToken', Buffer.from(token(), 'utf16le'));
    db.close();
    assert.ok(cursorSession(await readCursorDatabaseToken(file)));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('subscription API refreshes independently, deduplicates, hides identities, and clears rejected accounts', async () => {
  let calls = 0, mode = 'success';
  const reader = async () => {
    calls++;
    if (mode !== 'success') throw Object.assign(new Error('Try Refresh.'), { code: mode, accountKey: mode === 'response' ? 'another-account' : 'account-a' });
    return { runtimeId: 'claude', status: 'available', windows: [{ id: 'five_hour', usedPercent: 42 }], accountKey: 'account-a', updatedAt: '2026-11-05T10:00:00Z' };
  };
  const server = createApp({ store: { data: seededData(), save() {} }, env: {}, detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', enabled: true }] }), readClaudePlanUsageImpl: reader });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const get = async (refresh = false) => (await fetch(`http://127.0.0.1:${server.address().port}/api/usage${refresh ? '?refresh=1' : ''}`)).json();
  try {
    const first = await get(); assert.equal(first.agents[1].windows[0].usedPercent, 42);
    assert.ok(!JSON.stringify(first).includes('account-a'));
    await Promise.all([get(), get()]); assert.equal(calls, 1);
    mode = 'network'; const stale = (await get(true)).agents[1]; assert.equal(stale.stale, true); assert.equal(stale.updatedAt, '2026-11-05T10:00:00Z');
    mode = 'auth'; assert.equal((await get(true)).agents[1].windows.length, 0);
    mode = 'success'; await get(true);
    mode = 'response'; assert.equal((await get(true)).agents[1].windows.length, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
