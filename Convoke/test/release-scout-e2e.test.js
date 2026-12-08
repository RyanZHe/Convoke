import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { createMobileLan } from '../src/mobile-lan.js';
import { mobileBriefSnapshot } from '../src/mobile-chat.js';
import { Store } from '../src/core.js';
import { createDecision } from '../src/teammate-decisions.js';
import { createTeammate, teammatesRoot, writeTeammateDraft } from '../src/teammates.js';

const RUNTIMES = [
  { id: 'codex', name: 'Codex', enabled: true, installed: true, transport: 'native' },
  { id: 'claude', name: 'Claude', enabled: true, installed: true, transport: 'native' },
];

const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for condition');
}

test('Release Scout end-to-end: create -> schedule/run -> Decision Card -> Revise & Remember -> approve -> follow-up obeys rule -> restart resilience', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-release-scout-'));
  const stateFile = path.join(dir, 'state.json');
  const tmDir = path.join(dir, 'teammates');
  const token = 'host-session-token-e2e';
  const promptsSeen = [];
  const publishedPayloads = [];
  let quietNext = false;

  const env = { DATA_FILE: stateFile, CONVOKE_TEAMMATES_DIR: tmDir, ANTHROPIC_API_KEY: 'test-key' };

  const server = createApp({
    env,
    accessToken: token,
    detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }),
    runTeammateGitImpl: async (_repo, args) => args[0] === 'rev-parse' ? '9f8e7d6' : '9f8e7d6 Add Today Brief\n1a2b3c4 Experimental flag #143',
    executeTeammateActionImpl: async decision => {
      publishedPayloads.push({ destination: decision.destination, payload: decision.payload, sha: decision.payloadSha256 });
      return { published: true, tag: 'v0.2.4' };
    },
    runLocalAgentImpl: async options => {
      promptsSeen.push({
        turnId: options.turnId,
        runtimeId: options.runtime.id,
        system: options.messages[0].content,
        user: options.messages[1].content,
        unattended: options.unattended,
      });

      if (options.turnId.endsWith(':observe')) {
        return {
          content: 'Observed commits: 9f8e7d6 (Today Brief) and 1a2b3c4 (PR #143 experimental flag).',
          usage: { input_tokens: 120, output_tokens: 40 },
        };
      }

      if (quietNext) {
        return {
          content: JSON.stringify({ summary: 'No new user-visible changes since 9f8e7d6.', noChanges: true }),
          usage: { input_tokens: 80, output_tokens: 25 },
        };
      }

      const obeysRule = /Leave experimental flags out until enabled by default/i.test(options.messages[0].content);
      const draftBody = obeysRule
        ? '# v0.2.4\n- Added Today’s Brief for proactive teammate decisions.'
        : '# v0.2.4\n- Added Today’s Brief\n- Added experimental flag (PR #143)';

      return {
        content: '```convoke-teammate\n' + JSON.stringify({
          summary: obeysRule ? 'Revised v0.2.4 notes (omitted experimental flag #143).' : 'Drafted v0.2.4 notes; PR #143 experimental flag needs your call.',
          noChanges: false,
          draft: { filename: 'v0.2.4.md', content: draftBody },
          memoryUpdate: `Drafted v0.2.4 at commit 9f8e7d6 (obeysRule=${obeysRule}).`,
          proposedAction: {
            actionType: 'github.release.publish',
            destination: 'github.com/convoke/convoke/releases (v0.2.4)',
            title: 'Publish v0.2.4 release notes?',
            question: obeysRule ? 'Experimental flag #143 was removed per RULES.md. Ready to publish?' : 'PR #143 is behind an experimental flag. Leave it out of public notes?',
            artifactPath: 'drafts/v0.2.4.md',
          },
        }) + '\n```',
        usage: { input_tokens: 240, output_tokens: 110 },
      };
    },
  });

  const baseUrl = await listen(server);
  const headers = { 'Content-Type': 'application/json', 'X-Convoke-Token': token };
  const api = async (urlPath, init = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  // Connect to SSE stream to verify live Brief & Decision events.
  const sseAbort = new AbortController();
  const sseEvents = [];
  const sseRes = await fetch(`${baseUrl}/api/events`, { headers: { 'X-Convoke-Token': token }, signal: sseAbort.signal });
  const sseReader = sseRes.body.getReader();
  const ssePump = (async () => {
    const dec = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { done, value } = await sseReader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const ev = block.match(/^event:\s*(.+)$/m)?.[1];
          if (ev) sseEvents.push(ev.trim());
        }
      }
    } catch {}
  })();

  try {
    // 1. Create Release Scout with weekday morning schedule and multi-provider routing.
    const created = await api('/api/teammates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Release Scout',
        summary: 'Tracks user-visible changes and drafts release notes.',
        instruction: 'Check commits since last reported tag. Draft user-visible release notes. Stay quiet if nothing user-visible changed.',
        trigger: { kind: 'cron', expr: '30 8 * * 1-5', timezone: 'local' },
        workspace: { repoPath: dir, useWorktree: true },
        routing: { defaultRuntimeId: 'codex', stepOverrides: { observe: 'codex', draft: 'claude' }, executionMode: 'api-or-pty' },
      }),
    });
    assert.equal(created.status, 201);
    const tmId = created.data.teammate.id;
    assert.equal(tmId, 'tm_release_scout');

    // Stale revision check returns HTTP 409 { stale: true }.
    const okPatch = await api(`/api/teammates/${tmId}`, { method: 'PATCH', body: JSON.stringify({ summary: 'Release notes lead', revision: 1 }) });
    assert.equal(okPatch.status, 200);
    const stalePatch = await api(`/api/teammates/${tmId}`, { method: 'PATCH', body: JSON.stringify({ summary: 'Stale write', revision: 1 }) });
    assert.equal(stalePatch.status, 409);
    assert.equal(stalePatch.data.stale, true);

    // Custom Pfp upload and fetch.
    const pfpUpload = await fetch(`${baseUrl}/api/teammates/${tmId}/pfp`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-Convoke-Token': token },
      body: BASE_PNG,
    });
    assert.equal(pfpUpload.status, 200);
    const pfpGet = await fetch(`${baseUrl}/api/teammates/${tmId}/pfp`, { headers: { 'X-Convoke-Token': token } });
    assert.equal(pfpGet.status, 200);
    assert.equal(pfpGet.headers.get('content-type'), 'image/png');

    // 2. Trigger run and wait for Decision Card in Today's Brief.
    const triggered = await api(`/api/teammates/${tmId}/run`, { method: 'POST', body: JSON.stringify({ triggerReason: 'cron' }) });
    assert.equal(triggered.status, 202);
    const firstRunId = triggered.data.run.id;

    const brief1 = await waitFor(async () => {
      const { data } = await api('/api/brief');
      return data.pendingDecisions?.length === 1 ? data : null;
    });
    const dec1 = brief1.pendingDecisions[0];
    assert.equal(dec1.teammateId, tmId);
    assert.equal(dec1.actionType, 'github.release.publish');
    assert.match(dec1.payloadPreview, /experimental flag \(PR #143\)/);

    // Lineage API returns steps from both providers.
    const lineageRes = await api(`/api/runs/${firstRunId}/lineage`);
    assert.equal(lineageRes.status, 200);
    assert.ok(lineageRes.data.lineage.length >= 5);

    // Token usage recorded under purpose 'teammate'.
    const state1 = (await api('/api/state')).data;
    assert.ok(state1.teammateRuns.some(r => r.id === firstRunId && r.providersUsed.includes('codex') && r.providersUsed.includes('claude')));

    // Desktop avatar activity reflects Release Scout waiting on a decision.
    const petRes = await api('/api/pet');
    assert.equal(petRes.data.activity.agents.codex?.state, 'attention');
    assert.equal(petRes.data.activity.agents.codex?.teammateId, tmId);

    // 3. Security boundaries: agent cannot self-resolve, and wrong SHA-256 is rejected with 409.
    const agentAttempt = await api(`/api/decisions/${dec1.id}/resolve`, {
      method: 'POST',
      headers: { 'X-Convoke-Agent': '1' },
      body: JSON.stringify({ action: 'approve', expectedSha256: dec1.payloadSha256 }),
    });
    assert.equal(agentAttempt.status, 403);

    const wrongSha = await api(`/api/decisions/${dec1.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', expectedSha256: 'f'.repeat(64) }),
    });
    assert.equal(wrongSha.status, 409);
    assert.equal(wrongSha.data.hashMismatch, true);

    // 4. Revise & remember rule: appends to RULES.md and automatically regenerates draft with fresh Decision Card.
    const revised = await api(`/api/decisions/${dec1.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({
        action: 'revise',
        feedback: 'Leave experimental flags out until enabled by default.',
        rememberRule: true,
      }),
    });
    assert.equal(revised.status, 200);
    assert.equal(revised.data.rememberedRule, 'Leave experimental flags out until enabled by default.');

    const rulesFile = await api(`/api/teammates/${tmId}/files/RULES.md`);
    assert.equal(rulesFile.status, 200);
    assert.match(rulesFile.data.content, /Leave experimental flags out until enabled by default\./);

    // Wait for revised Decision Card with a fresh payloadSha256 and clean draft.
    const brief2 = await waitFor(async () => {
      const { data } = await api('/api/brief');
      return data.pendingDecisions?.length === 1 && data.pendingDecisions[0].id !== dec1.id ? data : null;
    });
    const dec2 = brief2.pendingDecisions[0];
    assert.notEqual(dec2.payloadSha256, dec1.payloadSha256);
    assert.doesNotMatch(dec2.payloadPreview, /experimental flag/i);

    // 5. Approve revised Decision Card and verify exact published payload & Brief cleared.
    const approved = await api(`/api/decisions/${dec2.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', expectedSha256: dec2.payloadSha256 }),
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.decision.status, 'approved');
    assert.equal(approved.data.teammate.status, 'done');
    assert.equal(publishedPayloads.length, 1);
    assert.doesNotMatch(publishedPayloads[0].payload, /experimental flag/i);

    const briefAfterApprove = (await api('/api/brief')).data;
    assert.equal(briefAfterApprove.counts.decisions, 0);

    // 6. Follow-up run (next morning) obeys saved rule in prompt and quiet-skips when noChanges is true.
    quietNext = true;
    const followUp = await api(`/api/teammates/${tmId}/run`, { method: 'POST', body: JSON.stringify({ triggerReason: 'cron' }) });
    assert.equal(followUp.status, 202);
    await waitFor(async () => {
      const { data } = await api(`/api/teammates/${tmId}/runs`);
      const r = data.runs.find(item => item.id === followUp.data.run.id);
      return r?.status === 'completed' ? r : null;
    });
    const lastDraftPrompt = promptsSeen.findLast(p => p.turnId.endsWith(':draft'));
    assert.match(lastDraftPrompt.system, /Leave experimental flags out until enabled by default\./);
    const briefQuiet = (await api('/api/brief')).data;
    assert.equal(briefQuiet.counts.decisions, 0);
    assert.equal(briefQuiet.quietSummary.count, 1);

    // Verify SSE emitted teammate & brief events.
    assert.ok(sseEvents.includes('decision:created'));
    assert.ok(sseEvents.includes('decision:resolved'));
    assert.ok(sseEvents.includes('brief:updated'));

    // 7. Crash & restart resilience: persist an in-flight run and boot a fresh server instance.
    sseAbort.abort();
    await ssePump;
    await new Promise(resolve => server.close(resolve));

    const crashedStore = new Store(stateFile);
    crashedStore.data.teammateRuns.push({
      id: 'run_midcrash_99',
      teammateId: tmId,
      assignmentId: null,
      triggerReason: 'cron',
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      summary: '',
      quiet: false,
      checkpoint: { stepIndex: 2, lastCommitSha: '9f8e7d6' },
      providersUsed: ['codex'],
      artifactPaths: ['drafts/v0.2.4.md'],
      decisionIds: [],
      lineageCount: 2,
    });
    crashedStore.save();

    const restarted = createApp({ env, accessToken: token, detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }) });
    const baseUrl2 = await listen(restarted);
    try {
      const res = await fetch(`${baseUrl2}/api/brief`, { headers: { 'X-Convoke-Token': token } });
      const recoveredBrief = await res.json();
      assert.equal(recoveredBrief.interruptedRuns.length, 1);
      assert.equal(recoveredBrief.interruptedRuns[0].id, 'run_midcrash_99');
      assert.equal(recoveredBrief.interruptedRuns[0].checkpoint.lastCommitSha, '9f8e7d6');
      assert.equal(publishedPayloads.length, 1, 'restart must never duplicate a Tier 3 external action');
    } finally {
      await new Promise(resolve => restarted.close(resolve));
    }
  } finally {
    sseAbort.abort();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phone Brief surfaces pending Decision Cards and allows one-tap Approve over Tailscale HTTPS', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-mobile-brief-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate } = createTeammate(store.data, root, { name: 'Release Scout' });
    const draftPath = writeTeammateDraft(root, teammate.id, 'v0.2.4.md', '# v0.2.4\n- Mobile brief');
    const decision = createDecision(store.data, root, {
      teammateId: teammate.id,
      actionType: 'github.release.publish',
      destination: 'github.com/convoke/convoke/releases (v0.2.4)',
      title: 'Publish v0.2.4?',
      artifactPath: draftPath,
    });

    const resolvedCalls = [];
    let localPort = 0;
    const mobile = createMobileLan({
      env: {},
      interfaces: () => [],
      tailscale: {
        async detect() { return { installed: true, running: true, httpsReady: true, dnsName: 'scout.tail99.ts.net', port: 8443, host: 'scout.tail99.ts.net:8443', origin: 'https://scout.tail99.ts.net:8443' }; },
        async startServe({ localPort: port }) {
          localPort = port;
          return { dnsName: 'scout.tail99.ts.net', port: 8443, host: 'scout.tail99.ts.net:8443', origin: 'https://scout.tail99.ts.net:8443' };
        },
        async stopServe() {},
      },
      snapshot: () => ({
        title: 'Release Scout',
        messages: [],
        busy: false,
        full: true,
        brief: mobileBriefSnapshot(store.data, { canResolve: true }),
      }),
      send: async () => {},
      approve: async () => {},
      resolveDecision: async (id, input) => {
        resolvedCalls.push({ id, ...input });
        decision.status = 'approved';
        return { decision };
      },
    });

    try {
      const started = await mobile.start({ address: 'tailscale', transport: 'tailscale', multi: true });
      const pairToken = new URLSearchParams(new URL(started.pairingUrl).hash.slice(1)).get('token');
      const localBase = `http://127.0.0.1:${localPort}`;
      const tsHeaders = { Origin: started.origin, 'X-Forwarded-Host': 'scout.tail99.ts.net:8443' };
      const pairRes = await fetch(`${localBase}/mobile/pair`, {
        method: 'POST',
        headers: { ...tsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: pairToken }),
      });
      assert.equal(pairRes.status, 200);
      const { sessionToken } = await pairRes.json();

      // Snapshot includes Today's Brief Decision Card.
      const snapRes = await fetch(`${localBase}/mobile/state`, {
        headers: { ...tsHeaders, Authorization: `Bearer ${sessionToken}` },
      });
      const snap = await snapRes.json();
      assert.equal(snap.brief.canResolve, true);
      assert.equal(snap.brief.decisions.length, 1);
      assert.equal(snap.brief.decisions[0].id, decision.id);

      // One-tap approve via POST /mobile/decision.
      const decRes = await fetch(`${localBase}/mobile/decision`, {
        method: 'POST',
        headers: { ...tsHeaders, 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify({ id: decision.id, action: 'approve', expectedSha256: decision.payloadSha256 }),
      });
      assert.equal(decRes.status, 200);
      assert.equal(resolvedCalls.length, 1);
      assert.equal(resolvedCalls[0].action, 'approve');
      assert.equal(resolvedCalls[0].expectedSha256, decision.payloadSha256);

      // Serves teammate-pfp assets to the paired phone.
      const pfpJs = await fetch(`${localBase}/teammate-pfp.js`, { headers: tsHeaders });
      assert.equal(pfpJs.status, 200);
    } finally {
      await mobile.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
