// Pure formatting and reading helpers for the chat experience. Exported for Node unit tests.

// Makes a placed popover scale out of the viewport point (x, y), clamped to its own box.
export function growFrom(popover, x, y) {
  const within = (value, size) => Math.round(Math.max(0, Math.min(value, size)));
  popover.style.transformOrigin = `${within(x - popover.offsetLeft, popover.offsetWidth)}px ${within(y - popover.offsetTop, popover.offsetHeight)}px`;
}

export function dayKey(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function formatDayLabel(iso, now = new Date()) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const ref = now instanceof Date ? now : new Date(now);
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const startOfNow = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const diffDays = Math.round((startOfNow.getTime() - startOfDate.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return date.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== ref.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function slugifyFilename(title, fallback = 'conversation') {
  const clean = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return clean || fallback;
}

export function exportConversationMarkdown(room, messages = [], { senderName, attachmentUrl } = {}) {
  const byId = new Map(messages.map(m => [m.id, m]));
  const nameOf = senderName || (m => (m.senderId === 'you' ? 'You' : m.runtimeName || m.senderId));
  const urlOf = attachmentUrl || (id => `#attachment-${id}`);
  const sections = messages.map(m => {
    const header = [`## ${nameOf(m)}`];
    const meta = [];
    if (m.createdAt) {
      const date = new Date(m.createdAt);
      if (!Number.isNaN(date.getTime())) meta.push(date.toISOString());
    }
    if (m.model || m.requestedModel) meta.push(`Model: ${m.model || m.requestedModel}`);
    if (m.requestedEffort) meta.push(`Thinking: ${m.requestedEffort}`);
    if (m.sessionMode === 'resumed' || m.sessionMode === 'started') {
      meta.push(m.sessionMode === 'resumed' ? 'Session resumed' : 'New session');
    }
    if (m.webSearch) meta.push('Web search');
    if (meta.length) header.push(`*${meta.join(' · ')}*`);

    const parts = [header.join('\n')];
    if (m.replyToMessageId) {
      const target = byId.get(m.replyToMessageId);
      const excerpt = String(target?.body || 'Original message').replace(/\s+/g, ' ').trim().slice(0, 120);
      parts.push(`> Replying to ${target ? nameOf(target) : 'Message'}: ${excerpt}`);
    }
    if (m.body) parts.push(m.body);
    if (m.activity?.changedFiles?.length) {
      parts.push(`Files changed: ${m.activity.changedFiles.map(file => `\`${file}\``).join(', ')}`);
    }
    if (m.attachments?.length) {
      parts.push(m.attachments.map(a => `- [${a.name || 'Attachment'}](${urlOf(a.id)})`).join('\n'));
    }
    if (m.reactions && typeof m.reactions === 'object') {
      const rx = Object.entries(m.reactions)
        .filter(([, users]) => Array.isArray(users) && users.length > 0)
        .map(([emoji, users]) => `${emoji} ×${users.length}`);
      if (rx.length) parts.push(`Reactions: ${rx.join('  ')}`);
    }
    return parts.join('\n\n');
  });
  return `# ${room?.title || 'Conversation'}\n\n${sections.join('\n\n---\n\n')}`;
}

export function normalizeReadingPrefs(raw) {
  const width = raw?.width === 'wide' ? 'wide' : 'standard';
  const fontSize = ['small', 'medium', 'large'].includes(raw?.fontSize) ? raw.fontSize : 'medium';
  return { width, fontSize };
}
