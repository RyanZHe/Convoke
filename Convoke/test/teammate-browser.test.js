import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import {
  classifyBrowserActionTier,
  createTeammateBrowserController,
  isDomainAllowed,
  parseTeammatePartition,
  teammateBrowserPartition,
} from '../src/teammate-browser.js';
import { SENTINEL_TIERS } from '../src/teammate-decisions.js';
import { createTeammate, readRunLineage, teammatesRoot } from '../src/teammates.js';

test('teammate browser partition naming and domain allowlist enforcement', () => {
  const partA = teammateBrowserPartition('tm_alpha');
  const partB = teammateBrowserPartition('tm_beta');
  assert.equal(partA, 'persist:teammate-tm_alpha');
  assert.notEqual(partA, partB);
  assert.equal(parseTeammatePartition(partA), 'tm_alpha');
  assert.equal(parseTeammatePartition('convoke-preview-http%3A%2F%2F127.0.0.1%3A3000'), null);

  assert.equal(isDomainAllowed('https://github.com/convoke/convoke', ['github.com']), true);
  assert.equal(isDomainAllowed('https://api.github.com/repos', ['github.com']), true);
  assert.equal(isDomainAllowed('https://evil-github.com/phish', ['github.com']), false);
  assert.equal(isDomainAllowed('https://example.com', ['github.com']), false);
  assert.equal(isDomainAllowed('file:///etc/passwd', ['github.com']), false);
  assert.equal(isDomainAllowed('javascript:alert(1)', ['github.com']), false);
  assert.equal(isDomainAllowed('https://user:pass@github.com', ['github.com']), false);
  assert.equal(isDomainAllowed('http://127.0.0.1:3788/api/state', ['127.0.0.1'], { appOrigin: 'http://127.0.0.1:3788' }), false);

  assert.equal(classifyBrowserActionTier('navigate', { url: 'https://github.com' }), SENTINEL_TIERS.OBSERVE);
  assert.equal(classifyBrowserActionTier('submit', { url: 'https://github.com/new' }), SENTINEL_TIERS.EXTERNAL_ACT);
  assert.equal(classifyBrowserActionTier('click', { url: 'https://github.com/new', mutating: true }), SENTINEL_TIERS.EXTERNAL_ACT);
});

test('Take control halts active agent browser commands within 500ms, Hand back resumes, and blocked navigation logs to lineage', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-tm-browser-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate } = createTeammate(store.data, root, {
      name: 'Web Scout',
      permissions: { allowedDomains: ['github.com'] },
    });
    const runId = 'run_browser_001';
    store.data.teammateRuns.push({
      id: runId, teammateId: teammate.id, status: 'running', startedAt: new Date().toISOString(),
      checkpoint: { stepIndex: 0 }, providersUsed: [], artifactPaths: [], decisionIds: [], lineageCount: 0,
    });
    store.save();

    const browser = createTeammateBrowserController({ store, root });

    // Blocked domain fails with 403 and logs browser.blocked in Activity Lineage.
    await assert.rejects(
      browser.executeCommand(teammate.id, { action: 'navigate', url: 'https://untrusted.example/steal' }, { runId }),
      err => err.status === 403 && err.blocked === true,
    );
    const lineageAfterBlock = readRunLineage(root, teammate.id, runId);
    assert.equal(lineageAfterBlock.at(-1).toolName, 'browser.blocked');
    assert.equal(lineageAfterBlock.at(-1).status, 'blocked');

    // Start a slow agent browser command, then click "Take control" -> must halt within 500ms.
    let driverAborted = false;
    const slowDriver = (_cmd, signal) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ ok: true }), 5000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        driverAborted = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    });

    const pending = browser.executeCommand(teammate.id, { action: 'navigate', url: 'https://github.com/convoke' }, { driver: slowDriver, runId });
    await new Promise(resolve => setTimeout(resolve, 20));
    const haltStart = Date.now();
    const controlRes = browser.setControlMode(teammate.id, 'user');
    const pausedOutcome = await pending;
    const elapsedMs = Date.now() - haltStart;

    assert.equal(controlRes.haltedActive, true);
    assert.equal(driverAborted, true);
    assert.equal(pausedOutcome.status, 'paused');
    assert.equal(pausedOutcome.reason, 'user_control');
    assert.ok(elapsedMs < 500, `Take control must halt agent automation within 500ms (took ${elapsedMs}ms)`);

    // While in user control, further agent commands stay paused.
    const stillPaused = await browser.executeCommand(teammate.id, { action: 'snapshot', url: 'https://github.com/convoke' }, { runId });
    assert.equal(stillPaused.status, 'paused');

    // Clicking "Hand back" resumes cleanly.
    browser.setControlMode(teammate.id, 'agent');
    const resumed = await browser.executeCommand(
      teammate.id,
      { action: 'navigate', url: 'https://github.com/convoke' },
      { driver: async () => ({ title: 'Convoke Repo' }), runId },
    );
    assert.equal(resumed.status, 'ok');
    assert.equal(resumed.browser.url, 'https://github.com/convoke');
    assert.equal(resumed.browser.title, 'Convoke Repo');

    // External form submit pauses for Tier 3 Sentinel approval in Today's Brief.
    const submitRes = await browser.executeCommand(
      teammate.id,
      { action: 'submit', url: 'https://github.com/convoke/issues/new', selector: 'form#issue' },
      { runId },
    );
    assert.equal(submitRes.status, 'waiting_decision');
    assert.equal(submitRes.tier, SENTINEL_TIERS.EXTERNAL_ACT);
    assert.ok(submitRes.decision.payloadSha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Teammate browser HTTP API toggles control mode and enforces allowlists', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-tm-browser-http-'));
  const server = createApp({
    env: { DATA_FILE: path.join(dir, 'state.json'), CONVOKE_TEAMMATES_DIR: path.join(dir, 'teammates') },
    teammateBrowserDriverImpl: async cmd => ({ title: `Visited ${cmd.url}` }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const createRes = await fetch(`${base}/api/teammates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Browser Bot', permissions: { allowedDomains: ['github.com'] } }),
    });
    const { teammate } = await createRes.json();

    const ctrl = await fetch(`${base}/api/teammates/${teammate.id}/browser/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'user' }),
    });
    assert.equal(ctrl.status, 200);
    assert.equal((await ctrl.json()).browser.controlMode, 'user');

    await fetch(`${base}/api/teammates/${teammate.id}/browser/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'agent' }),
    });

    const nav = await fetch(`${base}/api/teammates/${teammate.id}/browser/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'navigate', url: 'https://github.com/convoke' }),
    });
    assert.equal(nav.status, 200);
    assert.equal((await nav.json()).result.title, 'Visited https://github.com/convoke');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
