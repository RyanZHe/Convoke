/**
 * Feature delivery and post-release learning: links tested commits to pull requests, tracks CI and
 * review status, records idempotent releases with artifact/environment evidence, and attaches
 * post-release outcomes against the proposal's success measure so later discovery runs can surface
 * follow-up work linked back to the shipped feature.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFeature, recordFeatureHistory } from './features.js';
import { verificationGate } from './feature-execution.js';
import { reviewAction, runGh } from './git-review.js';
import { pullRequestLocation, rememberPullRequest } from './pull-requests.js';

const exec = promisify(execFile);

export const OUTCOME_KINDS = Object.freeze(['measurement', 'observation']);
export const OUTCOME_VERDICTS = Object.freeze(['met', 'partial', 'missed', 'mixed']);
export const MAX_RELEASES_PER_FEATURE = 30;
export const MAX_OUTCOMES_PER_FEATURE = 50;
export const MAX_ARTIFACT_CHARS = 300;
export const MAX_ENVIRONMENT_CHARS = 120;
export const MAX_EVENT_ID_CHARS = 200;
export const MAX_METRIC_CHARS = 200;
export const MAX_VALUE_CHARS = 200;
export const MAX_OUTCOME_SUMMARY_CHARS = 2000;
export const MAX_RELEASE_NOTE_CHARS = 1000;

const OWNER = Object.freeze({ kind: 'owner' });
const DELIVERY_SYSTEM = Object.freeze({ kind: 'delivery-system' });

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function clip(value, max) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '';
}

function iso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function validHttpsUrl(value, label = 'URL') {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  const parsed = URL.parse(value.trim());
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw invalid(`${label} must be a valid https URL.`);
  }
  return parsed.href;
}

function validTimestamp(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') throw invalid('Timestamp must be an ISO date string.');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw invalid('Timestamp must be a valid date.');
  return new Date(ms).toISOString();
}

function bumpFeature(feature, at) {
  feature.revision = (Number.isSafeInteger(feature.revision) ? feature.revision : 0) + 1;
  feature.updatedAt = at;
}

function ensureDelivery(feature, at) {
  if (!feature.delivery || typeof feature.delivery !== 'object') {
    feature.delivery = { pullRequest: null, releases: [], outcomes: [], updatedAt: at };
  }
  feature.delivery.releases ??= [];
  feature.delivery.outcomes ??= [];
  feature.delivery.updatedAt = at;
  return feature.delivery;
}

function canonicalReleaseEventId({ eventId, artifact, environment, commit }) {
  const explicit = clip(eventId, MAX_EVENT_ID_CHARS);
  if (explicit) return explicit;
  return `${artifact.toLowerCase()}|${environment.toLowerCase()}|${(commit || '').toLowerCase()}`;
}

/**
 * Summarizes where a feature stands after local verification:
 * - `released`: at least one release event has been recorded
 * - `awaiting-delivery`: its PR is merged on GitHub but no release has been recorded yet
 * - `pr-open`: linked to an open or draft pull request
 * - `pr-closed`: linked to a closed (unmerged) pull request
 * - `ready`: verified locally and waiting for a PR or release
 */
export function deliveryStatus(feature) {
  if (!feature) return null;
  if (feature.stage === 'released' || (feature.delivery?.releases?.length > 0)) return 'released';
  const pr = feature.delivery?.pullRequest;
  if (pr) {
    const state = pr.status?.prState;
    if (state === 'MERGED') return 'awaiting-delivery';
    if (state === 'CLOSED') return 'pr-closed';
    return 'pr-open';
  }
  if (feature.stage === 'ready') return 'ready';
  return null;
}

/** Links a GitHub pull request URL to a feature's tested commit. */
export function linkFeaturePullRequest(feature, { url, branch = null, head = null, commit = null } = {}, { actor = OWNER, now = () => Date.now() } = {}) {
  if (!feature) throw invalid('Feature not found', 404);
  if (feature.decision !== 'accepted') throw invalid('Only accepted features can be linked to a pull request.', 409);
  const location = pullRequestLocation(url);
  const at = iso(now());
  const delivery = ensureDelivery(feature, at);
  const testedCommit = commit || feature.execution?.candidateCommit || null;
  const resolvedBranch = clip(branch, 200) || feature.execution?.worktree?.branch || '';
  const resolvedHead = clip(head, 200) || resolvedBranch;

  const existing = delivery.pullRequest;
  const sameUrl = existing?.url === location.url.href;
  const pullRequest = {
    id: sameUrl ? existing.id : randomUUID(),
    url: location.url.href,
    number: location.number,
    branch: resolvedBranch || existing?.branch || '',
    head: resolvedHead || existing?.head || '',
    headCommit: testedCommit || existing?.headCommit || null,
    testedCommit: testedCommit || existing?.testedCommit || null,
    needsReverify: false,
    linkedAt: sameUrl ? existing.linkedAt : at,
    mergedAt: sameUrl ? (existing.mergedAt || null) : null,
    status: sameUrl ? (existing.status || null) : null,
  };
  delivery.pullRequest = pullRequest;
  if (!sameUrl) {
    bumpFeature(feature, at);
    recordFeatureHistory(feature, {
      action: 'pr-linked',
      actor: { ...actor },
      url: pullRequest.url,
      number: pullRequest.number,
      ...(testedCommit ? { commit: testedCommit } : {}),
    });
  }
  return { feature, pullRequest, duplicate: sameUrl };
}

/**
 * Opens (or adopts) a GitHub pull request for a verified feature using Convoke's existing Git
 * review flow, and links it to both the feature record and the worker conversation.
 */
export async function openFeaturePullRequest(data, feature, { ghImpl = runGh, reviewActionImpl = reviewAction, now = () => Date.now() } = {}) {
  if (!feature) throw invalid('Feature not found', 404);
  if (feature.decision !== 'accepted') throw invalid('Only accepted features can open a pull request.', 409);
  const ex = feature.execution;
  if (!ex?.worktree?.path || !ex.worktree.branch || !ex.policy?.repository?.path) {
    throw invalid('This feature has no worktree to publish. Link an existing pull request URL instead.', 409);
  }
  const gate = verificationGate(feature);
  if (!gate.ready) {
    throw invalid(`Verify the current commit before opening a pull request: ${gate.reasons.join(' ')}`, 409);
  }
  if (!fs.existsSync(ex.worktree.path)) {
    throw invalid('The feature worktree is no longer on disk. Link an existing pull request URL instead.', 409);
  }
  const project = { path: ex.policy.repository.path, access: 'approve-all' };
  const tree = { id: ex.worktree.operationId || ex.runId, path: ex.worktree.path, branch: ex.worktree.branch, base: ex.worktree.base, source: ex.policy.repository.path };
  let opened = null;
  const prUrl = await reviewActionImpl(project, tree, { action: 'pr', expectedBranch: ex.worktree.branch }, {
    ghImpl,
    onPullRequest: result => {
      opened = result;
      const workerRoom = (data.conversations || []).find(room => room.id === ex.workerConversationId);
      if (workerRoom) rememberPullRequest(workerRoom, result, project.path, tree.id);
    },
  });
  const linked = linkFeaturePullRequest(feature, {
    url: opened?.url || prUrl,
    branch: opened?.branch || ex.worktree.branch,
    head: opened?.head || ex.worktree.branch,
    commit: ex.candidateCommit,
  }, { actor: OWNER, now });
  return linked;
}

/**
 * Stores the latest GitHub PR status snapshot on the feature.
 * - A merged PR without a release stays at `stage: 'ready'` (`deliveryStatus === 'awaiting-delivery'`)
 *   and records `pr-merged` once.
 * - An open/draft PR whose `headSha` differs from the feature's tested `candidateCommit` signals
 *   that review produced a code change requiring fresh verification.
 */
export function applyPullRequestStatus(feature, snapshot, { now = () => Date.now() } = {}) {
  if (!feature?.delivery?.pullRequest) throw invalid('No pull request is linked to this feature.', 404);
  const at = iso(now());
  const pr = feature.delivery.pullRequest;
  pr.status = {
    number: snapshot.number || pr.number,
    title: clip(snapshot.title, 300),
    prState: snapshot.prState || 'OPEN',
    headSha: snapshot.headSha || null,
    reviewDecision: snapshot.reviewDecision || '',
    checks: Array.isArray(snapshot.checks) ? snapshot.checks.slice(0, 50) : [],
    feedback: Array.isArray(snapshot.feedback) ? snapshot.feedback.slice(0, 50) : [],
    inlineUnavailable: Boolean(snapshot.inlineUnavailable),
    refreshedAt: snapshot.refreshedAt || at,
  };
  if (snapshot.headSha) pr.headCommit = snapshot.headSha;
  feature.delivery.updatedAt = at;

  let mergedJustNow = false;
  if (pr.status.prState === 'MERGED' && !pr.mergedAt) {
    pr.mergedAt = at;
    mergedJustNow = true;
    bumpFeature(feature, at);
    recordFeatureHistory(feature, {
      action: 'pr-merged',
      actor: { ...DELIVERY_SYSTEM },
      url: pr.url,
      number: pr.number,
      ...(pr.status.headSha ? { commit: pr.status.headSha } : {}),
    });
  }

  const candidateCommit = feature.execution?.candidateCommit || pr.testedCommit || null;
  const openPr = pr.status.prState === 'OPEN' || pr.status.prState === 'DRAFT';
  const commitChanged = Boolean(openPr && pr.status.headSha && candidateCommit && pr.status.headSha !== candidateCommit);
  return { status: pr.status, mergedJustNow, commitChanged, newHeadSha: commitChanged ? pr.status.headSha : null };
}

/** Resolves a target feature for a delivery-system release event (by featureId, prUrl, or commit). */
export function resolveReleaseTarget(data, { featureId = null, prUrl = null, commit = null } = {}) {
  if (featureId) return findFeature(data, featureId);
  const features = data.features || [];
  if (prUrl) {
    const normalized = pullRequestLocation(prUrl).url.href;
    const byPr = features.find(item => item.delivery?.pullRequest?.url === normalized);
    if (byPr) return byPr;
  }
  if (typeof commit === 'string' && commit.trim()) {
    const sha = commit.trim();
    const byCommit = features.find(item => item.execution?.candidateCommit === sha
      || item.delivery?.pullRequest?.headCommit === sha
      || item.delivery?.pullRequest?.status?.headSha === sha);
    if (byCommit) return byCommit;
  }
  return null;
}

/**
 * Records a release with artifact and environment evidence and transitions the feature to
 * `stage: 'released'`. Idempotent: delivering the same release event twice returns the existing
 * record without duplicating history entries.
 */
export function recordFeatureRelease(data, input = {}, { actor = OWNER, now = () => Date.now() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Provide release details.');
  const feature = resolveReleaseTarget(data, { featureId: input.featureId, prUrl: input.prUrl, commit: input.commit });
  if (!feature) throw invalid('Feature not found for this release event.', 404);
  if (feature.decision !== 'accepted' || !['ready', 'released'].includes(feature.stage)) {
    throw invalid('A feature can be marked released only after it reaches Ready for delivery.', 409);
  }
  const artifact = clip(input.artifact, MAX_ARTIFACT_CHARS);
  if (!artifact) throw invalid('Provide the released artifact (version, tag, or build identifier).');
  const environment = clip(input.environment, MAX_ENVIRONMENT_CHARS);
  if (!environment) throw invalid('Provide the target environment (for example, production).');
  const commit = clip(input.commit, 80)
    || feature.delivery?.pullRequest?.status?.headSha
    || feature.execution?.candidateCommit
    || '';
  const url = validHttpsUrl(input.url, 'Release URL');
  const notes = clip(input.notes, MAX_RELEASE_NOTE_CHARS);
  const at = iso(now());
  const releasedAt = validTimestamp(input.releasedAt, at);
  const eventId = canonicalReleaseEventId({ eventId: input.eventId, artifact, environment, commit });

  const delivery = ensureDelivery(feature, at);
  const existing = delivery.releases.find(item => item.eventId === eventId);
  if (existing) return { feature, release: existing, duplicate: true };

  const release = {
    id: randomUUID(),
    eventId,
    artifact,
    environment,
    commit: commit || null,
    url,
    notes: notes || '',
    source: actor?.kind === 'delivery-system' ? 'delivery-system' : 'owner',
    releasedAt,
    recordedAt: at,
  };
  delivery.releases.push(release);
  if (delivery.releases.length > MAX_RELEASES_PER_FEATURE) delivery.releases = delivery.releases.slice(-MAX_RELEASES_PER_FEATURE);
  feature.stage = 'released';
  bumpFeature(feature, at);
  recordFeatureHistory(feature, {
    action: 'released',
    actor: actor?.kind === 'delivery-system' ? { ...DELIVERY_SYSTEM } : { ...OWNER },
    eventId,
    artifact,
    environment,
    ...(commit ? { commit } : {}),
    ...(url ? { url } : {}),
    ...(notes ? { note: notes } : {}),
  });
  return { feature, release, duplicate: false };
}

/**
 * Records a post-release measurement or dated owner observation against the feature's success
 * measure. Recorded outcomes feed into later discovery runs with a link back to this feature.
 */
export function recordFeatureOutcome(feature, input = {}, { actor = OWNER, now = () => Date.now() } = {}) {
  if (!feature) throw invalid('Feature not found', 404);
  if (feature.stage !== 'released') throw invalid('Record a release before attaching post-release outcomes.', 409);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Provide outcome details.');
  const kind = input.kind ? String(input.kind).trim().toLowerCase() : 'observation';
  if (!OUTCOME_KINDS.includes(kind)) throw invalid('Outcome kind must be measurement or observation.');
  const verdict = input.verdict ? String(input.verdict).trim().toLowerCase() : 'mixed';
  if (!OUTCOME_VERDICTS.includes(verdict)) throw invalid(`Verdict must be one of: ${OUTCOME_VERDICTS.join(', ')}.`);
  const summary = clip(input.summary, MAX_OUTCOME_SUMMARY_CHARS);
  if (!summary) throw invalid('Describe the observed result or measurement.');
  const metric = clip(input.metric, MAX_METRIC_CHARS);
  const value = clip(input.value, MAX_VALUE_CHARS);
  const at = iso(now());
  const observedAt = validTimestamp(input.observedAt, at);

  const delivery = ensureDelivery(feature, at);
  const outcome = {
    id: randomUUID(),
    kind,
    verdict,
    metric: metric || '',
    value: value || '',
    summary,
    observedAt,
    recordedAt: at,
    actor: actor?.kind === 'delivery-system' ? { ...DELIVERY_SYSTEM } : { ...OWNER },
  };
  delivery.outcomes.push(outcome);
  if (delivery.outcomes.length > MAX_OUTCOMES_PER_FEATURE) delivery.outcomes = delivery.outcomes.slice(-MAX_OUTCOMES_PER_FEATURE);
  bumpFeature(feature, at);
  recordFeatureHistory(feature, {
    action: 'outcome-recorded',
    actor: { ...outcome.actor },
    kind,
    verdict,
    ...(metric ? { metric } : {}),
    ...(value ? { value } : {}),
    note: summary,
  });
  return { feature, outcome };
}

/** Checks if a commit SHA exists in a local Git repository. */
export async function commitExistsInRepo(repository, sha) {
  if (!repository || !sha || !fs.existsSync(repository)) return false;
  try {
    await exec('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { cwd: repository, timeout: 15000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** Reads HEAD of a feature worktree if it exists on disk. */
export async function worktreeHead(worktreePath) {
  if (!worktreePath || !fs.existsSync(worktreePath)) return null;
  try {
    const { stdout } = await exec('git', ['rev-parse', '--verify', 'HEAD'], { cwd: worktreePath, timeout: 15000, windowsHide: true });
    return String(stdout || '').trim() || null;
  } catch {
    return null;
  }
}

/** Normalizes stored `feature.delivery` records on startup. */
export function migrateFeatureDelivery(data) {
  for (const feature of data.features || []) {
    const d = feature.delivery;
    if (d === undefined || d === null) continue;
    if (typeof d !== 'object' || Array.isArray(d)) { delete feature.delivery; continue; }
    if (d.pullRequest && typeof d.pullRequest === 'object' && typeof d.pullRequest.url === 'string') {
      try {
        const loc = pullRequestLocation(d.pullRequest.url);
        d.pullRequest = {
          id: typeof d.pullRequest.id === 'string' ? d.pullRequest.id : randomUUID(),
          url: loc.url.href,
          number: loc.number,
          branch: clip(d.pullRequest.branch, 200),
          head: clip(d.pullRequest.head, 200),
          headCommit: typeof d.pullRequest.headCommit === 'string' ? d.pullRequest.headCommit.slice(0, 80) : null,
          testedCommit: typeof d.pullRequest.testedCommit === 'string' ? d.pullRequest.testedCommit.slice(0, 80) : null,
          needsReverify: Boolean(d.pullRequest.needsReverify),
          linkedAt: d.pullRequest.linkedAt || null,
          mergedAt: d.pullRequest.mergedAt || null,
          status: d.pullRequest.status && typeof d.pullRequest.status === 'object' ? d.pullRequest.status : null,
        };
      } catch {
        d.pullRequest = null;
      }
    } else {
      d.pullRequest = null;
    }
    d.releases = Array.isArray(d.releases)
      ? d.releases.filter(item => item && typeof item.id === 'string' && typeof item.artifact === 'string' && typeof item.environment === 'string').slice(-MAX_RELEASES_PER_FEATURE)
      : [];
    d.outcomes = Array.isArray(d.outcomes)
      ? d.outcomes.filter(item => item && typeof item.id === 'string' && typeof item.summary === 'string').slice(-MAX_OUTCOMES_PER_FEATURE)
      : [];
    d.updatedAt ??= feature.updatedAt || null;
  }
}
