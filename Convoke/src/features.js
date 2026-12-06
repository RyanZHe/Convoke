// Feature records for the project lifecycle: proposals the owner reviews, and the roadmap of
// accepted work in priority order. The owner's decision (proposed, accepted, deferred, declined)
// is kept separate from delivery progress (stage), so reordering or pausing never rewrites history.
//
// Owner decisions arrive only through the authenticated local API. Agents get a separate,
// folder-scoped MCP capability (createFeatureBroker) that can list and propose, never decide.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const FEATURE_DECISIONS = Object.freeze(['proposed', 'accepted', 'deferred', 'declined']);
export const FEATURE_STAGES = Object.freeze(['queued', 'planning', 'implementing', 'testing', 'repair', 'ready', 'released']);
export const FEATURE_EFFORTS = Object.freeze(['small', 'medium', 'large']);
export const FEATURE_ACTIONS = Object.freeze(['accept', 'defer', 'decline', 'reopen']);
export const DUPLICATE_ACTIONS = Object.freeze(['merge', 'keep']);
export const DISCOVERY_LENSES = Object.freeze(['friction', 'gaps']);
export const MAX_FEATURES_PER_FOLDER = 300;
export const MAX_FEATURE_TITLE_CHARS = 160;
export const MAX_FEATURE_TEXT_CHARS = 4000;
export const MAX_FEATURE_CRITERIA = 20;
export const MAX_CRITERION_CHARS = 500;
export const MAX_FEATURE_SOURCES = 30;
export const MAX_SOURCE_LABEL_CHARS = 200;
export const MAX_SOURCE_EXCERPT_CHARS = 600;
export const MAX_DECISION_NOTE_CHARS = 1000;
export const MAX_FEATURE_HISTORY = 200;
export const MAX_PROBLEM_KEY_CHARS = 80;

export const FEATURE_MCP_SERVER = 'convoke_features';
export const FEATURE_MCP_TOOLS = Object.freeze(['feature_list', 'feature_propose']);
export const FEATURE_MCP_TOOL_IDS = Object.freeze(FEATURE_MCP_TOOLS.map(name => `mcp__${FEATURE_MCP_SERVER}__${name}`));
export const FEATURE_TOOL_TIMEOUT_MS = 30000;
export const MAX_AGENT_PROPOSALS_PER_TURN = 3;

const TEXT_FIELDS = Object.freeze(['problem', 'affectedUsers', 'scope', 'exclusions', 'successMeasure']);
// Changing any of these changes what would be built or how success is judged.
const MATERIAL_FIELDS = Object.freeze(['scope', 'exclusions', 'successMeasure', 'criteria', 'repository']);
const EDITABLE_FIELDS = Object.freeze(['title', ...TEXT_FIELDS, 'effort', 'criteria', 'sources', 'repository']);
const OWNER = Object.freeze({ kind: 'owner' });

const TRANSITIONS = Object.freeze({
  accept: ['proposed', 'deferred', 'accepted'],
  defer: ['proposed', 'accepted'],
  decline: ['proposed', 'deferred', 'accepted'],
  reopen: ['deferred', 'declined'],
});
const ACTION_RESULT = Object.freeze({ accept: 'accepted', defer: 'deferred', decline: 'declined', reopen: 'proposed' });

/** Raised when a client writes with an outdated revision; the API maps it to HTTP 409. */
export class StaleRevisionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StaleRevisionError';
    this.status = 409;
    this.stale = true;
  }
}

function invalid(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function cleanText(value, max, label) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (text.length > max) throw invalid(`${label} cannot exceed ${max} characters.`);
  return text;
}

function validateTitle(value) {
  const title = cleanText(value, MAX_FEATURE_TITLE_CHARS, 'Feature title');
  if (!title) throw invalid(`Give the feature a title (1–${MAX_FEATURE_TITLE_CHARS} characters).`);
  return title;
}

function validateEffort(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!FEATURE_EFFORTS.includes(value)) throw invalid('Effort must be small, medium, or large.');
  return value;
}

function folderExists(data, folderId) {
  return typeof folderId === 'string' && (data.folders || []).some(folder => folder.id === folderId);
}

export function folderFeatures(data, folderId) {
  return (data.features || []).filter(feature => feature.folderId === folderId);
}

export function findFeature(data, featureId) {
  return (data.features || []).find(feature => feature.id === featureId) || null;
}

// Criteria keep their IDs across edits so later test results can name the criterion they check.
function validateCriteria(input, feature) {
  if (input === null || input === undefined) return { criteria: [], criterionSeq: feature?.criterionSeq || 0 };
  if (!Array.isArray(input)) throw invalid('Acceptance criteria must be a list.');
  const known = new Map((feature?.criteria || []).map(item => [item.id, item]));
  let seq = feature?.criterionSeq || 0;
  const criteria = [];
  const seen = new Set();
  for (const raw of input) {
    const item = typeof raw === 'string' ? { text: raw } : raw;
    if (!item || typeof item !== 'object') throw invalid('Each acceptance criterion must be text.');
    const text = cleanText(item.text, MAX_CRITERION_CHARS, 'An acceptance criterion');
    if (!text) continue;
    let id = typeof item.id === 'string' && known.has(item.id) && !seen.has(item.id) ? item.id : null;
    if (!id) id = `AC-${++seq}`;
    seen.add(id);
    criteria.push({ id, text });
  }
  if (criteria.length > MAX_FEATURE_CRITERIA) throw invalid(`A feature can have at most ${MAX_FEATURE_CRITERIA} acceptance criteria.`);
  return { criteria, criterionSeq: seq };
}

function conversationLabel(room) {
  return String(room?.title || 'Chat').slice(0, MAX_SOURCE_LABEL_CHARS);
}

// Sources snapshot their label and excerpt so the feature stays readable after a chat is deleted.
function validateSource(data, raw, folderId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Each source must be an object.');
  const kind = raw.kind;
  const base = { id: randomUUID(), addedAt: new Date().toISOString() };
  if (kind === 'conversation' || kind === 'message') {
    const room = (data.conversations || []).find(item => item.id === raw.conversationId);
    if (!room) throw invalid('Linked chat not found.');
    if (room.folderId !== folderId) throw invalid('Link a chat from this project folder.');
    if (kind === 'conversation') return { ...base, kind, conversationId: room.id, label: conversationLabel(room) };
    const message = (data.messages || []).find(item => item.id === raw.messageId && item.conversationId === room.id);
    if (!message) throw invalid('Linked message not found.');
    const excerpt = String(message.body || '').replace(/\s+/g, ' ').trim().slice(0, MAX_SOURCE_EXCERPT_CHARS);
    return { ...base, kind, conversationId: room.id, messageId: message.id, label: conversationLabel(room), ...(excerpt ? { excerpt } : {}) };
  }
  if (kind === 'url') {
    const text = cleanText(raw.url, 2000, 'Source URL');
    let url;
    try { url = new URL(text); } catch { throw invalid('Enter a full http or https URL.'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw invalid('Enter a full http or https URL.');
    const label = cleanText(raw.label, MAX_SOURCE_LABEL_CHARS, 'Source label') || url.href.slice(0, MAX_SOURCE_LABEL_CHARS);
    return { ...base, kind, url: url.href, label };
  }
  if (kind === 'note') {
    const label = cleanText(raw.label ?? raw.text, MAX_SOURCE_EXCERPT_CHARS, 'Source note');
    if (!label) throw invalid('Write the observation for this source.');
    return { ...base, kind, label };
  }
  if (kind === 'file' || kind === 'outcome') throw invalid('File and outcome evidence is added by discovery scans.');
  throw invalid('Source kind must be conversation, message, url, or note.');
}

function validateSources(data, input, feature, folderId) {
  if (input === null || input === undefined) return [];
  if (!Array.isArray(input)) throw invalid('Sources must be a list.');
  const known = new Map((feature?.sources || []).map(item => [item.id, item]));
  const sources = [];
  const seen = new Set();
  for (const raw of input) {
    // Existing sources are kept as recorded; only new ones are validated and snapshotted.
    if (raw && typeof raw.id === 'string' && known.has(raw.id)) {
      if (!seen.has(raw.id)) sources.push(known.get(raw.id));
      seen.add(raw.id);
      continue;
    }
    sources.push(validateSource(data, raw, folderId));
  }
  if (sources.length > MAX_FEATURE_SOURCES) throw invalid(`A feature can cite at most ${MAX_FEATURE_SOURCES} sources.`);
  return sources;
}

// The repository a feature will be built in must already be attached to a chat in its folder.
export function folderRepositories(data, folderId) {
  const paths = new Map();
  for (const room of data.conversations || []) {
    if (room.folderId !== folderId || typeof room.project?.path !== 'string') continue;
    const previous = paths.get(room.project.path);
    if (!previous || String(room.createdAt || '') > previous) paths.set(room.project.path, String(room.createdAt || ''));
  }
  return [...paths.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([path]) => path);
}

function validateRepository(data, input, folderId, current = null) {
  if (input === null || input === undefined || input === '') return null;
  const requested = typeof input === 'string' ? input : input?.path;
  if (typeof requested !== 'string' || !requested.trim()) throw invalid('Choose a repository attached to this project folder.');
  if (current?.path === requested) return current;
  if (!folderRepositories(data, folderId).includes(requested)) {
    throw invalid('Choose a repository attached to a chat in this project folder.');
  }
  return { path: requested };
}

function actorRecord(actor) {
  if (actor?.kind === 'agent') {
    return {
      kind: 'agent',
      ...(typeof actor.runtimeId === 'string' ? { runtimeId: actor.runtimeId.slice(0, 40) } : {}),
      ...(typeof actor.conversationId === 'string' ? { conversationId: actor.conversationId } : {}),
    };
  }
  // A discovery scan: one lens (friction or gaps) of one run, on one provider.
  if (actor?.kind === 'discovery') {
    return {
      kind: 'discovery',
      ...(DISCOVERY_LENSES.includes(actor.lens) ? { lens: actor.lens } : {}),
      ...(typeof actor.runId === 'string' ? { runId: actor.runId.slice(0, 64) } : {}),
      ...(typeof actor.runtimeId === 'string' ? { runtimeId: actor.runtimeId.slice(0, 40) } : {}),
    };
  }
  return { ...OWNER };
}

/** Normalizes a discovery problem key, e.g. "Resume unfinished work" → "resume-unfinished-work". */
export function normalizeProblemKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_PROBLEM_KEY_CHARS).replace(/-+$/, '');
  return key || null;
}

function pushHistory(feature, entry) {
  feature.history.push({ id: randomUUID(), at: new Date().toISOString(), scopeRevision: feature.scopeRevision, ...entry });
  if (feature.history.length > MAX_FEATURE_HISTORY) feature.history.splice(0, feature.history.length - MAX_FEATURE_HISTORY);
}

/** Appends a history entry written by the runtime, such as a feature run's progress. */
export function recordFeatureHistory(feature, entry) {
  if (!Array.isArray(feature.history)) feature.history = [];
  pushHistory(feature, entry);
}

function scopeSnapshot(feature) {
  return structuredClone({
    title: feature.title,
    problem: feature.problem,
    affectedUsers: feature.affectedUsers,
    scope: feature.scope,
    exclusions: feature.exclusions,
    successMeasure: feature.successMeasure,
    effort: feature.effort,
    criteria: feature.criteria,
    repository: feature.repository,
  });
}

function materialKey(record) {
  return JSON.stringify(MATERIAL_FIELDS.map(field => record[field] ?? null));
}

/** True when an accepted feature's current scope revision has not been approved yet. */
export function featureNeedsApproval(feature) {
  return feature?.decision === 'accepted' && feature.approval?.scopeRevision !== feature.scopeRevision;
}

/** The reasons a feature cannot be accepted yet, as sentences for the owner. Empty when ready. */
export function acceptanceBlockers(feature) {
  const blockers = [];
  if (!feature?.scope?.trim()) blockers.push('Describe the proposed scope.');
  if (!feature?.criteria?.length) blockers.push('Add at least one acceptance criterion.');
  return blockers;
}

function roadmapFor(data, folderId) {
  if (!data.featureRoadmaps || typeof data.featureRoadmaps !== 'object' || Array.isArray(data.featureRoadmaps)) data.featureRoadmaps = {};
  return (data.featureRoadmaps[folderId] ||= { order: [], revision: 0, updatedAt: null });
}

function touchRoadmap(roadmap) {
  roadmap.revision += 1;
  roadmap.updatedAt = new Date().toISOString();
}

function checkRevision(feature, revision) {
  if (!Number.isSafeInteger(revision)) throw invalid('Include the feature revision you are changing.');
  if (revision !== feature.revision) {
    throw new StaleRevisionError('This feature changed in another window. Reload to see the latest version.');
  }
}

function bump(feature) {
  feature.revision += 1;
  feature.updatedAt = new Date().toISOString();
}

/**
 * Creates a proposal. Every new feature starts as `proposed`, whoever submits it.
 * `discovery` carries a scan's prepared evidence, problem key, and duplicate suggestion.
 */
export function createFeature(data, input = {}, { actor = OWNER, discovery = null } = {}) {
  if (!Array.isArray(data.features)) data.features = [];
  const folderId = input.folderId;
  if (!folderExists(data, folderId)) throw Object.assign(new Error('Folder not found'), { status: 404 });
  if (folderFeatures(data, folderId).length >= MAX_FEATURES_PER_FOLDER) {
    throw invalid(`Feature limit reached (${MAX_FEATURES_PER_FOLDER}) for this folder.`);
  }
  const now = new Date().toISOString();
  const draft = { criteria: [], criterionSeq: 0, sources: [] };
  const { criteria, criterionSeq } = validateCriteria(input.criteria, draft);
  const feature = {
    id: randomUUID(),
    folderId,
    title: validateTitle(input.title),
    ...Object.fromEntries(TEXT_FIELDS.map(field => [field, cleanText(input[field], MAX_FEATURE_TEXT_CHARS, fieldLabel(field))])),
    effort: validateEffort(input.effort),
    criteria,
    criterionSeq,
    sources: discovery ? discovery.sources.slice(0, MAX_FEATURE_SOURCES) : validateSources(data, input.sources, draft, folderId),
    repository: validateRepository(data, input.repository, folderId),
    problemKey: discovery ? normalizeProblemKey(discovery.problemKey) : null,
    hypothesis: Boolean(discovery?.hypothesis),
    possibleDuplicateOf: discovery?.possibleDuplicateOf || null,
    mergedInto: null,
    decision: 'proposed',
    stage: null,
    scopeRevision: 1,
    approval: null,
    revision: 1,
    proposedBy: actorRecord(actor),
    history: [],
    createdAt: now,
    updatedAt: now,
    decidedAt: null,
  };
  pushHistory(feature, { action: 'proposed', actor: feature.proposedBy, to: 'proposed' });
  data.features.push(feature);
  return feature;
}

function fieldLabel(field) {
  return {
    problem: 'Problem',
    affectedUsers: 'Affected users',
    scope: 'Proposed scope',
    exclusions: 'Exclusions',
    successMeasure: 'Success measure',
  }[field] || field;
}

/**
 * Applies the owner's edits. A change to scope, exclusions, success measure, criteria, or repository
 * starts a new scope revision. On an accepted feature, the owner's edit approves that revision.
 */
export function editFeature(data, featureId, patch = {}, { revision } = {}) {
  const feature = findFeature(data, featureId);
  if (!feature) return null;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('Provide feature fields to update.');
  checkRevision(feature, revision);
  if (!EDITABLE_FIELDS.some(field => Object.hasOwn(patch, field))) throw invalid('Provide at least one feature field to update.');

  const next = {};
  if (Object.hasOwn(patch, 'title')) next.title = validateTitle(patch.title);
  for (const field of TEXT_FIELDS) {
    if (Object.hasOwn(patch, field)) next[field] = cleanText(patch[field], MAX_FEATURE_TEXT_CHARS, fieldLabel(field));
  }
  if (Object.hasOwn(patch, 'effort')) next.effort = validateEffort(patch.effort);
  if (Object.hasOwn(patch, 'criteria')) Object.assign(next, validateCriteria(patch.criteria, feature));
  if (Object.hasOwn(patch, 'sources')) next.sources = validateSources(data, patch.sources, feature, feature.folderId);
  if (Object.hasOwn(patch, 'repository')) next.repository = validateRepository(data, patch.repository, feature.folderId, feature.repository);

  const changed = Object.keys(next).filter(key => JSON.stringify(next[key] ?? null) !== JSON.stringify(feature[key] ?? null));
  if (!changed.length) return feature;
  const before = materialKey(feature);
  Object.assign(feature, next);
  const material = materialKey(feature) !== before;
  if (material) feature.scopeRevision += 1;
  bump(feature);
  const fields = changed.filter(key => key !== 'criterionSeq');
  if (material && feature.decision === 'accepted') {
    feature.approval = { scopeRevision: feature.scopeRevision, at: feature.updatedAt, by: { ...OWNER }, snapshot: scopeSnapshot(feature) };
    pushHistory(feature, { action: 'revised', actor: { ...OWNER }, fields, approved: true });
  } else {
    pushHistory(feature, { action: material ? 'revised' : 'edited', actor: { ...OWNER }, fields });
  }
  return feature;
}

/**
 * Records an owner decision. Accepting snapshots the scope and criteria and appends the feature to
 * the end of its folder's roadmap; deferring or declining removes it. Accepting an already accepted
 * feature approves its latest scope revision in place.
 */
export function decideFeature(data, featureId, { action, revision, note } = {}) {
  const feature = findFeature(data, featureId);
  if (!feature) return null;
  if (!FEATURE_ACTIONS.includes(action)) throw invalid('Choose accept, defer, decline, or reopen.');
  checkRevision(feature, revision);
  const cleanNote = cleanText(note, MAX_DECISION_NOTE_CHARS, 'Decision note');
  const from = feature.decision;
  if (!TRANSITIONS[action].includes(from)) {
    const message = action === 'accept' && from === 'declined'
      ? 'Reopen this declined feature before accepting it.'
      : `A ${from} feature cannot be ${action === 'reopen' ? 'reopened' : ACTION_RESULT[action]}.`;
    throw Object.assign(new Error(message), { status: 409 });
  }
  if (action === 'accept') {
    if (from === 'accepted' && !featureNeedsApproval(feature)) {
      throw Object.assign(new Error('This revision is already accepted.'), { status: 409 });
    }
    const blockers = acceptanceBlockers(feature);
    if (blockers.length) throw invalid(blockers.join(' '));
  }

  const roadmap = roadmapFor(data, feature.folderId);
  const now = new Date().toISOString();
  const to = ACTION_RESULT[action];
  if (action === 'accept') {
    feature.approval = { scopeRevision: feature.scopeRevision, at: now, by: { ...OWNER }, snapshot: scopeSnapshot(feature) };
    feature.stage ||= 'queued';
    if (!roadmap.order.includes(feature.id)) {
      roadmap.order.push(feature.id);
      touchRoadmap(roadmap);
    }
  } else if (roadmap.order.includes(feature.id)) {
    roadmap.order = roadmap.order.filter(id => id !== feature.id);
    touchRoadmap(roadmap);
  }
  feature.decision = to;
  feature.decidedAt = now;
  // Accepting answers the duplicate question; reopening a merged proposal makes it independent again.
  if (action === 'accept') feature.possibleDuplicateOf = null;
  if (action === 'reopen') feature.mergedInto = null;
  bump(feature);
  pushHistory(feature, {
    action: from === 'accepted' && action === 'accept' ? 'approved-revision' : to === 'proposed' ? 'reopened' : to,
    actor: { ...OWNER },
    from,
    to,
    ...(cleanNote ? { note: cleanNote } : {}),
  });
  return feature;
}

// The features the owner actually moved: those outside the longest run that kept its relative order.
// Others only shifted because something moved past them, so they get no history entry.
function movedFeatures(previous, order) {
  const indexes = order.map(id => previous.indexOf(id));
  const best = indexes.map(() => 1);
  const parent = indexes.map(() => -1);
  for (let i = 0; i < indexes.length; i++) {
    for (let j = 0; j < i; j++) {
      if (indexes[j] < indexes[i] && best[j] + 1 > best[i]) { best[i] = best[j] + 1; parent[i] = j; }
    }
  }
  const kept = new Set();
  // Prefer keeping later items in place, so a feature dragged upward counts as the one that moved.
  let at = best.lastIndexOf(Math.max(0, ...best));
  while (at >= 0) { kept.add(order[at]); at = parent[at]; }
  return order.filter(id => !kept.has(id));
}

/**
 * Replaces a folder's roadmap order. `order` must list exactly the accepted features.
 * `featureId` optionally names the feature the owner moved, for its history entry.
 */
export function reorderRoadmap(data, folderId, { order, revision, featureId = null } = {}) {
  if (!folderExists(data, folderId)) throw Object.assign(new Error('Folder not found'), { status: 404 });
  const roadmap = roadmapFor(data, folderId);
  if (!Number.isSafeInteger(revision)) throw invalid('Include the roadmap revision you are changing.');
  if (revision !== roadmap.revision) {
    throw new StaleRevisionError('The roadmap changed in another window. Reload to see the latest order.');
  }
  if (!Array.isArray(order) || order.some(id => typeof id !== 'string')) throw invalid('Roadmap order must be a list of feature IDs.');
  const current = new Set(roadmap.order);
  if (new Set(order).size !== order.length || order.length !== current.size || order.some(id => !current.has(id))) {
    throw invalid('The new order must list each roadmap feature exactly once.');
  }
  const changed = order.some((id, index) => roadmap.order[index] !== id);
  if (!changed) return roadmap;
  const previous = roadmap.order;
  roadmap.order = [...order];
  touchRoadmap(roadmap);
  const moved = typeof featureId === 'string' && current.has(featureId) && previous.indexOf(featureId) !== order.indexOf(featureId)
    ? [featureId]
    : movedFeatures(previous, order);
  for (const id of moved) {
    const feature = findFeature(data, id);
    if (feature) pushHistory(feature, { action: 'reprioritized', actor: { ...OWNER }, fromRank: previous.indexOf(id) + 1, toRank: order.indexOf(id) + 1 });
  }
  return roadmap;
}

/** The observation IDs a feature already cites, so a scan never adds the same evidence twice. */
export function featureObservationIds(feature) {
  return new Set((feature?.sources || []).map(source => source.observationId).filter(Boolean));
}

/**
 * Attaches new evidence from a discovery scan. The decision, scope, and scope revision stay as they
 * are; a deferred or declined feature keeps its decision and shows the evidence that arrived since.
 * Returns the number of sources added.
 */
export function addFeatureEvidence(feature, sources, { actor } = {}) {
  const known = featureObservationIds(feature);
  const room = Math.max(0, MAX_FEATURE_SOURCES - feature.sources.length);
  const fresh = sources.filter(source => source.observationId && !known.has(source.observationId)).slice(0, room);
  if (!fresh.length) return 0;
  feature.sources.push(...fresh);
  if (feature.hypothesis) feature.hypothesis = false;
  bump(feature);
  pushHistory(feature, { action: 'evidence-added', actor: actorRecord(actor), count: fresh.length, observationIds: fresh.map(source => source.observationId) });
  return fresh.length;
}

/**
 * Settles a discovery scan's duplicate suggestion. `merge` copies the proposal's evidence into the
 * suggested feature and declines the proposal as merged; `keep` keeps both as separate features.
 */
export function resolveDuplicate(data, featureId, { action, revision } = {}) {
  const feature = findFeature(data, featureId);
  if (!feature) return null;
  if (!DUPLICATE_ACTIONS.includes(action)) throw invalid('Choose merge or keep.');
  checkRevision(feature, revision);
  const target = feature.possibleDuplicateOf ? findFeature(data, feature.possibleDuplicateOf) : null;
  if (!target || target.folderId !== feature.folderId) {
    throw Object.assign(new Error('This proposal has no duplicate to resolve.'), { status: 409 });
  }
  if (action === 'keep') {
    feature.possibleDuplicateOf = null;
    bump(feature);
    pushHistory(feature, { action: 'kept-separate', actor: { ...OWNER }, featureId: target.id, featureTitle: target.title });
    return { feature, target };
  }
  if (feature.decision !== 'proposed') {
    throw Object.assign(new Error('Only a proposal waiting for review can be merged.'), { status: 409 });
  }
  const known = featureObservationIds(target);
  const knownIds = new Set(target.sources.map(source => source.id));
  const room = Math.max(0, MAX_FEATURE_SOURCES - target.sources.length);
  const copied = feature.sources
    .filter(source => !knownIds.has(source.id) && !(source.observationId && known.has(source.observationId)))
    .slice(0, room)
    .map(source => ({ ...source, id: randomUUID() }));
  target.sources.push(...copied);
  if (copied.some(source => source.observationId)) target.hypothesis = false;
  target.problemKey ||= feature.problemKey;
  bump(target);
  pushHistory(target, { action: 'merged-from', actor: { ...OWNER }, featureId: feature.id, featureTitle: feature.title, count: copied.length });

  const now = new Date().toISOString();
  feature.mergedInto = target.id;
  feature.possibleDuplicateOf = null;
  feature.decision = 'declined';
  feature.decidedAt = now;
  bump(feature);
  pushHistory(feature, { action: 'merged', actor: { ...OWNER }, from: 'proposed', to: 'declined', featureId: target.id, featureTitle: target.title });
  return { feature, target };
}

/** Keeps the feature readable after a linked chat is deleted. */
export function unlinkConversationFeatures(data, conversationId) {
  const now = new Date().toISOString();
  let changed = false;
  for (const feature of data.features || []) {
    for (const source of feature.sources || []) {
      if (source.conversationId === conversationId && !source.removedAt) {
        source.removedAt = now;
        changed = true;
      }
    }
  }
  return changed;
}

/** Removes a deleted folder's features and roadmap. */
export function cleanupFolderFeatures(data, folderId) {
  if (Array.isArray(data.features)) data.features = data.features.filter(feature => feature.folderId !== folderId);
  if (data.featureRoadmaps && typeof data.featureRoadmaps === 'object') delete data.featureRoadmaps[folderId];
  if (data.featureDiscovery && typeof data.featureDiscovery === 'object') delete data.featureDiscovery[folderId];
  if (data.featureExecution && typeof data.featureExecution === 'object') delete data.featureExecution[folderId];
}

/** Ordered accepted features for a folder. */
export function roadmapFeatures(data, folderId) {
  const order = data.featureRoadmaps?.[folderId]?.order || [];
  return order.map(id => findFeature(data, id)).filter(Boolean);
}

/** Normalizes stored features and roadmaps on startup. Older profiles start with empty collections. */
export function migrateFeatures(data) {
  if (!Array.isArray(data.features)) data.features = [];
  if (!data.featureRoadmaps || typeof data.featureRoadmaps !== 'object' || Array.isArray(data.featureRoadmaps)) data.featureRoadmaps = {};
  const folderIds = new Set((data.folders || []).map(folder => folder.id));
  const seen = new Set();
  data.features = data.features.filter(feature => {
    if (!feature || typeof feature !== 'object' || typeof feature.id !== 'string' || seen.has(feature.id)) return false;
    if (!folderIds.has(feature.folderId)) return false;
    seen.add(feature.id);
    return true;
  });
  for (const feature of data.features) {
    feature.title = typeof feature.title === 'string' && feature.title.trim() ? feature.title.trim().slice(0, MAX_FEATURE_TITLE_CHARS) : 'Untitled feature';
    for (const field of TEXT_FIELDS) feature[field] = typeof feature[field] === 'string' ? feature[field].slice(0, MAX_FEATURE_TEXT_CHARS) : '';
    feature.effort = FEATURE_EFFORTS.includes(feature.effort) ? feature.effort : null;
    feature.criteria = Array.isArray(feature.criteria)
      ? feature.criteria.filter(item => item && typeof item.id === 'string' && typeof item.text === 'string' && item.text.trim()).slice(0, MAX_FEATURE_CRITERIA)
      : [];
    const highest = Math.max(0, ...feature.criteria.map(item => Number(/^AC-(\d+)$/.exec(item.id)?.[1]) || 0));
    feature.criterionSeq = Math.max(Number.isSafeInteger(feature.criterionSeq) ? feature.criterionSeq : 0, highest);
    feature.sources = Array.isArray(feature.sources) ? feature.sources.filter(item => item && typeof item.id === 'string').slice(0, MAX_FEATURE_SOURCES) : [];
    feature.repository = typeof feature.repository?.path === 'string' ? { path: feature.repository.path } : null;
    feature.problemKey = normalizeProblemKey(feature.problemKey);
    feature.hypothesis = feature.hypothesis === true;
    feature.decision = FEATURE_DECISIONS.includes(feature.decision) ? feature.decision : 'proposed';
    feature.stage = FEATURE_STAGES.includes(feature.stage) ? feature.stage : feature.decision === 'accepted' ? 'queued' : null;
    feature.scopeRevision = Number.isSafeInteger(feature.scopeRevision) && feature.scopeRevision > 0 ? feature.scopeRevision : 1;
    feature.revision = Number.isSafeInteger(feature.revision) && feature.revision > 0 ? feature.revision : 1;
    if (feature.approval && !Number.isSafeInteger(feature.approval.scopeRevision)) feature.approval = null;
    feature.approval ??= null;
    if (feature.decision === 'accepted' && !feature.approval) {
      feature.approval = { scopeRevision: feature.scopeRevision, at: feature.decidedAt || feature.updatedAt || null, by: { ...OWNER }, snapshot: scopeSnapshot(feature) };
    }
    feature.proposedBy = actorRecord(feature.proposedBy);
    feature.history = Array.isArray(feature.history) ? feature.history.filter(item => item && typeof item === 'object').slice(-MAX_FEATURE_HISTORY) : [];
    feature.createdAt ||= new Date().toISOString();
    feature.updatedAt ||= feature.createdAt;
    feature.decidedAt ??= null;
  }
  // Duplicate links must point at another feature of the same folder.
  const byId = new Map(data.features.map(feature => [feature.id, feature]));
  const sameFolder = (feature, id) => typeof id === 'string' && id !== feature.id && byId.get(id)?.folderId === feature.folderId;
  for (const feature of data.features) {
    feature.possibleDuplicateOf = sameFolder(feature, feature.possibleDuplicateOf) ? feature.possibleDuplicateOf : null;
    feature.mergedInto = sameFolder(feature, feature.mergedInto) ? feature.mergedInto : null;
  }

  // The roadmap lists exactly the accepted features of its folder, keeping any saved order.
  const roadmaps = {};
  for (const folderId of folderIds) {
    const saved = data.featureRoadmaps[folderId];
    const accepted = data.features.filter(feature => feature.folderId === folderId && feature.decision === 'accepted');
    if (!saved && !accepted.length) continue;
    const acceptedIds = new Set(accepted.map(feature => feature.id));
    const order = [...new Set(Array.isArray(saved?.order) ? saved.order : [])].filter(id => acceptedIds.has(id));
    const missing = accepted
      .filter(feature => !order.includes(feature.id))
      .sort((a, b) => String(a.decidedAt || a.createdAt).localeCompare(String(b.decidedAt || b.createdAt)));
    order.push(...missing.map(feature => feature.id));
    roadmaps[folderId] = {
      order,
      revision: Number.isSafeInteger(saved?.revision) && saved.revision >= 0 ? saved.revision : 0,
      updatedAt: saved?.updatedAt || null,
    };
  }
  data.featureRoadmaps = roadmaps;
}

// ─── Agent capability ───────────────────────────────────────────────────────

const AGENT_PROPOSAL_FIELDS = Object.freeze(['title', 'problem', 'affected_users', 'scope', 'exclusions', 'success_measure', 'effort', 'acceptance_criteria', 'evidence']);

/** Files an agent's proposal for the owner to review. Agents can only ever create `proposed` features. */
export function proposeFeatureAsAgent(data, { folderId, roomId = null, runtimeId = null, input = {} }) {
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const title = validateTitle(args.title);
  for (const [field, label] of [['problem', 'the user problem'], ['scope', 'the proposed scope']]) {
    if (typeof args[field] !== 'string' || !args[field].trim()) throw invalid(`Describe ${label}.`);
  }
  const duplicate = folderFeatures(data, folderId).find(feature =>
    feature.title.toLocaleLowerCase() === title.toLocaleLowerCase() && feature.decision !== 'declined');
  if (duplicate) {
    return { feature: duplicate, created: false, message: `A ${duplicate.decision} feature with this title already exists (id: ${duplicate.id.slice(0, 8)}). It was not duplicated.` };
  }
  const sources = [];
  const room = roomId ? (data.conversations || []).find(item => item.id === roomId) : null;
  if (room && room.folderId === folderId) sources.push({ kind: 'conversation', conversationId: room.id });
  const evidence = cleanText(args.evidence, MAX_SOURCE_EXCERPT_CHARS, 'Evidence');
  if (evidence) sources.push({ kind: 'note', label: evidence });
  const criteria = Array.isArray(args.acceptance_criteria) ? args.acceptance_criteria.slice(0, MAX_FEATURE_CRITERIA) : [];
  const feature = createFeature(data, {
    folderId,
    title,
    problem: args.problem,
    affectedUsers: args.affected_users,
    scope: args.scope,
    exclusions: args.exclusions,
    successMeasure: args.success_measure,
    effort: FEATURE_EFFORTS.includes(args.effort) ? args.effort : null,
    criteria,
    sources,
  }, { actor: { kind: 'agent', runtimeId, conversationId: room?.id || null } });
  return { feature, created: true, message: `Filed proposal "${feature.title}" (id: ${feature.id.slice(0, 8)}) in the Proposal Inbox. The project owner decides whether to accept it.` };
}

function featureIndexText(data, folderId) {
  const folder = (data.folders || []).find(item => item.id === folderId);
  const features = folderFeatures(data, folderId);
  const lines = [`Project folder: ${folder?.name || folderId}`];
  if (!features.length) {
    lines.push('No features or proposals yet.');
    return lines.join('\n');
  }
  const rank = new Map((data.featureRoadmaps?.[folderId]?.order || []).map((id, index) => [id, index + 1]));
  for (const decision of FEATURE_DECISIONS) {
    const group = features.filter(feature => feature.decision === decision);
    if (!group.length) continue;
    if (decision === 'accepted') group.sort((a, b) => (rank.get(a.id) || 0) - (rank.get(b.id) || 0));
    lines.push(`${decision[0].toUpperCase()}${decision.slice(1)} (${group.length}):`);
    for (const feature of group.slice(0, 40)) {
      const position = rank.has(feature.id) ? `#${rank.get(feature.id)} ` : '';
      const summary = feature.problem ? ` — ${feature.problem.replace(/\s+/g, ' ').slice(0, 160)}` : '';
      lines.push(`- ${position}(${feature.id.slice(0, 8)}) ${feature.title}${summary}`);
    }
  }
  return lines.join('\n');
}

function featureToolDefinitions() {
  return [
    {
      name: 'feature_list',
      title: 'List project features',
      description: 'List this project folder\'s feature proposals and roadmap (accepted features in priority order, plus deferred and declined ideas) so you can avoid duplicates.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'feature_propose',
      title: 'Propose a feature',
      description: 'File a feature proposal in the project owner\'s Proposal Inbox. Use only when the user asks you to propose or record a feature idea. The owner decides whether to accept, defer, or decline it.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: MAX_FEATURE_TITLE_CHARS, description: 'Short name for the feature.' },
          problem: { type: 'string', maxLength: MAX_FEATURE_TEXT_CHARS, description: 'The user problem this solves and who has it.' },
          affected_users: { type: 'string', maxLength: MAX_FEATURE_TEXT_CHARS, description: 'Which users are affected.' },
          scope: { type: 'string', maxLength: MAX_FEATURE_TEXT_CHARS, description: 'The smallest useful change to build.' },
          exclusions: { type: 'string', maxLength: MAX_FEATURE_TEXT_CHARS, description: 'What is deliberately out of scope.' },
          success_measure: { type: 'string', maxLength: MAX_FEATURE_TEXT_CHARS, description: 'What evidence would show the change helped.' },
          effort: { type: 'string', enum: [...FEATURE_EFFORTS], description: 'Rough implementation effort.' },
          acceptance_criteria: { type: 'array', maxItems: MAX_FEATURE_CRITERIA, items: { type: 'string', maxLength: MAX_CRITERION_CHARS }, description: 'Observable checks that show the feature works.' },
          evidence: { type: 'string', maxLength: MAX_SOURCE_EXCERPT_CHARS, description: 'The specific observation that supports this proposal. Label unsupported ideas as hypotheses.' },
        },
        required: ['title', 'problem', 'scope'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
  ];
}

export function featureAgentInstructions() {
  return `\nThis project folder has a feature Proposal Inbox reviewed by the project owner. If the user asks you to propose, suggest, or record a feature for the roadmap, check feature_list for duplicates, then call feature_propose on the ${FEATURE_MCP_SERVER} MCP server with the problem, the smallest useful scope, and observable acceptance criteria. Proposals wait for the owner; you cannot accept, prioritize, or decline them. Don't file proposals the user didn't ask for.`;
}

/**
 * Hosts the agent capability as a Streamable HTTP MCP endpoint (/mcp/features/<token>) scoped to one
 * turn's folder. It lists and proposes; owner decisions are not reachable through it.
 */
export function createFeatureBroker({ store, onStateChange = null }) {
  const sessions = new Map();
  const reply = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };

  function runTool(session, name, rawArgs) {
    if (!folderExists(store.data, session.folderId)) throw new Error('This project folder no longer exists.');
    if (name === 'feature_list') return featureIndexText(store.data, session.folderId);
    if (name !== 'feature_propose') throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
    if (session.proposals.length >= MAX_AGENT_PROPOSALS_PER_TURN) {
      throw new Error(`This turn already filed ${MAX_AGENT_PROPOSALS_PER_TURN} proposals.`);
    }
    const input = Object.fromEntries(Object.entries(rawArgs && typeof rawArgs === 'object' ? rawArgs : {})
      .filter(([key]) => AGENT_PROPOSAL_FIELDS.includes(key)));
    const result = proposeFeatureAsAgent(store.data, { folderId: session.folderId, roomId: session.roomId, runtimeId: session.runtimeId, input });
    if (result.created) {
      session.proposals.push(result.feature.id);
      store.save();
      onStateChange?.();
    }
    return result.message;
  }

  function rpc(session, message) {
    const { method, params } = message || {};
    if (method === 'initialize') {
      return {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'convoke-features', version: '0.1.0' },
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: featureToolDefinitions() };
    if (method === 'tools/call') {
      if (!FEATURE_MCP_TOOLS.includes(params?.name)) {
        throw Object.assign(new Error(`Unknown tool: ${params?.name}`), { code: -32602 });
      }
      try {
        return { content: [{ type: 'text', text: runTool(session, params.name, params.arguments) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `Feature proposal failed: ${String(error.message || error).slice(0, 500)}` }], isError: true };
      }
    }
    throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }

  return {
    open({ baseUrl, folderId, roomId = null, runtimeId = null }) {
      if (!baseUrl || !folderId) return null;
      const token = randomBytes(24).toString('hex');
      const session = { folderId, roomId, runtimeId, proposals: [] };
      sessions.set(token, session);
      return {
        url: `${baseUrl}/mcp/features/${token}`,
        proposals: session.proposals,
        close: () => { sessions.delete(token); },
      };
    },
    matches: pathname => pathname.startsWith('/mcp/features/'),
    async handle(req, res, pathname, readBody) {
      const token = pathname.slice('/mcp/features/'.length);
      const session = [...sessions].find(([key]) => key.length === token.length && timingSafeEqual(Buffer.from(key), Buffer.from(token)))?.[1];
      if (!session) return reply(res, 404, { error: 'Feature session ended.' });
      if (req.method === 'DELETE') return reply(res, 200);
      if (req.method !== 'POST') return reply(res, 405, undefined, { Allow: 'POST, DELETE' });
      const body = await readBody(req);
      const messages = (Array.isArray(body) ? body : [body]).filter(message => message?.id !== undefined && message?.id !== null);
      if (!messages.length) return reply(res, 202);
      const answers = messages.map(message => {
        try { return { jsonrpc: '2.0', id: message.id, result: rpc(session, message) }; }
        catch (error) { return { jsonrpc: '2.0', id: message.id, error: { code: error.code || -32603, message: String(error.message).slice(0, 500) } }; }
      });
      return reply(res, 200, Array.isArray(body) ? answers : answers[0]);
    },
    close() {
      sessions.clear();
    },
  };
}
