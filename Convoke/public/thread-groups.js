// Sidebar sections: chats with an agent running go to Working; snoozed chats wait in Snoozed until
// their time comes or they need you (an approval, an error, a finished reply), whichever is first.
// attentionTimes maps a chat to its newest attention item; only items newer than the snooze count.
export function snoozeActive(conversation, now = Date.now()) {
  const until = Date.parse(conversation?.snoozedUntil || '');
  return Number.isFinite(until) && until > now;
}

export function needsYouSinceSnooze(conversation, attentionTimes) {
  const latest = attentionTimes.get(conversation.id);
  if (latest === undefined) return false;
  const since = Date.parse(conversation.snoozedAt || '');
  return !Number.isFinite(since) || latest > since;
}

export function groupConversations(conversations, { runningIds = new Set(), attentionTimes = new Map(), searching = false, now = Date.now() } = {}) {
  const working = [];
  const snoozed = [];
  const rest = [];
  for (const conversation of conversations) {
    if (searching) rest.push(conversation);
    else if (runningIds.has(conversation.id)) working.push(conversation);
    else if (snoozeActive(conversation, now) && !needsYouSinceSnooze(conversation, attentionTimes)) snoozed.push(conversation);
    else rest.push(conversation);
  }
  return { working, snoozed, rest };
}

function at(date, hours) {
  const next = new Date(date);
  next.setHours(hours, 0, 0, 0);
  return next;
}

// Choices for Snooze, in local time. "This evening" only appears while it is still ahead.
export function snoozePresets(now = new Date()) {
  const base = new Date(now);
  const presets = [{ id: 'hour', label: '1 hour', until: new Date(base.getTime() + 3600_000) }];
  const evening = at(base, 18);
  if (evening.getTime() - base.getTime() > 3600_000) presets.push({ id: 'evening', label: 'This evening', until: evening });
  const tomorrow = at(base, 9);
  tomorrow.setDate(tomorrow.getDate() + 1);
  presets.push({ id: 'tomorrow', label: 'Tomorrow', until: tomorrow });
  const monday = at(base, 9);
  monday.setDate(monday.getDate() + (((8 - monday.getDay()) % 7) || 7));
  presets.push({ id: 'week', label: 'Next week', until: monday });
  return presets;
}

export function snoozeLabel(until, now = new Date()) {
  const date = new Date(until);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return time;
  const days = Math.round((at(date, 0) - at(now, 0)) / 86400_000);
  if (days === 1) return 'Tomorrow ' + time;
  if (days < 7) return date.toLocaleDateString([], { weekday: 'short' }) + ' ' + time;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
