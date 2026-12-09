import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store, newConversation, newFolder } from '../src/core.js';
import { createFeature, decideFeature } from '../src/features.js';
import { advanceCursor, applyDiscoverySubmissions, collectObservations, selectMaterial } from '../src/discovery.js';
import { commitTask } from '../src/feature-execution.js';
import {
  applyPullRequestStatus,
  deliveryStatus,
  linkFeaturePullRequest,
  migrateFeatureDelivery,
  recordFeatureOutcome,
  recordFeatureRelease,
} from '../src/feature-delivery.js';
import { createApp } from '../src/server.js';
import { featureDeliveryStatus, historyText } from '../public/features.js';
import { seededData } from './fixtures.js';

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

function makeRepoWithOrigin() {
  const origin = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-m5-origin-')));
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-m5-repo-')));
  gitIn(origin, 'init', '--bare', '-q');
  gitIn(repo, 'init', '-q', '-b', 'main');
  gitIn(repo, 'config', 'user.name', 'Test Owner');
  gitIn(repo, 'config', 'user.email', 'owner@example.test');
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const version = 1;\n');
  fs.writeFileSync(path.join(repo, 'test.mjs'), `import assert from 'node:assert/strict';
import { version } from './app.js';
assert.ok(version >= 2, 'feature must bump version to >= 2');
console.log('M5_TEST_OK');
`);
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'Initial commit');
  gitIn(repo, 'remote', 'add', 'origin', origin);
  gitIn(repo, 'push', '-q', '-u', 'origin', 'main');
  return { repo, origin };
}

test('delivery records validate PR links, keep merged PRs awaiting delivery, and deduplicate release events', () => {
  const data = seededData();
  const folder = newFolder(data, 'App');
  const feature = createFeature(data, {
    folderId: folder.id,
    title: 'Resume banner',
    scope: 'Show last active task.',
    successMeasure: '60% click rate within 10 seconds.',
    criteria: ['Banner appears on launch.'],
  });
  decideFeature(data, feature.id, { action: 'accept', revision: feature.revision });

  // Cannot record release before Ready for delivery.
  assert.throws(() => recordFeatureRelease(data, { featureId: feature.id, artifact: 'v1.0.0', environment: 'prod' }), /Ready for delivery/);

  feature.stage = 'ready';
  feature.execution = { runId: 'r1', scopeRevision: 1, status: 'done', candidateCommit: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' };
  assert.equal(deliveryStatus(feature), 'ready');

  // Invalid PR URL rejected.
  assert.throws(() => linkFeaturePullRequest(feature, { url: 'http://github.com/org/repo/pull/1' }), /valid pull request URL/);

  const linked = linkFeaturePullRequest(feature, { url: 'https://github.com/org/repo/pull/42', branch: 'convoke/feature-resume' });
  assert.equal(linked.duplicate, false);
  assert.equal(linked.pullRequest.number, '42');
  assert.equal(deliveryStatus(feature), 'pr-open');
  assert.equal(featureDeliveryStatus(feature), 'pr-open');

  // Merged PR without release stays visible as awaiting delivery and records pr-merged once.
  const merged = applyPullRequestStatus(feature, {
    number: '42', title: 'Add resume banner', prState: 'MERGED', headSha: feature.execution.candidateCommit,
    reviewDecision: 'APPROVED', checks: [{ name: 'ci', state: 'SUCCESS', url: '' }], feedback: [],
  });
  assert.equal(merged.mergedJustNow, true);
  assert.equal(feature.stage, 'ready');
  assert.equal(deliveryStatus(feature), 'awaiting-delivery');
  assert.equal(featureDeliveryStatus(feature), 'awaiting-delivery');
  assert.equal(feature.history.filter(e => e.action === 'pr-merged').length, 1);

  // Refreshing again does not duplicate pr-merged.
  const mergedAgain = applyPullRequestStatus(feature, {
    number: '42', title: 'Add resume banner', prState: 'MERGED', headSha: feature.execution.candidateCommit,
    reviewDecision: 'APPROVED', checks: [], feedback: [],
  });
  assert.equal(mergedAgain.mergedJustNow, false);
  assert.equal(feature.history.filter(e => e.action === 'pr-merged').length, 1);

  // Cannot attach outcomes before release.
  assert.throws(() => recordFeatureOutcome(feature, { summary: 'Too early' }), /Record a release/);

  // Same release event delivered twice creates exactly one history entry and one release record.
  const rel1 = recordFeatureRelease(data, {
    featureId: feature.id, eventId: 'deploy-100', artifact: 'convoke@1.5.0', environment: 'production', url: 'https://releases.example/1.5.0',
  }, { actor: { kind: 'delivery-system' } });
  assert.equal(rel1.duplicate, false);
  assert.equal(feature.stage, 'released');
  assert.equal(deliveryStatus(feature), 'released');
  assert.equal(feature.delivery.releases.length, 1);
  assert.equal(feature.history.filter(e => e.action === 'released').length, 1);
  assert.match(historyText(feature.history.at(-1)), /Delivery system recorded release convoke@1\.5\.0 to production/);

  const rel2 = recordFeatureRelease(data, {
    featureId: feature.id, eventId: 'deploy-100', artifact: 'convoke@1.5.0', environment: 'production',
  }, { actor: { kind: 'delivery-system' } });
  assert.equal(rel2.duplicate, true);
  assert.equal(rel2.release.id, rel1.release.id);
  assert.equal(feature.delivery.releases.length, 1);
  assert.equal(feature.history.filter(e => e.action === 'released').length, 1);

  // Recording outcome after release succeeds and survives migration.
  const { outcome } = recordFeatureOutcome(feature, {
    kind: 'measurement', verdict: 'partial', metric: 'Click rate', value: '35%', summary: 'Users miss the banner on narrow screens.',
  });
  assert.equal(outcome.kind, 'measurement');
  assert.equal(feature.delivery.outcomes.length, 1);
  assert.match(historyText(feature.history.at(-1)), /post-release measurement \(partial\)/);

  migrateFeatureDelivery(data);
  assert.equal(feature.delivery.releases.length, 1);
  assert.equal(feature.delivery.outcomes.length, 1);
});

test('post-release outcomes feed into later discovery scans with a link back to the shipped feature', () => {
  const data = seededData();
  const folder = newFolder(data, 'App');
  const shipped = createFeature(data, {
    folderId: folder.id,
    title: 'Resume banner',
    scope: 'Show last active task.',
    successMeasure: '60% click rate.',
    criteria: ['Shows last task.'],
  });
  decideFeature(data, shipped.id, { action: 'accept', revision: shipped.revision });
  shipped.stage = 'ready';
  recordFeatureRelease(data, { featureId: shipped.id, artifact: 'v1.0.0', environment: 'production' });
  const { outcome } = recordFeatureOutcome(shipped, {
    kind: 'observation', verdict: 'partial', metric: 'Resume clicks', value: '32%',
    summary: 'Narrow windows hide the resume banner below the fold.',
  });

  const settings = { sources: { chats: true, file: null }, cursor: { messagesThrough: null, fileEntries: [] } };
  const { observations } = collectObservations(data, folder.id, settings);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].id, `outcome:${outcome.id}`);
  assert.equal(observations[0].kind, 'outcome');
  assert.equal(observations[0].featureId, shipped.id);
  assert.match(observations[0].text, /Resume banner/);
  assert.match(observations[0].text, /60% click rate/);
  assert.match(observations[0].text, /below the fold/);

  const material = selectMaterial(observations, settings.cursor);
  assert.equal(material.newCount, 1);
  advanceCursor(settings, material, observations);
  assert.deepEqual(settings.cursor.outcomes, [`outcome:${outcome.id}`]);
  assert.equal(selectMaterial(observations, settings.cursor).newCount, 0, 'processed outcome is not counted as new again');

  // Applying a follow-up proposal citing the outcome creates a NEW proposal linked to the shipped feature
  // rather than merging back into the already-released feature.
  const obsMap = new Map(observations.map(item => [item.id, item]));
  const result = applyDiscoverySubmissions(data, {
    folderId: folder.id,
    runId: 'disc-1',
    lens: 'friction',
    runtimeId: 'claude',
    observations: obsMap,
    submissions: [{
      match: shipped.id.slice(0, 8),
      title: 'Pin resume banner on narrow windows',
      problem_key: 'resume-banner-narrow',
      problem: 'Narrow windows hide the resume banner below the fold.',
      scope: 'Keep the resume banner pinned at the top on narrow viewports.',
      success_measure: 'Resume click rate reaches 60%.',
      acceptance_criteria: ['Banner stays visible at 640px width.'],
      observations: [`outcome:${outcome.id}`],
    }],
  });
  assert.equal(result.created.length, 1);
  const followUp = data.features.find(f => f.id === result.created[0]);
  assert.equal(followUp.decision, 'proposed');
  assert.equal(followUp.sources.length, 1);
  assert.equal(followUp.sources[0].kind, 'outcome');
  assert.equal(followUp.sources[0].featureId, shipped.id);
  assert.equal(followUp.sources[0].featureTitle, 'Resume banner');
});

test('M5 acceptance: follow a proposal through tested commit, PR, review re-verification, awaiting delivery, idempotent release, outcome, and follow-up prioritization', async t => {
  const { repo, origin } = makeRepoWithOrigin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-m5-e2e-'));
  const filename = path.join(dir, 'state.json');

  const seed = new Store(filename);
  const folder = newFolder(seed.data, 'Convoke Product');
  const chat = newConversation(seed.data, 'Workspace', { folderId: folder.id });
  chat.project = { path: repo, access: 'ask' };
  const feature = createFeature(seed.data, {
    folderId: folder.id,
    title: 'Quick resume',
    problem: 'Hard to resume work.',
    scope: 'Bump version and show resume banner.',
    successMeasure: 'At least 60% of returning users click resume.',
    criteria: ['Shows last active task cleanly.'],
  });
  decideFeature(seed.data, feature.id, { action: 'accept', revision: feature.revision });
  seed.save();

  const token = 'm5-host-token';
  const deliveryToken = 'm5-delivery-secret';
  const prUrl = 'https://github.com/example/convoke/pull/42';
  let prState = 'OPEN';
  let prHeadSha = null;
  let prReviewDecision = 'CHANGES_REQUESTED';
  let prChecks = [{ name: 'unit-tests', workflowName: 'CI', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/example/convoke/actions/runs/10/job/99' }];
  let prReviews = [{ author: { login: 'reviewer1' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-06T20:00:00Z', body: 'Bump version to 3 for clarity.', url: prUrl }];

  const ghImpl = async (cwd, args) => {
    if (args[0] === 'repo' && args[1] === 'view') {
      return JSON.stringify({ defaultBranchRef: { name: 'main' }, url: 'https://github.com/example/convoke' });
    }
    if (args[0] === 'pr' && args[1] === 'list') return '[]';
    if (args[0] === 'pr' && args[1] === 'create') return prUrl;
    if (args[0] === 'pr' && args[1] === 'view') {
      return JSON.stringify({
        title: 'Quick resume',
        state: prState,
        isDraft: false,
        headRefOid: prHeadSha,
        reviewDecision: prReviewDecision,
        statusCheckRollup: prChecks,
        reviews: prReviews,
        comments: [],
      });
    }
    if (args[0] === 'api') return '[]';
    throw new Error('Unexpected gh args: ' + args.join(' '));
  };

  let verifyCalls = 0;
  const stubAgent = async options => {
    const [system, user] = options.messages.map(m => m.content);
    if (system.includes('You are the planner for one approved feature')) {
      return {
        content: JSON.stringify({
          tasks: [{ key: 'T1', title: 'Implement quick resume', details: 'Update app.js.', criteria: ['AC-1'], after: [] }],
          test_plan: [{ criterion: 'AC-1', check: 'node test.mjs' }],
        }),
      };
    }
    if (system.includes('You are implementing one task of an approved feature')) {
      fs.writeFileSync(path.join(options.project.path, 'app.js'), 'export const version = 2;\n');
      return { content: 'Bumped version to 2.\nTASK_STATUS: done' };
    }
    if (system.includes('You are the independent tester for one approved feature')) {
      verifyCalls += 1;
      assert.match(user, /Status: passed/);
      assert.match(user, /M5_TEST_OK/);
      return {
        content: JSON.stringify({
          classification: 'pass',
          summary: `Verified pass #${verifyCalls}.`,
          criteria: [{ criterion: 'AC-1', status: 'passed', steps: ['Run node test.mjs'], expected: 'M5_TEST_OK', actual: 'M5_TEST_OK', excerpt: 'M5_TEST_OK' }],
        }),
      };
    }
    if (system.includes('product discovery agent')) {
      const match = /<observation id="(outcome:[^"]+)"/.exec(user);
      assert.ok(match, 'discovery prompt must include the post-release outcome observation');
      return {
        content: JSON.stringify({
          proposals: [{
            title: 'Make quick resume visible on compact screens',
            problem_key: 'quick-resume-compact',
            problem: 'Post-release data showed only 35% clicks because narrow panes hide the banner.',
            scope: 'Move quick resume into a compact header bar below 800px.',
            success_measure: 'Resume click rate reaches 60%.',
            acceptance_criteria: ['Banner is visible without scrolling at 700px width.'],
            effort: 'small',
            observations: [match[1]],
          }],
        }),
      };
    }
    throw new Error('Unexpected agent prompt: ' + system);
  };

  const claude = { id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath };
  const start = store => createApp({
    store,
    // The approved check runs `node` through /bin/sh, which needs PATH to find it on macOS.
    env: { DATA_FILE: filename, CONVOKE_DELIVERY_TOKEN: deliveryToken, PATH: process.env.PATH },
    accessToken: token,
    detectRuntimesImpl: async () => ({ runtimes: [claude] }),
    runLocalAgentImpl: stubAgent,
    ghImpl,
  });

  let app = start(seed);
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    for (const tree of gitIn(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9)).slice(1)) {
      fs.rmSync(tree, { recursive: true, force: true });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  });

  const api = async (url, method = 'GET', body, headers = { 'X-Convoke-Token': token }) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 600; i++) {
      const { body } = await api('/api/state');
      if (predicate(body)) return body;
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const restart = async () => {
    const snapshot = fs.readFileSync(filename);
    await new Promise(resolve => app.close(resolve));
    fs.writeFileSync(filename, snapshot);
    app = start(new Store(filename));
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  };

  // 1. Build and verify the feature -> Ready for delivery.
  assert.equal((await api(`/api/folders/${folder.id}/execution`, 'PUT', {
    revision: 0, enabled: true, repository: repo, runtimeId: 'claude', checks: ['node test.mjs'],
  })).status, 200);
  let current = await waitFor(s => s.features.find(f => f.id === feature.id)?.stage === 'ready' && !s.operations?.length, 'feature ready');
  let f = current.features.find(item => item.id === feature.id);
  const firstCommit = f.execution.candidateCommit;
  prHeadSha = firstCommit;
  assert.equal(verifyCalls, 1);

  // 2. Open PR via Convoke's Git review flow -> pushes branch to origin and links PR #42.
  const openRes = await api(`/api/features/${feature.id}/delivery/pr`, 'POST', { action: 'open' });
  assert.equal(openRes.status, 200);
  assert.equal(openRes.body.pullRequest.url, prUrl);
  assert.equal(openRes.body.pullRequest.number, '42');
  assert.equal(openRes.body.pullRequest.testedCommit, firstCommit);
  const workerRoom = openRes.body.state.conversations.find(c => c.id === f.execution.workerConversationId);
  assert.ok(workerRoom.pullRequests.some(p => p.url === prUrl), 'PR is also linked to the worker conversation');

  // 3. Refresh PR status -> CI checks and CHANGES_REQUESTED review visible.
  const status1 = await api(`/api/features/${feature.id}/delivery/pr/status?refresh=1`);
  assert.equal(status1.status, 200);
  assert.equal(status1.body.status.reviewDecision, 'CHANGES_REQUESTED');
  assert.equal(status1.body.status.checks[0].name, 'unit-tests');
  assert.equal(status1.body.reverified, false);

  // 4. Review produces a code change on the PR branch -> refreshing PR status triggers fresh verification!
  fs.writeFileSync(path.join(f.execution.worktree.path, 'app.js'), 'export const version = 3;\n');
  const reviewCommit = await commitTask(f.execution.worktree.path, { feature: f, task: { id: 'review-fix', title: 'Address PR review' }, turnId: 'review-1' });
  prHeadSha = reviewCommit;
  prReviewDecision = 'APPROVED';

  const status2 = await api(`/api/features/${feature.id}/delivery/pr/status?refresh=1`);
  assert.equal(status2.status, 200);
  assert.equal(status2.body.reverified, true, 'new review commit triggers automatic re-verification');

  current = await waitFor(s => {
    const item = s.features.find(x => x.id === feature.id);
    return item?.stage === 'ready' && item.execution.candidateCommit === reviewCommit && !s.operations?.length;
  }, 're-verification of review commit to pass');
  f = current.features.find(item => item.id === feature.id);
  assert.equal(verifyCalls, 2);
  assert.equal(f.delivery.pullRequest.testedCommit, reviewCommit);
  assert.ok(f.execution.checkResults.some(r => r.commit === reviewCommit && r.status === 'passed'));

  // 5. PR merges on GitHub -> stays visible as "awaiting-delivery" until release event arrives!
  prState = 'MERGED';
  const statusMerged = await api(`/api/features/${feature.id}/delivery/pr/status?refresh=1`);
  assert.equal(statusMerged.status, 200);
  assert.equal(statusMerged.body.deliveryStatus, 'awaiting-delivery');
  assert.equal(statusMerged.body.feature.stage, 'ready');
  assert.equal(featureDeliveryStatus(statusMerged.body.feature), 'awaiting-delivery');

  // 6. Delivery system posts release event twice (unauthorized rejected; duplicate creates ONE history entry).
  assert.equal((await api('/api/delivery/releases', 'POST', { commit: reviewCommit, artifact: 'convoke@2.0.0', environment: 'production' }, {})).status, 403);
  const relA = await api('/api/delivery/releases', 'POST', {
    commit: reviewCommit,
    eventId: 'gh-deploy-42',
    artifact: 'convoke@2.0.0',
    environment: 'production',
    url: 'https://github.com/example/convoke/releases/tag/v2.0.0',
  }, { Authorization: `Bearer ${deliveryToken}` });
  assert.equal(relA.status, 200);
  assert.equal(relA.body.duplicate, false);
  assert.equal(relA.body.stage, 'released');

  const relB = await api('/api/delivery/releases', 'POST', {
    commit: reviewCommit,
    eventId: 'gh-deploy-42',
    artifact: 'convoke@2.0.0',
    environment: 'production',
  }, { Authorization: `Bearer ${deliveryToken}` });
  assert.equal(relB.status, 200);
  assert.equal(relB.body.duplicate, true);
  assert.equal(relB.body.release.id, relA.body.release.id);

  current = (await api('/api/state')).body;
  f = current.features.find(item => item.id === feature.id);
  assert.equal(f.stage, 'released');
  assert.equal(f.delivery.releases.length, 1);
  assert.equal(f.history.filter(entry => entry.action === 'released').length, 1, 'duplicate release event creates one history entry');

  // 7. Attach post-release outcome against the proposal's success measure.
  const outRes = await api(`/api/features/${feature.id}/delivery/outcomes`, 'POST', {
    kind: 'measurement',
    verdict: 'partial',
    metric: 'Resume click rate',
    value: '35%',
    summary: 'Only 35% of users clicked resume because narrow panes hide the banner.',
  });
  assert.equal(outRes.status, 200);
  assert.equal(outRes.body.feature.delivery.outcomes.length, 1);

  // 8. Feed outcome into a later discovery run -> creates follow-up proposal linked back to shipped feature!
  assert.equal((await api(`/api/folders/${folder.id}/discovery`, 'PUT', {
    revision: 0,
    sources: { chats: false, file: null, outcomes: true },
    lenses: ['friction'],
    runtimeId: 'claude',
    schedule: { enabled: false, everyHours: 24 },
  })).status, 200);
  assert.equal((await api(`/api/folders/${folder.id}/discovery/runs`, 'POST', {})).status, 202);
  current = await waitFor(s => s.featureDiscovery?.[folder.id]?.runs?.[0]?.status === 'done', 'follow-up discovery scan');
  const followUp = current.features.find(item => item.title === 'Make quick resume visible on compact screens');
  assert.ok(followUp, 'discovery surfaced a follow-up proposal from the shipped outcome');
  assert.equal(followUp.decision, 'proposed');
  assert.equal(followUp.sources[0].kind, 'outcome');
  assert.equal(followUp.sources[0].featureId, feature.id);

  // Turn execution off before accepting the follow-up. Once accepted it is eligible, and the 1-second
  // scheduler could start a planner turn that is still writing state after the restart and teardown.
  const execSettings = current.featureExecution[folder.id];
  assert.equal((await api(`/api/folders/${folder.id}/execution`, 'PUT', { revision: execSettings.revision, enabled: false })).status, 200);

  // 9. Owner accepts and prioritizes the follow-up proposal alongside other proposals on the roadmap.
  const acceptFollow = await api(`/api/features/${followUp.id}/decision`, 'POST', { action: 'accept', revision: followUp.revision });
  assert.equal(acceptFollow.status, 200);
  const roadmap = acceptFollow.body.state.featureRoadmaps[folder.id];
  const reordered = await api(`/api/folders/${folder.id}/roadmap`, 'PUT', {
    order: [followUp.id, feature.id],
    featureId: followUp.id,
    revision: roadmap.revision,
  });
  assert.equal(reordered.status, 200);
  assert.deepEqual(reordered.body.roadmap.order, [followUp.id, feature.id]);

  // 10. Survives restart with PR status, release, outcome, and follow-up linkage intact.
  await restart();
  const afterRestart = (await api('/api/state')).body;
  const persistedShipped = afterRestart.features.find(item => item.id === feature.id);
  const persistedFollowUp = afterRestart.features.find(item => item.id === followUp.id);
  assert.equal(persistedShipped.stage, 'released');
  assert.equal(persistedShipped.delivery.pullRequest.status.prState, 'MERGED');
  assert.equal(persistedShipped.delivery.releases.length, 1);
  assert.equal(persistedShipped.delivery.outcomes.length, 1);
  assert.equal(persistedFollowUp.sources[0].featureId, feature.id);
  assert.deepEqual(afterRestart.featureRoadmaps[folder.id].order, [followUp.id, feature.id]);
});
