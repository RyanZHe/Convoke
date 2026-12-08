import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../src/core.js';
import {
  createTeammate,
  readTeammateFile,
  teammatesRoot,
  writeTeammateDraft,
} from '../src/teammates.js';
import {
  SENTINEL_TIERS,
  buildBrief,
  classifyActionTier,
  computePayloadSha256,
  createDecision,
  isActionAutoAllowed,
  resolveDecision,
} from '../src/teammate-decisions.js';

test('3-tier policy classifies observe/prepare/external_act and never auto-approves Tier 3', () => {
  assert.equal(classifyActionTier('git.log'), SENTINEL_TIERS.OBSERVE);
  assert.equal(classifyActionTier('project_read'), SENTINEL_TIERS.OBSERVE);
  assert.equal(classifyActionTier('draft.write'), SENTINEL_TIERS.PREPARE);
  assert.equal(classifyActionTier('github.release.publish'), SENTINEL_TIERS.EXTERNAL_ACT);
  assert.equal(classifyActionTier('git.push'), SENTINEL_TIERS.EXTERNAL_ACT);
  assert.equal(classifyActionTier('unknown.side_effect'), SENTINEL_TIERS.EXTERNAL_ACT);

  assert.equal(isActionAutoAllowed(SENTINEL_TIERS.OBSERVE, { observe: 'auto' }), true);
  assert.equal(isActionAutoAllowed(SENTINEL_TIERS.PREPARE, { prepare: 'auto' }), true);
  assert.equal(isActionAutoAllowed(SENTINEL_TIERS.EXTERNAL_ACT, { externalAct: 'auto' }), false);
  assert.equal(isActionAutoAllowed(SENTINEL_TIERS.EXTERNAL_ACT, { externalAct: 'always-ask' }), false);
});

test('Sentinel gates enforce host-only resolution, exact payloadSha256, disk tampering detection, and Revise & Remember', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-decisions-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate } = createTeammate(store.data, root, { name: 'Release Scout' });
    const draftPath = writeTeammateDraft(root, teammate.id, 'v0.2.4.md', '# v0.2.4\n- Added PR #143 (experimental)');

    const decision = createDecision(store.data, root, {
      teammateId: teammate.id,
      actionType: 'github.release.publish',
      destination: 'github.com/convoke/convoke/releases (v0.2.4)',
      title: 'Publish v0.2.4 release notes?',
      question: 'PR #143 is behind an experimental flag. Leave it out of public notes?',
      artifactPath: draftPath,
    });

    assert.equal(decision.status, 'pending');
    assert.equal(teammate.status, 'needs');
    assert.match(decision.payloadSha256, /^[a-f0-9]{64}$/);
    assert.equal(
      decision.payloadSha256,
      computePayloadSha256({
        actionType: 'github.release.publish',
        destination: 'github.com/convoke/convoke/releases (v0.2.4)',
        payload: '# v0.2.4\n- Added PR #143 (experimental)',
      }),
    );

    // Non-host actors (agents, team members, plugins, anonymous) are forbidden.
    for (const actor of [null, { kind: 'agent' }, { kind: 'team-member' }, { kind: 'plugin' }]) {
      await assert.rejects(
        resolveDecision(store.data, root, decision.id, { action: 'approve', expectedSha256: decision.payloadSha256 }, { actor }),
        err => err.status === 403,
      );
    }

    // Wrong hash is rejected with 409.
    await assert.rejects(
      resolveDecision(store.data, root, decision.id, { action: 'approve', expectedSha256: '0'.repeat(64) }, { actor: { kind: 'host' } }),
      err => err.status === 409 && err.hashMismatch === true,
    );

    // Modifying the draft on disk invalidates the prior payloadSha256 and blocks approval!
    writeTeammateDraft(root, teammate.id, 'v0.2.4.md', '# v0.2.4\n- TAMPERED DRAFT');
    await assert.rejects(
      resolveDecision(store.data, root, decision.id, { action: 'approve', expectedSha256: decision.payloadSha256 }, { actor: { kind: 'host' } }),
      err => err.status === 409 && err.hashMismatch === true && /changed on disk/i.test(err.message),
    );

    // Revise & remember rule writes atomically to RULES.md and invokes follow-up callback.
    let reviseCalls = 0;
    const revised = await resolveDecision(
      store.data,
      root,
      decision.id,
      {
        action: 'revise',
        feedback: 'Leave experimental flags out until enabled by default.',
        rememberRule: true,
      },
      {
        actor: { kind: 'host' },
        onRevise: async () => { reviseCalls++; return { queued: true }; },
      },
    );
    assert.equal(revised.decision.status, 'revised');
    assert.equal(revised.rememberedRule, 'Leave experimental flags out until enabled by default.');
    assert.equal(reviseCalls, 1);
    assert.match(readTeammateFile(root, teammate.id, 'RULES.md'), /Leave experimental flags out until enabled by default\./);

    // Issue fresh decision on regenerated draft and approve via host.
    const cleanDraft = writeTeammateDraft(root, teammate.id, 'v0.2.4.md', '# v0.2.4\n- Calm Today Brief');
    const decision2 = createDecision(store.data, root, {
      teammateId: teammate.id,
      actionType: 'github.release.publish',
      destination: 'github.com/convoke/convoke/releases (v0.2.4)',
      title: 'Publish v0.2.4 release notes?',
      artifactPath: cleanDraft,
    });
    assert.notEqual(decision2.payloadSha256, decision.payloadSha256);

    const briefBefore = buildBrief(store.data);
    assert.equal(briefBefore.pendingDecisions.length, 1);
    assert.equal(briefBefore.counts.decisions, 1);

    let executedPayload = null;
    const approved = await resolveDecision(
      store.data,
      root,
      decision2.id,
      { action: 'approve', expectedSha256: decision2.payloadSha256 },
      {
        actor: { kind: 'host' },
        executeAction: async dec => { executedPayload = dec.payload; return { published: true }; },
      },
    );
    assert.equal(approved.decision.status, 'approved');
    assert.equal(executedPayload, '# v0.2.4\n- Calm Today Brief');
    assert.equal(teammate.status, 'done');
    assert.match(readTeammateFile(root, teammate.id, 'MEMORY.md'), /Approved github\.release\.publish/);

    const briefAfter = buildBrief(store.data);
    assert.equal(briefAfter.pendingDecisions.length, 0);
    assert.equal(briefAfter.counts.decisions, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
