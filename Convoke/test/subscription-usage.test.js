import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeClaudePlanUsage, readClaudePlanUsage, readCursorPlanUsage } from '../src/subscription-usage.js';
import { normalizeOpenCodeUsage, readOpenCodePlanUsage, splitOpenCodeUsage } from '../src/opencode-usage.js';
import { normalizeOpenRouterUsage, readOpenRouterUsage } from '../src/openrouter-usage.js';
import { candidatePacing } from '../public/model-presets.js';
import { forecastWindowApplies } from '../public/usage-forecast.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const response = data => new Response(JSON.stringify(data));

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
      { scope: 'workspace', limit_usd: 10, spend_usd: 9, reset_interval: 'weekly', resets_at: '2026-12-07T00:00:00Z' },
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

test('Claude normalizes official SDK /usage percentages, plan metadata, and model-scoped windows', () => {
  const report = normalizeClaudePlanUsage({
    subscription_type: 'max', rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 0, resets_at: '2026-11-06T10:00:00Z' },
      seven_day: { utilization: 32.5 },
      seven_day_sonnet: { utilization: '50' },
      seven_day_opus: { utilization: null },
      model_scoped: [{ display_name: 'Fable', utilization: 12, resets_at: '2026-11-07T10:00:00Z' }],
    },
  });
  assert.equal(report.plan, 'max');
  assert.equal(report.source, 'Claude Code /usage');
  assert.deepEqual(report.windows.map(w => w.usedPercent), [0, 32.5, 12]);
  assert.equal(report.windows[0].resetsAt, '2026-11-06T10:00:00.000Z');
  assert.equal(report.windows[1].resetsAt, null);
  assert.equal(report.windows[2].label, 'Fable weekly');
  assert.equal(normalizeClaudePlanUsage({ rate_limits_available: false, rate_limits: null }).status, 'unavailable');
});

test('Claude CLI fallback reuses only an earlier official report and performs no network or credential I/O', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('CLI fallback must not fetch'));
  const previous = { runtimeId: 'claude', status: 'reported', windows: [{ id: 'five_hour', usedPercent: 42 }], source: 'Last Claude reply', updatedAt: '2026-11-05T10:00:00Z' };
  const report = await readClaudePlanUsage({ previous, env: {}, readFileImpl: () => assert.fail('must not read credentials') });
  assert.equal(report.windows[0].usedPercent, 42);
  assert.equal(report.stale, true);
  assert.match(report.reason, /next reply/);
  const empty = await readClaudePlanUsage({ env: {}, fetchImpl: () => assert.fail('must not fetch') });
  assert.equal(empty.status, 'unavailable');
  assert.match(empty.reason, /Run Claude once/);
});

test('Cursor CLI quota needs an explicit API key and never reads the CLI or desktop sign-in', async () => {
  const none = await readCursorPlanUsage({ env: {}, fetchImpl: () => assert.fail('No key, no request') });
  assert.equal(none.status, 'unavailable');
  assert.match(none.reason, /CURSOR_API_KEY/);
  const keys = [];
  const report = await readCursorPlanUsage({ env: { CURSOR_API_KEY: 'env-key' }, fetchImpl: async (url, init) => {
    keys.push(init.headers.Authorization);
    return Response.json(url.endsWith('exchange_user_api_key') ? { accessToken: 'account-token' } : { planUsage: { totalPercentUsed: 12 } });
  } });
  assert.equal(report.windows[0].usedPercent, 12);
  assert.deepEqual(keys, ['Bearer env-key', 'Bearer account-token']);
});

test('quota implementations contain no credential extraction, token renewal, or private account endpoints', async () => {
  for (const filename of ['../src/subscription-usage.js', '../src/native-quota.js']) {
    const source = await readFile(new URL(filename, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\.credentials\.json|state\.vscdb|cursorAuth\/accessToken|refresh_token|api\/oauth\/usage|cursor\.com\/api\/usage|WorkosCursorSessionToken/);
  }
});

test('native Claude usage uses the provider SDK and never exposes an old account after a configuration change', async () => {
  let identity = 'config-a', mode = 'success', calls = 0;
  const store = { data: seededData(), save() {} };
  const server = createApp({
    store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', name: 'Claude', enabled: true, transport: 'native', executablePath: process.execPath }] }),
    providerHubImpl: {
      claudeUsageIdentity: async () => identity,
      claudeAccount: async () => {
        calls++;
        if (mode === 'failure') throw Object.assign(new Error('Official usage unavailable.'), { code: 'response', accountKey: identity });
        return { ...normalizeClaudePlanUsage({ subscription_type: 'max', rate_limits_available: true, rate_limits: { five_hour: { utilization: 27 } } }), accountKey: identity };
      },
      close() {},
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const get = async (refresh = false) => (await fetch(`http://127.0.0.1:${server.address().port}/api/usage${refresh ? '?refresh=1' : ''}`)).json();
  try {
    const first = await get();
    const claude = first.agents.find(agent => agent.runtimeId === 'claude');
    assert.equal(claude.windows[0].usedPercent, 27);
    assert.equal(claude.plan, 'max');
    assert.equal(store.data.planUsage.claude.windows[0].usedPercent, 27);
    assert.ok(!JSON.stringify(first).includes('config-a'));
    identity = 'config-b'; mode = 'failure';
    const changed = await get(true);
    const after = changed.agents.find(agent => agent.runtimeId === 'claude');
    assert.equal(after.windows.length, 0);
    assert.equal(after.stale, undefined);
    assert.ok(!JSON.stringify(after).includes('27'));
    assert.equal(calls, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Claude CLI usage API returns the saved official report without starting an SDK refresh', async () => {
  const store = { data: seededData(), save() {} };
  store.data.planUsage = { claude: { runtimeId: 'claude', status: 'reported', windows: [{ id: 'five_hour', usedPercent: 42 }], source: 'Last Claude reply' } };
  const server = createApp({
    store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', name: 'Claude', enabled: true, transport: 'cli', executablePath: process.execPath }] }),
    providerHubImpl: { claudeAccount: () => assert.fail('CLI must not start the native SDK'), claudeUsageIdentity: () => assert.fail('not needed'), close() {} },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await (await fetch(`http://127.0.0.1:${server.address().port}/api/usage?refresh=1`)).json();
    const claude = result.agents.find(agent => agent.runtimeId === 'claude');
    assert.equal(claude.windows[0].usedPercent, 42);
    assert.equal(claude.stale, true);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('usage API works with the desktop store and injected Claude/Cursor readers', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-usage-store-'));
  const { Store } = await import('../src/core.js');
  const store = new Store(path.join(directory, 'state.json'));
  const server = createApp({
    store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [
      { id: 'codex', enabled: false },
      { id: 'claude', enabled: true, transport: 'native', executablePath: process.execPath },
      { id: 'cursor-agent', enabled: true, transport: 'cli', executablePath: process.execPath },
    ] }),
    readClaudePlanUsageImpl: async () => ({ runtimeId: 'claude', status: 'available', windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 25 }], source: 'Claude account usage' }),
    readCursorPlanUsageImpl: async () => ({ runtimeId: 'cursor-agent', status: 'available', windows: [{ id: 'total', label: 'Monthly included', usedPercent: 12 }], source: 'Cursor account usage' }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await (await fetch(`http://127.0.0.1:${server.address().port}/api/usage`)).json();
    assert.equal(result.agents.find(agent => agent.runtimeId === 'claude').windows[0].usedPercent, 25);
    assert.equal(result.agents.find(agent => agent.runtimeId === 'cursor-agent').windows[0].usedPercent, 12);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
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
