import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { readAntigravityCliUsage } from '../src/antigravity-quota.js';
import { nativeFilename } from '../src/antigravity-install.js';
import { createApp } from '../src/server.js';
import { limitRows } from '../public/usage-limits.js';
import { candidatePacing } from '../public/model-presets.js';
import { seededData } from './fixtures.js';

const runtime = { id: 'antigravity', enabled: true, executablePath: path.join(os.tmpdir(), nativeFilename()) };
const resetsAt = '2026-12-01T12:00:00.000Z';
const quota = {
  status: 'SUCCESS',
  num_turns: 0,
  usage: { total_tokens: 0 },
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: resetsAt },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 1 },
      { id: 'bad', window: '5h', remaining_fraction: -1 },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 0 },
      { id: '3p-5h', window: '5h', remaining_fraction: 0.5 },
    ] },
  ] } },
};

test('Antigravity probes only a stable supported CLI and reads both quota pools', async () => {
  const calls = [];
  const report = await readAntigravityCliUsage({ runtime, env: { ELECTRON_RUN_AS_NODE: '1' }, execFileImpl: async (file, args, options) => {
    assert.equal(file, runtime.executablePath);
    assert.equal(options.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
    calls.push(args);
    return { stdout: calls.length === 1 ? '1.1.11\r\n' : JSON.stringify(quota) };
  } });
  assert.deepEqual(calls, [['--version'], ['-p', '/usage', '--output-format', 'json']]);
  assert.equal(report.runtimeId, 'antigravity-cli');
  assert.deepEqual(report.windows.map(window => [window.id, window.usedPercent]), [
    ['gemini-weekly', 25], ['gemini-5h', 0], ['3p-weekly', 100], ['3p-5h', 50],
  ]);
  assert.equal(report.windows[0].resetsAt, resetsAt);
  assert.deepEqual(limitRows(report).map(row => row.left), [100, 50, 75, 0]);
  assert.equal(candidatePacing([report], 'antigravity'), null);

  for (const stdout of ['1.1.10', 'agy version 1.1.11-rc.1', 'version unavailable']) {
    const unavailable = await readAntigravityCliUsage({ runtime, execFileImpl: async (_file, args) => {
      assert.deepEqual(args, ['--version']);
      return { stdout };
    } });
    assert.equal(unavailable.status, 'unavailable');
    assert.match(unavailable.reason, /1\.1\.11/);
  }
});

test('Antigravity rejects an otherwise valid quota report if the CLI used model tokens', async () => {
  const result = { ...quota, usage: { total_tokens: 1 } };
  await assert.rejects(readAntigravityCliUsage({ runtime, execFileImpl: async (_file, [flag]) => ({
    stdout: flag === '--version' ? '1.5.14' : JSON.stringify(result),
  }) }), { code: 'model_turn' });
});

test('Plan usage caches CLI limits and stops refreshing a CLI that ran a model turn', async () => {
  let calls = 0;
  const server = createApp({ store: { data: seededData(), save() {} }, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [runtime] }),
    readAntigravityCliUsageImpl: async ({ runtime: resolved }) => {
      assert.equal(resolved, runtime);
      if (++calls > 1) throw Object.assign(new Error('CLI started a model turn.'), { code: 'model_turn' });
      return { runtimeId: 'antigravity-cli', status: 'available', windows: [{ id: 'gemini-weekly', usedPercent: 25 }] };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const get = async (refresh = false) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/usage${refresh ? '?refresh=1' : ''}`);
    assert.equal(response.status, 200);
    return (await response.json()).agents.find(agent => agent.runtimeId === 'antigravity-cli');
  };
  try {
    const results = await Promise.all([get(), get()]);
    assert.ok(results.every(result => result.windows[0].usedPercent === 25));
    assert.equal(calls, 1);
    assert.equal((await get(true)).status, 'unavailable');
    assert.equal((await get(true)).reason, 'CLI started a model turn.');
    assert.equal(calls, 2);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
