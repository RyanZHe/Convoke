import { activeMessages } from './response-versions.js';

const AGENT_NAMES = {
  codex: 'Codex',
  claude: 'Claude',
  'cursor-agent': 'Cursor',
  antigravity: 'Antigravity',
};

const APPROVAL_ACTION_TEXT = {
  search: 'search the web',
  fetch: 'open a web page',
};

export const ATTENTION_PRIORITY = Object.freeze({
  approval: 100,
  terminal_blocked: 95,
  feature_question: 90,
  error: 85,
  feature_blocked: 80,
  goal_blocked: 78,
  goal_budget: 76,
  goal_paused: 74,
  feature_paused: 72,
  discuss_paused: 70,
  pr_watch_paused: 68,
  worktrees_ready: 60,
  team_message: 58,
  goal_complete: 55,
  reminder: 45,
  terminal_done: 42,
  finished: 40,
});

export const ATTENTION_FILTER_GROUP = Object.freeze({
  approval: 'approval',
  terminal_blocked: 'approval',
  feature_question: 'approval',
  feature_blocked: 'issue',
  feature_paused: 'issue',
  error: 'issue',
  goal_blocked: 'issue',
  goal_budget: 'issue',
  goal_paused: 'issue',
  discuss_paused: 'issue',
  pr_watch_paused: 'issue',
  worktrees_ready: 'finished',
  team_message: 'finished',
  goal_complete: 'finished',
  reminder: 'finished',
  terminal_done: 'finished',
  finished: 'finished',
});

export function defaultNotificationPrefs({ isDesktop = false } = {}) {
  return {
    enabled: Boolean(isDesktop),
    onlyWhenUnfocused: true,
    approvals: true,
    finished: true,
    errors: true,
    paused: true,
  };
}

export function normalizeNotificationPrefs(raw, { isDesktop = false } = {}) {
  const base = defaultNotificationPrefs({ isDesktop });
  if (!raw || typeof raw !== 'object') return base;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    onlyWhenUnfocused: typeof raw.onlyWhenUnfocused === 'boolean' ? raw.onlyWhenUnfocused : base.onlyWhenUnfocused,
    approvals: typeof raw.approvals === 'boolean' ? raw.approvals : base.approvals,
    finished: typeof raw.finished === 'boolean' ? raw.finished : base.finished,
    errors: typeof raw.errors === 'boolean' ? raw.errors : base.errors,
    paused: typeof raw.paused === 'boolean' ? raw.paused : base.paused,
  };
}

function clip(text, max = 120) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function agentDisplayName(agent) {
  if (!agent) return 'Agent';
  if (agent.subagent) return agent.runtimeName || AGENT_NAMES[agent.runtimeId] || 'Subagent';
  return agent.runtimeName || AGENT_NAMES[agent.runtimeId] || agent.runtimeId || 'Agent';
}

function messageAgentName(msg) {
  if (!msg) return '';
  if (msg.senderId === 'fusion') return 'Synthesize';
  if (msg.runtimeId) return AGENT_NAMES[msg.runtimeId] || msg.runtimeId;
  if (typeof msg.senderId === 'string' && msg.senderId.startsWith('local:')) {
    const id = msg.senderId.slice(6);
    return AGENT_NAMES[id] || id;
  }
  return '';
}

function timestampOf(value, fallback = 0) {
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toSet(keys) {
  if (!keys) return new Set();
  return keys instanceof Set ? keys : new Set(keys);
}

function toMap(entries) {
  if (!entries) return new Map();
  if (entries instanceof Map) return entries;
  return new Map(Object.entries(entries));
}

const ATTENTION_KEY = /^(?:error|goal|discuss_paused|pr_watch|worktrees|reminder|finished|terminal):[^\s]{1,400}$/;
const ATTENTION_ROOM = /^[\w-]{1,80}$/;
const FINISHED_MODES = new Set(['ask', 'compare', 'fusion', 'discuss']);

// The same key deriveAttentionItems uses, so a saved clear still matches after reload.
export function finishedAttentionKey(conversationId, entry, fallbackMessageId = '') {
  const messageId = (typeof entry?.messageId === 'string' && entry.messageId)
    || (typeof fallbackMessageId === 'string' && fallbackMessageId)
    || (entry?.finishedAt != null && entry.finishedAt !== '' ? String(entry.finishedAt) : '');
  if (typeof conversationId !== 'string' || !conversationId || !messageId) return '';
  return `finished:${conversationId}:${messageId}`;
}

function cleanFinishedEntry(entry) {
  const conversationId = typeof entry?.conversationId === 'string' && ATTENTION_ROOM.test(entry.conversationId) ? entry.conversationId : '';
  const messageId = typeof entry?.messageId === 'string' && entry.messageId.length > 0 && entry.messageId.length <= 80 && !/\s/.test(entry.messageId) ? entry.messageId : '';
  if (!conversationId || !messageId) return null;
  const finishedAt = typeof entry.finishedAt === 'number' ? entry.finishedAt : Date.parse(entry.finishedAt);
  return {
    conversationId,
    messageId,
    mode: FINISHED_MODES.has(entry.mode) ? entry.mode : 'ask',
    runtimeId: typeof entry.runtimeId === 'string' && entry.runtimeId ? entry.runtimeId.slice(0, 40) : null,
    agentName: typeof entry.agentName === 'string' && entry.agentName.trim() ? entry.agentName.trim().slice(0, 80) : 'Agent',
    snippet: typeof entry.snippet === 'string' ? entry.snippet.replace(/\s+/g, ' ').trim().slice(0, 160) : '',
    finishedAt: Number.isFinite(finishedAt) ? finishedAt : 0,
  };
}

// Keeps the last 200 clears and the unread finished runs that have not been cleared.
export function normalizeAttentionInbox(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const dismissed = [];
  const seen = new Set();
  const keys = Array.isArray(source.dismissed) ? source.dismissed : [];
  for (const key of keys) {
    if (typeof key !== 'string' || !ATTENTION_KEY.test(key) || seen.has(key)) continue;
    seen.add(key);
    dismissed.push(key);
  }
  const kept = dismissed.slice(-200);
  const cleared = new Set(kept);
  const byRoom = new Map();
  const list = Array.isArray(source.finished) ? source.finished : [];
  for (const entry of list) {
    const clean = cleanFinishedEntry(entry);
    if (!clean || cleared.has(finishedAttentionKey(clean.conversationId, clean))) continue;
    byRoom.set(clean.conversationId, clean);
  }
  return { dismissed: kept, finished: [...byRoom.values()].slice(-100) };
}

// Server copy and this browser's copy. A clear from either side stays cleared.
export function mergeAttentionInbox(saved, local) {
  const base = normalizeAttentionInbox(saved);
  const extra = normalizeAttentionInbox(local);
  return normalizeAttentionInbox({
    dismissed: [...base.dismissed, ...extra.dismissed],
    finished: [...base.finished, ...extra.finished],
  });
}

// Visible cards plus finished runs hidden behind a higher-priority card.
export function attentionClearKeys(items, finishedRooms) {
  const keys = [];
  for (const item of items || []) {
    if (item?.dismissible && typeof item.key === 'string') keys.push(item.key);
  }
  for (const [conversationId, entry] of toMap(finishedRooms)) {
    const key = finishedAttentionKey(conversationId, entry);
    if (key) keys.push(key);
  }
  return [...new Set(keys)];
}

/**
 * Derives a prioritized list of "needs you" items across all non-archived conversations
 * and live operations.
 */
export function deriveAttentionItems({ state, dismissedKeys = null, finishedRooms = null, now = Date.now() } = {}) {
  const conversations = (state?.conversations || []).filter(room => room && !room.archivedAt);
  const roomsById = new Map(conversations.map(room => [room.id, room]));
  const operations = Array.isArray(state?.operations) ? state.operations : [];
  const runningRoomIds = new Set(operations.map(op => op.conversationId));
  const dismissed = toSet(dismissedKeys);
  const finished = toMap(finishedRooms);

  const visibleMessages = activeMessages(state?.messages || []);
  const messagesByRoom = new Map();
  for (const msg of visibleMessages) {
    if (!roomsById.has(msg.conversationId)) continue;
    let bucket = messagesByRoom.get(msg.conversationId);
    if (!bucket) { bucket = []; messagesByRoom.set(msg.conversationId, bucket); }
    bucket.push(msg);
  }

  const items = [];

  // 1. Live pending approvals (highest urgency, cannot be dismissed without answering).
  for (const op of operations) {
    const room = roomsById.get(op.conversationId);
    if (!room) continue;
    for (const agent of op.agents || []) {
      for (const approval of agent.approvals || []) {
        const name = agentDisplayName(agent);
        const action = APPROVAL_ACTION_TEXT[approval.kind] || 'use a tool';
        items.push({
          key: `approval:${approval.id}`,
          kind: 'approval',
          group: 'approval',
          priority: ATTENTION_PRIORITY.approval,
          urgency: 'urgent',
          conversationId: room.id,
          roomTitle: room.title || 'Chat',
          agentName: name,
          runtimeId: agent.runtimeId || null,
          label: 'Approval needed',
          summary: `${name} wants to ${action}`,
          detail: clip(approval.detail || approval.title || '', 140),
          approvalId: approval.id,
          approvalTitle: approval.title || '',
          approvalKind: approval.kind || 'tool',
          options: Array.isArray(approval.options) ? approval.options : [],
          timestamp: timestampOf(approval.createdAt, now),
          dismissible: false,
        });
      }
    }
  }

  // 2. Per-conversation idle attention states.
  for (const room of conversations) {
    if (runningRoomIds.has(room.id)) continue;
    const msgs = messagesByRoom.get(room.id) || [];
    const lastMsg = msgs.at(-1) || null;
    const latestTs = timestampOf(lastMsg?.createdAt, timestampOf(room.updatedAt, timestampOf(room.createdAt, 0)));
    for (const reminder of msgs.filter(message => message.reminder).slice(-3)) {
      const key = 'reminder:' + room.id + ':' + reminder.id;
      if (dismissed.has(key)) continue;
      items.push({
        key, kind: 'reminder', group: 'finished', priority: ATTENTION_PRIORITY.reminder, urgency: 'success',
        conversationId: room.id, roomTitle: room.title || 'Chat', label: 'Reminder', summary: 'Scheduled reminder',
        detail: clip(reminder.body, 140), messageId: reminder.id, timestamp: timestampOf(reminder.createdAt, latestTs), dismissible: true,
      });
    }
    let hasHigherSignal = false;

    // 2a. Latest turn ended with an error (or partial comparison/synthesis failure on latest prompt).
    const lastPrompt = msgs.findLast(m => m.senderId === 'you');
    const latestErrors = lastPrompt
      ? msgs.filter(m => m.replyToId === lastPrompt.id && m.kind === 'error')
      : lastMsg?.kind === 'error' ? [lastMsg] : [];
    const trailingError = lastMsg?.kind === 'error' ? lastMsg : latestErrors.at(-1) || null;

    if (trailingError) {
      const key = `error:${room.id}:${trailingError.id}`;
      if (!dismissed.has(key)) {
        const who = messageAgentName(trailingError);
        items.push({
          key,
          kind: 'error',
          group: 'issue',
          priority: ATTENTION_PRIORITY.error,
          urgency: 'error',
          conversationId: room.id,
          roomTitle: room.title || 'Chat',
          agentName: who || 'Agent',
          runtimeId: trailingError.runtimeId || null,
          label: latestErrors.length > 1 ? `${latestErrors.length} errors` : 'Turn failed',
          summary: who ? `${who} failed` : 'Reply failed',
          detail: clip(trailingError.body || 'The last run ended with an error.', 140),
          messageId: trailingError.id,
          timestamp: timestampOf(trailingError.createdAt, latestTs),
          dismissible: true,
        });
        hasHigherSignal = true;
      }
    }

    // 2b. Active goal states needing user attention.
    const goalStatus = room.goal?.status;
    if (goalStatus && ['blocked', 'budget-limited', 'paused', 'complete'].includes(goalStatus)) {
      const kind = goalStatus === 'budget-limited' ? 'goal_budget' : `goal_${goalStatus}`;
      const key = `goal:${room.id}:${room.goal.id || 'g'}:${goalStatus}`;
      if (!dismissed.has(key)) {
        const labels = {
          goal_blocked: 'Goal blocked',
          goal_budget: 'Budget reached',
          goal_paused: 'Goal paused',
          goal_complete: 'Goal complete',
        };
        items.push({
          key,
          kind,
          group: ATTENTION_FILTER_GROUP[kind],
          priority: ATTENTION_PRIORITY[kind],
          urgency: goalStatus === 'complete' ? 'success' : 'warning',
          conversationId: room.id,
          roomTitle: room.title || 'Chat',
          agentName: 'Goal',
          runtimeId: null,
          label: labels[kind],
          summary: labels[kind],
          detail: clip(room.goal.note || room.goal.objective || '', 140),
          timestamp: latestTs,
          dismissible: true,
        });
        hasHigherSignal = true;
      }
    }

    // 2b'. A watched pull request stopped waking the agent and needs you.
    for (const link of room.pullRequests || []) {
      const watch = link.watch;
      if (!watch?.enabled || watch.status !== 'paused') continue;
      const key = `pr_watch:${room.id}:${link.id}:${watch.lastWakeAt || watch.startedAt || 'w'}`;
      if (dismissed.has(key)) continue;
      const number = String(link.url || '').split('/').filter(Boolean).at(-1) || '';
      items.push({
        key, kind: 'pr_watch_paused', group: 'issue', priority: ATTENTION_PRIORITY.pr_watch_paused, urgency: 'warning',
        conversationId: room.id, roomTitle: room.title || 'Chat', agentName: 'Pull request', runtimeId: null,
        label: 'PR watch paused', summary: `Pull request #${number} needs you`,
        detail: clip(watch.note || 'Review the pull request, then resume watching.', 140),
        timestamp: timestampOf(watch.lastWakeAt || watch.lastCheckedAt, latestTs), dismissible: true,
      });
      hasHigherSignal = true;
    }

    // 2c. Paused Discuss room (hit the 8-message agent pause limit).
    if (lastMsg?.senderId === 'system' && lastMsg.discussPaused) {
      const key = `discuss_paused:${room.id}:${lastMsg.id}`;
      if (!dismissed.has(key)) {
        items.push({
          key,
          kind: 'discuss_paused',
          group: 'issue',
          priority: ATTENTION_PRIORITY.discuss_paused,
          urgency: 'info',
          conversationId: room.id,
          roomTitle: room.title || 'Discussion',
          agentName: 'Discuss',
          runtimeId: null,
          label: 'Discussion paused',
          summary: 'Agents paused after 8 messages',
          detail: clip(lastMsg.body || 'Continue the discussion or send a new message.', 140),
          messageId: lastMsg.id,
          canContinue: true,
          timestamp: timestampOf(lastMsg.createdAt, latestTs),
          dismissible: true,
        });
        hasHigherSignal = true;
      }
    }

    // 2d. Unmerged candidate worktrees ready to inspect/merge.
    const trees = (room.worktrees || []).filter(tree => tree?.source && tree.source === room.project?.path);
    if (trees.length > 0) {
      const treeSig = trees.map(t => t.id || t.branch || t.runtimeId).sort().join(',');
      const key = `worktrees:${room.id}:${treeSig}`;
      if (!dismissed.has(key)) {
        const names = trees.map(t => AGENT_NAMES[t.runtimeId] || t.runtimeId).filter(Boolean);
        items.push({
          key,
          kind: 'worktrees_ready',
          group: 'finished',
          priority: ATTENTION_PRIORITY.worktrees_ready,
          urgency: 'info',
          conversationId: room.id,
          roomTitle: room.title || 'Chat',
          agentName: names.join(', ') || 'Worktrees',
          runtimeId: trees[0]?.runtimeId || null,
          label: `${trees.length} worktree${trees.length === 1 ? '' : 's'} ready`,
          summary: `${trees.length} candidate diff${trees.length === 1 ? '' : 's'} ready to review`,
          detail: names.length ? `Compare and merge changes from ${names.join(' & ')}` : 'Compare diffs and merge a candidate',
          openDiff: true,
          timestamp: latestTs,
          dismissible: true,
        });
        hasHigherSignal = true;
      }
    }

    // 2e. Finished background run (unread). Suppressed if the same conversation already surfaced an error/pause/goal/worktree item.
    const finishedEntry = finished.get(room.id);
    if (finishedEntry && !hasHigherSignal) {
      const key = finishedAttentionKey(room.id, finishedEntry, lastMsg?.id || '');
      const msgId = finishedEntry.messageId || lastMsg?.id || String(finishedEntry.finishedAt || '');
      if (!dismissed.has(key)) {
        const who = finishedEntry.agentName || messageAgentName(lastMsg) || 'Agent';
        const modeLabel = finishedEntry.mode === 'fusion'
          ? 'Synthesize finished'
          : finishedEntry.mode === 'compare'
            ? 'Compare finished'
            : finishedEntry.mode === 'discuss'
              ? 'Discussion reply'
              : `${who} finished`;
        items.push({
          key,
          kind: 'finished',
          group: 'finished',
          priority: ATTENTION_PRIORITY.finished,
          urgency: 'success',
          conversationId: room.id,
          roomTitle: room.title || 'Chat',
          agentName: who,
          runtimeId: finishedEntry.runtimeId || lastMsg?.runtimeId || null,
          label: 'Finished',
          summary: modeLabel,
          detail: clip(finishedEntry.snippet || lastMsg?.body || 'Ready to read', 140),
          messageId: msgId,
          timestamp: timestampOf(finishedEntry.finishedAt, latestTs),
          dismissible: true,
        });
      }
    }
  }

  // 3. Teammates' posts in shared rooms that the host has not answered yet.
  for (const room of conversations) {
    if (!room.team) continue;
    const msgs = messagesByRoom.get(room.id) || [];
    const lastHost = msgs.findLastIndex(message => message.senderId === 'you' && !message.member);
    const posts = msgs.slice(lastHost + 1).filter(message => message.member && message.teamNote);
    if (!posts.length) continue;
    const latest = posts.at(-1);
    const key = `team:${room.id}:${latest.id}`;
    if (dismissed.has(key)) continue;
    const names = [...new Set(posts.map(message => clip(message.member.name || 'A teammate', 40)))];
    const who = names.length > 2 ? `${names.slice(0, 2).join(', ')} and others` : names.join(' and ');
    items.push({
      key,
      kind: 'team_message',
      group: ATTENTION_FILTER_GROUP.team_message,
      priority: ATTENTION_PRIORITY.team_message,
      urgency: 'info',
      conversationId: room.id,
      roomTitle: room.title || 'Chat',
      agentName: who,
      runtimeId: null,
      label: 'Team message',
      summary: posts.length === 1 ? `${who} wrote in ${clip(room.title || 'a shared room', 40)}` : `${posts.length} messages from ${who}`,
      detail: clip(latest.body, 140),
      messageId: latest.id,
      timestamp: timestampOf(latest.createdAt, now),
      dismissible: true,
    });
  }

  // 4. CLI agents in Convoke terminals: a question waiting for an answer, or a finished request.
  let terminalWorking = 0;
  for (const entry of Array.isArray(state?.terminalAgents) ? state.terminalAgents : []) {
    const room = roomsById.get(entry?.conversationId);
    const agent = entry?.agent;
    if (!room || !agent || typeof entry.terminalId !== 'string') continue;
    if (agent.state === 'working') { terminalWorking++; continue; }
    if (agent.state !== 'blocked' && agent.state !== 'done') continue;
    const key = `terminal:${entry.terminalId}:${Number(agent.seq) || 0}`;
    if (dismissed.has(key)) continue;
    const name = clip(agent.name || 'Terminal agent', 40);
    const where = clip(entry.title || 'a terminal', 40) + (entry.machine?.name ? ` on ${clip(entry.machine.name, 40)}` : '');
    const blocked = agent.state === 'blocked';
    const kind = blocked ? 'terminal_blocked' : 'terminal_done';
    items.push({
      key,
      kind,
      group: ATTENTION_FILTER_GROUP[kind],
      priority: ATTENTION_PRIORITY[kind],
      urgency: blocked ? 'urgent' : 'success',
      conversationId: room.id,
      roomTitle: room.title || 'Chat',
      agentName: name,
      runtimeId: null,
      label: blocked ? 'Waiting in terminal' : 'Terminal agent done',
      summary: blocked ? `${name} needs an answer in ${where}` : `${name} finished in ${where}`,
      detail: clip(agent.detail || (blocked ? 'Open the terminal to answer.' : 'Ready for your next request.'), 140),
      terminalId: entry.terminalId,
      timestamp: timestampOf(agent.changedAt, now),
      dismissible: true,
    });
  }

  // 5. Feature runs: a product decision for the planner, a blocked run, or a project the runtime paused.
  // They stay until the owner answers or acts, so they cannot be dismissed.
  for (const feature of Array.isArray(state?.features) ? state.features : []) {
    const run = feature?.execution;
    if (!run || typeof run !== 'object') continue;
    const title = clip(feature.title || 'Feature', 80);
    const base = { featureId: feature.id, folderId: feature.folderId, roomTitle: title, runtimeId: run.policy?.runtimeId || null, dismissible: false };
    if (run.status === 'question') {
      for (const question of (Array.isArray(run.questions) ? run.questions : []).filter(item => item && !item.answer)) {
        const criterion = (feature.criteria || []).find(item => item.id === question.criterionId);
        const fromTester = question.from === 'tester';
        items.push({
          ...base,
          key: `feature-question:${feature.id}:${question.id}`,
          kind: 'feature_question',
          group: ATTENTION_FILTER_GROUP.feature_question,
          priority: ATTENTION_PRIORITY.feature_question,
          urgency: 'urgent',
          conversationId: fromTester ? (run.testerConversationId || null) : (run.plannerConversationId || null),
          agentName: fromTester ? 'Tester' : 'Planner',
          label: 'Decision needed',
          summary: clip(question.question, 160),
          detail: clip(`Options: ${(question.options || []).join(' · ')}${criterion ? ` — affects ${criterion.id}: ${criterion.text}` : ''}`, 220),
          timestamp: timestampOf(question.askedAt, now),
        });
      }
    } else if (run.status === 'blocked' && run.blocked) {
      const testBlock = ['verification', 'environment'].includes(run.blocked.kind);
      items.push({
        ...base,
        key: `feature-blocked:${feature.id}:${run.runId}`,
        kind: 'feature_blocked',
        group: ATTENTION_FILTER_GROUP.feature_blocked,
        priority: ATTENTION_PRIORITY.feature_blocked,
        urgency: 'error',
        conversationId: testBlock
          ? (run.testerConversationId || run.workerConversationId || run.plannerConversationId || null)
          : (run.workerConversationId || run.plannerConversationId || null),
        agentName: testBlock ? 'Tester' : 'Feature run',
        label: 'Feature blocked',
        summary: clip(run.blocked.reason || 'This feature run needs you.', 160),
        detail: clip(run.blocked.detail || '', 220),
        timestamp: timestampOf(run.blocked.at, now),
      });
    }
  }
  const folderNames = new Map((Array.isArray(state?.folders) ? state.folders : []).map(folder => [folder.id, folder.name]));
  for (const [folderId, settings] of Object.entries(state?.featureExecution || {})) {
    if (!settings?.enabled || settings.pause?.by !== 'system') continue;
    items.push({
      key: `feature-paused:${folderId}:${settings.revision}`,
      kind: 'feature_paused',
      group: ATTENTION_FILTER_GROUP.feature_paused,
      priority: ATTENTION_PRIORITY.feature_paused,
      urgency: 'warning',
      conversationId: null,
      featureId: null,
      folderId,
      roomTitle: clip(folderNames.get(folderId) || 'Project', 80),
      agentName: 'Feature run',
      runtimeId: settings.policy?.runtimeId || null,
      label: 'Execution paused',
      summary: clip(settings.pause.reason, 160),
      detail: 'Open the roadmap to choose another agent or resume.',
      timestamp: timestampOf(settings.pause.at, now),
      dismissible: false,
    });
  }

  items.sort((a, b) => (b.priority - a.priority) || (b.timestamp - a.timestamp));

  const counts = { total: items.length, approval: 0, issue: 0, finished: 0 };
  const byRoom = {};
  for (const item of items) {
    if (item.group === 'approval') counts.approval++;
    else if (item.group === 'issue') counts.issue++;
    else counts.finished++;
    if (item.conversationId && !byRoom[item.conversationId]) byRoom[item.conversationId] = item;
  }

  return {
    items,
    runningCount: runningRoomIds.size,
    terminalWorking,
    counts,
    byRoom,
  };
}

/**
 * Detects conversations whose live operation just finished between two snapshots.
 */
export function detectCompletedRuns(prevOperations = [], nextState = null, now = Date.now()) {
  if (!Array.isArray(prevOperations) || !prevOperations.length || !nextState) return [];
  const activeIds = new Set((nextState.operations || []).map(op => op.conversationId));
  const rooms = new Map((nextState.conversations || []).filter(r => r && !r.archivedAt).map(r => [r.id, r]));
  const visible = activeMessages(nextState.messages || []);
  const completed = [];

  for (const prev of prevOperations) {
    if (!prev?.conversationId || activeIds.has(prev.conversationId)) continue;
    if (!rooms.has(prev.conversationId)) continue;
    const roomMsgs = visible.filter(m => m.conversationId === prev.conversationId);
    const turnReplies = prev.replyToId ? roomMsgs.filter(m => m.replyToId === prev.replyToId) : [];
    const latest = turnReplies.at(-1) || roomMsgs.at(-1) || null;
    if (!latest || latest.senderId === 'you') continue;
    const failed = latest.kind === 'error';
    const discussPaused = Boolean(latest.senderId === 'system' && latest.discussPaused);
    const substantive = turnReplies.findLast(m => m.senderId !== 'you' && !['info', 'error'].includes(m.kind)) || latest;
    const agentName = messageAgentName(substantive)
      || prev.agents?.map(agentDisplayName).filter(Boolean).join(', ')
      || 'Agent';
    completed.push({
      conversationId: prev.conversationId,
      mode: prev.mode || 'ask',
      messageId: latest.id,
      runtimeId: substantive?.runtimeId || prev.agents?.[0]?.runtimeId || null,
      agentName,
      failed,
      discussPaused,
      snippet: clip(substantive?.body || latest.body || '', 140),
      finishedAt: timestampOf(latest.createdAt, now),
    });
  }
  return completed;
}

export function notificationCategoryFor(kind) {
  if (kind === 'approval' || kind === 'terminal_blocked' || kind === 'feature_question') return 'approvals';
  if (kind === 'error') return 'errors';
  if (['discuss_paused', 'pr_watch_paused', 'goal_blocked', 'goal_budget', 'goal_paused', 'feature_blocked', 'feature_paused'].includes(kind)) return 'paused';
  return 'finished';
}

export function shouldSendDesktopNotification(item, prefs, { windowFocused = true, activeRoomId = null, notifiedKeys = null } = {}) {
  if (!item || !prefs?.enabled) return false;
  const seen = toSet(notifiedKeys);
  if (seen.has(item.key)) return false;
  const category = notificationCategoryFor(item.kind);
  if (!prefs[category]) return false;
  if (prefs.onlyWhenUnfocused) {
    return !windowFocused;
  }
  return !windowFocused || activeRoomId !== item.conversationId;
}

export function formatDesktopNotification(item) {
  const room = item?.roomTitle || 'Convoke';
  const title = item?.label ? `${item.label} · ${room}` : room;
  const parts = [item?.summary, item?.detail].filter(Boolean);
  const body = clip(parts.join(' — ') || 'Needs your attention in Convoke.', 180);
  return {
    title: clip(title, 100),
    body,
    tag: item?.key || 'convoke-attention',
    conversationId: item?.conversationId || null,
  };
}
