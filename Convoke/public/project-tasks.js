// Pure DOM renderers and shared attention/dependency helpers for Project Tasks (D + B + A).
// Keeps all event binding explicit (no inline handlers or styles) to comply with strict CSP.

const MODE_LABELS = {
  ask: 'Ask',
  compare: 'Compare',
  fusion: 'Synthesize',
  discuss: 'Discuss',
  goal: '/goal',
  loop: '/loop',
};

const STATUS_LABELS = {
  queued: 'Queued',
  running: 'Running',
  needs_you: 'Needs you',
  done: 'Done',
};

const AGENT_NAMES = {
  codex: 'Codex',
  claude: 'Claude',
  'cursor-agent': 'Cursor',
  antigravity: 'Antigravity',
};

const VALID_AGENT_IDS = Object.keys(AGENT_NAMES);

export const ACTIONABLE_ATTENTION_KINDS = Object.freeze([
  'approval',
  'worktrees_ready',
  'goal_blocked',
  'goal_budget',
  'goal_paused',
  'error',
]);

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

function isCustomRecipe(recipe) {
  if (!recipe) return false;
  return Boolean(
    (recipe.mode && recipe.mode !== 'ask')
    || recipe.useWorktrees
    || (recipe.runtimeId && recipe.runtimeId !== 'auto')
    || (Array.isArray(recipe.agents) && recipe.agents.length > 0)
  );
}

/** Returns true if setting `candidateBlockerIds` on `taskId` introduces a direct or transitive cycle. */
export function hasDependencyCycle(tasks = [], taskId, candidateBlockerIds = []) {
  if (!taskId || !Array.isArray(candidateBlockerIds) || !candidateBlockerIds.length) return false;
  const byId = new Map((tasks || []).map(task => [task.id, task]));
  const stack = [...candidateBlockerIds];
  const visited = new Set();
  while (stack.length) {
    const currentId = stack.pop();
    if (currentId === taskId) return true;
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    const peer = byId.get(currentId);
    if (!peer || !Array.isArray(peer.blockedBy)) continue;
    for (const nextId of peer.blockedBy) stack.push(nextId);
  }
  return false;
}

/** Returns true if adding `candidateId` as a blocker of `taskId` would create a cycle. */
export function wouldCreateCycle(tasks = [], taskId, candidateId) {
  if (!candidateId || candidateId === taskId) return true;
  return hasDependencyCycle(tasks, taskId, [candidateId]);
}

/** Returns unfinished peer tasks that currently block `task`. */
export function unresolvedBlockers(tasks = [], task) {
  if (!task || !Array.isArray(task.blockedBy) || !task.blockedBy.length) return [];
  const byId = new Map((tasks || []).map(item => [item.id, item]));
  const blockers = [];
  for (const depId of task.blockedBy) {
    const dep = byId.get(depId);
    if (dep && dep.status !== 'done') blockers.push(dep);
  }
  return blockers;
}

/** Returns true if `task` has any unfinished blocker. */
export function isTaskBlocked(tasks = [], task) {
  return unresolvedBlockers(tasks, task).length > 0;
}

/** Derives live attention state (`status`, `kind`, `label`, `detail`, `openDiff`) for a task. */
export function deriveTaskAttention(data, task, operations = []) {
  if (!task) return { status: 'queued', kind: null, label: 'Queued', detail: '', openDiff: false };
  if (task.status === 'done') return { status: 'done', kind: null, label: 'Done', detail: '', openDiff: false };

  const conversations = data?.conversations || [];
  const messages = data?.messages || [];
  const room = task.conversationId ? conversations.find(c => c.id === task.conversationId) : null;
  const op = task.conversationId ? (operations || []).find(o => o.conversationId === task.conversationId) : null;

  if (op?.agents?.some(agent => agent.approvals?.length > 0)) {
    return { status: 'needs_you', kind: 'approval', label: 'Approval needed', detail: 'Waiting for your approval', openDiff: false };
  }

  if (op || room?.goal?.status === 'active') {
    const label = room?.goal?.status === 'active' ? `/goal · turn ${room.goal.turns || 1}` : 'Running';
    return { status: 'running', kind: 'running', label, detail: '', openDiff: false };
  }

  if (room) {
    if (room.goal?.status === 'blocked') {
      return { status: 'needs_you', kind: 'goal_blocked', label: 'Goal blocked', detail: room.goal.note || 'Goal needs your input', openDiff: false };
    }
    if (room.goal?.status === 'budget-limited') {
      return { status: 'needs_you', kind: 'goal_budget', label: 'Budget reached', detail: room.goal.note || 'Goal reached its token budget', openDiff: false };
    }
    if (room.goal?.status === 'paused') {
      return { status: 'needs_you', kind: 'goal_paused', label: 'Goal paused', detail: room.goal.note || 'Goal paused for inspection', openDiff: false };
    }

    const roomMsgs = messages.filter(m => m.conversationId === room.id);
    const lastMsg = roomMsgs.at(-1);
    if (lastMsg?.kind === 'error') {
      return { status: 'needs_you', kind: 'error', label: 'Turn failed', detail: 'Last reply ended with an error', openDiff: false };
    }

    const trees = (room.worktrees || []).filter(tree => tree.source && tree.source === room.project?.path);
    if (trees.length > 0) {
      return {
        status: 'needs_you',
        kind: 'worktrees_ready',
        label: `${trees.length} worktree${trees.length === 1 ? '' : 's'} ready`,
        detail: 'Compare diffs and merge candidate',
        openDiff: true,
      };
    }

    if (room.goal?.status === 'complete') {
      return { status: 'needs_you', kind: 'goal_complete', label: 'Goal complete', detail: 'Ready to verify and mark done', openDiff: Boolean(room.project?.path) };
    }

    const lastSubstantive = roomMsgs.findLast(m => m.kind !== 'info');
    if (lastSubstantive?.project && lastSubstantive.activity?.entries?.some(e => e.kind === 'step')) {
      return { status: 'needs_you', kind: 'diff_ready', label: 'Changes ready', detail: 'Agent worked in project folder', openDiff: true };
    }
  }

  if (task.status === 'needs_you') {
    return { status: 'needs_you', kind: 'review', label: 'Ready to review', detail: 'Reply finished', openDiff: false };
  }
  return { status: 'queued', kind: null, label: 'Queued', detail: '', openDiff: false };
}

export function taskAttention(state, task) {
  return deriveTaskAttention(state, task, state?.operations || []);
}

function messageAgentId(message) {
  if (!message) return null;
  if (message.runtimeId && VALID_AGENT_IDS.includes(message.runtimeId)) return message.runtimeId;
  if (typeof message.senderId === 'string' && message.senderId.startsWith('local:')) {
    const id = message.senderId.slice(6);
    if (VALID_AGENT_IDS.includes(id)) return id;
  }
  return null;
}

/** Identifies the primary local agent runtime associated with a project task for avatar nudges. */
export function taskAttentionAgent(data, task) {
  if (!task) return null;
  if (task.conversationId) {
    const msg = (data?.messages || []).findLast(m => m.conversationId === task.conversationId && messageAgentId(m));
    const msgAgent = messageAgentId(msg);
    if (msgAgent) return msgAgent;
    const room = (data?.conversations || []).find(c => c.id === task.conversationId);
    const treeAgent = (room?.worktrees || []).find(tree => VALID_AGENT_IDS.includes(tree.runtimeId))?.runtimeId;
    if (treeAgent) return treeAgent;
  }
  if (task.recipe?.runtimeId && task.recipe.runtimeId !== 'auto' && VALID_AGENT_IDS.includes(task.recipe.runtimeId)) {
    return task.recipe.runtimeId;
  }
  return (task.recipe?.agents || []).find(id => VALID_AGENT_IDS.includes(id)) || null;
}

export function effectiveTaskStatus(state, task) {
  return taskAttention(state, task).status;
}

export function folderTasks(state, folderId) {
  if (!folderId) return [];
  return (state?.projectTasks || []).filter(task => task.folderId === folderId);
}

export function folderTaskSummary(state, folderId) {
  const list = folderTasks(state, folderId);
  let needsYou = 0;
  let running = 0;
  let queued = 0;
  let done = 0;
  for (const task of list) {
    const status = effectiveTaskStatus(state, task);
    if (status === 'needs_you') needsYou++;
    else if (status === 'running') running++;
    else if (status === 'done') done++;
    else queued++;
  }
  return { open: needsYou + running + queued, needsYou, running, queued, done, total: list.length };
}

export function recipeLabel(recipe = {}) {
  const mode = recipe.mode || 'ask';
  const base = MODE_LABELS[mode] || 'Ask';
  if (mode === 'goal' && recipe.goalBudget) return `${base} · ${recipe.goalBudget} tok`;
  if (mode === 'loop' && recipe.loopReviewer) return `${base} · ${recipe.loopReviewer}`;
  if (['compare', 'fusion', 'discuss'].includes(mode) && recipe.useWorktrees) return `${base} · Worktrees`;
  return base;
}

function statusPillClass(status) {
  if (status === 'needs_you') return 'task-pill is-warn';
  if (status === 'running') return 'task-pill is-info';
  if (status === 'done') return 'task-pill is-ok';
  return 'task-pill';
}

function checkboxButton(checked, label, onToggle) {
  const box = elem('button', `task-checkbox${checked ? ' is-checked' : ''}`);
  box.type = 'button';
  box.setAttribute('aria-label', label);
  box.setAttribute('aria-pressed', String(checked));
  box.textContent = checked ? '✓' : '';
  box.onclick = event => {
    event.stopPropagation();
    onToggle();
  };
  return box;
}

function featureLink(parent, state, task, callbacks) {
  if (!task.featureId || !callbacks.openFeature) return null;
  const feature = (state?.features || []).find(item => item.id === task.featureId);
  if (!feature) return null;
  const link = child(parent, 'button', 'task-chat-link task-feature-link', `Feature: ${feature.title}`);
  link.type = 'button';
  link.onclick = event => {
    event.stopPropagation();
    callbacks.openFeature(feature.id);
  };
  return link;
}

function linkedRoom(state, task) {
  if (!task.conversationId) return null;
  return (state?.conversations || []).find(c => c.id === task.conversationId) || null;
}

function attentionActionLabel(attention) {
  if (attention.kind === 'approval') return 'Approve';
  if (attention.openDiff) return 'Review diff';
  if (attention.status === 'needs_you') return 'Review';
  return 'Open chat';
}

function blockerTitleList(blockers) {
  return blockers.map(item => item.title).join(', ');
}

function renderTaskEditor(task, status, peerTasks, availableAgents, callbacks) {
  const editor = elem('form', 'task-editor');
  editor.onclick = event => event.stopPropagation();

  const titleField = child(editor, 'label', 'task-editor-field');
  child(titleField, 'span', '', 'Title');
  const titleInput = child(titleField, 'input');
  titleInput.type = 'text';
  titleInput.maxLength = 240;
  titleInput.required = true;
  titleInput.value = task.title;

  const notesField = child(editor, 'label', 'task-editor-field');
  child(notesField, 'span', '', 'Notes & acceptance criteria');
  const notesInput = child(notesField, 'textarea');
  notesInput.rows = 3;
  notesInput.maxLength = 8000;
  notesInput.placeholder = 'Optional details, constraints, or prompt instructions…';
  notesInput.value = task.notes || '';

  // Dependency selector (Blocked by)
  const blockerChecks = new Map();
  const eligibleBlockers = (peerTasks || []).filter(peer => !wouldCreateCycle(peerTasks, task.id, peer.id));
  if (eligibleBlockers.length) {
    const blockersWrap = child(editor, 'div', 'task-editor-blockers');
    child(blockersWrap, 'span', 'task-editor-agents-label', 'Blocked by');
    const currentBlockers = new Set(task.blockedBy || []);
    for (const peer of eligibleBlockers) {
      const chip = child(blockersWrap, 'label', `task-editor-blocker-chip${peer.status === 'done' ? ' is-done' : ''}`);
      const cb = child(chip, 'input');
      cb.type = 'checkbox';
      cb.checked = currentBlockers.has(peer.id);
      child(chip, 'span', '', peer.title);
      blockerChecks.set(peer.id, cb);
    }
  }

  // Optional run customization tucked away so normal task editing stays simple
  const advanced = child(editor, 'details', 'task-editor-advanced');
  advanced.open = isCustomRecipe(task.recipe);
  child(advanced, 'summary', '', 'Run options (optional)');
  const advancedBody = child(advanced, 'div', 'task-editor-advanced-body');

  const controls = child(advancedBody, 'div', 'task-editor-grid');

  const runtimeField = child(controls, 'label', 'task-editor-field');
  child(runtimeField, 'span', '', 'Agent');
  const runtimeSelect = child(runtimeField, 'select');
  const autoOption = child(runtimeSelect, 'option', '', 'Auto (by complexity & pace)');
  autoOption.value = 'auto';
  autoOption.title = 'Picks the agent, model, and thinking level from the task text and how each plan is pacing against its quota.';
  for (const id of Object.keys(AGENT_NAMES)) {
    const enabled = availableAgents.includes(id);
    const opt = child(runtimeSelect, 'option', '', `${AGENT_NAMES[id]}${enabled ? '' : ' (off)'}`);
    opt.value = id;
  }
  runtimeSelect.value = task.recipe?.runtimeId || 'auto';

  const modeField = child(controls, 'label', 'task-editor-field');
  child(modeField, 'span', '', 'Mode');
  const modeSelect = child(modeField, 'select');
  for (const [value, label] of Object.entries(MODE_LABELS)) {
    const opt = child(modeSelect, 'option', '', label);
    opt.value = value;
  }
  modeSelect.value = task.recipe?.mode || 'ask';

  const budgetField = child(controls, 'label', 'task-editor-field');
  child(budgetField, 'span', '', 'Token budget');
  const budgetInput = child(budgetField, 'input');
  budgetInput.type = 'number';
  budgetInput.min = '1';
  budgetInput.step = '1';
  budgetInput.placeholder = 'Optional (e.g. 50000)';
  budgetInput.value = task.recipe?.goalBudget ? String(task.recipe.goalBudget) : '';

  const reviewerField = child(controls, 'label', 'task-editor-field');
  child(reviewerField, 'span', '', 'Reviewer');
  const reviewerSelect = child(reviewerField, 'select');
  child(reviewerSelect, 'option', '', 'Same agent').value = '';
  for (const [value, label] of [['codex', 'Codex'], ['claude', 'Claude'], ['cursor', 'Cursor'], ['antigravity', 'Antigravity']]) {
    child(reviewerSelect, 'option', '', label).value = value;
  }
  reviewerSelect.value = task.recipe?.loopReviewer || '';

  const worktreeToggle = child(advancedBody, 'label', 'task-editor-check');
  const worktreeCheck = child(worktreeToggle, 'input');
  worktreeCheck.type = 'checkbox';
  worktreeCheck.checked = Boolean(task.recipe?.useWorktrees);
  child(worktreeToggle, 'span', '', 'Use isolated Git worktrees');

  const multiAgentsWrap = child(advancedBody, 'div', 'task-editor-agents');
  child(multiAgentsWrap, 'span', 'task-editor-agents-label', 'Agents');
  const selectedAgents = new Set(task.recipe?.agents || []);
  const agentChecks = new Map();
  for (const [id, name] of Object.entries(AGENT_NAMES)) {
    const label = child(multiAgentsWrap, 'label', 'task-editor-agent-chip');
    const cb = child(label, 'input');
    cb.type = 'checkbox';
    cb.checked = selectedAgents.has(id);
    child(label, 'span', '', name);
    agentChecks.set(id, cb);
  }

  function syncModeControls() {
    const mode = modeSelect.value;
    const isSingle = ['ask', 'goal', 'loop'].includes(mode);
    const isMulti = ['compare', 'discuss'].includes(mode);
    const supportsTrees = ['compare', 'fusion', 'discuss'].includes(mode);
    runtimeField.hidden = !isSingle;
    budgetField.hidden = mode !== 'goal';
    reviewerField.hidden = mode !== 'loop';
    worktreeToggle.hidden = !supportsTrees;
    multiAgentsWrap.hidden = !isMulti;
  }
  modeSelect.onchange = syncModeControls;
  syncModeControls();

  const collectPatch = () => {
    const mode = modeSelect.value;
    const agents = ['compare', 'discuss'].includes(mode)
      ? [...agentChecks.entries()].filter(([, cb]) => cb.checked).map(([id]) => id)
      : [];
    const budgetRaw = budgetInput.value.trim();
    const blockedBy = [...blockerChecks.entries()].filter(([, cb]) => cb.checked).map(([id]) => id);
    return {
      title: titleInput.value.trim(),
      notes: notesInput.value,
      blockedBy,
      recipe: {
        mode,
        useWorktrees: ['compare', 'fusion', 'discuss'].includes(mode) ? worktreeCheck.checked : false,
        runtimeId: ['ask', 'goal', 'loop'].includes(mode) ? runtimeSelect.value : 'auto',
        agents,
        goalBudget: mode === 'goal' && budgetRaw ? Number(budgetRaw) : null,
        loopReviewer: mode === 'loop' && reviewerSelect.value ? reviewerSelect.value : null,
      },
    };
  };

  const footer = child(editor, 'div', 'task-editor-actions');
  const saveBtn = child(footer, 'button', 'send-button', 'Save');
  saveBtn.type = 'submit';
  const hasSelectedBlocker = () => (blockerChecks.size > 0
    ? [...blockerChecks.entries()].some(([id, cb]) => cb.checked && peerTasks.find(p => p.id === id)?.status !== 'done')
    : isTaskBlocked(peerTasks, task));
  if (!task.conversationId && status !== 'done') {
    const runBtn = child(footer, 'button', 'secondary-button', 'Save & Run ▶');
    runBtn.type = 'button';
    const syncBlockedRunBtn = () => {
      const blocked = hasSelectedBlocker();
      runBtn.disabled = blocked;
      runBtn.textContent = blocked ? 'Blocked' : 'Save & Run ▶';
    };
    syncBlockedRunBtn();
    for (const cb of blockerChecks.values()) cb.onchange = syncBlockedRunBtn;
    runBtn.onclick = () => callbacks.saveAndDispatch(task.id, collectPatch());
  }
  if (task.conversationId) {
    const unlinkBtn = child(footer, 'button', 'secondary-button', 'Unlink chat');
    unlinkBtn.type = 'button';
    unlinkBtn.onclick = () => callbacks.updateTask(task.id, {
      conversationId: null,
      ...(status === 'running' ? { status: 'queued' } : {}),
    });
  }
  const closeBtn = child(footer, 'button', 'secondary-button', 'Close');
  closeBtn.type = 'button';
  closeBtn.onclick = () => callbacks.selectTask(null);

  const deleteBtn = child(footer, 'button', 'secondary-button danger-button task-delete-btn', 'Delete');
  deleteBtn.type = 'button';
  deleteBtn.onclick = () => callbacks.deleteTask(task.id);

  editor.onsubmit = event => {
    event.preventDefault();
    callbacks.updateTask(task.id, collectPatch());
  };

  return editor;
}

export function renderTasksWorkbench(
  container,
  { state, folder, selectedTaskId = null, editingBrief = false, viewMode = 'list', availableAgents = [], callbacks }
) {
  container.replaceChildren();
  if (!folder) return;

  const list = folderTasks(state, folder.id);
  const summary = folderTaskSummary(state, folder.id);

  // 1. Project Brief card
  const briefCard = child(container, 'section', 'tasks-brief-card');
  const briefHead = child(briefCard, 'div', 'tasks-brief-head');
  const briefTitleWrap = child(briefHead, 'div', 'tasks-brief-title-wrap');
  child(briefTitleWrap, 'h2', '', 'Project brief');
  child(briefTitleWrap, 'span', 'task-pill', 'Read-only context');

  if (editingBrief) {
    const form = child(briefCard, 'form', 'tasks-brief-form');
    const textarea = child(form, 'textarea');
    textarea.rows = 3;
    textarea.maxLength = 4000;
    textarea.placeholder = `Shared notes, tech stack, or guardrails for chats in ${folder.name}…`;
    textarea.value = folder.brief || '';
    const actions = child(form, 'div', 'tasks-brief-actions');
    const cancel = child(actions, 'button', 'secondary-button', 'Cancel');
    cancel.type = 'button';
    cancel.onclick = () => callbacks.toggleEditBrief(false);
    const save = child(actions, 'button', 'send-button', 'Save brief');
    save.type = 'submit';
    form.onsubmit = event => {
      event.preventDefault();
      callbacks.saveBrief(textarea.value);
    };
    queueMicrotask(() => { if (textarea.isConnected) textarea.focus(); });
  } else {
    const editBtn = child(briefHead, 'button', 'secondary-button', folder.brief ? 'Edit brief' : 'Add brief');
    editBtn.type = 'button';
    editBtn.onclick = () => callbacks.toggleEditBrief(true);
    if (folder.brief) {
      child(briefCard, 'p', 'tasks-brief-text', folder.brief);
    } else {
      child(briefCard, 'p', 'tasks-brief-empty', 'No project brief yet. Add notes or constraints here so agents in this folder share context without touching repo files.');
    }
  }

  // 2. Quick-Add bar (title + Enter)
  const quickForm = child(container, 'form', 'tasks-quick-add');
  const quickInput = child(quickForm, 'input');
  quickInput.type = 'text';
  quickInput.maxLength = 240;
  quickInput.placeholder = `Add a TODO for ${folder.name}…`;
  quickInput.setAttribute('aria-label', `Add a TODO for ${folder.name}`);

  const addBtn = child(quickForm, 'button', 'send-button', 'Add');
  addBtn.type = 'submit';

  quickForm.onsubmit = event => {
    event.preventDefault();
    const title = quickInput.value.trim();
    if (!title) return;
    callbacks.createTask({ title, recipe: { mode: 'ask', useWorktrees: false } });
    quickInput.value = '';
  };

  if (!list.length) {
    child(container, 'p', 'tasks-empty empty-state', `No tasks in ${folder.name} yet. Add one above, or select text in any reply and click Add to TODO.`);
    return;
  }

  const groups = { needs_you: [], running: [], queued: [], done: [] };
  const detailsById = new Map();
  for (const task of list) {
    const attention = taskAttention(state, task);
    const blockers = unresolvedBlockers(list, task);
    detailsById.set(task.id, { attention, blockers });
    groups[attention.status].push(task);
  }

  const renderRow = (parent, task) => {
    const { attention, blockers } = detailsById.get(task.id);
    const status = attention.status;
    const isSelected = selectedTaskId === task.id;
    const row = child(parent, 'article', `task-row is-${status}${isSelected ? ' is-selected' : ''}`);
    const top = child(row, 'div', 'task-row-top');
    top.onclick = () => callbacks.selectTask(isSelected ? null : task.id);

    top.append(checkboxButton(status === 'done', status === 'done' ? `Reopen ${task.title}` : `Mark ${task.title} done`, () => callbacks.toggleDone(task, status)));

    const body = child(top, 'div', 'task-row-main');
    child(body, 'div', 'task-row-title', task.title);
    if (task.notes) child(body, 'p', 'task-row-notes', task.notes);

    const meta = child(body, 'div', 'task-row-meta');
    const pillLabel = status === 'needs_you' || status === 'running' ? attention.label : STATUS_LABELS[status];
    const statusPill = child(meta, 'span', statusPillClass(status), pillLabel);
    if (attention.detail) statusPill.title = attention.detail;
    if (isCustomRecipe(task.recipe)) {
      child(meta, 'span', 'task-pill is-accent', recipeLabel(task.recipe));
    }
    if (blockers.length && status === 'queued') {
      const blockedPill = child(meta, 'span', 'task-pill is-blocked', `Blocked (${blockers.length})`);
      blockedPill.title = `Waiting on: ${blockerTitleList(blockers)}`;
    }
    featureLink(meta, state, task, callbacks);

    const room = linkedRoom(state, task);
    if (room) {
      const chatLink = child(meta, 'button', 'task-chat-link', `Chat: ${room.title}`);
      chatLink.type = 'button';
      chatLink.onclick = event => {
        event.stopPropagation();
        callbacks.openChat(room.id, { openDiff: attention.openDiff });
      };
    }

    const actions = child(top, 'div', 'task-row-actions');
    if (room) {
      const openBtn = child(actions, 'button', 'secondary-button', attentionActionLabel(attention));
      openBtn.type = 'button';
      openBtn.onclick = event => {
        event.stopPropagation();
        callbacks.openChat(room.id, { openDiff: attention.openDiff });
      };
    } else if (status !== 'done') {
      const blocked = blockers.length > 0;
      const runBtn = child(actions, 'button', 'secondary-button task-run-btn', blocked ? 'Waiting' : 'Run ▶');
      runBtn.type = 'button';
      runBtn.disabled = blocked;
      if (blocked) runBtn.title = `Blocked by: ${blockerTitleList(blockers)}`;
      runBtn.onclick = event => {
        event.stopPropagation();
        callbacks.dispatchTask(task);
      };
    }

    if (isSelected) {
      row.append(renderTaskEditor(task, status, list, availableAgents, callbacks));
    }
  };

  if (viewMode === 'board') {
    const board = child(container, 'div', 'tasks-board');
    const columns = [
      ['queued', 'Queued', groups.queued, false],
      ['running', 'Running', groups.running, false],
      ['needs_you', 'Needs you', groups.needs_you, true],
    ];
    for (const [colStatus, label, items, warn] of columns) {
      const col = child(board, 'section', `tasks-board-col is-${colStatus}`);
      const head = child(col, 'header', `tasks-board-col-head${warn ? ' is-warn' : ''}`);
      child(head, 'span', '', label);
      child(head, 'span', 'task-pill', String(items.length));
      const cards = child(col, 'div', 'tasks-board-col-list');
      if (!items.length) {
        child(cards, 'p', 'tasks-board-empty empty-state is-compact', colStatus === 'needs_you' ? 'All clear' : 'Empty');
        continue;
      }
      for (const task of items) {
        const { attention, blockers } = detailsById.get(task.id);
        const isSelected = selectedTaskId === task.id;
        const card = child(cards, 'article', `task-board-card is-${colStatus}${isSelected ? ' is-selected' : ''}`);
        card.onclick = () => callbacks.selectTask(isSelected ? null : task.id);

        const cardHead = child(card, 'div', 'task-board-card-head');
        cardHead.append(checkboxButton(false, `Mark ${task.title} done`, () => callbacks.toggleDone(task, colStatus)));
        child(cardHead, 'div', 'task-board-card-title', task.title);

        const pills = elem('div', 'task-board-card-pills');
        if (colStatus === 'needs_you' || colStatus === 'running') {
          const pill = child(pills, 'span', statusPillClass(colStatus), attention.label);
          if (attention.detail) pill.title = attention.detail;
        }
        if (isCustomRecipe(task.recipe)) {
          child(pills, 'span', 'task-pill is-accent', recipeLabel(task.recipe));
        }
        if (blockers.length && colStatus === 'queued') {
          const blockedPill = child(pills, 'span', 'task-pill is-blocked', `Blocked (${blockers.length})`);
          blockedPill.title = `Waiting on: ${blockerTitleList(blockers)}`;
        }
        featureLink(pills, state, task, callbacks);
        if (pills.childElementCount > 0) card.append(pills);

        const room = linkedRoom(state, task);
        const foot = child(card, 'div', 'task-board-card-foot');
        child(foot, 'span', 'task-board-card-meta', room ? room.title : 'Unstarted');
        if (room) {
          const openBtn = child(foot, 'button', 'secondary-button', attentionActionLabel(attention));
          openBtn.type = 'button';
          openBtn.onclick = event => {
            event.stopPropagation();
            callbacks.openChat(room.id, { openDiff: attention.openDiff });
          };
        } else {
          const blocked = blockers.length > 0;
          const runBtn = child(foot, 'button', 'secondary-button', blocked ? 'Waiting' : 'Run ▶');
          runBtn.type = 'button';
          runBtn.disabled = blocked;
          if (blocked) runBtn.title = `Blocked by: ${blockerTitleList(blockers)}`;
          runBtn.onclick = event => {
            event.stopPropagation();
            callbacks.dispatchTask(task);
          };
        }
      }
    }

    const selectedTask = selectedTaskId ? list.find(item => item.id === selectedTaskId) : null;
    if (selectedTask) {
      const selectedStatus = detailsById.get(selectedTask.id)?.attention.status || 'queued';
      const editorWrap = child(container, 'section', 'tasks-board-editor');
      editorWrap.append(renderTaskEditor(selectedTask, selectedStatus, list, availableAgents, callbacks));
    }
  } else {
    const renderGroup = (heading, items, warn = false) => {
      if (!items.length) return;
      const head = child(container, 'div', `tasks-group-head${warn ? ' is-warn' : ''}`);
      child(head, 'span', '', `${heading} (${items.length})`);
      const stack = child(container, 'div', 'tasks-list');
      for (const task of items) renderRow(stack, task);
    };

    renderGroup('Needs you', groups.needs_you, true);
    renderGroup('Running', groups.running);
    renderGroup('Up next', groups.queued);
  }

  if (groups.done.length) {
    const doneGroup = child(container, 'details', 'tasks-done-group');
    doneGroup.open = groups.done.some(item => item.id === selectedTaskId);
    child(doneGroup, 'summary', '', `Completed (${groups.done.length})`);
    const doneList = child(doneGroup, 'div', 'tasks-list');
    for (const task of groups.done) renderRow(doneList, task);
  }

  if (summary.open === 0 && groups.done.length > 0) {
    child(container, 'p', 'tasks-all-clear empty-state is-compact', 'All tasks in this folder are completed.');
  }
}

export function renderTasksInspector(container, { state, room, folder, callbacks }) {
  container.replaceChildren();
  if (!folder) return;

  const list = folderTasks(state, folder.id);
  const summary = folderTaskSummary(state, folder.id);

  const head = child(container, 'div', 'tasks-inspector-head');
  const titleWrap = child(head, 'div', 'tasks-inspector-title-wrap');
  child(titleWrap, 'strong', '', folder.name);
  child(titleWrap, 'span', 'task-pill', `${summary.open} open`);
  const expandBtn = child(head, 'button', 'secondary-button', 'Workbench ↗');
  expandBtn.type = 'button';
  expandBtn.onclick = () => callbacks.openWorkbench(folder.id);

  const linked = room && !room.draft ? list.find(task => task.conversationId === room.id) : null;
  if (linked) {
    const linkedAttention = taskAttention(state, linked);
    const linkedStatus = linkedAttention.status;
    const banner = child(container, 'div', 'tasks-inspector-linked');
    const top = child(banner, 'div', 'tasks-inspector-linked-top');
    child(top, 'span', 'task-pill is-accent', 'Linked TODO');
    child(top, 'span', statusPillClass(linkedStatus), linkedStatus === 'needs_you' || linkedStatus === 'running' ? linkedAttention.label : STATUS_LABELS[linkedStatus]);
    child(banner, 'div', 'tasks-inspector-linked-title', linked.title);
    const toggleBtn = child(banner, 'button', 'secondary-button', linkedStatus === 'done' ? 'Reopen' : 'Mark done');
    toggleBtn.type = 'button';
    toggleBtn.onclick = () => callbacks.toggleDone(linked, linkedStatus);
  }

  const quickForm = child(container, 'form', 'tasks-inspector-add');
  const quickInput = child(quickForm, 'input');
  quickInput.type = 'text';
  quickInput.maxLength = 240;
  quickInput.placeholder = 'Quick add TODO…';
  quickInput.setAttribute('aria-label', `Quick add TODO for ${folder.name}`);
  const addBtn = child(quickForm, 'button', 'secondary-button', 'Add');
  addBtn.type = 'submit';
  quickForm.onsubmit = event => {
    event.preventDefault();
    const title = quickInput.value.trim();
    if (!title) return;
    callbacks.createTask({ title, recipe: { mode: 'ask', useWorktrees: false } });
    quickInput.value = '';
  };

  const openList = list
    .map(task => ({ task, attention: taskAttention(state, task), blockers: unresolvedBlockers(list, task) }))
    .filter(({ attention }) => attention.status !== 'done')
    .sort((a, b) => {
      const rank = { needs_you: 0, running: 1, queued: 2 };
      return rank[a.attention.status] - rank[b.attention.status];
    });

  const doneList = list.filter(task => effectiveTaskStatus(state, task) === 'done');

  if (!openList.length) {
    child(container, 'p', 'project-empty', 'No open tasks in this folder.');
  } else {
    const cards = child(container, 'div', 'tasks-inspector-list');
    for (const { task, attention, blockers } of openList) {
      const status = attention.status;
      const card = child(cards, 'div', `tasks-inspector-card is-${status}`);
      card.append(checkboxButton(false, `Mark ${task.title} done`, () => callbacks.toggleDone(task, status)));
      const content = child(card, 'div', 'tasks-inspector-card-body');
      child(content, 'div', 'tasks-inspector-card-title', task.title);
      const meta = child(content, 'div', 'tasks-inspector-card-meta');
      child(meta, 'span', statusPillClass(status), status === 'needs_you' || status === 'running' ? attention.label : STATUS_LABELS[status]);
      if (isCustomRecipe(task.recipe)) {
        child(meta, 'span', 'task-pill', recipeLabel(task.recipe));
      }
      if (blockers.length && status === 'queued') {
        const blockedPill = child(meta, 'span', 'task-pill is-blocked', `Blocked (${blockers.length})`);
        blockedPill.title = `Waiting on: ${blockerTitleList(blockers)}`;
      }
      const actions = child(content, 'div', 'tasks-inspector-card-actions');
      const insertBtn = child(actions, 'button', 'secondary-button', '→ Chat');
      insertBtn.type = 'button';
      insertBtn.title = 'Insert task text into the message box';
      insertBtn.onclick = () => callbacks.insertToComposer(task);
      const targetRoom = linkedRoom(state, task);
      if (targetRoom && targetRoom.id !== room?.id) {
        const openBtn = child(actions, 'button', 'secondary-button', attention.openDiff ? 'Review diff' : 'Open');
        openBtn.type = 'button';
        openBtn.onclick = () => callbacks.openChat(targetRoom.id, { openDiff: attention.openDiff });
      } else if (!targetRoom) {
        const blocked = blockers.length > 0;
        const runBtn = child(actions, 'button', 'secondary-button', blocked ? 'Waiting' : 'Run ▶');
        runBtn.type = 'button';
        runBtn.disabled = blocked;
        if (blocked) runBtn.title = `Blocked by: ${blockerTitleList(blockers)}`;
        runBtn.onclick = () => callbacks.dispatchTask(task);
      }
    }
  }

  if (doneList.length) {
    const doneGroup = child(container, 'details', 'tasks-done-group');
    child(doneGroup, 'summary', '', `Completed (${doneList.length})`);
    const doneCards = child(doneGroup, 'div', 'tasks-inspector-list');
    for (const task of doneList) {
      const card = child(doneCards, 'div', 'tasks-inspector-card is-done');
      card.append(checkboxButton(true, `Reopen ${task.title}`, () => callbacks.toggleDone(task, 'done')));
      child(card, 'div', 'tasks-inspector-card-title', task.title);
    }
  }
}

function todoUpdateBadgeLabel(item) {
  if (item.status === 'undone') return 'Undone';
  if (item.status === 'dismissed') return 'Dismissed';
  if (item.status === 'pending') {
    if (item.op === 'done') return 'Propose done';
    if (item.op === 'note') return 'Suggest note';
    return 'Suggest TODO';
  }
  if (item.op === 'done') return 'Marked done';
  if (item.op === 'note') return 'Updated note';
  return 'Added TODO';
}

function todoUpdateBadgeClass(item) {
  if (item.status === 'pending') return item.op === 'done' ? 'task-pill is-warn' : 'task-pill is-accent';
  if (item.status === 'applied') return 'task-pill is-ok';
  return 'task-pill';
}

/** Renders applied & proposed agent TODO updates directly below an assistant message bubble. */
export function renderMessageTodoUpdates(container, message, { onDecision, onOpenFolder, disabled = false } = {}) {
  const updates = Array.isArray(message?.todoUpdates) ? message.todoUpdates : [];
  if (!updates.length) return null;

  const box = child(container, 'div', 'message-todo-updates');
  const pendingCount = updates.filter(item => item.status === 'pending').length;
  if (pendingCount >= 2) {
    const head = child(box, 'div', 'message-todo-updates-head');
    child(head, 'span', '', `${pendingCount} TODO proposals`);
    const applyAll = child(head, 'button', 'secondary-button', 'Apply all');
    applyAll.type = 'button';
    applyAll.disabled = disabled;
    applyAll.onclick = () => onDecision?.(message, null, 'apply_all');
  }

  for (const item of updates) {
    const row = child(box, 'div', `message-todo-update is-${item.status || 'applied'}`);
    child(row, 'span', todoUpdateBadgeClass(item), todoUpdateBadgeLabel(item));

    const text = child(row, 'div', 'message-todo-update-text');
    child(text, 'span', 'message-todo-update-title', item.title || 'Project TODO');
    const detailText = item.op === 'done' ? item.reason : item.note;
    if (detailText) {
      const clipped = detailText.length > 140 ? `${detailText.slice(0, 139).trimEnd()}…` : detailText;
      child(text, 'span', 'message-todo-update-detail', clipped);
    }

    const actions = child(row, 'div', 'message-todo-update-actions');
    if (item.status === 'pending') {
      const applyBtn = child(actions, 'button', 'secondary-button is-apply', 'Apply');
      applyBtn.type = 'button';
      applyBtn.disabled = disabled;
      applyBtn.onclick = () => onDecision?.(message, item.id, 'apply');

      const dismissBtn = child(actions, 'button', 'secondary-button', 'Dismiss');
      dismissBtn.type = 'button';
      dismissBtn.disabled = disabled;
      dismissBtn.onclick = () => onDecision?.(message, item.id, 'dismiss');
    } else if (item.status === 'applied') {
      const undoBtn = child(actions, 'button', 'secondary-button', 'Undo');
      undoBtn.type = 'button';
      undoBtn.disabled = disabled;
      undoBtn.onclick = () => onDecision?.(message, item.id, 'undo');
      if (item.folderId && onOpenFolder) {
        const openBtn = child(actions, 'button', 'secondary-button', 'Tasks ↗');
        openBtn.type = 'button';
        openBtn.onclick = () => onOpenFolder(item.folderId);
      }
    }
  }
  return box;
}
