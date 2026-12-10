// The card a "/teammate <description>" reply shows in chat: the drafted teammate, and buttons to
// create it, finish it in the New teammate dialog, change it by chatting, or dismiss it.

import { scheduleLabel } from './teammate-templates.js';

const STATUS_TEXT = Object.freeze({
  draft: 'Draft',
  created: 'Created',
  dismissed: 'Dismissed',
  replaced: 'Replaced by a newer draft',
});

export function teammateDraftStatusText(draft) {
  return STATUS_TEXT[draft?.status] || STATUS_TEXT.draft;
}

// Prefill for the New teammate dialog, so "Edit details" opens exactly what the chat drafted.
export function teammateDraftPrefill(draft, { conversationId, messageId } = {}) {
  return {
    name: draft.name || '',
    summary: draft.summary || '',
    instruction: draft.instruction || '',
    schedulePreset: draft.schedule || 'weekday-morning',
    cron: draft.schedule === 'custom' ? draft.cron || '' : '',
    folderId: draft.folderId || null,
    repoPath: draft.repoPath || '',
    runtimeId: draft.runtimeId && draft.runtimeId !== 'auto' ? draft.runtimeId : '',
    ...(conversationId && messageId ? { draftRef: { conversationId, messageId } } : {}),
  };
}

export function renderTeammateDraftCard(parent, msg, {
  child, runtimeName = id => id, teammateName = () => null, disabled = false,
  onCreate, onEdit, onRefine, onDismiss, onOpen,
}) {
  const draft = msg.teammateDraft;
  const card = child(parent, 'section', `tm-draft-card is-${draft.status || 'draft'}`);
  card.setAttribute('aria-label', `Teammate draft: ${draft.name}`);

  const head = child(card, 'div', 'tm-draft-head');
  child(head, 'span', 'tm-draft-eyebrow', msg.revisesMessageId ? 'Updated teammate draft' : 'Teammate draft');
  child(head, 'span', `tm-draft-status is-${draft.status || 'draft'}`, teammateDraftStatusText(draft));
  child(card, 'h3', 'tm-draft-name', draft.name);
  if (draft.summary) child(card, 'p', 'tm-draft-summary', draft.summary);

  const facts = child(card, 'dl', 'tm-draft-facts');
  const fact = (label, value) => {
    const row = child(facts, 'div', 'tm-draft-fact');
    child(row, 'dt', '', label);
    child(row, 'dd', '', value);
  };
  fact('Runs', scheduleLabel(draft.schedule, draft.cron));
  fact('Works in', draft.repoPath || 'No repository');
  fact('Provider', draft.runtimeId && draft.runtimeId !== 'auto' ? runtimeName(draft.runtimeId) : 'Auto');

  const instruction = child(card, 'details', 'tm-draft-instruction');
  instruction.open = draft.status === 'draft';
  child(instruction, 'summary', '', 'Instruction');
  child(instruction, 'p', 'tm-draft-instruction-text', draft.instruction);

  if (draft.note && draft.status === 'draft') child(card, 'p', 'tm-draft-note', draft.note);

  const actions = child(card, 'div', 'tm-draft-actions');
  const button = (label, className, handler, title) => {
    const btn = child(actions, 'button', className, label);
    btn.type = 'button';
    btn.disabled = disabled;
    if (title) btn.title = title;
    btn.onclick = () => handler?.(msg, btn);
    return btn;
  };
  if (draft.status === 'draft') {
    button('Create teammate', 'send-button tm-draft-create', onCreate);
    button('Edit details…', 'secondary-button', onEdit, 'Open this draft in the New teammate dialog to pick an avatar, providers, or folder.');
    button('Change…', 'secondary-button', onRefine, 'Describe what to change, e.g. "/teammate run it daily instead".');
    button('Dismiss', 'secondary-button tm-draft-dismiss', onDismiss);
  } else if (draft.status === 'created' && draft.teammateId && teammateName(draft.teammateId)) {
    // The teammate may have been renamed since, so the button uses its current name.
    const open = button(`Open ${teammateName(draft.teammateId)}`, 'secondary-button', onOpen);
    open.disabled = false;
  } else {
    actions.remove();
  }
  return card;
}
