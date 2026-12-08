import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createApp } from '../src/server.js';

const RUNTIMES = [
  { id: 'codex', name: 'Codex', enabled: true, installed: true, transport: 'native' },
];

test('event triggers fire once on PR CI failure, deduplicate webhook retries, enforce bearer secret, and skip when paused', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-triggers-'));
  const token = 'host-token-triggers';
  const runsStarted = [];

  const server = createApp({
    env: { DATA_FILE: path.join(dir, 'state.json'), CONVOKE_TEAMMATES_DIR: path.join(dir, 'teammates') },
    accessToken: token,
    detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }),
    ghImpl: async (_cwd, args) => {
      if (args[0] === 'pr' && args[1] === 'list') {
        return JSON.stringify([
          {
            number: 143,
            title: 'Add browser sandbox',
            headRefOid: 'abc123def456',
            statusCheckRollup: [{ name: 'unit-tests', conclusion: 'FAILURE' }],
          },
        ]);
      }
      return '[]';
    },
    runLocalAgentImpl: async options => {
      runsStarted.push(options.turnId);
      return { content: JSON.stringify({ summary: 'Triaged CI failure.', noChanges: false }), usage: { input_tokens: 40, output_tokens: 20 } };
    },
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hostHeaders = { 'Content-Type': 'application/json', 'X-Convoke-Token': token };

  try {
    const created = await (await fetch(`${base}/api/teammates`, {
      method: 'POST',
      headers: hostHeaders,
      body: JSON.stringify({ name: 'CI Medic', workspace: { repoPath: dir }, routing: { defaultRuntimeId: 'codex' } }),
    })).json();
    const tmId = created.teammate.id;

    // 1. Add CI failure trigger and poll twice -> fires ONCE, second poll deduplicates by eventKey!
    const trgRes = await fetch(`${base}/api/teammates/${tmId}/triggers`, {
      method: 'POST',
      headers: hostHeaders,
      body: JSON.stringify({ kind: 'ci_failed', repository: 'convoke/convoke' }),
    });
    assert.equal(trgRes.status, 201);

    const poll1 = await server.teammateTriggers.poll(Date.now(), { force: true });
    assert.equal(poll1.length, 1);
    assert.equal(poll1[0].triggered, true);
    assert.equal(poll1[0].eventKey, 'ci_failed:143:abc123def456:unit-tests');
    await poll1[0].promise;

    const poll2 = await server.teammateTriggers.poll(Date.now(), { force: true });
    assert.equal(poll2.length, 0, 'identical CI failure must be deduplicated');

    // 2. Rotate per-teammate webhook secret -> wrong bearer fails 401, valid bearer triggers once and deduplicates retries!
    const { secret } = await (await fetch(`${base}/api/teammates/${tmId}/trigger-secret`, {
      method: 'POST',
      headers: hostHeaders,
      body: '{}',
    })).json();
    assert.match(secret, /^cvk_trg_/);

    // Public state must NEVER leak trigger secrets.
    const stateJson = JSON.stringify(await (await fetch(`${base}/api/state`, { headers: hostHeaders })).json());
    assert.equal(stateJson.includes(secret), false);

    const badWebhook = await fetch(`${base}/api/teammates/${tmId}/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-secret' },
      body: JSON.stringify({ eventKey: 'wh-1', summary: 'Should reject' }),
    });
    assert.equal(badWebhook.status, 401);

    const wh1 = await fetch(`${base}/api/teammates/${tmId}/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ eventKey: 'deploy-fail-42', summary: 'Deploy failed' }),
    });
    assert.equal(wh1.status, 202);
    const wh1Body = await wh1.json();
    assert.equal(wh1Body.triggered, true);

    // Identical webhook retry deduplicates cleanly.
    const wh2 = await fetch(`${base}/api/teammates/${tmId}/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ eventKey: 'deploy-fail-42', summary: 'Deploy failed' }),
    });
    assert.equal(wh2.status, 200);
    assert.equal((await wh2.json()).deduplicated, true);

    // 3. Paused teammate silently skips new triggers.
    const current = (await (await fetch(`${base}/api/teammates/${tmId}`, { headers: hostHeaders })).json()).teammate;
    await fetch(`${base}/api/teammates/${tmId}`, {
      method: 'PATCH',
      headers: hostHeaders,
      body: JSON.stringify({ paused: true, revision: current.revision }),
    });
    const whPaused = await fetch(`${base}/api/teammates/${tmId}/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ eventKey: 'deploy-fail-99', summary: 'Ignored while paused' }),
    });
    assert.equal(whPaused.status, 200);
    const pausedBody = await whPaused.json();
    assert.equal(pausedBody.triggered, false);
    assert.equal(pausedBody.skipped, 'paused');

    // 4. Local file watcher trigger can be attached safely and rejects traversal paths.
    const badPath = await fetch(`${base}/api/teammates/${tmId}/triggers`, {
      method: 'POST',
      headers: hostHeaders,
      body: JSON.stringify({ kind: 'file_change', watchPath: '../outside.txt' }),
    });
    assert.equal(badPath.status, 400);

    await writeFile(path.join(dir, 'FEEDBACK.md'), 'initial\n');
    const goodPath = await fetch(`${base}/api/teammates/${tmId}/triggers`, {
      method: 'POST',
      headers: hostHeaders,
      body: JSON.stringify({ kind: 'file_change', watchPath: 'FEEDBACK.md', debounceMs: 120 }),
    });
    assert.equal(goodPath.status, 201);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});
