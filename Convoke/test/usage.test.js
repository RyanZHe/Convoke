import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { normalizeCodexUsage, normalizeClaudeUsage, readCodexPlanUsage } from '../src/usage.js';
import { parseAgentOutput } from '../src/local-agents.js';
import { createApp } from '../src/server.js';
import { seededData } from '../src/core.js';

const rateLimits = { primary: { usedPercent: 39, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 6, windowDurationMins: 10080, resetsAt: 1800100000 } };

test('Codex usage preserves provider percentages, buckets, reset times, and unknown values', () => {
  const usage = normalizeCodexUsage({ rateLimits }, { planType: 'plus', email: 'private@example.test' });
  assert.equal(usage.plan, 'plus');
  assert.deepEqual(usage.windows.map(window => [window.label, window.usedPercent]), [['5-hour', 39], ['Weekly', 6]]);
  assert.equal(usage.windows[0].resetsAt, new Date(1800000000 * 1000).toISOString());
  assert.ok(!JSON.stringify(usage).includes('private@example.test'));
  assert.equal(normalizeCodexUsage({ rateLimits: { primary: { usedPercent: 0 } } }).windows[0].usedPercent, 0);
  assert.equal(normalizeCodexUsage({ rateLimits: { primary: { usedPercent: null } } }).status, 'unavailable');
  const multiple = normalizeCodexUsage({ rateLimitsByLimitId: { codex: rateLimits, other: { primary: { usedPercent: 12, windowDurationMins: 60 } } } });
  assert.equal(multiple.windows.length, 3);
});

test('Claude streamed usage distinguishes missing percentages from genuine zero usage', () => {
  const events = [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1800000000 } }, { type: 'result', result: 'Answer' }];
  const parsed = parseAgentOutput('claude', events.map(JSON.stringify).join('\n'));
  assert.equal(normalizeClaudeUsage(parsed.rateLimitEvents).windows[0].usedPercent, null);
  events[0].rate_limit_info.utilization = 0;
  assert.equal(normalizeClaudeUsage(events).windows[0].usedPercent, 0);
  events[0].rate_limit_info.utilization = 0.68;
  assert.equal(normalizeClaudeUsage(events).windows[0].usedPercent, 68);
  assert.equal(normalizeClaudeUsage([]), null);
});

function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { child.killed = true; child.emit('close', 0); };
  return child;
}

test('Codex plan reader only sends read-only account RPCs and cleans up after fragmented responses', async () => {
  const methods = [];
  let child;
  const usage = await readCodexPlanUsage({ runtime: { executablePath: process.execPath }, env: { ELECTRON_RUN_AS_NODE: '1' }, spawnImpl: (file, args, options) => {
    assert.deepEqual(args, ['app-server']); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
    child = fakeProcess();
    child.stdin.on('data', chunk => {
      const request = JSON.parse(chunk.toString()); methods.push(request.method);
      const emit = result => { const line = JSON.stringify({ id: request.id, result }) + '\n'; child.stdout.write(line.slice(0, 9)); child.stdout.write(line.slice(9)); };
      if (request.method === 'initialize') queueMicrotask(() => emit({ userAgent: 'test' }));
      if (request.method === 'account/read') setImmediate(() => emit({ account: { planType: 'plus', email: 'hidden@example.test' } }));
      if (request.method === 'account/rateLimits/read') queueMicrotask(() => emit({ rateLimits }));
    });
    return child;
  } });
  assert.deepEqual(methods, ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
  assert.equal(usage.windows[0].usedPercent, 39);
  assert.equal(child.killed, true);
});

test('Codex plan reader times out and terminates an unresponsive CLI', async () => {
  const child = fakeProcess();
  await assert.rejects(readCodexPlanUsage({ runtime: { executablePath: process.execPath }, spawnImpl: () => child, timeoutMs: 10 }), /timed out/);
  assert.equal(child.killed, true);
});

test('plan usage API caches reads, supports refresh, retains stale reports, and persists layout choices', async () => {
  const store = { data: seededData(), save() {} };
  let calls = 0;
  const server = createApp({ store, env: {}, detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', enabled: true, executablePath: process.execPath }, { id: 'claude', enabled: true, executablePath: process.execPath }] }),
    readPlanUsageImpl: async () => { if (++calls > 2) throw new Error('Offline'); return normalizeCodexUsage({ rateLimits }); },
    readClaudePlanUsageImpl: async () => ({ runtimeId: 'claude', status: 'available', windows: [{ id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 50 }], source: 'Claude account usage' }),
    runLocalAgentImpl: async () => ({ content: 'Answer', runtimeId: 'claude', rateLimitEvents: [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5 } }] }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const get = async route => (await fetch(base + route)).json();
    const first = await get('/api/usage');
    assert.equal(first.agents[0].windows[0].usedPercent, 39);
    assert.equal(first.agents[2].status, 'unavailable');
    await get('/api/usage'); assert.equal(calls, 1);
    await get('/api/usage?refresh=1'); assert.equal(calls, 2);
    const stale = await get('/api/usage?refresh=1');
    assert.equal(stale.agents[0].stale, true); assert.equal(stale.agents[0].windows[0].usedPercent, 39);
    const send = async (route, body, method = 'PUT') => fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await send('/api/settings/layout', { leftCollapsed: true, rightCollapsed: true })).status, 200);
    assert.deepEqual((await get('/api/state')).uiSettings, { leftCollapsed: true, rightCollapsed: true });
    assert.equal((await send('/api/settings/layout', { leftCollapsed: 'yes', rightCollapsed: false })).status, 400);
    assert.equal((await send('/api/conversations/product-room/messages', { body: 'Claude usage', mode: 'ask', runtimeId: 'claude' }, 'POST')).status, 200);
    const reported = (await get('/api/usage')).agents.find(agent => agent.runtimeId === 'claude');
    assert.equal(reported.windows[0].usedPercent, 50);
    assert.equal(store.data.planUsage.claude.status, 'reported');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
