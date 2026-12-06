// Proposal Inbox, Roadmap, and Feature Detail for the project workbench.
// Pure DOM renderers with explicit event binding (no inline handlers or styles) for the strict CSP.

export const WORKBENCH_VIEWS = Object.freeze(['tasks', 'proposals', 'roadmap', 'feature']);
const INBOX_FILTERS = Object.freeze(['proposed', 'deferred', 'declined']);
const DECISION_LABELS = { proposed: 'Proposed', accepted: 'Accepted', deferred: 'Deferred', declined: 'Declined' };
const STAGE_LABELS = { queued: 'Queued', planning: 'Planning', implementing: 'Implementing', testing: 'Testing', repair: 'Fixing', ready: 'Ready for delivery', released: 'Released' };
const EFFORT_LABELS = { small: 'Small', medium: 'Medium', large: 'Large' };
const AGENT_NAMES = { codex: 'Codex', claude: 'Claude', 'cursor-agent': 'Cursor', antigravity: 'Antigravity', opencode: 'OpenCode' };
const TASK_STATUS_LABELS = { queued: 'Queued', running: 'Running', needs_you: 'Needs you', done: 'Done' };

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
  return 'You';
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
    default: return `${who} updated this`;
  }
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
      const remove = button(row, 'icon-button feature-remove-btn', '×', () => {
        draft.criteria.splice(index, 1);
        renderCriteria();
        changed();
      });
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
      child(row, 'span', 'task-pill', source.kind === 'conversation' || source.kind === 'message' ? 'Chat' : source.kind === 'url' ? 'Link' : 'Note');
      child(row, 'span', 'feature-source-label', sourceLabel(source, folderChats));
      const remove = button(row, 'icon-button feature-remove-btn', '×', () => {
        draft.sources.splice(index, 1);
        renderSources();
        changed();
      });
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
  return source.label || '';
}

// ─── Proposal Inbox ─────────────────────────────────────────────────────────

export function renderProposalInbox(container, { state, folder, filter = 'proposed', composing = false, draft = null, folderChats = [], repositories = [], callbacks }) {
  container.replaceChildren();
  if (!folder) return;
  const activeFilter = INBOX_FILTERS.includes(filter) ? filter : 'proposed';
  const counts = featureCounts(state, folder.id);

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
      proposed: `No proposals are waiting. Add one, or ask an agent in a ${folder.name} chat to propose a feature.`,
      deferred: 'Nothing deferred. Deferred proposals wait here until you accept or reopen them.',
      declined: 'Nothing declined.',
    }[activeFilter];
    child(container, 'p', 'tasks-empty', empty);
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
  }
}

// ─── Roadmap ────────────────────────────────────────────────────────────────

export function renderRoadmap(container, { state, folder, callbacks }) {
  container.replaceChildren();
  if (!folder) return;
  const order = roadmapOrder(state, folder.id);
  const features = order.map(id => (state?.features || []).find(feature => feature.id === id)).filter(Boolean);
  const counts = featureCounts(state, folder.id);

  const intro = child(container, 'div', 'feature-toolbar');
  child(intro, 'p', 'feature-intro', features.length
    ? 'Accepted features in priority order. The first one is next. Drag a feature or use its arrows to change the order.'
    : 'No accepted features yet.');
  if (counts.proposed) button(intro, 'secondary-button', `Review ${counts.proposed} proposal${counts.proposed === 1 ? '' : 's'}`, () => callbacks.openView('proposals'));
  if (!features.length) return;

  const list = child(container, 'ol', 'roadmap-list');
  let dragId = null;
  const clearDropMarks = () => list.querySelectorAll('.is-drop-before, .is-drop-after').forEach(node => node.classList.remove('is-drop-before', 'is-drop-after'));
  features.forEach((feature, index) => {
    const row = child(list, 'li', `task-row roadmap-row${index === 0 ? ' is-next' : ''}`);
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
      clearDropMarks();
    };
    row.ondragover = event => {
      if (!dragId || dragId === feature.id) return;
      event.preventDefault();
      const after = event.offsetY > row.clientHeight / 2;
      clearDropMarks();
      row.classList.add(after ? 'is-drop-after' : 'is-drop-before');
    };
    row.ondrop = event => {
      event.preventDefault();
      const moving = dragId;
      clearDropMarks();
      if (!moving || moving === feature.id) return;
      const after = event.offsetY > row.clientHeight / 2;
      const without = order.filter(id => id !== moving);
      const target = without.indexOf(feature.id) + (after ? 1 : 0);
      callbacks.reorder(moveInOrder(order, moving, target), moving);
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
    if (index === 0) child(meta, 'span', 'task-pill is-accent', 'Next');
    child(meta, 'span', 'task-pill is-info', STAGE_LABELS[feature.stage] || 'Queued');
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

export function renderFeatureDetail(container, { state, folder, feature, editing = false, draft = null, folderChats = [], repositories = [], callbacks }) {
  container.replaceChildren();
  if (!folder) return;
  if (!feature || feature.folderId !== folder.id) {
    child(container, 'p', 'tasks-empty', 'This feature no longer exists.');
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
  if (feature.decision === 'accepted') child(pills, 'span', 'task-pill is-info', STAGE_LABELS[feature.stage] || 'Queued');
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
  } else {
    child(decisions, 'p', 'feature-status-text', `${DECISION_LABELS[feature.decision]}${feature.decidedAt ? ` on ${shortDate(feature.decidedAt)}` : ''}.`);
  }
  const decisionActionsWrap = child(decisions, 'div', 'feature-decision-actions');
  decisionButtons(decisionActionsWrap, feature, callbacks);

  const body = child(card, 'div', 'feature-detail-body');
  textSection(body, 'Problem', feature.problem, 'Not described yet.');
  textSection(body, 'Affected users', feature.affectedUsers, 'Not specified.');
  textSection(body, 'Proposed scope', feature.scope, 'Not described yet. Accepting requires a scope.');
  textSection(body, 'Out of scope', feature.exclusions, 'Nothing excluded.');

  const criteria = section(body, 'Acceptance criteria', { empty: feature.criteria?.length ? '' : 'None yet. Accepting requires at least one.' });
  if (feature.criteria?.length) {
    const list = child(criteria, 'ol', 'feature-criteria');
    for (const item of feature.criteria) {
      const row = child(list, 'li', '');
      child(row, 'span', 'feature-criterion-id', item.id);
      child(row, 'span', '', item.text);
    }
  }

  textSection(body, 'Success measure', feature.successMeasure, 'Not specified.');

  const repo = section(body, 'Repository', { empty: feature.repository?.path ? '' : 'Not chosen. Pick the repository this feature will be built in before work starts.' });
  if (feature.repository?.path) child(repo, 'code', 'feature-repo-path', feature.repository.path);

  const sources = section(body, 'Sources', { empty: feature.sources?.length ? '' : 'No linked evidence.' });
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
