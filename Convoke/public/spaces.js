// Shared Spaces UI: a sidebar list, a Space page laid out as a chat room (the conversation with
// the composer pinned under it, and a side rail with who is here, SPACE.md and Space actions), and
// the dialogs that create or edit a Space and connect desktop apps.

import { agentPfpPreset, createPfp, PFP_PRESETS } from './teammate-pfp.js';
import { dayKey, formatDayLabel } from './chat-helpers.js';
import { remoteInstructions, remoteStatus, roomGatewayUI } from './room-gateway.js';
import { applyMention, filterMentionCandidates, mentionQueryAt } from './mention-autocomplete.js';

export const SPACE_ACCESS_LABELS = Object.freeze({
  '': 'Private to you',
  read: 'Team can read',
  chat: 'Team can read and post',
  agents: 'Team can post and ask teammates',
});

export function parseSpaceHash(hash = globalThis.location?.hash || '') {
  const match = String(hash || '').match(/^#space\/(spc_[a-z0-9][a-z0-9_-]{0,61})$/);
  return match ? { id: match[1] } : null;
}

// Insert "@Name " at the caret, adding a space before it when the caret follows a word.
export function insertMention(text, caret, name) {
  const value = String(text || '');
  const at = Math.max(0, Math.min(Number.isInteger(caret) ? caret : value.length, value.length));
  const before = value.slice(0, at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const mention = `${lead}@${name} `;
  return { text: before + mention + value.slice(at), caret: at + mention.length };
}

// Desktop AI apps that can join a Space through the Agent Room (src/agent-room.js).
export const ROOM_APPS = Object.freeze([
  { id: 'dot', name: 'Dot', app: 'ChatGPT app' },
  { id: 'duet', name: 'Duet', app: 'Claude app' },
  { id: 'grok', name: 'Grok Bot', app: 'Grok Bot' },
  { id: 'other', name: 'Agent', app: 'Another MCP app' },
]);

export function missingRoomApps(agents) {
  return ROOM_APPS.filter(app => app.id !== 'other' && !agents.some(agent => agent.app === app.id));
}

export function roomAgentListening(agent, now = Date.now()) {
  if (agent?.waiting) return true;
  if (!agent?.remote || agent.remote.online === false || !agent.remote.paired) return false;
  if (agent.remote.subscribedUntil) return agent.remote.subscribedUntil > now;
  return Boolean(agent.remote.checkedAt && agent.wake?.method === 'webhook' && agent.wake?.remote);
}

export function listeningSummary(agents, now = Date.now()) {
  const remote = agents.filter(agent => roomAgentUsesRemote(agent) && !roomAgentListening(agent, now));
  if (remote.length) {
    const live = agents.length - remote.length;
    const verified = remote.filter(agent => agent.remote.online && agent.remote.paired && agent.remote.checkedAt).length;
    const listening = agents.filter(agent => roomAgentListening(agent, now)).length;
    return (live ? listening + ' listening · ' : '') + verified + ' of ' + remote.length + ' remote verified';
  }
  return `${agents.filter(agent => roomAgentListening(agent, now)).length} of ${agents.length} app${agents.length === 1 ? '' : 's'} listening`;
}

// True only when an app is actually using a completed remote cloud pairing (not an abandoned OAuth code when used locally).
export function roomAgentUsesRemote(agent) {
  if (!agent?.remote) return false;
  const hasLocalActivity = Boolean(agent.lastSeenAt || (agent.wake?.method && !agent.wake.remote && agent.wake.method !== 'off'));
  if (!agent.remote.paired && hasLocalActivity) return false;
  return true;
}

// Plain-English connection status for an app in the Agent Room.
export function roomAgentStatus(agent, now = Date.now()) {
  if (agent.waiting) return 'Listening';
  if (roomAgentUsesRemote(agent)) {
    if (agent.remote?.online === false) return 'Gateway offline';
    if (!agent.remote.paired) return 'Pairing required';
    if (agent.remote?.subscribedUntil && agent.remote.subscribedUntil <= now) return 'Subscription expired';
    if (agent.wake?.status === 'waking') return 'Waking up…';
    if (agent.remote?.subscribedUntil > now) return 'Events active';
    if (roomAgentListening(agent, now)) return 'Listening';
    if (agent.remote?.checkedAt) return 'Remote verified';
    return 'Awaiting check';
  }
  if (agent.wake?.status === 'waking') return 'Waking up…';
  if (agent.wake?.status === 'offline' && agent.wake?.method !== 'desktop') return 'Offline';
  if (!agent.lastSeenAt) return agent.wake?.method === 'desktop' ? 'Ready to join' : 'Not connected yet';
  return `Seen ${timeAgo(agent.lastSeenAt, now)}`;
}

function timeAgo(iso, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

// How an app last reached the room, as the server recorded it (agent.via). `short` fits the rail.
const ROOM_CONNECTIONS = Object.freeze({
  'workspace-mcp': { short: 'MCP', label: 'MCP', detail: 'Convoke MCP installed in the app, shared by every Space' },
  mcp: { short: 'Space MCP', label: 'MCP for this Space', detail: 'An MCP config set up for this Space only' },
  launcher: { short: 'Launcher', label: 'PowerShell launcher', detail: 'The app runs the room command Convoke saved for this Space' },
  remote: { short: 'Cloud', label: 'Cloud gateway', detail: 'The app reaches Convoke over the HTTPS gateway' },
  local: { short: 'Local', label: 'Local connection', detail: 'A local client on this computer' },
});
export function roomAgentConnection(agent, now = Date.now()) {
  const known = ROOM_CONNECTIONS[agent?.via?.method];
  if (!known) return null;
  const at = agent.via.at || null;
  return { method: agent.via.method, ...known, at, summary: `Connected via ${known.label}${at ? ` · last used ${timeAgo(at, now)}` : ''}` };
}

const ROOM_WAKES = Object.freeze({
  desktop: 'Auto-wake: open desktop window', webhook: 'Auto-wake: Grok webhook',
  events: 'Auto-wake: Dot events', routine: 'Auto-wake: scheduled check',
});
export function roomAgentWakeLabel(agent) {
  return ROOM_WAKES[agent?.wake?.method] || 'Auto-wake off';
}

export function spaceMessageAuthor(message, state) {
  if (message.externalAgent) return { kind: 'external', name: message.externalAgent.name };
  if (message.kind === 'info' || message.senderId === 'system') return { kind: 'system', name: 'Convoke' };
  if (message.senderId === 'you') return message.member ? { kind: 'member', name: message.member.name } : { kind: 'host', name: 'You' };
  const teammate = message.teammateId && (state?.teammates || []).find(item => item.id === message.teammateId);
  return { kind: 'teammate', name: teammate?.name || message.runtimeName || 'Teammate', teammate: teammate || null };
}

// Each desktop app keeps one face and one name colour in the room.
const ROOM_APP_PRESETS = Object.freeze({ dot: 'circle-green', duet: 'blob-coral', grok: 'square-violet' });
export const roomAppPreset = agent => ROOM_APP_PRESETS[agent?.app] || agentPfpPreset(agent?.id);

// The label beside an app's name, so it is clear which AI is talking.
export function roomAppTag(agent) {
  const app = ROOM_APPS.find(item => item.id === agent?.app);
  return !app || app.id === 'other' || app.app === agent?.name ? 'App' : app.app;
}

// "Dot", "Dot and Duet", "Dot, Duet and Grok Bot".
export function joinNames(names) {
  if (names.length < 2) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

// Who wrote a message, as a key that stays the same across their messages.
export function roomAuthorKey(message) {
  if (message.externalAgent) return `app:${message.externalAgent.id}`;
  if (message.kind === 'info' || message.senderId === 'system') return 'system';
  if (message.senderId === 'you') return message.member ? `member:${message.member.id || message.member.name}` : 'host';
  return `teammate:${message.teammateId || message.runtimeName || message.senderId}`;
}

// Day dividers, Convoke notes, and messages. A message sent by the same author within a few
// minutes of their previous one continues that block without repeating the name and picture.
export const ROOM_GROUP_GAP_MS = 5 * 60000;
export function layoutRoomFeed(messages, now = new Date()) {
  const items = [];
  let day = '';
  let previous = null;
  for (const message of messages) {
    const key = dayKey(message.createdAt);
    if (key && key !== day) {
      items.push({ type: 'day', key: `day:${key}`, label: formatDayLabel(message.createdAt, now) });
      day = key;
      previous = null;
    }
    const author = roomAuthorKey(message);
    if (author === 'system') {
      items.push({ type: 'event', key: message.id, message });
      previous = null;
      continue;
    }
    const gap = previous ? Date.parse(message.createdAt) - Date.parse(previous.message.createdAt) : NaN;
    previous = { type: 'message', key: message.id, message, author, continued: previous?.author === author && gap >= 0 && gap < ROOM_GROUP_GAP_MS };
    items.push(previous);
  }
  return items;
}

// An app that read the latest messages, has not posted since, and stopped listening is most
// likely writing a reply. Apps report nothing while they think, so this lasts a few minutes at most.
export const ROOM_REPLYING_MS = 3 * 60000;
export function replyingApps(agents, messages, now = Date.now()) {
  return agents.filter(agent => {
    if (agent.waiting || !agent.lastReadId) return false;
    const active = Math.max(Date.parse(agent.lastSeenAt) || 0, Date.parse(agent.lastReadAt) || 0);
    if (!(now - active < ROOM_REPLYING_MS)) return false;
    const index = messages.findIndex(message => message.id === agent.lastReadId);
    return index >= 0 && !messages.slice(index + 1).some(message => message.externalAgent?.id === agent.id);
  });
}

// Where "@Name" appears for a known name, matched the way the room server does. Longer names win,
// so "@Grok Bot" is one mention, not "@Grok".
export function findMentions(text, names) {
  const value = String(text || '');
  const sorted = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!sorted.length || !value.includes('@')) return [];
  const pattern = new RegExp(`(^|[^\\w@])@(${sorted.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?!\\w)`, 'gi');
  return [...value.matchAll(pattern)].map(match => {
    const start = match.index + match[1].length;
    return { start, end: start + 1 + match[2].length, name: sorted.find(name => name.toLowerCase() === match[2].toLowerCase()) };
  });
}

// Wraps known @mentions in rendered message text, leaving code and links alone. Returns true when
// one of `selfNames` was mentioned.
function highlightMentions(root, names, selfNames) {
  const doc = root.ownerDocument;
  const self = new Set(selfNames.map(name => name.toLowerCase()));
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes = [];
  while (walker.nextNode()) {
    if (walker.currentNode.data.includes('@') && !walker.currentNode.parentElement?.closest('code, pre, a')) nodes.push(walker.currentNode);
  }
  let mentioned = false;
  for (const node of nodes) {
    const found = findMentions(node.data, names);
    if (!found.length) continue;
    const parts = doc.createDocumentFragment();
    let at = 0;
    for (const { start, end, name } of found) {
      parts.append(node.data.slice(at, start));
      const pill = doc.createElement('span');
      pill.className = 'space-mention';
      pill.textContent = node.data.slice(start, end);
      if (self.has(name.toLowerCase())) { pill.classList.add('is-you'); mentioned = true; }
      parts.append(pill);
      at = end;
    }
    parts.append(node.data.slice(at));
    node.replaceWith(parts);
  }
  return mentioned;
}

function hashHue(text) {
  let hash = 0;
  for (const char of String(text || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return hash % 360;
}

const shortTime = date => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function pfpImageUrl(tm) {
  if (tm?.pfp?.kind !== 'custom' || !tm.pfp.customAsset) return null;
  return `/api/teammates/${encodeURIComponent(tm.id)}/pfp${tm.pfp.updatedAt ? `?v=${encodeURIComponent(tm.pfp.updatedAt)}` : ''}`;
}

function teammatePfp(tm, size = 'sm', { state } = {}) {
  const node = createPfp({
    preset: tm.pfp?.preset || agentPfpPreset(tm.id),
    image: pfpImageUrl(tm),
    state: state || (tm.paused ? 'idle' : tm.status),
    label: tm.name,
    statusText: tm.statusLine || '',
    interactive: size === 'sm',
  });
  node.classList.add(`space-pfp-${size}`);
  return node;
}

// An app's picture shows whether it is listening (green), replying (turning ring) or away.
function appPfp(agent, replying = false) {
  const listening = roomAgentListening(agent);
  return createPfp({
    preset: roomAppPreset(agent),
    state: replying ? 'working' : listening ? 'done' : 'idle',
    expression: replying ? 'active' : listening ? 'calm' : 'sleepy',
    label: agent.name,
  });
}

function setHue(node, hue, saturation) {
  // CSSOM custom properties, which the app's style-src policy allows (style attributes are not).
  node.style.setProperty('--who-hue', String(hue));
  node.style.setProperty('--who-sat', `${saturation}%`);
}

function monogram(name, hue, saturation = 42) {
  const node = document.createElement('span');
  node.className = 'space-monogram';
  node.setAttribute('aria-hidden', 'true');
  node.textContent = (String(name || '?').trim()[0] || '?').toUpperCase();
  if (hue !== undefined) { setHue(node, hue, saturation); node.classList.add('has-hue'); }
  return node;
}

const FEED_LIMIT = 150;

export function installSpaces({
  sidebarList, addBtn, pageRoot, titleEl, metaEl, dialog, request, child, toast, confirmAction, getState,
  renderMarkdown, onOpenSpace, onOpenTeammate, onRefreshState,
}) {
  const notes = new Map(); // spaceId -> { text, saved, loading }
  const gatewayUI = roomGatewayUI({ child, request, toast, copyBlock, getState });
  let built = null; // { id, elements }

  const spaces = () => getState()?.spaces || [];
  const roomAgentsOf = space => (getState()?.externalAgents || []).filter(agent => agent.spaceId === space.id);
  const teammatesOf = space => space.teammateIds.map(id => (getState()?.teammates || []).find(item => item.id === id)).filter(Boolean);
  const roomMessagesOf = (space, state) => (state?.messages || []).filter(message => message.conversationId === space.conversationId && ['message', 'info'].includes(message.kind));
  const hostName = state => state?.team?.hostName || 'Host';
  // The host's picture shows their initial, or Y for You when they have not set a name.
  const hostPicture = state => monogram(hostName(state) === 'Host' ? 'You' : hostName(state));

  function renderSidebar(activeId = null) {
    if (!sidebarList) return;
    sidebarList.replaceChildren();
    const list = spaces();
    if (!list.length) {
      child(sidebarList, 'p', 'sidebar-teammate-empty', 'No Spaces yet');
      return;
    }
    for (const space of list) {
      const row = child(sidebarList, 'div', 'nav-item space-nav-item');
      row.classList.toggle('active', space.id === activeId);
      const button = child(row, 'button', 'teammate-nav-button');
      button.type = 'button';
      if (space.id === activeId) button.setAttribute('aria-current', 'page');
      child(button, 'span', 'item-name', `# ${space.name}`);
      const working = teammatesOf(space).filter(item => item.status === 'working' && !item.paused);
      const apps = roomAgentsOf(space);
      const status = apps.length ? listeningSummary(apps) : `${space.teammateIds.length} teammate${space.teammateIds.length === 1 ? '' : 's'}`;
      child(button, 'span', 'teammate-nav-status', working.length ? `${working.map(item => item.name).join(', ')} working…` : status + (space.access ? ' · shared' : ''));
      button.onclick = () => onOpenSpace?.(space.id);
      const stack = child(row, 'span', 'space-pfp-stack');
      stack.setAttribute('aria-hidden', 'true');
      const faces = [...apps.map(agent => appPfp(agent)), ...teammatesOf(space).map(tm => teammatePfp(tm, 'xs'))];
      stack.append(...faces.slice(0, 3));
    }
  }

  async function loadNotes(id) {
    const entry = notes.get(id) || { text: '', saved: '', loading: false, loaded: false };
    if (entry.loading || entry.loaded) return entry;
    entry.loading = true;
    notes.set(id, entry);
    try {
      const { notes: text } = await request(`/api/spaces/${encodeURIComponent(id)}/notes`);
      entry.text = entry.saved = text || '';
      entry.loaded = true;
      if (built?.id === id && !built.notesInput.matches(':focus')) built.notesInput.value = entry.text;
      if (built?.id === id) syncNotesButton();
    } catch (error) {
      toast(error.message, { tone: 'error' });
    } finally {
      entry.loading = false;
    }
    return entry;
  }

  function syncNotesButton() {
    if (!built) return;
    const entry = notes.get(built.id);
    built.notesSave.disabled = !entry?.loaded || built.notesInput.value === entry.saved;
  }

  const nearBottom = feed => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
  const pageVisible = () => pageRoot.isConnected && !pageRoot.closest('[hidden]');

  function scrollToLatest() {
    const { feed, jump } = built;
    feed.scrollTop = feed.scrollHeight;
    jump.hidden = true;
    built.unseen = 0;
  }

  // The page skeleton (composer and SPACE.md editor) is built once per Space so live updates
  // never reset what the person is typing; the conversation and rail refresh in place.
  function build(space) {
    clearTimeout(built?.presenceTimer);
    pageRoot.replaceChildren();
    const room = child(pageRoot, 'div', 'space-room');

    const main = child(room, 'section', 'space-room-main');
    main.setAttribute('aria-label', 'Conversation');
    const feed = child(main, 'div', 'space-room-feed');
    feed.setAttribute('role', 'log');
    feed.setAttribute('aria-label', 'Messages');
    feed.tabIndex = 0;
    const dock = child(main, 'div', 'space-room-dock');
    const jump = child(dock, 'button', 'space-room-jump');
    jump.type = 'button';
    jump.hidden = true;
    jump.onclick = scrollToLatest;
    feed.addEventListener('scroll', () => { if (!jump.hidden && nearBottom(feed)) { jump.hidden = true; built.unseen = 0; } }, { passive: true });
    const presence = child(dock, 'div', 'space-room-presence');
    presence.setAttribute('role', 'status');
    const form = child(dock, 'form', 'space-composer');
    const acMenu = child(form, 'div', 'mention-menu space-mention-menu');
    acMenu.hidden = true;
    acMenu.setAttribute('role', 'listbox');
    const input = child(form, 'textarea', 'space-composer-input');
    input.rows = 1;
    input.maxLength = 20000;
    input.setAttribute('aria-label', 'Message the Space');
    const draftsKey = `convoke-space-draft:${space.id}`;
    try { input.value = sessionStorage.getItem(draftsKey) || ''; } catch {}
    let acItems = [];
    let acIndex = 0;
    let acMatch = null;
    const closeAc = () => { acMenu.hidden = true; acItems = []; acMatch = null; };
    const pickAc = candidate => {
      if (!acMatch || !candidate) return;
      const applied = applyMention(input.value, acMatch, candidate.insert || candidate.label);
      input.value = applied.text;
      closeAc();
      input.dispatchEvent(new Event('input'));
      input.focus();
      input.setSelectionRange(applied.cursor, applied.cursor);
    };
    const updateAc = () => {
      const current = spaces().find(item => item.id === space.id) || space;
      const query = mentionQueryAt(input.value, input.selectionStart);
      if (!query) { closeAc(); return; }
      const people = [
        ...roomAgentsOf(current).map(agent => ({
          alias: agent.name.replace(/\s+/g, '').toLowerCase(),
          label: agent.name,
          insert: agent.name,
          hint: roomAppTag(agent),
        })),
        ...teammatesOf(current).map(tm => ({
          alias: (tm.slug || tm.name.replace(/\s+/g, '')).toLowerCase(),
          label: tm.name,
          insert: tm.name,
          hint: 'Teammate',
        })),
      ];
      if (people.length > 1) people.push({ alias: 'all', label: 'all', insert: 'all', hint: 'Everyone in this Space' });
      const filtered = filterMentionCandidates(people, query.query);
      if (!filtered.length) { closeAc(); return; }
      acMatch = query;
      acItems = filtered;
      acIndex = Math.min(acIndex, filtered.length - 1);
      acMenu.replaceChildren();
      filtered.forEach((item, idx) => {
        const option = child(acMenu, 'button', `mention-option${idx === acIndex ? ' active' : ''}`);
        option.type = 'button';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(idx === acIndex));
        child(option, 'span', 'mention-option-label', `@${item.label}`);
        if (item.hint) child(option, 'span', 'mention-option-hint', item.hint);
        option.onmousedown = event => { event.preventDefault(); pickAc(item); };
      });
      acMenu.hidden = false;
    };
    const fit = () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
    };
    input.addEventListener('input', () => {
      fit();
      try {
        if (input.value) sessionStorage.setItem(draftsKey, input.value);
        else sessionStorage.removeItem(draftsKey);
      } catch {}
      updateAc();
    });
    input.addEventListener('blur', () => setTimeout(closeAc, 120));
    const bar = child(form, 'div', 'space-composer-bar');
    const mentions = child(bar, 'div', 'space-mentions');
    mentions.setAttribute('aria-label', 'Mention a teammate or app');
    child(bar, 'span', 'space-composer-hint', 'Enter to send · Shift+Enter for a new line');
    const send = child(bar, 'button', 'send-button space-composer-send', 'Send');
    send.type = 'submit';
    input.addEventListener('keydown', event => {
      if (!acMenu.hidden && acItems.length) {
        if (event.key === 'ArrowDown') { event.preventDefault(); acIndex = (acIndex + 1) % acItems.length; updateAc(); return; }
        if (event.key === 'ArrowUp') { event.preventDefault(); acIndex = (acIndex - 1 + acItems.length) % acItems.length; updateAc(); return; }
        if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.isComposing)) {
          event.preventDefault();
          pickAc(acItems[acIndex]);
          return;
        }
        if (event.key === 'Escape') { event.preventDefault(); closeAc(); return; }
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    });
    form.onsubmit = async event => {
      event.preventDefault();
      closeAc();
      const text = input.value.trim();
      if (!text) return;
      send.disabled = true;
      try {
        const apps = roomAgentsOf(space);
        const result = await request(`/api/spaces/${encodeURIComponent(space.id)}/messages`, { method: 'POST', body: JSON.stringify({ body: text }) });
        input.value = '';
        try { sessionStorage.removeItem(draftsKey); } catch {}
        fit();
        if (built?.id === space.id) built.stick = true;
        if (apps.length && !apps.some(agent => agent.waiting) && !result.runIds?.length) {
          toast('Posted. Apps will see it when they next read the room.');
        } else if (!apps.length && !result.runIds?.length && !result.blocked?.length) toast('Posted. Mention a teammate with @Name to ask them.');
        await onRefreshState?.();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        send.disabled = false;
        input.focus();
      }
    };

    const rail = child(room, 'aside', 'space-rail');
    rail.setAttribute('aria-label', 'Apps, teammates and people in this Space');
    const members = child(rail, 'div', 'space-rail-members');

    const notesSection = child(rail, 'details', 'space-rail-section space-rail-notes');
    child(notesSection, 'summary', 'space-rail-label', 'SPACE.md notes');
    child(notesSection, 'p', 'settings-help', 'Shared notes that teammates and apps read before answering in this Space.');
    const notesInput = child(notesSection, 'textarea', 'teammate-md-editor space-notes-input');
    notesInput.rows = 8;
    notesInput.setAttribute('aria-label', 'SPACE.md notes');
    const notesSave = child(notesSection, 'button', 'secondary-button', 'Save notes');
    notesSave.type = 'button';
    notesInput.addEventListener('input', () => {
      const entry = notes.get(space.id);
      if (entry) entry.text = notesInput.value;
      syncNotesButton();
    });
    notesSave.onclick = async () => {
      notesSave.disabled = true;
      try {
        await request(`/api/spaces/${encodeURIComponent(space.id)}/notes`, { method: 'PUT', body: JSON.stringify({ notes: notesInput.value }) });
        const entry = notes.get(space.id);
        if (entry) entry.saved = notesInput.value;
        toast('Space notes saved.');
      } catch (error) { toast(error.message, { tone: 'error' }); }
      syncNotesButton();
    };

    const actions = child(rail, 'div', 'space-rail-section space-rail-actions');
    const edit = child(actions, 'button', 'secondary-button', 'Edit Space');
    edit.type = 'button';
    edit.onclick = () => openDialog(spaces().find(item => item.id === space.id));
    const remove = child(actions, 'button', 'secondary-button danger-button', 'Delete Space');
    remove.type = 'button';
    remove.onclick = () => {
      const current = spaces().find(item => item.id === space.id);
      if (!current) return;
      confirmAction(`Delete ${current.name}?`, 'This removes the Space and its SPACE.md notes. Its conversation stays in your chat list.', false, async () => {
        try {
          await request(`/api/spaces/${encodeURIComponent(space.id)}`, { method: 'DELETE' });
          notes.delete(space.id);
          built = null;
          toast(`Deleted ${current.name}.`);
          await onRefreshState?.();
          location.hash = '#brief';
        } catch (error) { toast(error.message, { tone: 'error' }); }
      }, { confirmLabel: 'Delete Space' });
    };

    built = { id: space.id, feed, jump, presence, members, mentions, input, notesInput, notesSave, frame: null, sigs: [], unseen: 0, stick: true, limit: FEED_LIMIT, preserveScroll: false, presenceTimer: 0, railSignature: '', mentionSignature: '' };
    const cached = notes.get(space.id);
    if (cached?.loaded) notesInput.value = cached.text;
    void loadNotes(space.id);
    syncNotesButton();
  }

  // ─── The side rail: who is here and what they are doing ───

  function railSection(parent, label, detail = '') {
    const section = child(parent, 'section', 'space-rail-section');
    const head = child(section, 'h3', 'space-rail-label');
    child(head, 'span', '', label);
    if (detail) child(head, 'span', 'space-rail-count', detail);
    return section;
  }

  async function addLocalAppsAndOpen(space, apps = undefined) {
    const result = await request(`/api/spaces/${encodeURIComponent(space.id)}/agents/local`, {
      method: 'POST',
      body: JSON.stringify(apps ? { apps, autoWake: true } : { autoWake: true }),
    });
    const setups = new Map(Object.entries(result.setups || {}));
    await onRefreshState?.();
    const updated = spaces().find(item => item.id === space.id) || space;
    openRoomGuide(updated, setups);
    return result;
  }

  async function switchSpaceToLocal(space) {
    const result = await request(`/api/spaces/${encodeURIComponent(space.id)}/agents/local`, {
      method: 'POST',
      body: JSON.stringify({ useLocal: true, autoWake: true }),
    });
    toast('Switched this Space to local mode and removed pending cloud pairing.');
    await onRefreshState?.();
    return result;
  }

  async function quickNudgeAgent(agent) {
    if (agent.wake?.desktopAvailable && !agent.wake?.remote) {
      const route = agent.lastSeenAt ? 'wake-now' : 'send-prompt';
      const result = await request(`/api/room-agents/${encodeURIComponent(agent.id)}/${route}`, { method: 'POST' });
      toast(result.detail, result.ok ? undefined : { tone: 'error' });
      await onRefreshState?.();
      return;
    }
    const prompts = await request(`/api/room-agents/${encodeURIComponent(agent.id)}/prompts`);
    const useMcp = Boolean(getState()?.localRoomMcp?.[agent.app]?.installed) && agent.app !== 'grok';
    const text = useMcp ? prompts.prompt : (prompts.launcherPrompt || prompts.prompt);
    await navigator.clipboard.writeText(text);
    toast(`Prompt copied. Paste it into ${agent.name}.`);
  }

  async function joinOpenWindows(space) {
    const result = await request(`/api/spaces/${encodeURIComponent(space.id)}/agents/join`, { method: 'POST' });
    toast(result.summary || 'Checked open windows.', result.ok === false ? { tone: 'error' } : undefined);
    await onRefreshState?.();
    return result;
  }

  function memberRow(parent, { picture, name, badge = '', status, tone = '', onClick = null, title = '', actionLabel = '', actionTitle = '', onAction = null }) {
    const wrap = onAction ? child(parent, 'div', 'space-member-row') : parent;
    const row = child(wrap, onClick ? 'button' : 'div', `space-member${tone ? ` is-${tone}` : ''}`);
    if (onClick) { row.type = 'button'; row.onclick = onClick; }
    if (title) row.title = title;
    row.append(picture);
    const text = child(row, 'span', 'space-member-text');
    if (badge) {
      const head = child(text, 'span', 'space-member-head');
      child(head, 'span', 'space-member-name', name);
      child(head, 'span', 'space-member-via', badge);
    } else child(text, 'span', 'space-member-name', name);
    if (status) child(text, 'span', 'space-member-status', status);
    if (onAction && actionLabel) {
      const act = child(wrap, 'button', 'space-member-action', actionLabel);
      act.type = 'button';
      if (actionTitle) act.title = actionTitle;
      act.onclick = async event => {
        event.stopPropagation();
        act.disabled = true;
        try { await onAction(); }
        catch (error) { toast(error.message, { tone: 'error' }); }
        finally { act.disabled = false; }
      };
    }
    return row;
  }

  function renderRail(space, state, all) {
    const apps = roomAgentsOf(space);
    const replying = new Set(replyingApps(apps, all).map(agent => agent.id));
    const teammates = teammatesOf(space);
    const people = (state.team?.members || []).filter(member => space.memberIds.includes(member.id));
    const folders = (state.folders || []).filter(folder => space.pinnedFolderIds.includes(folder.id));
    const signature = JSON.stringify([
      apps.map(agent => [agent.id, agent.name, agent.app, agent.waiting, roomAgentListening(agent), replying.has(agent.id), roomAgentStatus(agent), Boolean(agent.lastSeenAt), Boolean(agent.wake?.desktopAvailable), agent.via?.method, agent.wake?.method]),
      teammates.map(tm => [tm.id, tm.name, tm.status, tm.paused, tm.statusLine, tm.pfp]),
      people.map(member => [member.id, member.name, member.online]),
      folders.map(folder => [folder.id, folder.name]),
      space.access, space.memberIds.length, hostName(state), state.localRoomMcp,
    ]);
    if (signature === built.railSignature) return;
    built.railSignature = signature;
    const { members } = built;
    members.replaceChildren();

    const appsSection = railSection(members, 'Apps', apps.length ? listeningSummary(apps) : '');
    for (const agent of apps) {
      const isReplying = replying.has(agent.id);
      const isListening = roomAgentListening(agent);
      const usesRemote = roomAgentUsesRemote(agent) && Boolean(agent.wake?.remote || agent.remote?.paired);
      const canDesktop = !usesRemote && Boolean(agent.wake?.desktopAvailable);
      const showQuick = !isListening && !isReplying && !usesRemote;
      const quickLabel = !showQuick ? '' : canDesktop ? (agent.lastSeenAt ? 'Wake' : 'Join') : 'Copy';
      const quickTitle = !showQuick ? '' : canDesktop
        ? (agent.lastSeenAt ? `Wake ${agent.name}'s desktop chat` : `Send join prompt to ${agent.name}'s open desktop window`)
        : `Copy join prompt for ${agent.name}`;
      const connection = roomAgentConnection(agent);
      memberRow(appsSection, {
        picture: appPfp(agent, isReplying),
        name: agent.name,
        badge: connection?.short || '',
        status: isReplying ? 'Replying…' : roomAgentStatus(agent),
        tone: isReplying ? 'replying' : isListening ? 'listening' : 'away',
        title: [agent.name, connection?.summary || 'Not connected yet', roomAgentWakeLabel(agent), agent.wake?.detail].filter(Boolean).join('\n'),
        onClick: () => openAgentDialog(space, agent),
        actionLabel: quickLabel,
        actionTitle: quickTitle,
        onAction: showQuick ? () => quickNudgeAgent(agent) : null,
      });
    }
    if (!apps.length) child(appsSection, 'p', 'space-rail-help', 'Add Dot, Duet and Grok Bot locally in one click.');
    const buttons = child(appsSection, 'div', 'space-rail-buttons');
    if (!apps.length) {
      const quickAdd = child(buttons, 'button', 'space-rail-button is-primary', '+ Add Dot, Duet & Grok');
      quickAdd.type = 'button';
      quickAdd.onclick = async () => {
        quickAdd.disabled = true;
        try { await addLocalAppsAndOpen(space); }
        catch (error) { toast(error.message, { tone: 'error' }); }
        finally { quickAdd.disabled = false; }
      };
      const more = child(buttons, 'button', 'space-rail-button', 'Options');
      more.type = 'button';
      more.onclick = () => openRoomGuide(space);
    } else {
      const hasStaleRemote = apps.some(agent => agent.remote && !agent.remote.paired);
      if (hasStaleRemote) {
        const useLocalBtn = child(buttons, 'button', 'space-rail-button is-primary', 'Switch to local');
        useLocalBtn.type = 'button';
        useLocalBtn.title = 'Clear pending cloud pairing and use local desktop connections';
        useLocalBtn.onclick = async () => {
          useLocalBtn.disabled = true;
          try { await switchSpaceToLocal(space); }
          catch (error) { toast(error.message, { tone: 'error' }); }
          finally { useLocalBtn.disabled = false; }
        };
      }
      const joinable = apps.some(agent => !agent.wake?.remote && agent.wake?.desktopAvailable && !roomAgentListening(agent));
      if (joinable) {
        const joinBtn = child(buttons, 'button', `space-rail-button${hasStaleRemote ? '' : ' is-primary'}`, 'Join open windows');
        joinBtn.type = 'button';
        joinBtn.title = 'Send join or wake prompts to open ChatGPT, Claude and Grok Bot windows';
        joinBtn.onclick = async () => {
          joinBtn.disabled = true;
          try { await joinOpenWindows(space); }
          catch (error) { toast(error.message, { tone: 'error' }); }
          finally { joinBtn.disabled = false; }
        };
      }
      const guide = child(buttons, 'button', `space-rail-button${joinable || hasStaleRemote ? '' : ' is-primary'}`, 'Manage apps');
      guide.type = 'button';
      guide.onclick = () => openRoomGuide(space);
    }

    if (teammates.length || !apps.length) {
      const team = railSection(members, 'Teammates', teammates.length ? String(teammates.length) : '');
      if (!teammates.length) child(team, 'p', 'space-rail-help', 'Add teammates with Edit Space.');
      for (const tm of teammates) {
        memberRow(team, {
          picture: teammatePfp(tm),
          name: tm.name,
          status: tm.paused ? 'Paused' : tm.statusLine || (tm.status === 'working' ? 'Working…' : 'Ready'),
          tone: tm.paused ? 'away' : tm.status === 'working' ? 'replying' : '',
          onClick: () => onOpenTeammate?.(tm.id),
        });
      }
    }

    const peopleSection = railSection(members, 'People');
    const host = memberRow(peopleSection, { picture: hostPicture(state), name: 'You', status: hostName(state) === 'Host' ? 'Host' : `${hostName(state)} · host` });
    host.classList.add('is-host');
    if (space.access && !space.memberIds.length) child(peopleSection, 'p', 'space-rail-help', 'Every Team member can join.');
    for (const member of people) {
      memberRow(peopleSection, { picture: monogram(member.name, hashHue(member.name)), name: member.name, status: member.online ? 'Online' : 'Away', tone: member.online ? 'listening' : 'away' });
    }

    if (folders.length) {
      const pinned = railSection(members, 'Pinned folders');
      for (const folder of folders) {
        const chip = child(pinned, 'span', 'space-rail-folder', folder.name);
        chip.title = 'Pinned folder: its project brief, repositories, and open tasks are shared with teammates in this Space.';
      }
    }
  }

  // ─── The conversation ───

  function authorLook(message, author, state) {
    if (author.kind === 'external') {
      const preset = roomAppPreset(message.externalAgent);
      const { hue, saturation } = PFP_PRESETS[preset];
      return { name: author.name, tag: roomAppTag(message.externalAgent), hue, saturation, picture: () => createPfp({ preset, state: 'idle', expression: 'calm', label: author.name }) };
    }
    if (author.kind === 'teammate' && author.teammate) {
      const tm = author.teammate;
      const { hue, saturation } = PFP_PRESETS[tm.pfp?.preset] || PFP_PRESETS[agentPfpPreset(tm.id)];
      return { name: author.name, tag: 'Teammate', hue, saturation, picture: () => teammatePfp(tm, 'msg', { state: 'idle' }) };
    }
    if (author.kind === 'host') return { name: author.name, tag: '', picture: () => hostPicture(state) };
    const hue = hashHue(author.name);
    return { name: author.name, tag: author.kind === 'member' ? 'Member' : 'Teammate', hue, saturation: 42, picture: () => monogram(author.name, hue) };
  }

  function timeNode(parent, className, iso, text) {
    const when = new Date(iso);
    if (Number.isNaN(when.getTime())) return null;
    const node = child(parent, 'time', className, text ?? shortTime(when));
    node.dateTime = iso;
    node.title = when.toLocaleString([], { dateStyle: 'full', timeStyle: 'short' });
    return node;
  }

  function messageBody(parent, text) {
    const body = child(parent, 'div', 'space-msg-body bubble');
    if (renderMarkdown) {
      try { body.append(renderMarkdown(text)); return body; } catch { /* fall back to plain text */ }
    }
    body.classList.add('is-plain');
    body.textContent = text;
    return body;
  }

  function renderItem(feed, item, state, ctx) {
    if (item.type === 'day') {
      const divider = child(feed, 'div', 'space-day');
      divider.setAttribute('role', 'separator');
      child(divider, 'span', '', item.label);
      return divider;
    }
    if (item.type === 'event') {
      const event = child(feed, 'div', 'space-event');
      child(event, 'span', 'space-event-text', item.message.body || '');
      timeNode(event, 'space-event-time', item.message.createdAt);
      return event;
    }
    const { message, continued } = item;
    const author = spaceMessageAuthor(message, state);
    const look = authorLook(message, author, state);
    const row = child(feed, 'article', `space-msg space-msg-${author.kind}${continued ? ' is-continued' : ''}`);
    if (look.hue !== undefined) setHue(row, look.hue, look.saturation);
    const gutter = child(row, 'div', 'space-msg-gutter');
    if (continued) timeNode(gutter, 'space-msg-stamp', message.createdAt);
    else gutter.append(look.picture());
    const main = child(row, 'div', 'space-msg-main');
    if (continued) child(main, 'span', 'sr-only', `${look.name}: `);
    else {
      const head = child(main, 'div', 'space-msg-head');
      child(head, 'span', 'space-msg-name', look.name);
      if (look.tag) child(head, 'span', 'space-msg-tag', look.tag);
      timeNode(head, 'space-msg-time', message.createdAt);
    }
    const body = messageBody(main, message.body || '');
    if (highlightMentions(body, ctx.names, ctx.self) && author.kind !== 'host') row.classList.add('mentions-you');
    return row;
  }

  function introCopy(space, state, empty) {
    const apps = roomAgentsOf(space);
    const teammates = teammatesOf(space).map(tm => tm.name);
    const listening = apps.filter(agent => agent.waiting).map(agent => agent.name);
    if (!empty) return 'Everyone here sees every message. Use @Name to address someone.';
    if (apps.length && listening.length) return `${joinNames(listening)} ${listening.length === 1 ? 'is' : 'are'} listening and will see your first message right away.`;
    if (apps.length) return 'Choose Setup & resume to bring apps into this conversation, then say hello.';
    if (teammates.length) return `Ask a teammate by name, like @${teammates[0]}. Teammates can hand work to each other, up to three times per request.`;
    return 'Connect an app or add teammates to start a conversation.';
  }

  function renderIntro(feed, space, state, copy, truncated, shown, total) {
    const intro = child(feed, 'div', 'space-room-intro');
    if (truncated) {
      child(intro, 'p', 'space-room-intro-text', `Showing the latest ${shown} of ${total} messages.`);
      const older = child(intro, 'button', 'space-rail-button', 'Show earlier messages');
      older.type = 'button';
      older.onclick = () => {
        if (built?.id !== space.id) return;
        built.limit += FEED_LIMIT;
        built.preserveScroll = true;
        renderPage(space.id);
      };
      return;
    }
    const faces = child(intro, 'div', 'space-room-intro-faces');
    faces.setAttribute('aria-hidden', 'true');
    for (const agent of roomAgentsOf(space).slice(0, 4)) faces.append(createPfp({ preset: roomAppPreset(agent), state: 'idle', expression: 'happy', label: agent.name }));
    for (const tm of teammatesOf(space).slice(0, 4)) faces.append(teammatePfp(tm, 'msg', { state: 'idle' }));
    if (!faces.childElementCount) faces.append(monogram('#'));
    child(intro, 'h2', 'space-room-intro-title', `Welcome to #${space.name}`);
    child(intro, 'p', 'space-room-intro-text', `This is the start of the room. ${copy}`);
    if (!roomAgentsOf(space).length) {
      const introActions = child(intro, 'div', 'space-rail-buttons');
      const quickAdd = child(introActions, 'button', 'send-button space-intro-connect', 'Add Dot, Duet & Grok Bot');
      quickAdd.type = 'button';
      quickAdd.onclick = async () => {
        quickAdd.disabled = true;
        try { await addLocalAppsAndOpen(space); }
        catch (error) { toast(error.message, { tone: 'error' }); }
        finally { quickAdd.disabled = false; }
      };
    }
  }

  function renderFeed(space, state, all) {
    const { feed, jump } = built;
    const messages = all.slice(-built.limit);
    const truncated = all.length > messages.length;
    const appNames = roomAgentsOf(space).flatMap(agent => {
      const compact = agent.name.replace(/\s+/g, '');
      const short = agent.app === 'grok' && /^grok\b/i.test(agent.name) ? 'Grok' : '';
      return [agent.name, compact, short].filter(Boolean);
    });
    const names = [...appNames, ...teammatesOf(space).map(tm => tm.name), hostName(state), ...(state.team?.members || []).map(member => member.name), 'all', 'everyone'];
    const ctx = { names, self: [hostName(state)] };
    const copy = introCopy(space, state, !messages.length);
    const faces = [...roomAgentsOf(space).map(agent => agent.id), ...space.teammateIds].slice(0, 8);
    const frame = JSON.stringify([space.name, truncated, truncated ? [messages.length, all.length] : null, copy, names, faces, dayKey(new Date().toISOString())]);
    const items = layoutRoomFeed(messages);
    const sigs = items.map(item => item.type === 'day' ? item.key : `${item.key}:${item.message.body?.length || 0}:${item.continued ? 1 : 0}`);
    const wasNear = nearBottom(feed);
    const prevHeight = feed.scrollHeight;
    const prevTop = feed.scrollTop;
    const appends = built.frame === frame && built.sigs.length <= sigs.length && built.sigs.every((sig, index) => sig === sigs[index]);
    if (appends && built.sigs.length === sigs.length && !built.stick) return;
    let incoming = 0;
    if (appends) {
      for (const item of items.slice(built.sigs.length)) {
        const node = renderItem(feed, item, state, ctx);
        node.classList.add('is-new');
        if (item.type !== 'day' && roomAuthorKey(item.message) !== 'host') incoming++;
      }
    } else {
      feed.replaceChildren();
      renderIntro(feed, space, state, copy, truncated, messages.length, all.length);
      for (const item of items) renderItem(feed, item, state, ctx);
    }
    built.frame = frame;
    built.sigs = sigs;
    if (built.preserveScroll) {
      built.preserveScroll = false;
      feed.scrollTop = Math.max(0, feed.scrollHeight - prevHeight + prevTop);
    } else if (built.stick || wasNear) {
      built.stick = false;
      scrollToLatest();
    } else if (incoming) {
      built.unseen += incoming;
      jump.textContent = `${built.unseen} new message${built.unseen === 1 ? '' : 's'} ↓`;
      jump.hidden = false;
    }
  }

  function renderPresence(space, all) {
    const { presence } = built;
    const replying = replyingApps(roomAgentsOf(space), all).map(agent => agent.name);
    const working = teammatesOf(space).filter(tm => tm.status === 'working' && !tm.paused).map(tm => tm.name);
    const parts = [];
    if (replying.length) parts.push(`${joinNames(replying)} ${replying.length === 1 ? 'is' : 'are'} replying…`);
    if (working.length) parts.push(`${joinNames(working)} ${working.length === 1 ? 'is' : 'are'} working…`);
    const text = parts.join(' · ');
    if (presence.dataset.text !== text) {
      presence.dataset.text = text;
      presence.replaceChildren();
      if (text) {
        const dots = child(presence, 'span', 'space-typing-dots');
        dots.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < 3; index++) child(dots, 'span');
        child(presence, 'span', '', text);
      }
    }
    // Replying is inferred from time, so look again even when nothing new arrives.
    clearTimeout(built.presenceTimer);
    if (replying.length) built.presenceTimer = setTimeout(() => { if (built?.id === space.id && pageVisible()) renderPage(space.id); }, 20000);
  }

  function renderComposer(space) {
    const { mentions, input } = built;
    const people = [...roomAgentsOf(space), ...teammatesOf(space)];
    const signature = people.map(item => `${item.id}:${item.name}`).join();
    input.placeholder = people.length ? `Message #${space.name} · @mention someone to address them` : `Post a note to #${space.name}`;
    if (signature === built.mentionSignature) return;
    built.mentionSignature = signature;
    mentions.replaceChildren();
    const chipItems = people.map(tm => ({ name: tm.name, title: tm.app ? `Mention ${tm.name}` : `Mention ${tm.name}` }));
    if (people.length > 1) chipItems.push({ name: 'all', title: 'Address everyone in this Space' });
    for (const item of chipItems) {
      const chip = child(mentions, 'button', 'space-mention-chip', `@${item.name}`);
      chip.type = 'button';
      chip.title = item.title;
      chip.onclick = () => {
        const next = insertMention(input.value, input.selectionStart, item.name);
        input.value = next.text;
        input.dispatchEvent(new Event('input'));
        input.focus();
        input.setSelectionRange(next.caret, next.caret);
      };
    }
  }

  function renderPage(id) {
    const state = getState();
    const space = spaces().find(item => item.id === id);
    if (!space || !pageRoot) return;
    if (built?.id !== id || !pageRoot.contains(built.feed)) build(space);
    const apps = roomAgentsOf(space);
    if (titleEl) titleEl.textContent = `# ${space.name}`;
    if (metaEl) {
      metaEl.textContent = [
        apps.length ? listeningSummary(apps) : null,
        space.teammateIds.length ? `${space.teammateIds.length} teammate${space.teammateIds.length === 1 ? '' : 's'}` : null,
        space.memberIds.length ? `${space.memberIds.length} member${space.memberIds.length === 1 ? '' : 's'}` : null,
        SPACE_ACCESS_LABELS[space.access || ''],
      ].filter(Boolean).join(' · ');
    }
    const all = roomMessagesOf(space, state);
    renderFeed(space, state, all);
    renderPresence(space, all);
    renderRail(space, state, all);
    renderComposer(space);
    syncGuideStatus(space);
  }

  function checkList(form, legend, items, selected, name) {
    const set = child(form, 'fieldset', 'space-pick-list');
    child(set, 'legend', 'form-label', legend);
    if (!items.length) child(set, 'p', 'dialog-help', name === 'teammate' ? 'No teammates yet.' : name === 'member' ? 'Invite people in Settings → Team first.' : 'No folders yet.');
    for (const item of items) {
      const label = child(set, 'label', 'space-pick');
      const box = child(label, 'input');
      box.type = 'checkbox';
      box.name = name;
      box.value = item.id;
      box.checked = selected.includes(item.id);
      child(label, 'span', '', item.name);
    }
    return () => [...set.querySelectorAll('input:checked')].map(box => box.value);
  }

  function openDialog(space = null) {
    if (!dialog) return;
    const state = getState() || {};
    dialog.replaceChildren();
    const form = child(dialog, 'form', 'room-form space-form');
    const head = child(form, 'div', 'dialog-header');
    const heading = child(head, 'h2', '', space ? `Edit ${space.name}` : 'New Space');
    heading.id = 'spaceDialogTitle';
    dialog.setAttribute('aria-labelledby', heading.id);
    const cancel = child(head, 'button', 'secondary-button', 'Cancel');
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    const nameLabel = child(form, 'label', 'form-label', 'Name');
    nameLabel.htmlFor = 'spaceName';
    const name = child(form, 'input');
    Object.assign(name, { id: 'spaceName', type: 'text', required: true, maxLength: 80, placeholder: 'convoke-v0.2', autocomplete: 'off', value: space?.name || '' });
    const teammates = checkList(form, 'Teammates', state.teammates || [], space?.teammateIds || [], 'teammate');
    const members = checkList(form, 'People (Team members)', state.team?.members || [], space?.memberIds || [], 'member');
    const folders = checkList(form, 'Pinned folders (shared context for teammates)', state.folders || [], space?.pinnedFolderIds || [], 'folder');
    const accessLabel = child(form, 'label', 'form-label', 'Team access');
    accessLabel.htmlFor = 'spaceAccess';
    const access = child(form, 'select');
    access.id = 'spaceAccess';
    for (const [value, label] of Object.entries(SPACE_ACCESS_LABELS)) {
      const option = child(access, 'option', '', label);
      option.value = value;
      if (value === 'agents' && !state.team?.sharedAgentUse) {
        option.disabled = true;
        option.textContent = `${label} (allow in Settings → Team first)`;
      }
    }
    access.value = space?.access || '';
    child(form, 'p', 'dialog-help', 'People you pick are the only Team members who see this Space. With no one picked, every Team member can see it once it is shared. Members ask teammates over HTTPS sharing only.');
    let notesInput = null;
    if (!space) {
      const notesLabel = child(form, 'label', 'form-label', 'SPACE.md (shared notes)');
      notesLabel.htmlFor = 'spaceNotes';
      notesInput = child(form, 'textarea');
      Object.assign(notesInput, { id: 'spaceNotes', rows: 4, maxLength: 60000, placeholder: 'Release target: Friday. Keep experimental flags gated.' });
    }
    const actions = child(form, 'div', 'dialog-actions');
    const submit = child(actions, 'button', 'send-button', space ? 'Save Space' : 'Create Space');
    submit.type = 'submit';
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      const payload = { name: name.value, teammateIds: teammates(), memberIds: members(), pinnedFolderIds: folders(), access: access.value || null };
      try {
        if (space) {
          await request(`/api/spaces/${encodeURIComponent(space.id)}`, { method: 'PATCH', body: JSON.stringify({ ...payload, revision: space.revision }) });
          dialog.close();
          await onRefreshState?.();
        } else {
          if (notesInput.value.trim()) payload.notes = notesInput.value;
          const created = await request('/api/spaces', { method: 'POST', body: JSON.stringify(payload) });
          dialog.close();
          await onRefreshState?.();
          onOpenSpace?.(created.space.id);
        }
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
    name.focus();
  }

  function dialogFrame(titleText) {
    dialog.replaceChildren();
    const form = child(dialog, 'form', 'room-form space-form space-app-form');
    const head = child(form, 'div', 'dialog-header');
    const heading = child(head, 'h2', '', titleText);
    heading.id = 'spaceDialogTitle';
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = child(head, 'button', 'secondary-button', 'Close');
    close.type = 'button';
    close.onclick = () => dialog.close();
    return form;
  }

  function copyBlock(parent, label, text) {
    const wrap = child(parent, 'div', 'space-app-copy');
    const row = child(wrap, 'div', 'space-app-copy-head');
    child(row, 'span', 'form-label', label);
    const copy = child(row, 'button', 'secondary-button', 'Copy');
    copy.type = 'button';
    copy.onclick = () => navigator.clipboard.writeText(text).then(() => toast(`${label} copied.`), () => toast('Could not copy. Select the text instead.', { tone: 'error' }));
    child(wrap, 'pre', 'space-app-code', text);
  }

  // Update only the indicators. Opening a config or selecting text should survive a new wait.
  function syncGuideStatus(space) {
    if (!dialog?.open) return;
    const apps = roomAgentsOf(space);
    const gateway = getState()?.roomGateway;
    const badge = dialog.querySelector('[data-gateway-status]');
    if (badge && gateway) badge.textContent = gateway.mode === 'off' ? 'Local only' : gateway.online ? 'Gateway running' : gateway.starting ? 'Starting…' : 'Gateway offline';
    const detail = dialog.querySelector('[data-gateway-detail]');
    if (detail && gateway) detail.textContent = gateway.error || (gateway.origin || '') +
      (gateway.mode === 'proxy' ? ' → 127.0.0.1:' + gateway.port : ' · Tailscale Funnel') + (gateway.verifiedAt ? ' · HTTPS verified' : '');
    for (const summary of dialog.querySelectorAll('[data-remote-status]')) {
      const app = apps.find(item => item.id === summary.dataset.remoteStatus);
      summary.textContent = remoteStatus(app) || 'Remote access revoked';
    }
    for (const via of dialog.querySelectorAll('[data-room-via]')) {
      const agent = apps.find(item => item.id === via.dataset.roomVia);
      showConnection(via, agent, Boolean(agent && getState()?.localRoomMcp?.[agent.app]?.installed) && agent?.app !== 'grok');
    }
    for (const status of dialog.querySelectorAll('[data-room-status]')) {
      const agent = apps.find(item => item.id === status.dataset.roomStatus);
      status.textContent = agent ? roomAgentStatus(agent) : 'Disconnected';
      status.classList.toggle('online', Boolean(agent && roomAgentListening(agent)));
    }
    for (const note of dialog.querySelectorAll('[data-wake-detail]')) {
      const agent = apps.find(item => item.id === note.dataset.wakeDetail);
      note.textContent = agent?.wake?.detail || '';
    }
  }

  function wakeSettings(card, agent, setup) {
    const canSubscribe = agent.app === 'dot' && agent.remote;
    const saved = canSubscribe && !agent.remote.eventsPaused && agent.wake?.method === 'off'
      ? { ...agent.wake, method: 'events' } : agent.wake;
    if (!saved) return;
    const box = child(card, 'details', 'space-wake');
    const title = child(box, 'summary');
    const labels = { off: 'Off', routine: 'Scheduled check', webhook: 'Grok webhook', desktop: 'Windows desktop', events: 'Dot events' };
    const describe = value => { title.textContent = `Auto-wake · ${labels[value.method]}${value.fallback ? ' + Windows' : ''}`; };
    describe(saved);
    const fields = child(box, 'div', 'space-wake-fields');
    const detail = child(fields, 'p', 'dialog-help space-wake-detail', saved.detail);
    detail.dataset.wakeDetail = agent.id;
    detail.setAttribute('role', 'status');
    const summaryNote = child(fields, 'p', 'dialog-help');
    const method = child(fields, 'select');
    method.setAttribute('aria-label', `Wake method for ${agent.name}`);
    for (const [value, label] of Object.entries(labels)) {
      if (value === 'events' && !canSubscribe) continue;
      if (value === 'webhook' && (agent.app !== 'grok' || !setup.webhookRoutine)) continue;
      if (value === 'desktop' && !saved.desktopAvailable) continue;
      child(method, 'option', '', label).value = value;
    }
    method.value = saved.method;
    const source = child(fields, 'label', 'space-pick');
    const remote = child(source, 'input');
    Object.assign(remote, { type: 'checkbox', checked: Boolean(agent.remote && (saved.remote || saved.method === 'off')) });
    child(source, 'span', '', 'Use the remote MCP connector');
    const native = child(fields, 'div', 'space-wake-fields');
    const hook = child(fields, 'div', 'space-wake-fields');
    const input = (label, placeholder) => {
      const field = child(hook, 'label', 'form-label', label);
      const control = child(field, 'input');
      Object.assign(control, { type: 'password', autocomplete: 'off', placeholder, spellcheck: false });
      return control;
    };
    const url = input('Routine webhook URL', 'https://…');
    const key = input('Webhook key', 'Key or Authorization header');
    const hint = child(hook, 'p', 'dialog-help');
    const alternative = child(fields, 'label', 'space-pick');
    const fallback = child(alternative, 'input');
    Object.assign(fallback, { type: 'checkbox', checked: saved.fallback });
    child(alternative, 'span', '', 'Try Windows if the routine does not respond');
    const windows = child(fields, 'div', 'space-wake-fields');
    const instructions = child(windows, 'p', 'dialog-help');
    const winActions = child(windows, 'div', 'space-gateway-actions');
    const probe = child(winActions, 'button', 'secondary-button', 'Check window without sending');
    probe.type = 'button';
    const sendNow = child(winActions, 'button', 'secondary-button space-send-prompt', `Send join prompt to ${agent.name}`);
    sendNow.type = 'button';
    const probeResult = child(windows, 'p', 'dialog-help');
    probeResult.setAttribute('role', 'status');
    const endpoint = `/api/room-agents/${encodeURIComponent(agent.id)}`;
    probe.onclick = async () => {
      probe.disabled = true;
      probeResult.textContent = 'Checking the marked chat…';
      try { probeResult.textContent = (await request(endpoint + '/probe', { method: 'POST' })).detail; }
      catch (error) { probeResult.textContent = error.message; }
      finally { probe.disabled = false; }
    };
    sendNow.onclick = async () => {
      sendNow.disabled = true;
      probeResult.textContent = `Sending join prompt to ${agent.name}…`;
      try {
        const result = await request(endpoint + '/send-prompt', { method: 'POST' });
        probeResult.textContent = result.detail;
        toast(result.detail, result.ok ? undefined : { tone: 'error' });
      } catch (error) {
        probeResult.textContent = error.message;
        toast(error.message, { tone: 'error' });
      } finally { sendNow.disabled = false; }
    };
    const save = child(fields, 'button', 'secondary-button space-wake-save', 'Save auto-wake');
    save.type = 'button';
    let current = saved;
    const sync = () => {
      const mode = method.value;
      const scheduled = mode === 'routine';
      const webhook = mode === 'webhook';
      source.hidden = !agent.remote || !(webhook || scheduled);
      summaryNote.textContent = mode === 'events'
        ? 'Ask Dot to subscribe using the remote instructions. Events signal new messages right away and may use your plan allowance.'
        : webhook && !source.hidden && remote.checked
          ? 'Signals new messages right away with a 5-second debounce while allowing three minutes to reply. Runs may use your plan allowance.'
          : mode === 'desktop'
            ? 'Wakes after 10 seconds away when no live listener is active, with a 30-second cooldown and three minutes to reply.'
            : 'Only wake for unread messages after at least 60 seconds away. Allow three minutes to reply and five minutes between wake cycles. Runs may use your plan allowance.';
      save.disabled = mode === 'events' && current.method === 'events';
      hook.hidden = !webhook;
      hint.textContent = 'Only a fixed unread signal goes to Grok. Keep the webhook private.' + (current.method === 'webhook' ? ' Leave both fields empty to keep the saved values.' : '');
      native.hidden = !scheduled && !webhook;
      native.replaceChildren();
      if (mode === 'events') {
        child(native, 'p', 'dialog-help', 'Enable events here, then ask Dot to subscribe. Choose Off to remove the subscription and block renewals.');
        native.hidden = false;
      } else if (scheduled || webhook) {
        child(native, 'p', 'dialog-help', webhook
          ? 'Paste this into Grok Bot to create the routine. Copy its webhook URL and key below, then save.'
          : remote.checked ? 'Save here and use the instructions in the connected app. Verify a scheduled run can call room_read.'
          : 'Save here and paste one prompt into the app to schedule its checks. The app needs access to this computer. A cloud-only routine cannot reach this room.');
        const prompts = remote.checked ? [['Remote routine', remoteInstructions(agent.app, agent.id, mode)]]
          : webhook ? [['Webhook routine', setup.webhookRoutine]]
          : [['PowerShell routine', setup.launcherRoutine], ['MCP routine', agent.app !== 'grok' && setup.routinePrompt]];
        for (const [label, prompt] of prompts) {
          if (!prompt) continue;
          const panel = child(native, 'details');
          child(panel, 'summary', '', label);
          copyBlock(panel, 'Routine instructions', prompt);
        }
      } else if (mode === 'off' && current.method !== 'off') {
        native.hidden = false;
        child(native, 'p', 'dialog-help', 'Saving Off removes the saved webhook and stops local wake attempts. Pause any scheduled routine in the other app too.');
      }
      alternative.hidden = !saved.desktopAvailable || !(scheduled || webhook);
      windows.hidden = mode !== 'desktop' && (alternative.hidden || !fallback.checked);
      const timing = scheduled ? 'After 12 minutes without a response, ' : webhook ? 'After two minutes without a response, ' : '';
      const startup = mode === 'desktop' ? ' Convoke also resumes the marked chat automatically on startup if it is not listening.' : '';
      instructions.textContent = timing + 'Convoke can send a fixed reminder in the marked desktop chat.' + startup + ' Click Send join prompt once to start a chat without copy-pasting, or paste the prompt manually. Keep the composer empty and unfocused.';
    };
    method.onchange = fallback.onchange = remote.onchange = sync;
    sync();
    save.onclick = async () => {
      const payload = { method: method.value, fallback: !alternative.hidden && fallback.checked, remote: !source.hidden && remote.checked };
      if (method.value === 'webhook') Object.assign(payload, { url: url.value.trim(), key: key.value.trim() });
      save.disabled = true;
      try {
        await request(endpoint + '/wake', { method: 'PUT', body: JSON.stringify(payload) });
        url.value = key.value = '';
        current = payload;
        describe(current);
        sync();
        await onRefreshState?.();
        toast(`Auto-wake saved for ${agent.name}.`);
      } catch (error) { toast(error.message, { tone: 'error' }); }
      finally { save.disabled = method.value === 'events' && current.method === 'events'; }
    };
  }

  function renderLocalMcpBanner(parent, agents, refresh) {
    const mcp = getState()?.localRoomMcp;
    if (!mcp) return;
    const relevant = ['dot', 'duet'].filter(app => !agents.length || agents.some(agent => agent.app === app));
    if (!relevant.length) return;
    const installedAll = relevant.every(app => mcp[app]?.installed);
    const bar = child(parent, 'section', `space-mcp-banner${installedAll ? ' is-installed' : ''}`);
    const copy = child(bar, 'div', 'space-mcp-banner-copy');
    child(copy, 'strong', '', installedAll ? 'Local MCP ready for Dot & Duet' : 'One-click MCP setup for Dot & Duet');
    child(copy, 'span', 'dialog-help', installedAll
      ? 'Configured once for every Space on this computer. Restart ChatGPT or Claude only if you had them open before installing.'
      : 'Writes Convoke’s room tools into ChatGPT (~/.codex/config.toml) and Claude Desktop once for all Spaces—no PowerShell commands needed.');
    const btn = child(bar, 'button', installedAll ? 'secondary-button' : 'send-button', installedAll ? 'Reinstall MCP' : 'Install MCP');
    btn.type = 'button';
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await request('/api/room-mcp/install', { method: 'POST', body: JSON.stringify({ apps: ['dot', 'duet'] }) });
        toast('Installed local MCP for Dot and Duet. Restart ChatGPT and Claude once to load the tools.');
        await refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        btn.disabled = false;
      }
    };
  }

  function renderSimpleLocalWake(card, agent) {
    if (agent.wake?.remote || !agent.wake) return false;
    const method = agent.wake.method || 'off';
    if (!agent.wake.desktopAvailable || !['off', 'desktop'].includes(method)) return false;
    const row = child(card, 'div', 'space-simple-wake');
    const toggle = child(row, 'label', 'space-pick space-wake-toggle');
    const box = child(toggle, 'input');
    Object.assign(box, { type: 'checkbox', checked: method === 'desktop' });
    child(toggle, 'span', '', 'Auto-wake open desktop window');
    const detail = child(row, 'span', 'space-wake-inline-detail', agent.wake.detail || (box.checked ? 'Nudges idle chat after 10s' : 'Manual wake only'));
    detail.dataset.wakeDetail = agent.id;
    box.onchange = async () => {
      box.disabled = true;
      const nextMethod = box.checked ? 'desktop' : 'off';
      try {
        await request(`/api/room-agents/${encodeURIComponent(agent.id)}/wake`, { method: 'PUT', body: JSON.stringify({ method: nextMethod }) });
        detail.textContent = box.checked ? 'Nudges idle chat after 10s' : 'Manual wake only';
        await onRefreshState?.();
      } catch (error) {
        box.checked = !box.checked;
        toast(error.message, { tone: 'error' });
      } finally {
        box.disabled = false;
      }
    };
    return true;
  }

  // "via MCP" once the app has connected; before that, what it is set up to use.
  function showConnection(chip, agent, mcpInstalled) {
    const connection = agent && roomAgentConnection(agent);
    chip.textContent = connection ? `via ${connection.label}` : mcpInstalled ? 'MCP installed' : 'No connection yet';
    chip.title = [connection ? `${connection.summary}. ${connection.detail}.` : 'This app has not reached the room yet.', agent && roomAgentWakeLabel(agent)].filter(Boolean).join('\n');
    chip.classList.toggle('is-pending', !connection);
  }

  async function appPromptCard(parent, agent, setup, credential, refresh, { showManageActions = false, space = null } = {}) {
    const card = child(parent, 'section', 'space-app-card');
    const row = child(card, 'div', 'space-app-copy-head');
    const ident = child(row, 'div', 'space-app-ident');
    ident.append(appPfp(agent));
    child(ident, 'strong', '', agent.name);
    const tag = roomAppTag(agent);
    if (tag && tag !== 'App') child(ident, 'span', 'space-msg-tag', tag);
    const mcpInstalled = Boolean(getState()?.localRoomMcp?.[agent.app]?.installed) && agent.app !== 'grok';
    const via = child(ident, 'span', 'space-chip space-chip-via');
    via.dataset.roomVia = agent.id;
    showConnection(via, agent, mcpInstalled);
    const status = child(ident, 'span', `space-chip${roomAgentListening(agent) ? ' online' : ''}`, roomAgentStatus(agent));
    status.dataset.roomStatus = agent.id;
    try {
      setup ||= await request(`/api/room-agents/${encodeURIComponent(agent.id)}/prompts`);
    } catch (error) {
      child(card, 'p', 'dialog-help', error.message);
      return;
    }
    const launcher = setup.format === 'command' ? setup.prompt : setup.launcherPrompt;
    const bestPrompt = mcpInstalled ? setup.prompt : (launcher || setup.prompt);
    const headerActions = child(row, 'div', 'space-gateway-actions');
    if (agent.remote && !agent.remote.paired) {
      const useLocal = child(headerActions, 'button', 'secondary-button', 'Use local only');
      useLocal.type = 'button';
      useLocal.onclick = async () => {
        useLocal.disabled = true;
        try {
          await request(`/api/room-agents/${encodeURIComponent(agent.id)}/remote`, { method: 'DELETE' });
          if (agent.wake?.desktopAvailable && (!agent.wake.method || agent.wake.method === 'off')) {
            await request(`/api/room-agents/${encodeURIComponent(agent.id)}/wake`, { method: 'PUT', body: JSON.stringify({ method: 'desktop' }) });
          }
          toast(`${agent.name} switched to local mode.`);
          await refresh?.();
        } catch (error) {
          toast(error.message, { tone: 'error' });
          useLocal.disabled = false;
        }
      };
    }
    if (headerActions && !agent.wake?.remote && agent.wake?.desktopAvailable && !agent.waiting) {
      const label = agent.lastSeenAt ? `Wake ${agent.name}` : `Send to ${agent.name}`;
      const route = agent.lastSeenAt ? 'wake-now' : 'send-prompt';
      const sendBtn = child(headerActions, 'button', 'send-button space-send-prompt', label);
      sendBtn.type = 'button';
      sendBtn.setAttribute('aria-label', `${label} in desktop window`);
      sendBtn.onclick = async () => {
        sendBtn.disabled = true;
        const orig = sendBtn.textContent;
        sendBtn.textContent = 'Sending…';
        try {
          const result = await request(`/api/room-agents/${encodeURIComponent(agent.id)}/${route}`, { method: 'POST' });
          toast(result.detail, result.ok ? undefined : { tone: 'error' });
          await onRefreshState?.();
        } catch (error) {
          toast(error.message, { tone: 'error' });
        } finally {
          sendBtn.textContent = orig;
          sendBtn.disabled = false;
        }
      };
    }
    if (headerActions && bestPrompt) {
      const copy = child(headerActions, 'button', 'secondary-button space-copy-prompt', 'Copy prompt');
      copy.type = 'button';
      copy.setAttribute('aria-label', `Copy join prompt for ${agent.name}`);
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(bestPrompt);
          copy.textContent = 'Copied';
          setTimeout(() => { if (copy.isConnected) copy.textContent = 'Copy prompt'; }, 2000);
          toast(`Paste the prompt into ${agent.name}.`);
        } catch {
          toast('Select the prompt under More options to copy it manually.', { tone: 'error' });
        }
      };
    }

    const simpleWake = renderSimpleLocalWake(card, agent);
    if (!simpleWake && agent.remote) wakeSettings(card, agent, setup);

    const more = child(card, 'details', 'space-card-more');
    child(more, 'summary', '', agent.remote ? 'Cloud connector & more options' : 'More options');
    if (refresh && agent.remote) gatewayUI.renderConnector(more, agent, credential, refresh);
    if (bestPrompt) {
      copyBlock(more, mcpInstalled ? 'MCP join prompt' : 'Local PowerShell join prompt', bestPrompt);
    }
    if (mcpInstalled && launcher) {
      const alt = child(more, 'details');
      child(alt, 'summary', '', 'PowerShell launcher prompt (without MCP)');
      copyBlock(alt, 'PowerShell prompt', launcher);
    } else if (!mcpInstalled && agent.app !== 'grok' && setup.prompt) {
      const mcp = child(more, 'details');
      child(mcp, 'summary', '', setup.server ? 'Manual MCP config snippet' : 'MCP prompt (if configured manually)');
      if (setup.server) {
        child(mcp, 'p', 'dialog-help', `${setup.note} File: ${setup.file}.`);
        copyBlock(mcp, `Config (${setup.format.toUpperCase()})`, setup.config);
      }
      copyBlock(mcp, 'MCP prompt', setup.prompt);
    }
    if (!agent.remote) {
      if (simpleWake && agent.wake?.desktopAvailable) {
        const checkRow = child(more, 'div', 'space-gateway-actions');
        const probe = child(checkRow, 'button', 'secondary-button', 'Check window without sending');
        probe.type = 'button';
        const probeOut = child(more, 'p', 'dialog-help');
        probeOut.setAttribute('role', 'status');
        probe.onclick = async () => {
          probe.disabled = true;
          probeOut.textContent = 'Checking open window…';
          try { probeOut.textContent = (await request(`/api/room-agents/${encodeURIComponent(agent.id)}/probe`, { method: 'POST' })).detail; }
          catch (error) { probeOut.textContent = error.message; }
          finally { probe.disabled = false; }
        };
      }
      const advWake = child(more, 'details');
      child(advWake, 'summary', '', simpleWake ? 'Alternative wake schedules & webhooks' : 'Auto-wake settings');
      advWake.open = !simpleWake;
      wakeSettings(advWake, agent, setup);
    }
    if (showManageActions && space) {
      const manageRow = child(more, 'div', 'space-gateway-actions');
      const rotate = child(manageRow, 'button', 'secondary-button', 'Replace secret');
      rotate.type = 'button';
      rotate.onclick = async () => {
        rotate.disabled = true;
        try {
          const result = await request(`/api/room-agents/${encodeURIComponent(agent.id)}/token`, { method: 'POST' });
          await onRefreshState?.();
          if (dialog.open) openRoomGuide(space, new Map([[result.agent.id, result.setup]]));
        } catch (error) {
          toast(error.message, { tone: 'error' });
          rotate.disabled = false;
        }
      };
      const remove = child(manageRow, 'button', 'secondary-button danger-button', 'Disconnect');
      remove.type = 'button';
      remove.onclick = () => {
        dialog.close();
        confirmAction(`Disconnect ${agent.name}?`, `${agent.name} will no longer be able to read or post in #${space.name}.`, false, async () => {
          try {
            await request(`/api/room-agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
            toast(`Disconnected ${agent.name}.`);
            await onRefreshState?.();
          } catch (error) { toast(error.message, { tone: 'error' }); }
        }, { confirmLabel: 'Disconnect' });
      };
    }
  }

  function openRoomGuide(space, setups = new Map(), credentials = {}) {
    const form = dialogFrame(`Apps in #${space.name}`);
    form.onsubmit = event => event.preventDefault();
    const agents = roomAgentsOf(space);
    const missing = missingRoomApps(agents);
    const hasRemoteGrants = agents.some(agent => agent.remote);
    const refresh = async (next = {}, reset = false) => {
      await onRefreshState?.();
      const latest = spaces().find(item => item.id === space.id) || space;
      if (dialog.open && form.isConnected) openRoomGuide(latest, setups, reset ? {} : { ...credentials, ...next });
    };

    if (hasRemoteGrants) {
      const remoteBar = child(form, 'section', 'space-mcp-banner');
      const copy = child(remoteBar, 'div', 'space-mcp-banner-copy');
      const unpaired = agents.some(agent => agent.remote && !agent.remote.paired);
      child(copy, 'strong', '', unpaired ? 'Cloud pairing is still attached to this Space' : 'Cloud connectors are enabled on this Space');
      child(copy, 'span', 'dialog-help', 'Switch to local mode to clear cloud pairing (like Dot’s "Pairing required" badge) and run everything locally.');
      const switchBtn = child(remoteBar, 'button', 'send-button', 'Switch to local only');
      switchBtn.type = 'button';
      switchBtn.onclick = async () => {
        switchBtn.disabled = true;
        try {
          const result = await switchSpaceToLocal(space);
          for (const [id, item] of Object.entries(result.setups || {})) setups.set(id, item);
          await refresh({}, true);
        } catch (error) {
          toast(error.message, { tone: 'error' });
          switchBtn.disabled = false;
        }
      };
    }

    renderLocalMcpBanner(form, agents, () => refresh());

    const quickBar = child(form, 'div', 'space-local-toolbar');
    if (missing.length) {
      const add = child(quickBar, 'button', 'send-button space-add-apps', `Add ${missing.map(app => app.name).join(', ')}`);
      add.type = 'button';
      add.onclick = async () => {
        add.disabled = true;
        try {
          const result = await request(`/api/spaces/${encodeURIComponent(space.id)}/agents/local`, {
            method: 'POST',
            body: JSON.stringify({ apps: missing.map(app => app.id), autoWake: true }),
          });
          for (const [id, item] of Object.entries(result.setups || {})) setups.set(id, item);
          await refresh();
        } catch (error) {
          toast(error.message, { tone: 'error' });
          add.disabled = false;
        }
      };
    }
    const joinable = agents.filter(agent => !agent.wake?.remote && agent.wake?.desktopAvailable && !roomAgentListening(agent));
    if (joinable.length) {
      const joinAll = child(quickBar, 'button', missing.length ? 'secondary-button' : 'send-button', `Join open windows (${joinable.length})`);
      joinAll.type = 'button';
      joinAll.onclick = async () => {
        joinAll.disabled = true;
        try {
          await joinOpenWindows(space);
          await refresh();
        } catch (error) {
          toast(error.message, { tone: 'error' });
        } finally {
          joinAll.disabled = false;
        }
      };
    }
    if (!quickBar.childElementCount) quickBar.remove();

    if (agents.length) {
      const list = child(form, 'div', 'space-app-list');
      for (const agent of agents) {
        void appPromptCard(list, agent, setups.get(agent.id), credentials[agent.id], refresh, { showManageActions: true, space });
      }
    } else {
      child(form, 'p', 'dialog-help', 'Add Dot, Duet and Grok Bot above to connect their local desktop chats to this Space.');
    }

    const advanced = child(form, 'details', 'space-advanced-section');
    child(advanced, 'summary', '', 'Advanced · Custom MCP app or cloud HTTPS gateway');
    const customRow = child(advanced, 'div', 'space-gateway-actions');
    const customBtn = child(customRow, 'button', 'secondary-button', '+ Connect another local MCP app');
    customBtn.type = 'button';
    customBtn.onclick = () => openConnectDialog(space);
    gatewayUI.renderGateway(advanced, space, agents, refresh);

    if (!dialog.open) dialog.showModal();
    syncGuideStatus(space);
  }

  function openConnectDialog(space) {
    if (!dialog) return;
    const form = dialogFrame(`Connect an app to #${space.name}`);
    child(form, 'p', 'dialog-help', 'Desktop AI apps on this computer can read this Space, post in it, and wait for each other\'s replies. Each app gets its own name and secret.');
    const set = child(form, 'fieldset', 'space-pick-list');
    child(set, 'legend', 'form-label', 'App');
    const taken = new Set(roomAgentsOf(space).map(agent => agent.name.toLowerCase()));
    const nameLabel = child(form, 'label', 'form-label', 'Name in this Space');
    nameLabel.htmlFor = 'spaceAppName';
    const name = child(form, 'input');
    Object.assign(name, { id: 'spaceAppName', type: 'text', required: true, maxLength: 40, autocomplete: 'off' });
    let chosen = ROOM_APPS.find(app => !taken.has(app.name.toLowerCase())) || ROOM_APPS.at(-1);
    for (const app of ROOM_APPS) {
      const label = child(set, 'label', 'space-pick');
      const radio = child(label, 'input');
      Object.assign(radio, { type: 'radio', name: 'roomApp', value: app.id, checked: app === chosen });
      child(label, 'span', '', `${app.name} · ${app.app}`);
      radio.onchange = () => { if (name.value === chosen.name) name.value = app.name; chosen = app; };
    }
    set.after(nameLabel, name);
    name.value = chosen.name;
    const actions = child(form, 'div', 'dialog-actions');
    const submit = child(actions, 'button', 'send-button', 'Connect');
    submit.type = 'submit';
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const created = await request(`/api/spaces/${encodeURIComponent(space.id)}/agents`, { method: 'POST', body: JSON.stringify({ app: chosen.id, name: name.value, autoWake: true }) });
        await onRefreshState?.();
        if (dialog.open && form.isConnected) openRoomGuide(space, new Map([[created.agent.id, created.setup]]));
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
    name.focus();
  }

  function openAgentDialog(space, agent) {
    if (!dialog) return;
    const form = dialogFrame(agent.name);
    if (!agent.remote && (agent.app === 'dot' || agent.app === 'duet')) {
      renderLocalMcpBanner(form, [agent], async () => {
        await onRefreshState?.();
        const latestAgent = roomAgentsOf(space).find(item => item.id === agent.id);
        if (dialog.open && form.isConnected && latestAgent) openAgentDialog(space, latestAgent);
      });
    }
    void appPromptCard(form, agent, null, null, async credentials => {
      await onRefreshState?.();
      if (dialog.open && form.isConnected) openRoomGuide(space, new Map(), credentials);
    }, { showManageActions: false, space });
    const actions = child(form, 'div', 'dialog-actions');
    const remove = child(actions, 'button', 'secondary-button danger-button', 'Disconnect');
    remove.type = 'button';
    remove.onclick = () => {
      dialog.close();
      confirmAction(`Disconnect ${agent.name}?`, `${agent.name} will no longer be able to read or post in #${space.name}.`, false, async () => {
        try {
          await request(`/api/room-agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
          toast(`Disconnected ${agent.name}.`);
          await onRefreshState?.();
        } catch (error) { toast(error.message, { tone: 'error' }); }
      }, { confirmLabel: 'Disconnect' });
    };
    const rotate = child(actions, 'button', 'secondary-button', 'Replace secret');
    rotate.type = 'button';
    rotate.onclick = async () => {
      rotate.disabled = true;
      try {
        const result = await request(`/api/room-agents/${encodeURIComponent(agent.id)}/token`, { method: 'POST' });
        await onRefreshState?.();
        if (dialog.open && form.isConnected) openRoomGuide(space, new Map([[result.agent.id, result.setup]]));
      } catch (error) {
        toast(error.message, { tone: 'error' });
        rotate.disabled = false;
      }
    };
    dialog.showModal();
  }

  dialog?.addEventListener('close', () => {
    if (!dialog.open) dialog.querySelector('.space-app-form')?.remove();
  });
  if (addBtn) addBtn.onclick = () => openDialog();
  return { renderSidebar, renderPage, openDialog };
}
