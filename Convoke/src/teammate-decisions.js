// 3-Tier Sentinel Approval Gates for Persistent Teammates:
//   Tier 1 (observe):      silent autonomous reads
//   Tier 2 (prepare):      autonomous local drafts & worktrees landing in Today's Brief
//   Tier 3 (external_act): hard pause bound to exact target + payloadSha256; host-only resolution.
//
// Irreversible external writes NEVER silently auto-approve. Modifying a draft invalidates its
// prior payloadSha256 and blocks execution until reviewed and re-approved.

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  MAX_DECISIONS_STORED,
  appendTeammateMemory,
  appendTeammateRule,
  findTeammate,
  readTeammateDraft,
  writeTeammateDraft,
} from './teammates.js';

export const SENTINEL_TIERS = Object.freeze({
  OBSERVE: 1,
  PREPARE: 2,
  EXTERNAL_ACT: 3,
});

export const DECISION_ACTIONS = Object.freeze(['approve', 'revise', 'dismiss']);

const TIER_1_ACTIONS = new Set([
  'observe', 'git.log', 'git.status', 'git.diff', 'file.read',
  'project_list', 'project_read', 'web.read', 'mcp.read',
]);

const TIER_2_ACTIONS = new Set([
  'prepare', 'draft.write', 'memory.update', 'worktree.create',
  'project_edit', 'project_mkdir',
]);

const TIER_3_ACTIONS = new Set([
  'external_act', 'external_write', 'git.push', 'git.merge',
  'github.release.publish', 'github.pr.publish', 'github.pr.comment',
  'github.issue.comment', 'email.send', 'message.send', 'form.submit',
  'destructive.delete', 'mcp.write',
]);

const SHA256_RE = /^[a-f0-9]{64}$/;

function failure(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

export function classifyActionTier(actionType) {
  const key = String(actionType || '').trim().toLowerCase();
  if (TIER_1_ACTIONS.has(key)) return SENTINEL_TIERS.OBSERVE;
  if (TIER_2_ACTIONS.has(key)) return SENTINEL_TIERS.PREPARE;
  if (TIER_3_ACTIONS.has(key)) return SENTINEL_TIERS.EXTERNAL_ACT;
  // Fail-safe: any unknown action is treated as Tier 3 external_act.
  return SENTINEL_TIERS.EXTERNAL_ACT;
}

export function isActionAutoAllowed(tier, permissions = {}) {
  if (tier === SENTINEL_TIERS.OBSERVE) return permissions?.observe !== 'ask';
  if (tier === SENTINEL_TIERS.PREPARE) return permissions?.prepare !== 'ask';
  // Tier 3 external actions must never silently auto-approve.
  return false;
}

function canonicalValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalValue);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalValue(value[key]);
  }
  return out;
}

export function computePayloadSha256({ actionType, destination, payload }) {
  const serialized = JSON.stringify(canonicalValue({
    actionType: String(actionType || ''),
    destination: String(destination || ''),
    payload: payload === undefined ? '' : payload,
  }));
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

function matchesSha256(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !SHA256_RE.test(a) || !SHA256_RE.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function previewOf(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? '', null, 2);
  return text.length > 4000 ? `${text.slice(0, 3997)}…` : text;
}

export function findDecision(data, decisionId) {
  return (data.teammateDecisions || []).find(item => item.id === decisionId) || null;
}

export function createDecision(data, root, input = {}, { now = Date.now() } = {}) {
  const teammate = findTeammate(data, input.teammateId);
  if (!teammate) throw failure('Teammate not found.', 404);
  const actionType = String(input.actionType || 'external_write').trim().slice(0, 100);
  const destination = String(input.destination || '').trim().slice(0, 300);
  const title = String(input.title || `Approve ${actionType}?`).trim().slice(0, 160);
  const question = String(input.question || '').trim().slice(0, 1000);
  const artifactPath = typeof input.artifactPath === 'string' && input.artifactPath.trim() ? input.artifactPath.trim() : null;

  let payload = input.payload;
  if (payload === undefined && artifactPath) {
    const draft = readTeammateDraft(root, teammate.id, artifactPath);
    payload = draft ?? '';
  }
  if (payload === undefined) payload = '';

  const payloadSha256 = computePayloadSha256({ actionType, destination, payload });
  const iso = new Date(now).toISOString();
  const decision = {
    id: `dec_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    teammateId: teammate.id,
    runId: input.runId || null,
    tier: SENTINEL_TIERS.EXTERNAL_ACT,
    kind: input.kind || 'external_write',
    actionType,
    destination,
    title,
    question,
    payloadPreview: previewOf(payload),
    payload,
    artifactPath,
    payloadSha256,
    status: 'pending',
    resolution: null,
    revision: 1,
    createdAt: iso,
    updatedAt: iso,
  };

  data.teammateDecisions ||= [];
  data.teammateDecisions.push(decision);
  // Keep all pending decisions plus the most recent resolved ones.
  if (data.teammateDecisions.length > MAX_DECISIONS_STORED) {
    const pending = data.teammateDecisions.filter(item => item.status === 'pending');
    const resolved = data.teammateDecisions.filter(item => item.status !== 'pending');
    const keepResolved = Math.max(0, MAX_DECISIONS_STORED - pending.length);
    data.teammateDecisions = [...resolved.slice(-keepResolved), ...pending];
  }

  teammate.status = 'needs';
  teammate.statusLine = title;
  teammate.updatedAt = iso;

  if (decision.runId) {
    const run = (data.teammateRuns || []).find(item => item.id === decision.runId);
    if (run) {
      run.status = 'waiting_decision';
      run.decisionIds ||= [];
      if (!run.decisionIds.includes(decision.id)) run.decisionIds.push(decision.id);
    }
  }

  return decision;
}

export function verifyDecisionHash(root, decision, expectedSha256) {
  if (!expectedSha256 || typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256)) {
    throw failure('Include the exact expectedSha256 for this decision.', 400);
  }
  if (!matchesSha256(expectedSha256, decision.payloadSha256)) {
    throw failure('Decision payload hash does not match the current draft. Refresh and review before approving.', 409, {
      hashMismatch: true,
      currentSha256: decision.payloadSha256,
    });
  }
  if (decision.artifactPath) {
    const diskContent = readTeammateDraft(root, decision.teammateId, decision.artifactPath);
    if (diskContent === null) {
      throw failure('The draft referenced by this decision is missing. Re-run to regenerate it.', 409, { hashMismatch: true });
    }
    const diskSha = computePayloadSha256({
      actionType: decision.actionType,
      destination: decision.destination,
      payload: diskContent,
    });
    if (!matchesSha256(diskSha, decision.payloadSha256)) {
      throw failure('The draft file changed on disk since this decision was created. Regenerate or re-review before approving.', 409, {
        hashMismatch: true,
        currentSha256: diskSha,
      });
    }
  }
}

function updateTeammateStatusAfterDecision(data, teammate, fallbackStatus, fallbackLine, iso) {
  const stillPending = (data.teammateDecisions || []).find(
    item => item.teammateId === teammate.id && item.status === 'pending',
  );
  if (stillPending) {
    teammate.status = 'needs';
    teammate.statusLine = stillPending.title;
  } else {
    teammate.status = fallbackStatus;
    teammate.statusLine = fallbackLine;
  }
  teammate.updatedAt = iso;
}

export async function resolveDecision(data, root, decisionId, input = {}, { actor = null, executeAction = null, onRevise = null, now = Date.now() } = {}) {
  // Security boundary: agents, team members, and plugins can never resolve decisions. A channel owner
  // is the host reached through a bot that answers only the owner's verified user ID (src/channels.js).
  if (!actor || !['host', 'mobile-host', 'channel-owner'].includes(actor.kind)) {
    throw failure('Only the host session may resolve teammate decisions.', 403);
  }
  const decision = findDecision(data, decisionId);
  if (!decision) throw failure('Decision not found.', 404);
  if (decision.status !== 'pending') {
    throw failure(`This decision was already ${decision.status}.`, 409);
  }
  const action = input?.action;
  if (!DECISION_ACTIONS.includes(action)) {
    throw failure(`Action must be one of: ${DECISION_ACTIONS.join(', ')}.`);
  }
  const teammate = findTeammate(data, decision.teammateId);
  if (!teammate) throw failure('Teammate not found.', 404);

  const iso = new Date(now).toISOString();
  const run = decision.runId ? (data.teammateRuns || []).find(item => item.id === decision.runId) : null;

  if (action === 'approve') {
    verifyDecisionHash(root, decision, input.expectedSha256);

    let edited = false;
    if (input.editedPayload !== undefined) {
      if (typeof input.editedPayload !== 'string' || !input.editedPayload.trim()) {
        throw failure('Edited payload must be non-empty text.');
      }
      edited = true;
      decision.payload = input.editedPayload;
      decision.payloadPreview = previewOf(input.editedPayload);
      decision.payloadSha256 = computePayloadSha256({
        actionType: decision.actionType,
        destination: decision.destination,
        payload: input.editedPayload,
      });
      if (decision.artifactPath) {
        writeTeammateDraft(root, teammate.id, pathBase(decision.artifactPath), input.editedPayload);
      }
    }

    let executionResult = { ok: true, mode: 'recorded' };
    if (typeof executeAction === 'function') {
      executionResult = await executeAction(decision, teammate);
    }

    decision.status = 'approved';
    decision.resolution = {
      action: 'approve',
      edited,
      approvedSha256: decision.payloadSha256,
      resolvedBy: actor.kind,
      resolvedAt: iso,
      executionResult,
    };
    decision.revision = (decision.revision || 1) + 1;
    decision.updatedAt = iso;

    if (run) {
      run.status = 'completed';
      run.finishedAt = iso;
    }
    appendTeammateMemory(root, teammate.id, `Approved ${decision.actionType} (${decision.destination || decision.title}) [${decision.payloadSha256.slice(0, 12)}]`, { stamp: iso });
    updateTeammateStatusAfterDecision(data, teammate, 'done', `Approved: ${decision.title}`, iso);
    return { decision, teammate, run, rememberedRule: null };
  }

  if (action === 'revise') {
    const feedback = typeof input.feedback === 'string' ? input.feedback.trim() : '';
    const rawRule = typeof input.rememberRule === 'string'
      ? input.rememberRule.trim()
      : input.rememberRule === true
        ? feedback
        : '';
    if (!feedback && !rawRule) {
      throw failure('Provide revision feedback or a rule to remember.');
    }

    let rememberedRule = null;
    if (rawRule) {
      const saved = appendTeammateRule(root, teammate.id, rawRule);
      rememberedRule = saved.rule;
    }

    decision.status = 'revised';
    decision.resolution = {
      action: 'revise',
      feedback: feedback || rawRule,
      rememberedRule,
      resolvedBy: actor.kind,
      resolvedAt: iso,
    };
    decision.revision = (decision.revision || 1) + 1;
    decision.updatedAt = iso;

    if (run) {
      run.status = 'revised';
      run.finishedAt = iso;
    }
    updateTeammateStatusAfterDecision(data, teammate, 'working', 'Revising draft…', iso);

    let followUp = null;
    if (typeof onRevise === 'function') {
      followUp = await onRevise({ teammate, decision, feedback: feedback || rawRule, rememberedRule });
    }
    return { decision, teammate, run, rememberedRule, followUp };
  }

  // dismiss
  decision.status = 'dismissed';
  decision.resolution = {
    action: 'dismiss',
    feedback: typeof input.feedback === 'string' ? input.feedback.trim().slice(0, 500) : '',
    resolvedBy: actor.kind,
    resolvedAt: iso,
  };
  decision.revision = (decision.revision || 1) + 1;
  decision.updatedAt = iso;

  if (run) {
    run.status = 'dismissed';
    run.finishedAt = iso;
  }
  updateTeammateStatusAfterDecision(data, teammate, 'idle', '', iso);
  return { decision, teammate, run, rememberedRule: null };
}

function pathBase(relativePath) {
  return String(relativePath || '').replace(/\\/g, '/').replace(/^drafts\//, '');
}

export function buildBrief(data, { now = Date.now(), attention = [] } = {}) {
  const byId = new Map((data.teammates || []).map(item => [item.id, item]));
  const enrich = teammateId => {
    const tm = byId.get(teammateId);
    return tm ? {
      teammateName: tm.name,
      teammateSlug: tm.slug,
      teammateStatus: tm.status,
      pfp: tm.pfp,
    } : {
      teammateName: 'Teammate',
      teammateSlug: 'teammate',
      teammateStatus: 'idle',
      pfp: null,
    };
  };

  const pendingDecisions = (data.teammateDecisions || [])
    .filter(item => item.status === 'pending')
    .map(item => ({ ...item, ...enrich(item.teammateId) }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const interruptedRuns = (data.teammateRuns || [])
    .filter(item => item.status === 'interrupted')
    .map(item => ({ ...item, ...enrich(item.teammateId) }))
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));

  const cutoff = now - 24 * 60 * 60 * 1000;
  const quietRuns = (data.teammateRuns || [])
    .filter(item => item.quiet === true && Date.parse(item.finishedAt || item.startedAt || '') >= cutoff)
    .map(item => ({
      id: item.id,
      teammateId: item.teammateId,
      summary: item.summary,
      finishedAt: item.finishedAt || item.startedAt,
      ...enrich(item.teammateId),
    }))
    .sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')));

  const recentRuns = (data.teammateRuns || [])
    .filter(item => item.quiet !== true && item.status !== 'interrupted')
    .map(item => ({ ...item, ...enrich(item.teammateId) }))
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
    .slice(0, 20);

  const folderNames = new Map((data.folders || []).map(folder => [folder.id, folder.name]));
  const proposals = (data.features || [])
    .filter(item => item.stage === 'proposed')
    .map(item => ({
      id: item.id,
      folderId: item.folderId,
      folderName: folderNames.get(item.folderId) || 'Project',
      title: item.title,
      problem: item.problem || '',
      createdAt: item.createdAt,
    }))
    .slice(0, 20);

  const totalActionable = pendingDecisions.length + interruptedRuns.length + proposals.length + attention.length;

  return {
    generatedAt: new Date(now).toISOString(),
    pendingDecisions,
    interruptedRuns,
    recentRuns,
    quietSummary: {
      count: quietRuns.length,
      latestAt: quietRuns[0]?.finishedAt || null,
      runs: quietRuns.slice(0, 10),
    },
    proposals,
    attention,
    counts: {
      decisions: pendingDecisions.length,
      interrupted: interruptedRuns.length,
      proposals: proposals.length,
      attention: attention.length,
      totalActionable,
    },
  };
}
