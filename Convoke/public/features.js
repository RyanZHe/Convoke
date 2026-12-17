// Proposal Inbox, Roadmap, and Feature Detail for the project workbench.
// Pure DOM renderers with explicit event binding (no inline handlers or styles) for the strict CSP.

import { setCloseIcon } from './close-icon.js';

const INBOX_FILTERS = Object.freeze(['proposed', 'deferred', 'declined']);
const DECISION_LABELS = { proposed: 'Proposed', accepted: 'Accepted', deferred: 'Deferred', declined: 'Declined' };
const STAGE_LABELS = { queued: 'Queued', planning: 'Planning', implementing: 'Implementing', testing: 'Testing', repair: 'Fixing', ready: 'Ready for delivery', released: 'Released' };
const EFFORT_LABELS = { small: 'Small', medium: 'Medium', large: 'Large' };
const AGENT_NAMES = { codex: 'Codex', claude: 'Claude', 'cursor-agent': 'Cursor', antigravity: 'Antigravity', opencode: 'OpenCode' };
const TASK_STATUS_LABELS = { queued: 'Queued', running: 'Running', needs_you: 'Needs you', done: 'Done' };
const LENS_LABELS = { friction: 'Repeated friction', gaps: 'Gaps against the brief' };
const LENS_HINTS = {
  friction: 'The same difficulty, confusion, or workaround showing up in several observations.',
  gaps: 'Needs the project brief implies that observations show are missing or hard.',
};
const SCAN_NAMES = { friction: 'Friction scan', gaps: 'Gap scan' };
export const DISCOVERY_SCHEDULE_HOURS = Object.freeze([6, 12, 24, 72, 168]);
const SCHEDULE_LABELS = { 6: 'Every 6 hours', 12: 'Every 12 hours', 24: 'Daily', 72: 'Every 3 days', 168: 'Weekly' };

function elem(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function child(parent, tag, cls, text) {
  const node = elem(tag, cls, text);
  parent.append(node);
  return node;
}

function button(parent, cls, text, onClick) {
  const node = child(parent, 'button', cls, text);
  node.type = 'button';
  node.onclick = event => {
    event.stopPropagation();
    onClick?.(event);
  };
  return node;
}

// ─── Pure helpers (shared with tests) ───────────────────────────────────────

/** Parses `#tasks/<folder>[/proposals|/roadmap|/feature/<id>]`. */
export function parseWorkbenchHash(hash) {
  const match = /^#tasks\/([^/]+)(?:\/(proposals|roadmap|feature)(?:\/([^/]+))?)?$/.exec(String(hash || ''));
  if (!match) return null;
  const decode = value => { try { return decodeURIComponent(value); } catch { return null; } };
  const folderId = decode(match[1]);
  if (!folderId) return null;
  const view = match[2] || 'tasks';
  const featureId = view === 'feature' && match[3] ? decode(match[3]) : null;
  if (view === 'feature' && !featureId) return { folderId, view: 'proposals', featureId: null };
  return { folderId, view, featureId };
}

export function workbenchHash(folderId, view = 'tasks', featureId = null) {
  const base = `#tasks/${encodeURIComponent(folderId)}`;
  if (view === 'feature' && featureId) return `${base}/feature/${encodeURIComponent(featureId)}`;
  if (view === 'proposals' || view === 'roadmap') return `${base}/${view}`;
  return base;
}

export function folderFeatures(state, folderId) {
  return (state?.features || []).filter(feature => feature.folderId === folderId);
}

export function roadmapOrder(state, folderId) {
  return state?.featureRoadmaps?.[folderId]?.order || [];
}

export function roadmapRevision(state, folderId) {
  return state?.featureRoadmaps?.[folderId]?.revision ?? 0;
}

/** Local repositories attached to chats in the folder, most recently attached first. */
export function folderRepositoryPaths(state, folderId) {
  const latest = new Map();
  for (const room of state?.conversations || []) {
    if (room.folderId !== folderId || typeof room.project?.path !== 'string') continue;
    const created = String(room.createdAt || '');
    if (!latest.has(room.project.path) || created > latest.get(room.project.path)) latest.set(room.project.path, created);
  }
  return [...latest.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([path]) => path);
}

export function featureCounts(state, folderId) {
  const counts = { proposed: 0, accepted: 0, deferred: 0, declined: 0, needsApproval: 0 };
  for (const feature of folderFeatures(state, folderId)) {
    if (Object.hasOwn(counts, feature.decision)) counts[feature.decision]++;
    if (needsApproval(feature)) counts.needsApproval++;
  }
  return counts;
}

export function needsApproval(feature) {
  return feature?.decision === 'accepted' && feature.approval?.scopeRevision !== feature.scopeRevision;
}

export function acceptBlockers(feature) {
  const blockers = [];
  if (!feature?.scope?.trim()) blockers.push('Describe the proposed scope.');
  if (!feature?.criteria?.length) blockers.push('Add at least one acceptance criterion.');
  return blockers;
}

/** Returns a copy of `order` with `id` moved to `index`, clamped to the list. */
export function moveInOrder(order, id, index) {
  const from = order.indexOf(id);
  if (from < 0) return [...order];
  const next = order.filter(item => item !== id);
  const to = Math.max(0, Math.min(next.length, index));
  next.splice(to, 0, id);
  return next;
}

/** The decision buttons offered for a feature, in display order. */
export function decisionActions(feature) {
  switch (feature?.decision) {
    case 'proposed': return ['accept', 'defer', 'decline'];
    case 'deferred': return ['accept', 'reopen', 'decline'];
    case 'declined': return ['reopen'];
    case 'accepted': return needsApproval(feature) ? ['accept', 'defer', 'decline'] : ['defer', 'decline'];
    default: return [];
  }
}

export function actorLabel(actor) {
  if (actor?.kind === 'agent') return AGENT_NAMES[actor.runtimeId] || 'An agent';
  if (actor?.kind === 'execution') return 'Convoke';
  if (actor?.kind === 'discovery') return SCAN_NAMES[actor.lens] || 'A discovery scan';
  if (actor?.kind === 'delivery-system') return 'Delivery system';
  return 'You';
}

function plural(count, word, many = `${word}s`) {
  return `${count} ${count === 1 ? word : many}`;
}

function shortDate(value) {
  const time = Date.parse(value || '');
  if (!Number.isFinite(time)) return '';
  return new Date(time).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function actionLabel(action, feature) {
  if (action === 'accept') return feature?.decision === 'accepted' ? `Approve revision ${feature.scopeRevision}` : 'Accept';
  return { defer: 'Defer', decline: 'Decline', reopen: 'Reopen' }[action] || action;
}

/** One line describing a history entry, e.g. "You accepted this" or "Claude proposed this". */
export function historyText(entry) {
  const who = actorLabel(entry?.actor);
  const fields = Array.isArray(entry?.fields) && entry.fields.length
    ? ` (${entry.fields.map(field => ({ affectedUsers: 'affected users', successMeasure: 'success measure', criteria: 'criteria' }[field] || field)).join(', ')})`
    : '';
  switch (entry?.action) {
    case 'proposed': return `${who} proposed this`;
    case 'accepted': return `${who} accepted revision ${entry.scopeRevision}`;
    case 'approved-revision': return `${who} approved revision ${entry.scopeRevision}`;
    case 'deferred': return `${who} deferred this`;
    case 'declined': return `${who} declined this`;
    case 'reopened': return `${who} reopened this for review`;
    case 'reprioritized': return `${who} moved this from #${entry.fromRank} to #${entry.toRank}`;
    case 'revised': return `${who} revised the scope to revision ${entry.scopeRevision}${fields}${entry.approved ? ' and approved it' : ''}`;
    case 'edited': return `${who} edited the details${fields}`;
    case 'evidence-added': return `${who} added ${plural(entry.count || 0, 'observation')}`;
    case 'merged': return `${who} merged this into “${entry.featureTitle || 'another feature'}”`;
    case 'merged-from': return `${who} merged “${entry.featureTitle || 'a proposal'}” into this${entry.count ? ` (${plural(entry.count, 'source')})` : ''}`;
    case 'kept-separate': return `${who} kept this separate from “${entry.featureTitle || 'another feature'}”`;
    case 'execution-started': return `${who} started building this${AGENT_NAMES[entry.runtimeId] ? ` with ${AGENT_NAMES[entry.runtimeId]}` : ''}`;
    case 'execution-question': return `${entry.from === 'tester' ? 'The tester' : 'The planner'} asked ${plural(entry.count || 1, 'question')}`;
    case 'execution-answered': return `${who} answered “${entry.question || 'a question'}”: ${entry.answer || ''}`;
    case 'execution-planned': return `The planner split this into ${plural(entry.taskCount || 0, 'task')}`;
    case 'execution-worktree': return `${who} ${entry.adopted ? 'adopted' : 'created'} worktree ${entry.branch || ''}`.trim();
    case 'execution-task-done': return `${who} committed “${entry.taskTitle || 'a task'}” at ${shortCommit(entry.commit)}${entry.recovered ? ' (recovered after a restart)' : ''}`;
    case 'execution-implemented': return `Implementation finished at ${shortCommit(entry.commit)}; starting verification`;
    case 'execution-commit-updated': return `Candidate commit updated to ${shortCommit(entry.commit)}; earlier verification results invalidated`;
    case 'bug-opened': return `Tester filed ${entry.bugKey || 'a bug'} (${entry.severity || 'major'}${entry.criterionId ? `, ${entry.criterionId}` : ''}) at ${shortCommit(entry.commit)}: ${entry.title || ''}`.trim();
    case 'bug-verified': return `Tester verified ${entry.bugKey || 'a bug'} at ${shortCommit(entry.commit)}: ${entry.title || ''}`.trim();
    case 'verification-failed': return `Verification failed at ${shortCommit(entry.commit)}${entry.bugKeys?.length ? ` (${entry.bugKeys.join(', ')})` : ''}${entry.limitReached ? '; repair limit reached' : entry.repairAttempt ? `; started repair attempt ${entry.repairAttempt}` : ''}`;
    case 'verification-env-retry': return `Verification hit a test-environment failure at ${shortCommit(entry.commit)} (attempt ${entry.attempt || 1}): ${entry.reason || ''}`.trim();
    case 'execution-repaired': return `${who} committed repair attempt ${entry.attempt || 1}${entry.bugKeys?.length ? ` for ${entry.bugKeys.join(', ')}` : ''} at ${shortCommit(entry.commit)}${entry.recovered ? ' (recovered after a restart)' : ''}`;
    case 'execution-blocked': return `The run was blocked: ${entry.reason || 'it needs you'}`;
    case 'execution-retried': return `${who} retried the run`;
    case 'execution-recovered': {
      const stepLabel = entry.step === 'plan' ? 'planning' : entry.step === 'verify' ? 'verification' : entry.step === 'repair' ? 'a repair' : 'a task';
      const outcomeLabel = entry.outcome === 'committed' ? 'kept its commit' : entry.outcome === 'applied' ? 'used the saved result' : 'resumed the same step';
      return `${who} restarted during ${stepLabel} and ${outcomeLabel}`;
    }
    case 'execution-stopped': return `The run stopped: ${entry.reason || 'no reason given'}`;
    case 'ready': return entry.actor?.kind === 'execution'
      ? `Verification passed on ${shortCommit(entry.commit)}${entry.scopeRevision ? ` (revision ${entry.scopeRevision})` : ''}; marked ready for delivery`
      : `${who} marked ${shortCommit(entry.commit)} ready for delivery`;
    case 'pr-linked': return `${who} linked pull request #${entry.number || '?'}${entry.commit ? ` at ${shortCommit(entry.commit)}` : ''}`;
    case 'pr-merged': return `Pull request #${entry.number || '?'} merged${entry.commit ? ` at ${shortCommit(entry.commit)}` : ''}; awaiting delivery`;
    case 'review-commit-reverify': return `Review produced new commit ${shortCommit(entry.commit)}; re-running verification`;
    case 'released': return `${who} recorded release ${entry.artifact || ''} to ${entry.environment || ''}${entry.commit ? ` (${shortCommit(entry.commit)})` : ''}`.trim();
    case 'outcome-recorded': return `${who} recorded a post-release ${entry.kind || 'observation'} (${entry.verdict || 'mixed'})${entry.metric ? `: ${entry.metric}${entry.value ? ` = ${entry.value}` : ''}` : ''}`;
    default: return `${who} updated this`;
  }
}

/** Observations a discovery scan attached after the owner deferred or declined the feature. */
export function evidenceSinceDecision(feature) {
  if (!['deferred', 'declined'].includes(feature?.decision)) return 0;
  const history = feature.history || [];
  const decided = history.findLastIndex(entry => ['deferred', 'declined', 'merged'].includes(entry.action));
  if (decided < 0) return 0;
  return history.slice(decided + 1).filter(entry => entry.action === 'evidence-added').reduce((sum, entry) => sum + (entry.count || 0), 0);
}

/** A folder's discovery settings and runs, with defaults for folders that never configured discovery. */
export function discoveryFor(state, folderId) {
  return state?.featureDiscovery?.[folderId] || {
    sources: { chats: false, file: null },
    lenses: ['friction', 'gaps'],
    runtimeId: 'auto',
    schedule: { enabled: false, everyHours: 24, nextAt: null },
    revision: 0,
    runs: [],
  };
}

export function discoveryFormValues(settings, repositories = []) {
  return {
    chats: Boolean(settings?.sources?.chats),
    fileEnabled: Boolean(settings?.sources?.file),
    repository: settings?.sources?.file?.repository || repositories[0] || '',
    path: settings?.sources?.file?.path || 'FEEDBACK.md',
    lenses: [...(settings?.lenses || ['friction', 'gaps'])],
    runtimeId: settings?.runtimeId || 'auto',
    scheduleEnabled: Boolean(settings?.schedule?.enabled),
    everyHours: settings?.schedule?.everyHours || 24,
  };
}

export function discoveryPayload(values, revision) {
  return {
    revision,
    sources: { chats: Boolean(values.chats), file: values.fileEnabled ? { repository: values.repository, path: String(values.path || '').trim() } : null },
    lenses: values.lenses,
    runtimeId: values.runtimeId,
    schedule: { enabled: Boolean(values.scheduleEnabled), everyHours: Number(values.everyHours) },
  };
}

/** What a scan reads, in one sentence. */
export function discoverySourceSummary(settings) {
  const parts = [];
  if (settings?.sources?.chats) parts.push('your messages in this folder’s chats');
  if (settings?.sources?.file) parts.push(settings.sources.file.path);
  if (settings?.sources?.outcomes === true) parts.push('shipped feature outcomes');
  if (!parts.length) return 'Choose what agents may read, then discover opportunities.';
  return `Agents read ${parts.join(' and ')}, then propose features here for you to review.`;
}

/** One line describing a discovery run's progress or result. */
export function discoveryRunSummary(run) {
  if (!run) return 'No scans yet.';
  const lensFailures = (run.lenses || []).filter(entry => entry.status === 'failed');
  if (run.status === 'running') {
    const doing = (run.lenses || []).find(entry => entry.status === 'running');
    return `Scanning ${plural(run.observationCount || 0, 'observation')}${run.runtimeName ? ` with ${run.runtimeName}` : ''}${doing ? ` · ${LENS_LABELS[doing.lens]}` : ''}…`;
  }
  if (run.status === 'cancelled') return 'Scan cancelled.';
  if (run.status === 'skipped') return run.note || 'Scan skipped.';
  if (run.status === 'failed') return `Scan failed: ${run.error || lensFailures[0]?.error || run.note || 'no lens finished.'}`;
  const outcome = run.outcome || {};
  const parts = [];
  if (outcome.created?.length) parts.push(plural(outcome.created.length, 'new proposal'));
  if (outcome.evidence?.length) parts.push(`new evidence for ${plural(outcome.evidence.length, 'feature')}`);
  if (outcome.uncertain?.length) parts.push(plural(outcome.uncertain.length, 'possible duplicate'));
  const found = parts.length ? `${parts.join(', ')}.`
    : outcome.unchanged ? `Nothing new: ${plural(outcome.unchanged, 'finding')} matched existing features.`
      : run.note || 'No new opportunities found.';
  return lensFailures.length ? `${found} ${LENS_LABELS[lensFailures[0].lens]} failed: ${lensFailures[0].error}` : found;
}

// ─── Execution helpers ──────────────────────────────────────────────────────

const ACTIVE_RUN = new Set(['planning', 'question', 'preparing', 'implementing', 'verifying', 'repairing', 'blocked']);
export const EXECUTION_STEP_LABELS = Object.freeze({ planning: 'Planning', question: 'Needs your answer', preparing: 'Preparing worktree', implementing: 'Building', verifying: 'Testing', repairing: 'Fixing bugs', blocked: 'Blocked', done: 'Ready for delivery', stopped: 'Stopped' });
export const EXECUTION_ATTEMPT_CHOICES = Object.freeze([1, 2, 3, 4, 5]);
export const EXECUTION_REPAIR_CHOICES = Object.freeze([0, 1, 2, 3, 4, 5]);
const BUG_SEVERITY_LABELS = { blocker: 'Blocker', major: 'Major', minor: 'Minor' };
const BUG_STATUS_LABELS = { open: 'Open', fixing: 'Fixing', fixed: 'Fixed · awaiting retest', verified: 'Verified' };
const CHECK_STATUS_LABELS = { passed: 'Passed', failed: 'Failed', timed_out: 'Timed out', error: 'Error', blocked: 'Blocked', ambiguous: 'Ambiguous' };
const DELIVERY_STATUS_LABELS = {
  ready: 'Ready for delivery',
  'pr-open': 'PR open',
  'pr-closed': 'PR closed',
  'awaiting-delivery': 'Awaiting delivery',
  released: 'Released',
};
const OUTCOME_VERDICT_LABELS = { met: 'Met goal', partial: 'Partially met', missed: 'Missed goal', mixed: 'Mixed' };

export function featureDeliveryStatus(feature) {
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

export function shortCommit(sha) {
  return typeof sha === 'string' ? sha.slice(0, 8) : '';
}

function repoName(repoPath) {
  return String(repoPath || '').split(/[\\/]/).filter(Boolean).at(-1) || String(repoPath || '');
}

/** A folder's execution settings, with defaults for folders that never enabled execution. */
export function executionFor(state, folderId) {
  return state?.featureExecution?.[folderId] || { enabled: false, pause: null, policy: null, revision: 0 };
}

/** The feature holding a folder's repository, if any. */
export function activeExecution(state, folderId) {
  return (state?.features || []).find(feature => feature.folderId === folderId && ACTIVE_RUN.has(feature.execution?.status)) || null;
}

export function executionTasks(feature, projectTasks = []) {
  return (feature?.execution?.taskIds || []).map(id => projectTasks.find(task => task.id === id)).filter(Boolean);
}

/** One or two sentences about where a feature run stands. */
export function executionSummary(feature, projectTasks = []) {
  const run = feature?.execution;
  if (!run) return '';
  const tasks = executionTasks(feature, projectTasks);
  const retry = run.attempt && run.lastError ? ` Attempt ${run.attempt + 1} of ${run.policy?.maxAttempts || 3} follows: ${run.lastError}` : '';
  switch (run.status) {
    case 'planning': return (run.turn ? 'The planner is reading the repository and writing the plan.' : 'Waiting to plan.') + retry;
    case 'question': {
      const pending = (run.questions || []).filter(item => !item.answer);
      const fromTester = pending.some(item => item.from === 'tester');
      return `${fromTester ? 'The tester' : 'The planner'} needs your answer to ${plural(pending.length, 'question')} before continuing.`;
    }
    case 'preparing': return 'Creating the feature worktree.';
    case 'implementing': {
      const current = tasks.find(task => task.id === run.turn?.taskId) || tasks.find(task => task.status !== 'done');
      const done = tasks.filter(task => task.status === 'done').length;
      if (!current) return 'Building.';
      return `${run.turn ? 'Working on' : 'Next up:'} task ${tasks.indexOf(current) + 1} of ${tasks.length}, “${current.title}”. ${plural(done, 'task')} committed.${retry}`;
    }
    case 'verifying': return (run.turn
      ? `Running project checks and independent testing on ${shortCommit(run.candidateCommit)} in a clean checkout.`
      : `Waiting to verify ${shortCommit(run.candidateCommit)} in a clean checkout.`) + retry;
    case 'repairing': {
      const open = (run.bugs || []).filter(bug => bug.releaseBlocking !== false && bug.status !== 'verified');
      const maxRepairs = run.policy?.maxRepairs ?? 3;
      const list = open.map(bug => bug.key).join(', ');
      return `${run.turn ? 'Fixing' : 'Queued repair for'} ${list || 'open bugs'} in the feature worktree (repair attempt ${run.repairAttempts || 1} of ${maxRepairs}).${retry}`;
    }
    case 'blocked': return `Blocked: ${run.blocked?.reason || 'it needs you.'}`;
    case 'done': {
      const limitations = (run.bugs || []).filter(bug => bug.releaseBlocking === false && bug.status !== 'verified').length;
      return `Ready for delivery at ${shortCommit(run.candidateCommit)}.${limitations ? ` ${plural(limitations, 'minor limitation')} noted.` : ''}`;
    }
    case 'stopped': return 'This run stopped. The feature runs again from planning when it is next in line.';
    default: return '';
  }
}

/** One sentence about a project's automatic execution. */
export function executionStatusText(state, folderId) {
  const settings = executionFor(state, folderId);
  const active = activeExecution(state, folderId);
  if (!settings.enabled || !settings.policy) {
    return settings.policy
      ? `Off.${active ? ` “${active.title}” keeps its progress until you turn it back on.` : ' Turn it on to build the first approved feature.'}`
      : 'Off. Choose a repository and an agent, and Convoke will plan, build, and test the first approved feature in its own worktree, even with this window closed.';
  }
  const where = `${AGENT_NAMES[settings.policy.runtimeId] || settings.policy.runtimeId} · ${repoName(settings.policy.repository.path)}`;
  if (settings.pause) return `Paused: ${settings.pause.reason}${active?.execution?.turn ? ' The step already running will finish first.' : ''}`;
  if (active) {
    const verb = active.execution?.status === 'verifying' ? 'Testing' : active.execution?.status === 'repairing' ? 'Fixing' : 'Building';
    return `On · ${where}. ${verb} “${active.title}”.`;
  }
  return `On · ${where}. Waiting for the next approved feature.`;
}

// Through the CLI these providers answer chats only, so they cannot work in a worktree.
const CLI_WITHOUT_PROJECTS = new Set(['cursor-agent', 'opencode-go', 'opencode-zen', 'openrouter']);

/** Enabled agents that can edit a project through their current connection. */
export function executionRuntimes(runtimes = [], projectRuntimeIds = [], names = {}) {
  return runtimes
    .filter(runtime => runtime.enabled && projectRuntimeIds.includes(runtime.id) && !(runtime.transport === 'cli' && CLI_WITHOUT_PROJECTS.has(runtime.id)))
    .map(runtime => ({ id: runtime.id, name: names[runtime.id] || runtime.name || runtime.id }));
}

export function executionFormValues(settings, repositories = [], runtimes = []) {
  return {
    repository: settings?.policy?.repository?.path || repositories[0] || '',
    runtimeId: settings?.policy?.runtimeId || runtimes[0]?.id || '',
    maxAttempts: settings?.policy?.maxAttempts || 3,
    maxRepairs: settings?.policy?.maxRepairs ?? 3,
    checksText: (settings?.policy?.checks || []).join('\n'),
  };
}

export function executionPayload(values, revision, { enabled = true } = {}) {
  const checks = String(values.checksText || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return {
    revision,
    enabled,
    repository: values.repository,
    runtimeId: values.runtimeId,
    maxAttempts: Number(values.maxAttempts),
    maxRepairs: Number(values.maxRepairs ?? 3),
    checks,
  };
}

// ─── Shared pieces ──────────────────────────────────────────────────────────

function decisionPill(feature, rank) {
  const cls = { proposed: 'task-pill is-info', accepted: 'task-pill is-ok', deferred: 'task-pill', declined: 'task-pill' }[feature.decision] || 'task-pill';
  const label = feature.decision === 'accepted' && rank ? `Accepted · #${rank}` : DECISION_LABELS[feature.decision] || feature.decision;
  return elem('span', cls, label);
}

function metaPills(parent, feature, state) {
  if (feature.effort) child(parent, 'span', 'task-pill', `${EFFORT_LABELS[feature.effort]} effort`);
  const criteria = feature.criteria?.length || 0;
  child(parent, 'span', criteria ? 'task-pill' : 'task-pill is-warn', criteria ? `${criteria} ${criteria === 1 ? 'criterion' : 'criteria'}` : 'No criteria');
  const sources = (feature.sources || []).length;
  if (sources) child(parent, 'span', 'task-pill', `${sources} source${sources === 1 ? '' : 's'}`);
  const tasks = (state?.projectTasks || []).filter(task => task.featureId === feature.id);
  if (tasks.length) child(parent, 'span', 'task-pill', `${tasks.filter(task => task.status === 'done').length}/${tasks.length} tasks done`);
  if (needsApproval(feature)) child(parent, 'span', 'task-pill is-warn', `Revision ${feature.scopeRevision} needs approval`);
  if (feature.hypothesis) child(parent, 'span', 'task-pill is-warn', 'Hypothesis').title = 'No observation supports this yet.';
  const since = evidenceSinceDecision(feature);
  if (since) child(parent, 'span', 'task-pill is-accent', `${plural(since, 'new observation')} since ${feature.decision === 'deferred' ? 'deferral' : 'decline'}`);
  if (feature.mergedInto) {
    const target = (state?.features || []).find(item => item.id === feature.mergedInto);
    child(parent, 'span', 'task-pill', `Merged into “${target?.title || 'another feature'}”`);
  }
}

// A discovery scan's question for the owner: is this the same problem as an existing feature?
function duplicatePrompt(parent, feature, state, callbacks, { detail = false } = {}) {
  const target = feature.possibleDuplicateOf ? (state?.features || []).find(item => item.id === feature.possibleDuplicateOf) : null;
  if (!target) return null;
  const box = child(parent, 'div', 'feature-duplicate');
  const text = child(box, 'p', 'feature-duplicate-text');
  text.append('May duplicate ');
  const link = child(text, 'button', 'feature-title-link', `“${target.title}”`);
  link.type = 'button';
  link.onclick = event => {
    event.stopPropagation();
    callbacks.openFeature(target.id);
  };
  text.append(` (${DECISION_LABELS[target.decision]?.toLowerCase() || target.decision}).${detail ? ' Merging adds this proposal’s evidence to it and moves this one to Declined.' : ''}`);
  const actions = child(box, 'div', 'feature-duplicate-actions');
  if (feature.decision === 'proposed') button(actions, 'secondary-button is-compact', 'Merge', () => callbacks.resolveDuplicate(feature, 'merge', target));
  button(actions, 'secondary-button is-compact', 'Keep separate', () => callbacks.resolveDuplicate(feature, 'keep', target));
  return box;
}

function decisionButtons(parent, feature, callbacks, { compact = false } = {}) {
  const blockers = acceptBlockers(feature);
  for (const action of decisionActions(feature)) {
    const primary = action === 'accept';
    const btn = button(parent, primary ? 'send-button feature-decision-btn' : 'secondary-button feature-decision-btn', actionLabel(action, feature), () => callbacks.decide(feature, action));
    if (compact) btn.classList.add('is-compact');
    if (action === 'decline') btn.classList.add('danger-button');
    if (primary && blockers.length) {
      btn.disabled = true;
      btn.title = blockers.join(' ');
    }
  }
}

// ─── Proposal form (new and edit) ───────────────────────────────────────────

/** Converts a feature into the editable payload shape used by the form and the API. */
export function featureFormValues(feature = {}) {
  return {
    title: feature.title || '',
    problem: feature.problem || '',
    affectedUsers: feature.affectedUsers || '',
    scope: feature.scope || '',
    exclusions: feature.exclusions || '',
    successMeasure: feature.successMeasure || '',
    effort: feature.effort || '',
    criteria: (feature.criteria || []).map(item => ({ id: item.id, text: item.text })),
    sources: (feature.sources || []).map(item => ({ ...item })),
    repository: feature.repository?.path || '',
  };
}

function textField(parent, label, value, { multiline = false, rows = 3, max = 4000, placeholder = '', required = false, onInput }) {
  const field = child(parent, 'label', 'task-editor-field');
  child(field, 'span', '', label);
  const input = child(field, multiline ? 'textarea' : 'input');
  if (multiline) input.rows = rows;
  else input.type = 'text';
  input.maxLength = max;
  input.placeholder = placeholder;
  input.required = required;
  input.value = value || '';
  input.oninput = () => onInput(input.value);
  return input;
}

function renderFeatureForm(container, { values, folderChats, repositories, submitLabel, onChange, onSubmit, onCancel }) {
  const form = child(container, 'form', 'feature-form');
  const draft = structuredClone(values);
  const changed = () => onChange?.(structuredClone(draft));

  const title = textField(form, 'Title', draft.title, { max: 160, required: true, placeholder: 'e.g. Resume unfinished project work', onInput: value => { draft.title = value; changed(); } });
  textField(form, 'Problem', draft.problem, { multiline: true, placeholder: 'What problem does this solve, and what evidence shows it?', onInput: value => { draft.problem = value; changed(); } });
  textField(form, 'Affected users', draft.affectedUsers, { placeholder: 'Who has this problem?', onInput: value => { draft.affectedUsers = value; changed(); } });
  textField(form, 'Proposed scope', draft.scope, { multiline: true, placeholder: 'The smallest change that would solve it.', onInput: value => { draft.scope = value; changed(); } });
  textField(form, 'Out of scope', draft.exclusions, { multiline: true, rows: 2, placeholder: 'What this deliberately leaves out.', onInput: value => { draft.exclusions = value; changed(); } });

  // Acceptance criteria keep their IDs so later test results can refer to them.
  const criteriaWrap = child(form, 'fieldset', 'feature-criteria-editor');
  child(criteriaWrap, 'legend', '', 'Acceptance criteria');
  const criteriaList = child(criteriaWrap, 'ol', 'feature-criteria-inputs');
  const renderCriteria = () => {
    criteriaList.replaceChildren();
    draft.criteria.forEach((item, index) => {
      const row = child(criteriaList, 'li', 'feature-criterion-input');
      child(row, 'span', 'feature-criterion-id', item.id || 'New');
      const input = child(row, 'input');
      input.type = 'text';
      input.maxLength = 500;
      input.value = item.text;
      input.placeholder = 'An observable result, e.g. “Reopening a project shows the last active task.”';
      input.setAttribute('aria-label', `Acceptance criterion ${index + 1}`);
      input.oninput = () => { item.text = input.value; changed(); };
      const remove = button(row, 'icon-button feature-remove-btn', '', () => {
        draft.criteria.splice(index, 1);
        renderCriteria();
        changed();
      });
      setCloseIcon(remove, 13);
      remove.setAttribute('aria-label', `Remove acceptance criterion ${index + 1}`);
    });
  };
  renderCriteria();
  const addCriterion = button(criteriaWrap, 'secondary-button feature-add-btn', '+ Add criterion', () => {
    if (draft.criteria.length >= 20) return;
    draft.criteria.push({ text: '' });
    renderCriteria();
    changed();
    criteriaList.lastElementChild?.querySelector('input')?.focus();
  });
  addCriterion.title = 'Up to 20 criteria';

  textField(form, 'Success measure', draft.successMeasure, { multiline: true, rows: 2, placeholder: 'What would show the change helped after release?', onInput: value => { draft.successMeasure = value; changed(); } });

  const grid = child(form, 'div', 'task-editor-grid');
  const effortField = child(grid, 'label', 'task-editor-field');
  child(effortField, 'span', '', 'Effort');
  const effort = child(effortField, 'select');
  for (const [value, label] of [['', 'Not estimated'], ['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]) child(effort, 'option', '', label).value = value;
  effort.value = draft.effort || '';
  effort.onchange = () => { draft.effort = effort.value; changed(); };

  const repoField = child(grid, 'label', 'task-editor-field');
  child(repoField, 'span', '', 'Repository');
  const repo = child(repoField, 'select');
  child(repo, 'option', '', repositories.length ? 'Not chosen yet' : 'No repository attached').value = '';
  const repoOptions = new Set(repositories);
  if (draft.repository) repoOptions.add(draft.repository);
  for (const path of repoOptions) child(repo, 'option', '', path).value = path;
  repo.value = draft.repository || '';
  repo.disabled = !repoOptions.size;
  if (!repoOptions.size) repo.title = 'Attach a Git repository to a chat in this folder to choose it here.';
  repo.onchange = () => { draft.repository = repo.value; changed(); };

  // Sources: chats in this folder, URLs, or written observations.
  const sourcesWrap = child(form, 'fieldset', 'feature-sources-editor');
  child(sourcesWrap, 'legend', '', 'Sources');
  const sourceList = child(sourcesWrap, 'ul', 'feature-source-inputs');
  const renderSources = () => {
    sourceList.replaceChildren();
    draft.sources.forEach((source, index) => {
      const row = child(sourceList, 'li', 'feature-source-input');
      child(row, 'span', 'task-pill', source.kind === 'conversation' || source.kind === 'message' ? 'Chat' : source.kind === 'url' ? 'Link' : source.kind === 'file' ? 'File' : 'Note');
      child(row, 'span', 'feature-source-label', sourceLabel(source, folderChats));
      const remove = button(row, 'icon-button feature-remove-btn', '', () => {
        draft.sources.splice(index, 1);
        renderSources();
        changed();
      });
      setCloseIcon(remove, 13);
      remove.setAttribute('aria-label', `Remove source ${index + 1}`);
    });
  };
  renderSources();
  const addRow = child(sourcesWrap, 'div', 'feature-source-add');
  const chatSelect = child(addRow, 'select');
  chatSelect.setAttribute('aria-label', 'Link a chat from this folder');
  child(chatSelect, 'option', '', folderChats.length ? 'Link a chat…' : 'No chats in this folder').value = '';
  for (const chat of folderChats) child(chatSelect, 'option', '', chat.title).value = chat.id;
  chatSelect.disabled = !folderChats.length;
  chatSelect.onchange = () => {
    const id = chatSelect.value;
    chatSelect.value = '';
    if (!id || draft.sources.some(source => source.kind === 'conversation' && source.conversationId === id)) return;
    draft.sources.push({ kind: 'conversation', conversationId: id });
    renderSources();
    changed();
  };
  const noteInput = child(addRow, 'input');
  noteInput.type = 'text';
  noteInput.maxLength = 600;
  noteInput.placeholder = 'Observation or https:// link';
  noteInput.setAttribute('aria-label', 'Add an observation or link as a source');
  const addNote = () => {
    const text = noteInput.value.trim();
    if (!text) return;
    draft.sources.push(/^https?:\/\//i.test(text) ? { kind: 'url', url: text } : { kind: 'note', label: text });
    noteInput.value = '';
    renderSources();
    changed();
  };
  noteInput.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addNote();
    }
  };
  button(addRow, 'secondary-button feature-add-btn', 'Add', addNote);

  const actions = child(form, 'div', 'task-editor-actions');
  const save = child(actions, 'button', 'send-button', submitLabel);
  save.type = 'submit';
  button(actions, 'secondary-button', 'Cancel', () => onCancel?.());
  form.onsubmit = event => {
    event.preventDefault();
    if (!draft.title.trim()) {
      title.focus();
      return;
    }
    onSubmit?.(formPayload(draft));
  };
  queueMicrotask(() => { if (title.isConnected && !title.value) title.focus(); });
  return form;
}

/** Converts form values into the API payload. Existing sources are sent by ID. */
export function formPayload(values) {
  return {
    title: values.title.trim(),
    problem: values.problem,
    affectedUsers: values.affectedUsers,
    scope: values.scope,
    exclusions: values.exclusions,
    successMeasure: values.successMeasure,
    effort: values.effort || null,
    criteria: values.criteria.filter(item => item.text.trim()).map(item => (item.id ? { id: item.id, text: item.text } : { text: item.text })),
    sources: values.sources.map(source => (source.id ? { id: source.id } : source)),
    repository: values.repository || null,
  };
}

function sourceLabel(source, chats = []) {
  if (source.kind === 'conversation' || source.kind === 'message') {
    const chat = chats.find(item => item.id === source.conversationId);
    return source.label || chat?.title || 'Chat';
  }
  if (source.kind === 'url') return source.label || source.url;
  if (source.kind === 'file') return source.label || source.path || 'Feedback file';
  return source.label || '';
}

// ─── Discovery ──────────────────────────────────────────────────────────────

function checkbox(parent, label, checked, onChange, { hint = '', disabled = false } = {}) {
  const wrap = child(parent, 'label', 'discovery-check');
  const input = child(wrap, 'input');
  input.type = 'checkbox';
  input.checked = checked;
  input.disabled = disabled;
  input.onchange = () => onChange(input.checked);
  const text = child(wrap, 'span', 'discovery-check-text');
  child(text, 'span', '', label);
  if (hint) child(text, 'span', 'feature-meta-text', hint);
  return input;
}

function renderDiscoverySettings(container, { folder, values, repositories, runtimes, chatCount, onChange, onSubmit, onCancel }) {
  const form = child(container, 'form', 'discovery-settings');
  const draft = structuredClone(values);
  const changed = () => onChange?.(structuredClone(draft));
  let fileRow;
  const syncFile = () => fileRow.querySelectorAll('select, input').forEach(node => { node.disabled = !draft.fileEnabled || (node.tagName === 'SELECT' && !repositories.length); });

  const sources = child(form, 'fieldset', 'discovery-fieldset');
  child(sources, 'legend', '', 'What agents may read');
  checkbox(sources, 'Your messages in this folder’s chats', draft.chats, checked => { draft.chats = checked; changed(); },
    { hint: chatCount ? `${plural(chatCount, 'open chat')}. Agent replies and scheduled prompts are left out.` : 'No chats in this folder yet.' });
  checkbox(sources, 'A feedback file in the repository', draft.fileEnabled, checked => { draft.fileEnabled = checked; syncFile(); changed(); },
    { hint: repositories.length ? 'Each list item or paragraph is one observation.' : 'Attach a repository to a chat in this folder first.', disabled: !repositories.length && !draft.fileEnabled });
  fileRow = child(sources, 'div', 'discovery-file-row');
  const repo = child(fileRow, 'select');
  repo.setAttribute('aria-label', 'Repository with the feedback file');
  const repoOptions = new Set(repositories);
  if (draft.repository) repoOptions.add(draft.repository);
  if (!repoOptions.size) child(repo, 'option', '', 'No repository attached').value = '';
  for (const path of repoOptions) child(repo, 'option', '', path).value = path;
  repo.value = draft.repository || '';
  repo.onchange = () => { draft.repository = repo.value; changed(); };
  const path = child(fileRow, 'input');
  path.type = 'text';
  path.maxLength = 300;
  path.value = draft.path;
  path.placeholder = 'FEEDBACK.md';
  path.setAttribute('aria-label', 'Feedback file path inside the repository');
  path.oninput = () => { draft.path = path.value; changed(); };
  syncFile();

  const lenses = child(form, 'fieldset', 'discovery-fieldset');
  child(lenses, 'legend', '', 'Lenses');
  for (const lens of ['friction', 'gaps']) {
    const hint = lens === 'gaps' && !folder.brief ? 'Add a project brief on the Tasks tab; without one this lens is skipped.' : LENS_HINTS[lens];
    checkbox(lenses, LENS_LABELS[lens], draft.lenses.includes(lens), checked => {
      draft.lenses = ['friction', 'gaps'].filter(item => (item === lens ? checked : draft.lenses.includes(item)));
      changed();
    }, { hint });
  }

  const grid = child(form, 'div', 'task-editor-grid');
  const agentField = child(grid, 'label', 'task-editor-field');
  child(agentField, 'span', '', 'Agent');
  const agent = child(agentField, 'select');
  child(agent, 'option', '', `Auto${runtimes[0] ? ` · ${runtimes[0].name}` : ''}`).value = 'auto';
  const runtimeIds = new Set(runtimes.map(runtime => runtime.id));
  for (const runtime of runtimes) child(agent, 'option', '', runtime.name).value = runtime.id;
  if (draft.runtimeId !== 'auto' && !runtimeIds.has(draft.runtimeId)) child(agent, 'option', '', `${AGENT_NAMES[draft.runtimeId] || draft.runtimeId} (unavailable)`).value = draft.runtimeId;
  agent.value = draft.runtimeId;
  agent.onchange = () => { draft.runtimeId = agent.value; changed(); };
  const repeatField = child(grid, 'label', 'task-editor-field');
  child(repeatField, 'span', '', 'Repeat');
  const repeat = child(repeatField, 'select');
  child(repeat, 'option', '', 'Only when I ask').value = '0';
  for (const hours of DISCOVERY_SCHEDULE_HOURS) child(repeat, 'option', '', SCHEDULE_LABELS[hours]).value = String(hours);
  repeat.value = draft.scheduleEnabled ? String(draft.everyHours) : '0';
  repeat.onchange = () => {
    const hours = Number(repeat.value);
    draft.scheduleEnabled = hours > 0;
    if (hours) draft.everyHours = hours;
    changed();
  };
  child(form, 'p', 'feature-hint', 'Each lens runs as a separate session with no tools, reading only what you select here. Scans can propose features and add evidence to existing ones; they never accept, prioritize, or start work.');

  const actions = child(form, 'div', 'task-editor-actions');
  const save = child(actions, 'button', 'send-button', 'Save');
  save.type = 'submit';
  button(actions, 'secondary-button', 'Cancel', () => onCancel?.());
  form.onsubmit = event => {
    event.preventDefault();
    onSubmit?.(structuredClone(draft));
  };
  return form;
}

/** The Discovery card at the top of the Proposal Inbox: sources, the latest scan, and the scan button. */
export function renderDiscoveryPanel(container, { state, folder, open = false, draft = null, repositories = [], runtimes = [], chatCount = 0, callbacks }) {
  const settings = discoveryFor(state, folder.id);
  const run = settings.runs?.[0] || null;
  const running = run?.status === 'running';
  const panel = child(container, 'section', `feature-card discovery-panel${running ? ' is-running' : ''}`);
  const head = child(panel, 'div', 'discovery-head');
  const intro = child(head, 'div', 'discovery-intro');
  child(intro, 'h2', 'feature-card-heading', 'Discovery');
  child(intro, 'p', 'feature-intro', discoverySourceSummary(settings));
  const actions = child(head, 'div', 'discovery-actions');
  if (!open) button(actions, 'secondary-button', 'Settings', () => callbacks.toggleDiscoverySettings(true));
  if (running) button(actions, 'secondary-button', 'Cancel scan', () => callbacks.cancelDiscovery());
  else button(actions, 'send-button', 'Discover opportunities', () => callbacks.runDiscovery());

  if (run) {
    const status = child(panel, 'div', 'discovery-status');
    status.setAttribute('role', 'status');
    const line = child(status, 'p', `discovery-summary${run.status === 'failed' ? ' is-error' : ''}`);
    if (!running) child(line, 'span', 'feature-meta-text', `${run.trigger === 'schedule' ? 'Scheduled scan' : 'Last scan'} ${shortDate(run.finishedAt || run.startedAt)}${run.runtimeName ? ` · ${run.runtimeName}` : ''} · `);
    line.append(discoveryRunSummary(run));
    if (running || (run.lenses || []).some(entry => entry.note || entry.error)) {
      const list = child(status, 'ul', 'discovery-lenses');
      for (const entry of run.lenses || []) {
        const item = child(list, 'li', `is-${entry.status}`);
        child(item, 'span', 'discovery-lens-name', LENS_LABELS[entry.lens] || entry.lens);
        const label = { pending: 'Waiting', running: 'Reading…', done: 'Done', failed: 'Failed', skipped: 'Skipped', cancelled: 'Cancelled' }[entry.status] || entry.status;
        child(item, 'span', 'feature-meta-text', entry.note || entry.error ? `${label}: ${entry.note || entry.error}` : label);
      }
    }
    for (const warning of run.warnings || []) child(status, 'p', 'feature-warning', warning);
  }
  if (settings.schedule?.enabled && settings.schedule.nextAt) {
    child(panel, 'p', 'feature-meta-text discovery-next', `${SCHEDULE_LABELS[settings.schedule.everyHours] || 'Scheduled'} · next scan ${shortDate(new Date(settings.schedule.nextAt).toISOString())}`);
  }
  if (open) {
    renderDiscoverySettings(panel, {
      folder,
      values: draft || discoveryFormValues(settings, repositories),
      repositories,
      runtimes,
      chatCount,
      onChange: values => callbacks.discoveryDraftChanged(values),
      onSubmit: values => callbacks.saveDiscovery(values),
      onCancel: () => callbacks.toggleDiscoverySettings(false),
    });
  }
  return panel;
}

// ─── Automatic execution ────────────────────────────────────────────────────

function renderExecutionSettings(container, { settings, values, repositories, runtimes, onChange, onSubmit, onTurnOff, onCancel }) {
  const form = child(container, 'form', 'discovery-settings execution-settings');
  const draft = structuredClone(values);
  const grid = child(form, 'div', 'task-editor-grid');

  const repoField = child(grid, 'label', 'task-editor-field execution-repo-field');
  child(repoField, 'span', '', 'Repository');
  const repo = child(repoField, 'select');
  const repoOptions = new Set(repositories);
  if (draft.repository) repoOptions.add(draft.repository);
  if (!repoOptions.size) child(repo, 'option', '', 'Attach a repository to a chat in this folder first').value = '';
  for (const path of repoOptions) child(repo, 'option', '', path).value = path;
  repo.value = draft.repository || '';

  const agentField = child(grid, 'label', 'task-editor-field');
  child(agentField, 'span', '', 'Agent');
  const agent = child(agentField, 'select');
  const runtimeIds = new Set(runtimes.map(runtime => runtime.id));
  if (!runtimes.length && !draft.runtimeId) child(agent, 'option', '', 'Enable a project-capable agent in Settings').value = '';
  for (const runtime of runtimes) child(agent, 'option', '', runtime.name).value = runtime.id;
  if (draft.runtimeId && !runtimeIds.has(draft.runtimeId)) child(agent, 'option', '', `${AGENT_NAMES[draft.runtimeId] || draft.runtimeId} (unavailable)`).value = draft.runtimeId;
  agent.value = draft.runtimeId || '';

  const attemptsField = child(grid, 'label', 'task-editor-field');
  child(attemptsField, 'span', '', 'Attempts per step');
  const attempts = child(attemptsField, 'select');
  for (const count of EXECUTION_ATTEMPT_CHOICES) child(attempts, 'option', '', count === 1 ? '1 (no retries)' : String(count)).value = String(count);
  attempts.value = String(draft.maxAttempts);

  const repairsField = child(grid, 'label', 'task-editor-field');
  child(repairsField, 'span', '', 'Repair attempts');
  const repairs = child(repairsField, 'select');
  for (const count of EXECUTION_REPAIR_CHOICES) child(repairs, 'option', '', count === 0 ? '0 (no auto-repair)' : String(count)).value = String(count);
  repairs.value = String(draft.maxRepairs ?? 3);

  const checksField = child(grid, 'label', 'task-editor-field execution-checks-field');
  child(checksField, 'span', '', 'Project checks');
  const checks = child(checksField, 'textarea');
  checks.rows = 2;
  checks.maxLength = 10000;
  checks.placeholder = 'npm test';
  checks.value = draft.checksText || '';
  child(checksField, 'span', 'feature-meta-text', 'Optional commands (one per line) Convoke runs in a clean checkout of every candidate commit.');

  const rules = child(form, 'div', 'execution-policy');
  child(rules, 'p', 'feature-meta-text', 'The agent may:');
  const list = child(rules, 'ul', 'execution-policy-list');
  child(list, 'li', '', 'Read this repository to plan the first approved feature on the roadmap.');
  child(list, 'li', '', 'Edit files and run commands without asking, inside a new worktree created for that feature.');
  child(list, 'li', '', 'Commit each finished task to the feature’s own branch, then verify it in a clean checkout and repair bugs up to the repair limit.');
  child(form, 'p', 'feature-hint', 'It never pushes, merges, or changes your checkout. A failed step is retried up to the number of attempts above, and unresolved bugs stop at the repair limit and wait for you in the Attention Inbox. Work continues while this window is closed.');

  const actions = child(form, 'div', 'task-editor-actions');
  const save = child(actions, 'button', 'send-button', settings.enabled ? 'Save' : 'Save and turn on');
  save.type = 'submit';
  const changed = () => {
    save.disabled = !draft.repository || !draft.runtimeId;
    onChange?.(structuredClone(draft));
  };
  save.disabled = !draft.repository || !draft.runtimeId;
  repo.onchange = () => { draft.repository = repo.value; changed(); };
  agent.onchange = () => { draft.runtimeId = agent.value; changed(); };
  attempts.onchange = () => { draft.maxAttempts = Number(attempts.value); changed(); };
  repairs.onchange = () => { draft.maxRepairs = Number(repairs.value); changed(); };
  checks.oninput = () => { draft.checksText = checks.value; changed(); };
  if (settings.enabled) button(actions, 'secondary-button', 'Turn off', () => onTurnOff?.());
  button(actions, 'secondary-button', 'Cancel', () => onCancel?.());
  form.onsubmit = event => {
    event.preventDefault();
    onSubmit?.(structuredClone(draft));
  };
  return form;
}

/** The execution card at the top of the Roadmap: the binding, the active run, and its controls. */
export function renderExecutionPanel(container, { state, folder, open = false, draft = null, repositories = [], runtimes = [], callbacks }) {
  const settings = executionFor(state, folder.id);
  const active = activeExecution(state, folder.id);
  const on = Boolean(settings.enabled && settings.policy);
  const panel = child(container, 'section', `feature-card discovery-panel execution-panel${on && !settings.pause ? ' is-running' : ''}`);
  const head = child(panel, 'div', 'discovery-head');
  const intro = child(head, 'div', 'discovery-intro');
  child(intro, 'h2', 'feature-card-heading', 'Automatic execution');
  child(intro, 'p', settings.pause?.by === 'system' ? 'feature-warning' : 'feature-intro', executionStatusText(state, folder.id)).setAttribute('role', 'status');
  const actions = child(head, 'div', 'discovery-actions');
  if (!open) button(actions, 'secondary-button', settings.policy ? 'Settings' : 'Set up', () => callbacks.toggleExecutionSettings(true));
  if (on) {
    if (settings.pause) button(actions, 'send-button', 'Resume', () => callbacks.setExecutionPaused(false));
    else {
      button(actions, 'secondary-button', 'Pause', () => callbacks.setExecutionPaused(true));
      if (!active?.execution?.turn) button(actions, 'secondary-button', 'Run now', () => callbacks.runExecution());
    }
  } else if (settings.policy && !open) button(actions, 'send-button', 'Turn on', () => callbacks.setExecutionEnabled(true));

  if (active) {
    const status = child(panel, 'div', 'discovery-status execution-status');
    const line = child(status, 'p', `discovery-summary${active.execution.status === 'blocked' ? ' is-error' : ''}`);
    const link = child(line, 'button', 'feature-title-link', active.title);
    link.type = 'button';
    link.onclick = () => callbacks.openFeature(active.id);
    line.append(` · ${executionSummary(active, state?.projectTasks || [])}`);
  }
  if (open) {
    renderExecutionSettings(panel, {
      settings,
      values: draft || executionFormValues(settings, repositories, runtimes),
      repositories,
      runtimes,
      onChange: values => callbacks.executionDraftChanged(values),
      onSubmit: values => callbacks.saveExecution(values),
      onTurnOff: () => callbacks.setExecutionEnabled(false),
      onCancel: () => callbacks.toggleExecutionSettings(false),
    });
  }
  return panel;
}

function renderQuestion(parent, feature, question, callbacks) {
  const card = child(parent, 'div', 'execution-question');
  child(card, 'p', 'execution-question-text', question.question);
  const criterion = feature.criteria?.find(item => item.id === question.criterionId);
  if (criterion) {
    const affects = child(card, 'p', 'feature-meta-text');
    child(affects, 'span', 'feature-criterion-id', criterion.id);
    affects.append(` ${criterion.text}`);
  }
  const options = child(card, 'div', 'execution-question-options');
  for (const option of question.options || []) button(options, 'secondary-button', option, () => callbacks.answerQuestion(feature, question, option));
  const form = child(card, 'form', 'tasks-quick-add execution-answer');
  const input = child(form, 'input');
  input.type = 'text';
  input.maxLength = 1000;
  input.placeholder = 'Or write your own answer…';
  input.setAttribute('aria-label', `Answer: ${question.question}`);
  const send = child(form, 'button', 'send-button', 'Answer');
  send.type = 'submit';
  form.onsubmit = event => {
    event.preventDefault();
    const text = input.value.trim();
    if (text) callbacks.answerQuestion(feature, question, text);
  };
}

function factRow(list, label, value) {
  if (!value) return;
  child(list, 'dt', '', label);
  child(child(list, 'dd', ''), 'code', 'feature-repo-path', value);
}

function statusPillClass(status) {
  if (status === 'passed' || status === 'verified') return 'task-pill is-ok';
  if (status === 'failed' || status === 'timed_out' || status === 'error' || status === 'open' || status === 'blocker') return 'task-pill is-warn';
  if (status === 'fixing' || status === 'fixed' || status === 'major' || status === 'ambiguous' || status === 'blocked') return 'task-pill is-info';
  return 'task-pill';
}

function renderCheckResultCard(list, item, currentCommit, currentScope) {
  const stale = item.commit !== currentCommit || item.scopeRevision !== currentScope;
  const row = child(list, 'li', `verification-item${stale ? ' is-stale' : ''}`);
  const head = child(row, 'div', 'task-row-meta');
  child(head, 'span', statusPillClass(item.status), CHECK_STATUS_LABELS[item.status] || item.status);
  child(head, 'code', 'feature-repo-path', item.command);
  child(head, 'span', 'feature-meta-text', `${shortCommit(item.commit)} · r${item.scopeRevision}`);
  if (stale) child(head, 'span', 'task-pill', 'Earlier commit');
  if (item.expected || item.actual) {
    child(row, 'p', 'feature-meta-text', `${item.expected ? `Expected: ${item.expected} · ` : ''}Actual: ${item.actual || '—'}`);
  }
  if (item.excerpt) child(row, 'pre', 'verification-excerpt', item.excerpt);
}

function renderCriterionResultCard(list, item, currentCommit, currentScope) {
  const stale = item.commit !== currentCommit || item.scopeRevision !== currentScope;
  const row = child(list, 'li', `verification-item${stale ? ' is-stale' : ''}`);
  const head = child(row, 'div', 'task-row-meta');
  child(head, 'span', 'feature-criterion-id', item.criterionId);
  child(head, 'span', statusPillClass(item.status), CHECK_STATUS_LABELS[item.status] || item.status);
  child(head, 'span', 'feature-meta-text', `${shortCommit(item.commit)} · r${item.scopeRevision}${item.at ? ` · ${shortDate(item.at)}` : ''}`);
  if (stale) child(head, 'span', 'task-pill', 'Earlier commit');
  if (item.check) child(row, 'p', 'feature-text', item.check);
  if (item.steps?.length) {
    const steps = child(row, 'ol', 'verification-steps');
    for (const stepText of item.steps) child(steps, 'li', '', stepText);
  }
  if (item.expected) child(row, 'p', 'feature-meta-text', `Expected: ${item.expected}`);
  if (item.actual) child(row, 'p', 'feature-text', `Actual: ${item.actual}`);
  if (item.artifact) child(row, 'p', 'feature-meta-text', `Artifact: ${item.artifact}`);
  if (item.excerpt) child(row, 'pre', 'verification-excerpt', item.excerpt);
}

function renderBugCard(list, bug) {
  const row = child(list, 'li', `verification-bug is-${bug.status}`);
  const head = child(row, 'div', 'task-row-meta');
  child(head, 'span', 'feature-criterion-id', bug.key);
  child(head, 'span', statusPillClass(bug.severity), BUG_SEVERITY_LABELS[bug.severity] || bug.severity);
  child(head, 'span', statusPillClass(bug.status), BUG_STATUS_LABELS[bug.status] || bug.status);
  if (bug.criterionId) child(head, 'span', 'feature-criterion-id', bug.criterionId);
  if (bug.releaseBlocking === false && bug.status !== 'verified') child(head, 'span', 'task-pill', 'Remaining limitation');
  child(row, 'p', 'execution-question-text', bug.title);
  if (bug.steps?.length) {
    const steps = child(row, 'ol', 'verification-steps');
    for (const stepText of bug.steps) child(steps, 'li', '', stepText);
  }
  if (bug.expected) child(row, 'p', 'feature-meta-text', `Expected: ${bug.expected}`);
  if (bug.actual) child(row, 'p', 'feature-text', `Actual: ${bug.actual}`);
  const commits = [];
  if (bug.foundAtCommit) commits.push(`Found at ${shortCommit(bug.foundAtCommit)} (r${bug.foundAtScopeRevision ?? '?'})`);
  if (bug.fixCommit) commits.push(`Fixed at ${shortCommit(bug.fixCommit)}`);
  if (bug.verifiedAtCommit) commits.push(`Verified at ${shortCommit(bug.verifiedAtCommit)}`);
  if (commits.length) child(row, 'p', 'feature-meta-text', commits.join(' · '));
  if (bug.fixNote) child(row, 'p', 'feature-meta-text', `Fix note: ${bug.fixNote}`);
  if (bug.excerpt) child(row, 'pre', 'verification-excerpt', bug.excerpt);
  if (bug.retestHistory?.length) {
    const retests = child(row, 'ul', 'verification-retests');
    for (const entry of bug.retestHistory) {
      const li = child(retests, 'li', '');
      child(li, 'span', statusPillClass(entry.status), `Retest ${CHECK_STATUS_LABELS[entry.status] || entry.status}`);
      child(li, 'span', 'feature-meta-text', ` at ${shortCommit(entry.commit)}${entry.actual ? ` — ${entry.actual}` : ''}`);
    }
  }
}

/** Feature Detail's account of the run: what it is doing, what it needs, diff, checks, and bugs. */
function renderExecutionSection(parent, feature, state, callbacks, { diffState = null } = {}) {
  const run = feature.execution;
  const tasks = executionTasks(feature, state?.projectTasks || []);
  const wrap = section(parent, 'Execution');
  wrap.classList.add('execution-section');
  const pills = child(wrap, 'div', 'task-row-meta');
  const cls = { blocked: 'task-pill is-warn', question: 'task-pill is-warn', repairing: 'task-pill is-warn', done: 'task-pill is-ok' }[run.status] || 'task-pill is-info';
  child(pills, 'span', cls, EXECUTION_STEP_LABELS[run.status] || run.status);
  if (run.turn) child(pills, 'span', 'task-pill is-accent', 'Running now');
  if (run.attempt && ACTIVE_RUN.has(run.status) && run.status !== 'blocked') child(pills, 'span', 'task-pill is-warn', `Attempt ${run.attempt + 1} of ${run.policy?.maxAttempts || 3}`);
  if (run.repairAttempts > 0) child(pills, 'span', 'task-pill', `Repairs: ${run.repairAttempts}/${run.policy?.maxRepairs ?? 3}`);
  child(pills, 'span', 'feature-meta-text', `Started ${shortDate(run.startedAt)}${run.policy?.runtimeId ? ` · ${AGENT_NAMES[run.policy.runtimeId] || run.policy.runtimeId}` : ''}`);
  child(wrap, 'p', run.status === 'blocked' ? 'feature-warning' : 'feature-text', executionSummary(feature, state?.projectTasks || []));

  if (run.status === 'question') {
    for (const question of (run.questions || []).filter(item => !item.answer)) renderQuestion(wrap, feature, question, callbacks);
  }
  if (run.status === 'blocked' && run.blocked) {
    const box = child(wrap, 'div', 'execution-blocked');
    if (run.blocked.detail) child(box, 'p', 'feature-text', run.blocked.detail);
    const inspect = [...(run.blocked.paths || []), ...(run.blocked.commits || [])];
    if (inspect.length) {
      child(box, 'p', 'feature-meta-text', 'Inspect:');
      const list = child(box, 'ul', 'execution-inspect');
      for (const item of inspect) child(child(list, 'li', ''), 'code', 'feature-repo-path', item);
    }
    const actions = child(box, 'div', 'feature-decision-actions');
    if (run.blocked.kind !== 'scope') button(actions, 'send-button', 'Retry', () => callbacks.retryExecution(feature));
    button(actions, run.blocked.kind === 'scope' ? 'send-button' : 'secondary-button', 'Start over', () => callbacks.restartExecution(feature));
  }
  if (['verifying', 'repairing'].includes(run.status)) {
    const actions = child(wrap, 'div', 'feature-decision-actions');
    button(actions, 'secondary-button', 'Start over', () => callbacks.restartExecution(feature));
  }

  const answered = (run.questions || []).filter(item => item.answer);
  if (answered.length) {
    const list = child(wrap, 'ul', 'execution-answers');
    for (const item of answered) {
      const row = child(list, 'li', '');
      child(row, 'span', 'feature-meta-text', item.question);
      child(row, 'span', 'feature-text', item.answer);
    }
  }

  const facts = child(wrap, 'dl', 'execution-facts');
  factRow(facts, 'Repository', run.policy?.repository?.path);
  factRow(facts, 'Worktree', run.worktree?.path);
  factRow(facts, 'Branch', run.worktree?.branch);
  factRow(facts, 'Base commit', shortCommit(run.worktree?.base));
  factRow(facts, 'Latest commit', shortCommit(run.candidateCommit));
  if (run.policy?.checks?.length) factRow(facts, 'Project checks', run.policy.checks.join(' · '));
  if (!facts.childElementCount) facts.remove();

  const chats = [[run.plannerConversationId, 'Planner chat'], [run.workerConversationId, 'Worker chat'], [run.testerConversationId, 'Tester chat']]
    .map(([id, label]) => [(state?.conversations || []).find(room => room.id === id), label])
    .filter(([room]) => room);
  if (chats.length) {
    const links = child(wrap, 'div', 'execution-chats');
    for (const [room, label] of chats) {
      const link = child(links, 'button', 'task-chat-link', label);
      link.type = 'button';
      link.title = room.title;
      link.onclick = () => callbacks.openChat(room.id);
    }
  }

  if (run.worktree?.base && run.candidateCommit) {
    child(wrap, 'h4', 'execution-subheading', 'Worktree diff');
    const diffBox = child(wrap, 'div', 'execution-diff');
    if (run.diffStat) child(diffBox, 'pre', 'verification-excerpt', run.diffStat);
    const activeDiff = diffState && diffState.featureId === feature.id && diffState.commit === run.candidateCommit ? diffState : null;
    if (callbacks?.toggleDiff) {
      const actions = child(diffBox, 'div', 'feature-decision-actions');
      button(actions, 'secondary-button is-compact', activeDiff?.open ? 'Hide full diff' : activeDiff?.loading ? 'Loading diff…' : 'View full diff', () => callbacks.toggleDiff(feature));
    }
    if (activeDiff?.open) {
      if (activeDiff.error) child(diffBox, 'p', 'feature-warning', activeDiff.error);
      else if (activeDiff.data) {
        if (activeDiff.data.commits?.length) {
          const commits = child(diffBox, 'ul', 'execution-commits');
          for (const commit of activeDiff.data.commits) {
            const li = child(commits, 'li', '');
            child(li, 'code', 'feature-repo-path', shortCommit(commit.sha));
            li.append(` ${commit.subject}`);
          }
        }
        if (activeDiff.data.diff) child(diffBox, 'pre', 'verification-excerpt verification-diff-patch', activeDiff.data.diff);
        else child(diffBox, 'p', 'feature-meta-text', 'No file changes between the base and candidate commit.');
        if (activeDiff.data.truncated) child(diffBox, 'p', 'feature-meta-text', 'Diff truncated to 64 KB.');
      }
    }
  }

  if (run.bugs?.length) {
    child(wrap, 'h4', 'execution-subheading', 'Bugs and retest history');
    const list = child(wrap, 'ul', 'verification-list');
    for (const bug of run.bugs) renderBugCard(list, bug);
  }

  if (run.checkResults?.length) {
    child(wrap, 'h4', 'execution-subheading', 'Project check results');
    const list = child(wrap, 'ul', 'verification-list');
    for (const item of [...run.checkResults].reverse()) renderCheckResultCard(list, item, run.candidateCommit, feature.scopeRevision);
  }

  if (run.criterionResults?.length) {
    child(wrap, 'h4', 'execution-subheading', 'Verification results');
    const list = child(wrap, 'ul', 'verification-list');
    for (const item of [...run.criterionResults].reverse()) renderCriterionResultCard(list, item, run.candidateCommit, feature.scopeRevision);
  }

  if (run.testPlan?.length) {
    child(wrap, 'h4', 'execution-subheading', 'Test plan');
    const list = child(wrap, 'ul', 'feature-criteria execution-test-plan');
    for (const item of run.testPlan) {
      const row = child(list, 'li', '');
      child(row, 'span', 'feature-criterion-id', item.criterionId);
      child(row, 'span', '', item.check);
    }
  }
  if (!tasks.length && run.status === 'planning') child(wrap, 'p', 'feature-empty', 'Tasks appear under Tasks once the planner finishes.');
}

function prStateLabel(value) {
  return value ? String(value).toLowerCase().replaceAll('_', ' ') : '';
}

function prCheckPillClass(state) {
  const s = String(state || '').toUpperCase();
  if (['SUCCESS', 'COMPLETED', 'NEUTRAL', 'SKIPPED'].includes(s)) return 'task-pill is-ok';
  if (['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'CANCELLED', 'STALE', 'ERROR'].includes(s)) return 'task-pill is-warn';
  return 'task-pill is-info';
}

function renderDeliverySection(parent, feature, callbacks) {
  const delivery = feature.delivery || {};
  const pr = delivery.pullRequest || null;
  const releases = delivery.releases || [];
  const outcomes = delivery.outcomes || [];
  const dStatus = featureDeliveryStatus(feature);
  const wrap = section(parent, 'Delivery & outcomes');
  wrap.classList.add('delivery-section');

  const statusPills = child(wrap, 'div', 'task-row-meta');
  const dCls = dStatus === 'released' ? 'task-pill is-ok' : dStatus === 'awaiting-delivery' ? 'task-pill is-accent' : dStatus === 'pr-closed' ? 'task-pill is-warn' : 'task-pill is-info';
  if (dStatus) child(statusPills, 'span', dCls, DELIVERY_STATUS_LABELS[dStatus] || dStatus);
  if (pr?.needsReverify) child(statusPills, 'span', 'task-pill is-warn', 'Needs re-verification');
  if (feature.execution?.candidateCommit) child(statusPills, 'span', 'feature-meta-text', `Tested commit ${shortCommit(feature.execution.candidateCommit)}`);

  // Pull request block
  child(wrap, 'h4', 'execution-subheading', 'Pull request');
  const prBox = child(wrap, 'div', 'delivery-card');
  if (!pr) {
    child(prBox, 'p', 'feature-meta-text', 'No pull request linked yet. Open a PR from the verified worktree or link an existing GitHub pull request.');
    const prActions = child(prBox, 'div', 'feature-decision-actions');
    if (feature.execution?.worktree?.path && feature.stage === 'ready' && callbacks?.openFeaturePr) {
      button(prActions, 'send-button', 'Open PR', () => callbacks.openFeaturePr(feature));
    }
    if (callbacks?.linkFeaturePr) {
      const form = child(prBox, 'form', 'tasks-quick-add delivery-inline-form');
      const input = child(form, 'input');
      input.type = 'url';
      input.placeholder = 'https://github.com/owner/repo/pull/123';
      input.setAttribute('aria-label', 'GitHub pull request URL');
      const submit = child(form, 'button', 'secondary-button', 'Link PR');
      submit.type = 'submit';
      form.onsubmit = event => {
        event.preventDefault();
        const url = input.value.trim();
        if (!url) return;
        callbacks.linkFeaturePr(feature, url);
        input.value = '';
      };
    }
  } else {
    const prHead = child(prBox, 'div', 'task-row-meta');
    const link = child(prHead, 'a', 'feature-source-url', `PR #${pr.number || ''}`);
    link.href = pr.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (pr.status?.prState) {
      const pCls = pr.status.prState === 'MERGED' ? 'task-pill is-accent' : pr.status.prState === 'CLOSED' ? 'task-pill is-warn' : 'task-pill is-info';
      child(prHead, 'span', pCls, prStateLabel(pr.status.prState));
    }
    if (pr.status?.reviewDecision) {
      const rCls = pr.status.reviewDecision === 'APPROVED' ? 'task-pill is-ok' : pr.status.reviewDecision === 'CHANGES_REQUESTED' ? 'task-pill is-warn' : 'task-pill';
      child(prHead, 'span', rCls, prStateLabel(pr.status.reviewDecision));
    }
    if (pr.status?.headSha) child(prHead, 'code', 'feature-repo-path', shortCommit(pr.status.headSha));
    if (pr.status?.refreshedAt) child(prHead, 'span', 'feature-meta-text', `Updated ${shortDate(pr.status.refreshedAt)}`);

    if (pr.status?.title) child(prBox, 'p', 'execution-question-text', pr.status.title);
    if (dStatus === 'awaiting-delivery') {
      child(prBox, 'p', 'feature-status-text delivery-awaiting', 'Pull request merged — awaiting delivery. Record the release once the artifact reaches its target environment.');
    }
    if (pr.needsReverify) {
      child(prBox, 'p', 'feature-warning', `PR head ${shortCommit(pr.headCommit)} differs from tested commit ${shortCommit(pr.testedCommit)}. Pull the branch and re-verify before release.`);
    }
    const prActions = child(prBox, 'div', 'feature-decision-actions');
    if (callbacks?.refreshFeaturePr) button(prActions, 'secondary-button is-compact', 'Refresh PR status', () => callbacks.refreshFeaturePr(feature));
    if (callbacks?.reverifyFeature && feature.stage !== 'released' && pr.status?.prState !== 'MERGED') {
      button(prActions, 'secondary-button is-compact', 'Re-verify commit', () => callbacks.reverifyFeature(feature));
    }

    if (pr.status?.checks?.length) {
      const checksList = child(prBox, 'ul', 'delivery-sublist');
      for (const check of pr.status.checks) {
        const li = child(checksList, 'li', 'delivery-check-row');
        child(li, 'span', prCheckPillClass(check.state), prStateLabel(check.state));
        const label = [check.workflow, check.name].filter(Boolean).join(' / ');
        if (check.url) {
          const anchor = child(li, 'a', 'feature-source-url', label);
          anchor.href = check.url;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
        } else child(li, 'span', 'feature-text', label);
      }
    } else if (pr.status) {
      child(prBox, 'p', 'feature-meta-text', 'No CI checks reported yet.');
    }

    if (pr.status?.feedback?.length) {
      const feedbackList = child(prBox, 'ul', 'delivery-sublist');
      for (const item of pr.status.feedback.slice(0, 10)) {
        const li = child(feedbackList, 'li', 'delivery-feedback-row');
        const meta = [item.kind, item.author, prStateLabel(item.state)].filter(Boolean).join(' · ');
        const loc = item.path ? `${item.path}${item.line ? `:${item.line}` : ''}` : '';
        child(li, 'span', 'feature-meta-text', loc ? `${meta} · ${loc}` : meta);
        if (item.body) child(li, 'p', 'feature-text', item.body.slice(0, 400));
      }
    }
  }

  // Releases block
  child(wrap, 'h4', 'execution-subheading', 'Releases');
  const relBox = child(wrap, 'div', 'delivery-card');
  if (releases.length) {
    const list = child(relBox, 'ul', 'verification-list');
    for (const rel of [...releases].reverse()) {
      const li = child(list, 'li', 'verification-item');
      const head = child(li, 'div', 'task-row-meta');
      child(head, 'span', 'task-pill is-ok', rel.environment);
      child(head, 'code', 'feature-repo-path', rel.artifact);
      if (rel.commit) child(head, 'span', 'feature-meta-text', shortCommit(rel.commit));
      child(head, 'span', 'feature-meta-text', `${rel.source === 'delivery-system' ? 'Delivery system' : 'Recorded by you'} · ${shortDate(rel.releasedAt || rel.recordedAt)}`);
      if (rel.url) {
        const anchor = child(li, 'a', 'feature-source-url', rel.url);
        anchor.href = rel.url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
      }
      if (rel.notes) child(li, 'p', 'feature-text', rel.notes);
    }
  } else {
    child(relBox, 'p', 'feature-meta-text', 'Not released yet. Convoke records Released when your delivery system reports an artifact and environment, or when you record it below.');
  }
  if (['ready', 'released'].includes(feature.stage) && callbacks?.recordRelease) {
    const form = child(relBox, 'form', 'delivery-form');
    const row = child(form, 'div', 'task-editor-grid');
    const artField = child(row, 'label', 'task-editor-field');
    child(artField, 'span', '', 'Artifact');
    const artInput = child(artField, 'input');
    artInput.type = 'text';
    artInput.maxLength = 300;
    artInput.placeholder = 'v1.4.0 or build-42';
    const envField = child(row, 'label', 'task-editor-field');
    child(envField, 'span', '', 'Environment');
    const envInput = child(envField, 'input');
    envInput.type = 'text';
    envInput.maxLength = 120;
    envInput.placeholder = 'production';
    const urlField = child(row, 'label', 'task-editor-field');
    child(urlField, 'span', '', 'Release URL (optional)');
    const urlInput = child(urlField, 'input');
    urlInput.type = 'url';
    urlInput.placeholder = 'https://github.com/owner/repo/releases/tag/v1.4.0';
    const noteField = child(row, 'label', 'task-editor-field');
    child(noteField, 'span', '', 'Notes (optional)');
    const noteInput = child(noteField, 'input');
    noteInput.type = 'text';
    noteInput.maxLength = 1000;
    noteInput.placeholder = 'Rollout details';
    const actions = child(form, 'div', 'task-editor-actions');
    const submit = child(actions, 'button', 'send-button is-compact', 'Record release');
    submit.type = 'submit';
    form.onsubmit = event => {
      event.preventDefault();
      const artifact = artInput.value.trim();
      const environment = envInput.value.trim();
      if (!artifact || !environment) return;
      callbacks.recordRelease(feature, {
        artifact,
        environment,
        ...(urlInput.value.trim() ? { url: urlInput.value.trim() } : {}),
        ...(noteInput.value.trim() ? { notes: noteInput.value.trim() } : {}),
      });
      artInput.value = '';
      envInput.value = '';
      urlInput.value = '';
      noteInput.value = '';
    };
  }

  // Post-release outcomes block
  if (feature.stage === 'released' || outcomes.length) {
    child(wrap, 'h4', 'execution-subheading', 'Post-release outcomes');
    const outBox = child(wrap, 'div', 'delivery-card');
    if (feature.successMeasure) {
      child(outBox, 'p', 'feature-meta-text', `Success measure: ${feature.successMeasure}`);
    }
    if (outcomes.length) {
      const list = child(outBox, 'ul', 'verification-list');
      for (const item of [...outcomes].reverse()) {
        const li = child(list, 'li', 'verification-item');
        const head = child(li, 'div', 'task-row-meta');
        const vCls = item.verdict === 'met' ? 'task-pill is-ok' : item.verdict === 'missed' ? 'task-pill is-warn' : 'task-pill is-info';
        child(head, 'span', vCls, OUTCOME_VERDICT_LABELS[item.verdict] || item.verdict);
        child(head, 'span', 'task-pill', item.kind === 'measurement' ? 'Measurement' : 'Observation');
        if (item.metric || item.value) child(head, 'code', 'feature-repo-path', [item.metric, item.value].filter(Boolean).join(': '));
        child(head, 'span', 'feature-meta-text', shortDate(item.observedAt || item.recordedAt));
        child(li, 'p', 'feature-text', item.summary);
      }
    } else {
      child(outBox, 'p', 'feature-meta-text', 'No outcomes recorded yet. Measurements and observations you attach here feed into later discovery scans.');
    }
    if (feature.stage === 'released' && callbacks?.recordOutcome) {
      const form = child(outBox, 'form', 'delivery-form');
      const row = child(form, 'div', 'task-editor-grid');
      const kindField = child(row, 'label', 'task-editor-field');
      child(kindField, 'span', '', 'Type');
      const kindSelect = child(kindField, 'select');
      child(kindSelect, 'option', '', 'Owner observation').value = 'observation';
      child(kindSelect, 'option', '', 'Measurement').value = 'measurement';
      const verdictField = child(row, 'label', 'task-editor-field');
      child(verdictField, 'span', '', 'Against success measure');
      const verdictSelect = child(verdictField, 'select');
      for (const [val, label] of Object.entries(OUTCOME_VERDICT_LABELS)) child(verdictSelect, 'option', '', label).value = val;
      verdictSelect.value = 'mixed';
      const metricField = child(row, 'label', 'task-editor-field');
      child(metricField, 'span', '', 'Metric (optional)');
      const metricInput = child(metricField, 'input');
      metricInput.type = 'text';
      metricInput.maxLength = 200;
      metricInput.placeholder = 'Resume click rate';
      const valueField = child(row, 'label', 'task-editor-field');
      child(valueField, 'span', '', 'Value (optional)');
      const valueInput = child(valueField, 'input');
      valueInput.type = 'text';
      valueInput.maxLength = 200;
      valueInput.placeholder = '42% (target 60%)';
      const summaryField = child(row, 'label', 'task-editor-field execution-checks-field');
      child(summaryField, 'span', '', 'Observation or result');
      const summaryInput = child(summaryField, 'textarea');
      summaryInput.rows = 2;
      summaryInput.maxLength = 2000;
      summaryInput.placeholder = 'What happened after release, and what follow-up is needed?';
      const actions = child(form, 'div', 'task-editor-actions');
      const submit = child(actions, 'button', 'send-button is-compact', 'Record outcome');
      submit.type = 'submit';
      form.onsubmit = event => {
        event.preventDefault();
        const summary = summaryInput.value.trim();
        if (!summary) return;
        callbacks.recordOutcome(feature, {
          kind: kindSelect.value,
          verdict: verdictSelect.value,
          ...(metricInput.value.trim() ? { metric: metricInput.value.trim() } : {}),
          ...(valueInput.value.trim() ? { value: valueInput.value.trim() } : {}),
          summary,
        });
        metricInput.value = '';
        valueInput.value = '';
        summaryInput.value = '';
      };
    }
  }
}

// ─── Proposal Inbox ─────────────────────────────────────────────────────────

export function renderProposalInbox(container, { state, folder, filter = 'proposed', composing = false, draft = null, folderChats = [], repositories = [], discovery = null, callbacks }) {
  container.replaceChildren();
  if (!folder) return;
  const activeFilter = INBOX_FILTERS.includes(filter) ? filter : 'proposed';
  const counts = featureCounts(state, folder.id);

  if (discovery) renderDiscoveryPanel(container, { state, folder, ...discovery, repositories, chatCount: folderChats.length, callbacks });

  const toolbar = child(container, 'div', 'feature-toolbar');
  const filters = child(toolbar, 'div', 'tasks-view-toggle');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', 'Show proposals');
  for (const value of INBOX_FILTERS) {
    const label = { proposed: 'Waiting', deferred: 'Deferred', declined: 'Declined' }[value];
    const btn = button(filters, '', `${label} (${counts[value]})`, () => callbacks.setFilter(value));
    btn.setAttribute('aria-pressed', String(value === activeFilter));
  }
  if (!composing) button(toolbar, 'send-button', '+ New proposal', () => callbacks.toggleCompose(true));

  if (composing) {
    const card = child(container, 'section', 'feature-card is-composing');
    child(card, 'h2', 'feature-card-heading', 'New proposal');
    renderFeatureForm(card, {
      values: draft || featureFormValues(),
      folderChats,
      repositories,
      submitLabel: 'Add to inbox',
      onChange: values => callbacks.draftChanged(values),
      onSubmit: payload => callbacks.createFeature(payload),
      onCancel: () => callbacks.toggleCompose(false),
    });
  }

  const items = folderFeatures(state, folder.id)
    .filter(feature => feature.decision === activeFilter)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  if (!items.length) {
    const empty = {
      proposed: `No proposals are waiting. Add one, discover opportunities, or ask an agent in a ${folder.name} chat to propose a feature.`,
      deferred: 'Nothing deferred. Deferred proposals wait here until you accept or reopen them.',
      declined: 'Nothing declined.',
    }[activeFilter];
    child(container, 'p', 'tasks-empty empty-state', empty);
    return;
  }

  const list = child(container, 'div', 'tasks-list');
  for (const feature of items) {
    const card = child(list, 'article', `task-row feature-row is-${feature.decision}`);
    const top = child(card, 'div', 'task-row-top');
    top.onclick = () => callbacks.openFeature(feature.id);
    const main = child(top, 'div', 'task-row-main');
    const titleBtn = child(main, 'button', 'feature-title-link', feature.title);
    titleBtn.type = 'button';
    titleBtn.onclick = event => {
      event.stopPropagation();
      callbacks.openFeature(feature.id);
    };
    if (feature.problem) child(main, 'p', 'task-row-notes', feature.problem);
    const meta = child(main, 'div', 'task-row-meta');
    metaPills(meta, feature, state);
    child(meta, 'span', 'feature-meta-text', `${actorLabel(feature.proposedBy)} · ${shortDate(feature.createdAt)}`);
    const actions = child(top, 'div', 'task-row-actions feature-row-actions');
    decisionButtons(actions, feature, callbacks, { compact: true });
    duplicatePrompt(card, feature, state, callbacks);
  }
}

// ─── Roadmap ────────────────────────────────────────────────────────────────

// Rows that changed place glide from where they were, however the order was changed.
function settleRows(list, before) {
  if (!before.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const row of list.children) {
    const from = before.get(row.dataset.featureId);
    const delta = from === undefined ? 0 : from - row.getBoundingClientRect().top;
    if (delta) row.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: 200, easing: 'cubic-bezier(.42, 0, .58, 1)' });
  }
}

export function renderRoadmap(container, { state, folder, execution = null, callbacks }) {
  const before = new Map([...container.querySelectorAll('.roadmap-row')]
    .map(row => [row.dataset.featureId, row.getBoundingClientRect()])
    .filter(([, box]) => box.height)
    .map(([id, box]) => [id, box.top]));
  container.replaceChildren();
  if (!folder) return;
  if (execution) renderExecutionPanel(container, { state, folder, ...execution, callbacks });
  const order = roadmapOrder(state, folder.id);
  const features = order.map(id => (state?.features || []).find(feature => feature.id === id)).filter(Boolean);
  const counts = featureCounts(state, folder.id);
  const activeId = features.find(feature => ACTIVE_RUN.has(feature.execution?.status))?.id;
  const nextId = features.find(feature => feature.id !== activeId && feature.stage === 'queued' && !needsApproval(feature))?.id;
  const focusId = activeId || nextId;

  const intro = child(container, 'div', 'feature-toolbar');
  child(intro, 'p', 'feature-intro', features.length
    ? 'Accepted features in priority order. The first queued one is built next. Drag a feature or use its arrows to change the order.'
    : 'No accepted features yet.');
  if (counts.proposed) button(intro, 'secondary-button', `Review ${counts.proposed} proposal${counts.proposed === 1 ? '' : 's'}`, () => callbacks.openView('proposals'));
  if (!features.length) return;

  const list = child(container, 'ol', 'roadmap-list');
  let dragId = null;
  const clearDrop = () => {
    list.classList.remove('is-dropping');
    for (const row of list.children) row.style.translate = row.style.transitionDelay = '';
  };
  // The gap the pointer is nearest, from layout positions: leaning rows must not move the target.
  const gapAt = y => {
    const top = list.getBoundingClientRect().top;
    const gap = [...list.children].findIndex(row => y < top + row.offsetTop + row.offsetHeight / 2);
    return gap < 0 ? list.children.length : gap;
  };
  // A line marks the gap, and the rows on both sides lean away from it, the nearest first and furthest.
  const showDrop = gap => {
    const from = features.findIndex(feature => feature.id === dragId);
    if (gap === from || gap === from + 1) { clearDrop(); return; }
    const rows = [...list.children];
    const above = rows[gap - 1];
    const below = rows[gap];
    const y = !above ? -4 : !below ? above.offsetTop + above.offsetHeight + 4 : (above.offsetTop + above.offsetHeight + below.offsetTop) / 2;
    list.style.setProperty('--drop-y', `${y - 1}px`);
    list.classList.add('is-dropping');
    rows.forEach((row, index) => {
      const distance = index < gap ? gap - 1 - index : index - gap;
      row.style.translate = index === from ? '' : `0 ${((index < gap ? -8 : 8) * 0.7 ** distance).toFixed(1)}px`;
      row.style.transitionDelay = `${Math.min(distance, 6) * 24}ms`;
    });
  };
  list.ondragover = event => {
    if (!dragId) return;
    event.preventDefault();
    showDrop(gapAt(event.clientY));
  };
  list.ondragleave = event => { if (!list.contains(event.relatedTarget)) clearDrop(); };
  list.ondrop = event => {
    event.preventDefault();
    const moving = dragId;
    const gap = gapAt(event.clientY);
    clearDrop();
    if (!moving) return;
    const without = order.filter(id => id !== moving);
    const nextId = features.slice(gap).find(feature => feature.id !== moving)?.id;
    const next = moveInOrder(order, moving, nextId ? without.indexOf(nextId) : without.length);
    if (next.join() !== order.join()) callbacks.reorder(next, moving);
  };
  features.forEach((feature, index) => {
    const row = child(list, 'li', `task-row roadmap-row${feature.id === focusId ? ' is-next' : ''}`);
    row.draggable = true;
    row.dataset.featureId = feature.id;
    row.ondragstart = event => {
      dragId = feature.id;
      row.classList.add('is-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', feature.id);
    };
    row.ondragend = () => {
      dragId = null;
      row.classList.remove('is-dragging');
      clearDrop();
    };

    const top = child(row, 'div', 'task-row-top');
    top.onclick = () => callbacks.openFeature(feature.id);
    const rank = child(top, 'span', 'roadmap-rank', String(index + 1));
    rank.setAttribute('aria-label', `Priority ${index + 1}`);
    const main = child(top, 'div', 'task-row-main');
    const titleBtn = child(main, 'button', 'feature-title-link', feature.title);
    titleBtn.type = 'button';
    titleBtn.onclick = event => {
      event.stopPropagation();
      callbacks.openFeature(feature.id);
    };
    if (feature.scope) child(main, 'p', 'task-row-notes', feature.scope);
    const meta = child(main, 'div', 'task-row-meta');
    const run = feature.execution;
    if (feature.id === activeId) child(meta, 'span', 'task-pill is-accent', 'Active');
    else if (feature.id === nextId) child(meta, 'span', 'task-pill is-accent', 'Next');
    child(meta, 'span', feature.stage === 'released' ? 'task-pill is-ok' : 'task-pill is-info', STAGE_LABELS[feature.stage] || 'Queued');
    if (featureDeliveryStatus(feature) === 'awaiting-delivery') child(meta, 'span', 'task-pill is-accent', 'Awaiting delivery');
    if (['question', 'blocked'].includes(run?.status)) child(meta, 'span', 'task-pill is-warn', EXECUTION_STEP_LABELS[run.status]);
    metaPills(meta, feature, state);

    const controls = child(top, 'div', 'task-row-actions roadmap-controls');
    const up = button(controls, 'icon-button roadmap-move', '↑', () => callbacks.reorder(moveInOrder(order, feature.id, index - 1), feature.id));
    up.disabled = index === 0;
    up.setAttribute('aria-label', `Move ${feature.title} up`);
    up.title = 'Move up';
    const down = button(controls, 'icon-button roadmap-move', '↓', () => callbacks.reorder(moveInOrder(order, feature.id, index + 1), feature.id));
    down.disabled = index === features.length - 1;
    down.setAttribute('aria-label', `Move ${feature.title} down`);
    down.title = 'Move down';
    if (index > 0) {
      const top1 = button(controls, 'secondary-button is-compact', 'Top', () => callbacks.reorder(moveInOrder(order, feature.id, 0), feature.id));
      top1.setAttribute('aria-label', `Move ${feature.title} to the top`);
    }
    if (needsApproval(feature)) button(controls, 'send-button is-compact', `Approve r${feature.scopeRevision}`, () => callbacks.decide(feature, 'accept'));
    button(controls, 'secondary-button is-compact', 'Defer', () => callbacks.decide(feature, 'defer'));
  });
  settleRows(list, before);
}

// ─── Feature Detail ─────────────────────────────────────────────────────────

function section(parent, heading, { empty = '' } = {}) {
  const wrap = child(parent, 'section', 'feature-section');
  child(wrap, 'h3', 'feature-section-title', heading);
  if (empty) child(wrap, 'p', 'feature-empty', empty);
  return wrap;
}

function textSection(parent, heading, text, empty) {
  const wrap = section(parent, heading, { empty: text ? '' : empty });
  if (text) child(wrap, 'p', 'feature-text', text);
  return wrap;
}

export function renderFeatureDetail(container, { state, folder, feature, editing = false, draft = null, diffState = null, folderChats = [], repositories = [], callbacks }) {
  container.replaceChildren();
  if (!folder) return;
  if (!feature || feature.folderId !== folder.id) {
    child(container, 'p', 'tasks-empty empty-state', 'This feature no longer exists.');
    button(container, 'secondary-button', '← Proposals', () => callbacks.openView('proposals'));
    return;
  }
  const order = roadmapOrder(state, folder.id);
  const rank = order.indexOf(feature.id) + 1;
  const back = feature.decision === 'accepted' ? 'roadmap' : 'proposals';

  const nav = child(container, 'div', 'feature-detail-nav');
  button(nav, 'secondary-button is-compact', back === 'roadmap' ? '← Roadmap' : '← Proposals', () => callbacks.openView(back));

  const card = child(container, 'article', 'feature-card feature-detail');
  const head = child(card, 'header', 'feature-detail-head');
  const titleWrap = child(head, 'div', 'feature-detail-title');
  child(titleWrap, 'h2', '', feature.title);
  const pills = child(titleWrap, 'div', 'task-row-meta');
  pills.append(decisionPill(feature, rank));
  if (feature.decision === 'accepted') child(pills, 'span', feature.stage === 'released' ? 'task-pill is-ok' : 'task-pill is-info', STAGE_LABELS[feature.stage] || 'Queued');
  if (featureDeliveryStatus(feature) === 'awaiting-delivery') child(pills, 'span', 'task-pill is-accent', 'Awaiting delivery');
  child(pills, 'span', 'task-pill', `Revision ${feature.scopeRevision}`);
  if (feature.effort) child(pills, 'span', 'task-pill', `${EFFORT_LABELS[feature.effort]} effort`);
  child(pills, 'span', 'feature-meta-text', `Proposed by ${actorLabel(feature.proposedBy).replace(/^You$/, 'you')} · ${shortDate(feature.createdAt)}`);
  if (!editing) button(head, 'secondary-button', 'Edit', () => callbacks.startEdit(feature));

  if (editing) {
    renderFeatureForm(card, {
      values: draft || featureFormValues(feature),
      folderChats,
      repositories,
      submitLabel: feature.decision === 'accepted' ? 'Save revision' : 'Save',
      onChange: values => callbacks.draftChanged(values),
      onSubmit: payload => callbacks.editFeature(feature, payload),
      onCancel: () => callbacks.cancelEdit(),
    });
    if (feature.decision === 'accepted') {
      child(card, 'p', 'feature-hint', 'Changing the scope, exclusions, criteria, success measure, or repository starts a new revision. Saving it approves that revision.');
    }
    return;
  }

  const decisions = child(card, 'div', 'feature-decision-bar');
  if (needsApproval(feature)) {
    child(decisions, 'p', 'feature-warning', `Revision ${feature.scopeRevision} changed the approved scope (revision ${feature.approval?.scopeRevision ?? '—'}). Work continues only after you approve it.`);
  } else if (feature.decision === 'accepted') {
    child(decisions, 'p', 'feature-status-text', `Accepted revision ${feature.approval?.scopeRevision ?? feature.scopeRevision}${feature.approval?.at ? ` on ${shortDate(feature.approval.at)}` : ''}. ${rank ? `#${rank} on the roadmap.` : ''}`);
  } else if (feature.decision === 'proposed') {
    const blockers = acceptBlockers(feature);
    child(decisions, 'p', 'feature-status-text', blockers.length ? `Before you can accept it: ${blockers.join(' ')}` : 'Waiting for your decision. Accepting adds it to the end of the roadmap.');
  } else if (feature.mergedInto) {
    const target = (state?.features || []).find(item => item.id === feature.mergedInto);
    const text = child(decisions, 'p', 'feature-status-text', `Merged${feature.decidedAt ? ` on ${shortDate(feature.decidedAt)}` : ''} into `);
    const link = child(text, 'button', 'feature-title-link', `“${target?.title || 'another feature'}”`);
    link.type = 'button';
    link.disabled = !target;
    link.onclick = () => target && callbacks.openFeature(target.id);
    text.append('. Its evidence was copied there.');
  } else {
    const since = evidenceSinceDecision(feature);
    child(decisions, 'p', since ? 'feature-warning' : 'feature-status-text', `${DECISION_LABELS[feature.decision]}${feature.decidedAt ? ` on ${shortDate(feature.decidedAt)}` : ''}.${since ? ` Discovery found ${plural(since, 'new observation')} since then.` : ''}`);
  }
  const decisionActionsWrap = child(decisions, 'div', 'feature-decision-actions');
  decisionButtons(decisionActionsWrap, feature, callbacks);
  duplicatePrompt(card, feature, state, callbacks, { detail: true });

  const body = child(card, 'div', 'feature-detail-body');
  if (feature.execution) renderExecutionSection(body, feature, state, callbacks, { diffState });
  if (['ready', 'released'].includes(feature.stage) || feature.delivery) renderDeliverySection(body, feature, callbacks);
  textSection(body, 'Problem', feature.problem, 'Not described yet.');
  textSection(body, 'Affected users', feature.affectedUsers, 'Not specified.');
  textSection(body, 'Proposed scope', feature.scope, 'Not described yet. Accepting requires a scope.');
  textSection(body, 'Out of scope', feature.exclusions, 'Nothing excluded.');

  const criteria = section(body, 'Acceptance criteria', { empty: feature.criteria?.length ? '' : 'None yet. Accepting requires at least one.' });
  if (feature.criteria?.length) {
    const run = feature.execution;
    const currentResults = run?.candidateCommit
      ? (run.criterionResults || []).filter(entry => entry.commit === run.candidateCommit && entry.scopeRevision === feature.scopeRevision)
      : [];
    const list = child(criteria, 'ol', 'feature-criteria');
    for (const item of feature.criteria) {
      const row = child(list, 'li', '');
      child(row, 'span', 'feature-criterion-id', item.id);
      child(row, 'span', '', item.text);
      const latest = currentResults.findLast(entry => entry.criterionId === item.id);
      if (latest) child(row, 'span', statusPillClass(latest.status), CHECK_STATUS_LABELS[latest.status] || latest.status);
    }
  }

  textSection(body, 'Success measure', feature.successMeasure, 'Not specified.');

  const repo = section(body, 'Repository', { empty: feature.repository?.path ? '' : 'Not chosen. Pick the repository this feature will be built in before work starts.' });
  if (feature.repository?.path) child(repo, 'code', 'feature-repo-path', feature.repository.path);

  const sources = section(body, 'Sources', { empty: feature.sources?.length ? '' : feature.hypothesis ? 'Hypothesis: no observation supports this yet.' : 'No linked evidence.' });
  if (feature.sources?.length) {
    const list = child(sources, 'ul', 'feature-sources');
    for (const source of feature.sources) {
      const row = child(list, 'li', 'feature-source');
      const chat = (source.kind === 'conversation' || source.kind === 'message') && !source.removedAt
        ? (state?.conversations || []).find(item => item.id === source.conversationId)
        : null;
      if (chat) {
        const link = child(row, 'button', 'task-chat-link', `Chat: ${chat.title}`);
        link.type = 'button';
        link.onclick = () => callbacks.openChat(chat.id);
      } else if (source.kind === 'url') {
        const link = child(row, 'a', 'feature-source-url', source.label || source.url);
        link.href = source.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      } else if (source.kind === 'conversation' || source.kind === 'message') {
        child(row, 'span', 'feature-source-label', `${source.label || 'Chat'} (chat deleted)`);
      } else if (source.kind === 'file') {
        child(row, 'span', 'feature-source-label', `File: ${source.label || source.path}`).title = source.repository || '';
      } else if (source.kind === 'outcome') {
        const shipped = source.featureId ? (state?.features || []).find(item => item.id === source.featureId) : null;
        if (shipped && callbacks?.openFeature) {
          const link = child(row, 'button', 'task-chat-link', `Shipped feature: ${shipped.title}`);
          link.type = 'button';
          link.onclick = () => callbacks.openFeature(shipped.id);
        } else {
          child(row, 'span', 'feature-source-label', `Shipped feature: ${source.featureTitle || source.label || 'Outcome'}`);
        }
      } else {
        child(row, 'span', 'feature-source-label', source.label);
      }
      if (source.excerpt) child(row, 'blockquote', 'feature-source-excerpt', source.excerpt);
    }
  }

  if (feature.decision === 'accepted') {
    const tasks = (state?.projectTasks || []).filter(task => task.featureId === feature.id);
    const taskSection = section(body, 'Tasks', { empty: tasks.length ? '' : 'No implementation tasks yet.' });
    if (tasks.length) {
      const list = child(taskSection, 'ul', 'feature-tasks');
      for (const task of tasks) {
        const row = child(list, 'li', 'feature-task');
        const statusCls = { done: 'task-pill is-ok', running: 'task-pill is-info', needs_you: 'task-pill is-warn' }[task.status] || 'task-pill';
        child(row, 'span', statusCls, TASK_STATUS_LABELS[task.status] || 'Queued');
        const link = child(row, 'button', 'feature-title-link', task.title);
        link.type = 'button';
        link.onclick = () => callbacks.openTask(task.id);
        for (const id of task.criteria || []) child(row, 'span', 'feature-criterion-id', id);
        if (task.commit) child(row, 'code', 'feature-meta-text', shortCommit(task.commit));
      }
    }
    const add = child(taskSection, 'form', 'tasks-quick-add feature-task-add');
    const input = child(add, 'input');
    input.type = 'text';
    input.maxLength = 240;
    input.placeholder = 'Add an implementation task for this feature…';
    input.setAttribute('aria-label', `Add a task for ${feature.title}`);
    const submit = child(add, 'button', 'send-button', 'Add task');
    submit.type = 'submit';
    add.onsubmit = event => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      callbacks.addTask(feature, title);
      input.value = '';
    };
  }

  const history = section(body, 'History');
  const entries = [...(feature.history || [])].reverse();
  if (!entries.length) child(history, 'p', 'feature-empty', 'No history recorded.');
  else {
    const list = child(history, 'ol', 'feature-history');
    for (const entry of entries) {
      const row = child(list, 'li', '');
      child(row, 'span', 'feature-history-text', historyText(entry));
      child(row, 'time', 'feature-meta-text', shortDate(entry.at)).dateTime = entry.at || '';
      if (entry.note) child(row, 'blockquote', 'feature-source-excerpt', entry.note);
    }
  }
}

// ─── Chat message chips ─────────────────────────────────────────────────────

/** Shows the proposals an agent filed during a reply, linking to their Feature Detail. */
export function renderMessageFeatureProposals(container, message, { state, onOpen } = {}) {
  const items = Array.isArray(message?.featureProposals) ? message.featureProposals : [];
  if (!items.length) return null;
  const box = child(container, 'div', 'message-todo-updates message-feature-proposals');
  for (const item of items) {
    const feature = (state?.features || []).find(entry => entry.id === item.featureId);
    const row = child(box, 'div', 'message-todo-update is-applied');
    child(row, 'span', 'task-pill is-info', feature ? DECISION_LABELS[feature.decision] : 'Proposal');
    const text = child(row, 'div', 'message-todo-update-text');
    child(text, 'span', 'message-todo-update-title', feature?.title || item.title || 'Feature proposal');
    child(text, 'span', 'message-todo-update-detail', feature ? 'Filed in the Proposal Inbox for your review.' : 'This proposal was removed.');
    if (feature && onOpen) {
      const actions = child(row, 'div', 'message-todo-update-actions');
      button(actions, 'secondary-button', 'Review ↗', () => onOpen(feature));
    }
  }
  return box;
}
