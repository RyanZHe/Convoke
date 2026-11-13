// Sidebar conversation order. Folders stay put; each group (folder members,
// unfiled, archived) is sorted with the same mode.

export const CONVERSATION_SORT_MODES = Object.freeze(['recent', 'created', 'title-asc', 'title-desc']);

export const CONVERSATION_SORT_LABELS = Object.freeze({
  recent: 'Recent activity',
  created: 'Date created',
  'title-asc': 'Title A–Z',
  'title-desc': 'Title Z–A',
});

export function normalizeConversationSort(value) {
  return CONVERSATION_SORT_MODES.includes(value) ? value : 'recent';
}

export function conversationSortLabel(value) {
  return CONVERSATION_SORT_LABELS[normalizeConversationSort(value)];
}

function activityTime(room, times) {
  const fromMessages = times?.get?.(room.id);
  if (Number.isFinite(fromMessages)) return fromMessages;
  const created = Date.parse(room.createdAt);
  return Number.isFinite(created) ? created : 0;
}

function createdTime(room) {
  const created = Date.parse(room.createdAt);
  return Number.isFinite(created) ? created : 0;
}

function titleKey(room) {
  return String(room.title || '').trim();
}

function byId(a, b) {
  return String(a.id || '').localeCompare(String(b.id || ''));
}

function isPinned(room) {
  return Boolean(room?.pinnedAt);
}

export function sortConversations(rooms, mode = 'recent', activityTimes = new Map()) {
  const list = [...(rooms || [])];
  const sort = normalizeConversationSort(mode);
  list.sort((a, b) => {
    // Pinned chats stay at the top of each sidebar group; sort mode applies within pinned/unpinned.
    const pinned = Number(isPinned(b)) - Number(isPinned(a));
    if (pinned) return pinned;
    if (sort === 'created') return createdTime(b) - createdTime(a) || byId(a, b);
    if (sort === 'title-asc') return titleKey(a).localeCompare(titleKey(b), undefined, { sensitivity: 'base' }) || byId(a, b);
    if (sort === 'title-desc') return titleKey(b).localeCompare(titleKey(a), undefined, { sensitivity: 'base' }) || byId(a, b);
    return activityTime(b, activityTimes) - activityTime(a, activityTimes) || byId(a, b);
  });
  return list;
}
