// Convoke phone page: one paired phone reads and continues shared chats through /mobile/* only.
const element = id => document.getElementById(id);
const sessionKey = 'convoke-mobile-session';
const roomKey = 'convoke-mobile-room';
const draftPrefix = 'convoke-mobile-draft:';
const prefsKey = 'convoke-mobile-prefs';
const newLinkHint = 'Open a new pairing link from Convoke on your PC.';
const MAX_CHARS = 20000;

const app = element('app');
const draft = element('draft');
const thread = element('thread');
const messages = element('messages');
const chatDrawer = element('chatDrawer');
const chatList = element('chatList');
const agentPicker = element('agentPicker');

const rows = new Map();
const approvalRequests = new Set();
// Agent picked on this phone, per conversation. The PC's last-used agent is the default.
const agentChoices = new Map();
let session = '';
let stream = null;
let retryTimer;
let retryDelay = 1000;
let connected = false;
let everConnected = false;
let busy = false;
let sending = false;
let acting = false;
let creatingChat = false;
let canSend = true;
let multiMode = false;
let projectMode = false;
let activeConversationId = '';
let snapshotState = null;
let chatRooms = [];
let pendingScroll = false;
let renderer = null;
let elapsedTimer;
let liveRendered = null;
let liveSource = '';
let liveTimer;

// ---------- Storage (optional in private windows) ----------
function readStore(area, key) {
  try { return globalThis[area].getItem(key) || ''; } catch { return ''; }
}
function writeStore(area, key, value) {
  try {
    if (value) globalThis[area].setItem(key, value);
    else globalThis[area].removeItem(key);
  } catch { /* Storage is optional. */ }
}

// ---------- Preferences ----------
const THEMES = ['system', 'light', 'dark'];
const TEXT_SIZES = ['normal', 'large', 'small'];
const prefs = (() => {
  try { return { theme: 'system', textSize: 'normal', ...JSON.parse(readStore('localStorage', prefsKey) || '{}') }; }
  catch { return { theme: 'system', textSize: 'normal' }; }
})();
const lightScheme = matchMedia('(prefers-color-scheme: light)');
function applyPrefs() {
  if (!THEMES.includes(prefs.theme)) prefs.theme = 'system';
  if (!TEXT_SIZES.includes(prefs.textSize)) prefs.textSize = 'normal';
  const theme = prefs.theme === 'system' ? (lightScheme.matches ? 'light' : 'dark') : prefs.theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.textSize = prefs.textSize;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#faf8f5' : '#1b1a18');
  element('themeLabel').textContent = prefs.theme[0].toUpperCase() + prefs.theme.slice(1);
  element('textSizeLabel').textContent = prefs.textSize[0].toUpperCase() + prefs.textSize.slice(1);
}
function savePrefs() {
  writeStore('localStorage', prefsKey, JSON.stringify(prefs));
  applyPrefs();
}
lightScheme.addEventListener?.('change', applyPrefs);
applyPrefs();

// ---------- Icons ----------
const ICONS = {
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  retry: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
  share: '<path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/>',
  previous: '<path d="m15 18-6-6 6-6"/>',
  next: '<path d="m9 18 6-6-6-6"/>',
};
function iconSvg(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
}
function actionButton(icon, label, onClick, { text = '' } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'action';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = iconSvg(icon);
  if (text) {
    const span = document.createElement('span');
    span.textContent = text;
    button.append(span);
  }
  button.addEventListener('click', onClick);
  return button;
}
function flashDone(button, ok) {
  const svg = button.querySelector('svg');
  if (!svg || !ok) return;
  const original = svg.innerHTML;
  svg.innerHTML = ICONS.check;
  button.classList.add('done');
  setTimeout(() => { svg.innerHTML = original; button.classList.remove('done'); }, 1500);
}

// ---------- Small helpers ----------
async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* Plain-HTTP pages have no async clipboard. */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'visually-hidden';
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* unsupported */ }
  area.remove();
  return copied;
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function parseDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}
function clockTime(date) {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function shortTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  const now = new Date();
  if (sameDay(date, now)) return clockTime(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return 'Yesterday';
  if (now - date < 6 * 864e5) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
function dayLabel(date) {
  const now = new Date();
  if (sameDay(date, now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
function elapsed(since) {
  const date = parseDate(since);
  if (!date) return '';
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

let feedbackTimer;
function feedback(message = '', kind = 'error') {
  clearTimeout(feedbackTimer);
  const box = element('feedback');
  box.textContent = message;
  box.className = kind;
  box.hidden = !message;
  if (message) feedbackTimer = setTimeout(() => { box.hidden = true; }, kind === 'error' ? 7000 : 2500);
}

// ---------- Markdown rendering ----------
// The renderer loads after first paint; until then (or if it fails) replies show as plain text.
function renderBody(container, text, key) {
  if (!renderer) {
    container.classList.add('plain');
    container.textContent = text;
    return;
  }
  try {
    const fragment = renderer.renderMarkdown(text, { externalLinks: true });
    container.classList.remove('plain');
    container.replaceChildren(fragment);
    renderer.enhanceRichContent(container, { key });
    for (const image of container.querySelectorAll('img.chat-image')) {
      image.addEventListener('click', () => openLightbox(image.alt || 'Image', stage => {
        const copy = document.createElement('img');
        copy.alt = image.alt;
        copy.referrerPolicy = 'no-referrer';
        copy.src = image.src;
        stage.append(copy);
      }));
    }
  } catch {
    container.classList.add('plain');
    container.textContent = text;
  }
}
function rerenderAll() {
  for (const row of rows.values()) row.text = null;
  liveRendered = null;
  if (snapshotState) renderSnapshot(snapshotState);
}
Promise.all([import('./markdown.js'), import('./rich-content.js')]).then(([markdown, rich]) => {
  renderer = { renderMarkdown: markdown.renderMarkdown, enhanceRichContent: rich.enhanceRichContent };
  rerenderAll();
  // Code is highlighted once highlight.js arrives.
  rich.whenHighlighterReady?.().then(rerenderAll);
}).catch(() => { /* Plain text stays readable. */ });

// ---------- Scrolling ----------
const distanceFromBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight;
const nearBottom = () => distanceFromBottom() < 120;
function scrollToBottom(smooth = false) {
  thread.scrollTo({ top: thread.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  element('scrollDot').hidden = true;
}
function syncScrollButton() {
  const away = distanceFromBottom() > 240;
  element('scrollDown').hidden = !away;
  if (!away) element('scrollDot').hidden = true;
}
thread.addEventListener('scroll', syncScrollButton, { passive: true });
element('scrollDown').addEventListener('click', () => scrollToBottom(true));
// Keep the floating button above the composer as it grows.
new ResizeObserver(() => {
  app.style.setProperty('--footer-height', `${document.querySelector('footer').offsetHeight}px`);
}).observe(document.querySelector('footer'));

// iOS keeps the layout viewport behind the keyboard; pin the app to the visible area.
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const syncViewport = () => {
    const keyboard = viewport.scale <= 1.01 && viewport.height < window.innerHeight - 1;
    app.style.height = keyboard ? `${viewport.height}px` : '';
    app.style.top = keyboard ? `${viewport.offsetTop}px` : '';
    app.style.bottom = keyboard ? 'auto' : '';
    if (keyboard && nearBottom()) scrollToBottom();
  };
  viewport.addEventListener('resize', syncViewport);
  viewport.addEventListener('scroll', syncViewport);
}

// ---------- Session ----------
function saveSession(token) {
  session = token;
  writeStore('sessionStorage', sessionKey, token);
}
function saveRoom(id) {
  activeConversationId = id || '';
  writeStore('sessionStorage', roomKey, activeConversationId);
}
const draftKey = () => draftPrefix + (activeConversationId || 'default');
function saveDraft() {
  writeStore('sessionStorage', draftKey(), draft.value);
}
function loadDraft() {
  draft.value = readStore('sessionStorage', draftKey());
  autosize();
}

function connection(label, online = false) {
  connected = online;
  if (online) { everConnected = true; retryDelay = 1000; }
  element('connection').textContent = label;
  const offline = !navigator.onLine;
  element('connectionDot').className = 'status-dot' + (online ? ' connected' : offline ? ' offline' : '');
  const banner = element('banner');
  banner.hidden = online || !session || !everConnected;
  banner.classList.toggle('offline', offline);
  element('bannerText').textContent = offline ? 'You are offline. Waiting for a connection…' : 'Connection lost. Reconnecting to your PC…';
  syncComposer();
}

function disconnect() {
  clearTimeout(retryTimer);
  stream?.abort();
  stream = null;
}

function clearThread() {
  rows.clear();
  messages.replaceChildren();
  element('live').hidden = true;
  element('liveText').replaceChildren();
  liveRendered = null;
  liveSource = '';
}

function requirePairing(hint) {
  disconnect();
  saveSession('');
  saveRoom('');
  multiMode = false;
  projectMode = false;
  snapshotState = null;
  setDrawerOpen(false);
  element('toggleChats').hidden = true;
  element('newChat').hidden = true;
  chatList.replaceChildren();
  chatList.dataset.signature = '';
  clearThread();
  element('title').textContent = 'Convoke';
  element('subtitleAgent').textContent = '';
  element('projectStatus').hidden = true;
  canSend = false;
  everConnected = false;
  element('emptyTitle').textContent = 'Pair this phone';
  element('hint').textContent = hint;
  element('emptyState').hidden = false;
  element('composer').hidden = true;
  element('readOnly').hidden = true;
  feedback();
  connection('Pairing required');
}

async function request(path, options = {}) {
  const headers = { ...options.headers };
  if (session) headers.Authorization = 'Bearer ' + session;
  const response = await fetch('/mobile/' + path, { ...options, headers, credentials: 'omit', cache: 'no-store', redirect: 'error' });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const error = new Error(detail?.error || 'The PC could not complete the request.');
    error.status = response.status;
    throw error;
  }
  return response;
}
function post(path, body) {
  return request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
// The PC answers 401/403 when the session expired or sharing ended.
const sessionDenied = error => error.status === 401 || error.status === 403;
const roomField = () => (multiMode && activeConversationId ? { conversationId: activeConversationId } : {});
function handleActionError(error, fallback) {
  if (sessionDenied(error)) requirePairing('This session has ended. ' + newLinkHint);
  else feedback(error.status ? error.message : fallback);
}

// ---------- Composer ----------
const pickerVisible = () => !element('agentPickerWrap').hidden;
const chosenAgent = () => (pickerVisible() && agentPicker.value ? { runtimeId: agentPicker.value } : {});

function autosize() {
  draft.style.height = 'auto';
  draft.style.height = `${draft.scrollHeight}px`;
}

function syncComposer() {
  const readOnly = Boolean(session) && !canSend && Boolean(snapshotState);
  element('composer').hidden = !session || readOnly;
  element('readOnly').hidden = !readOnly;
  draft.disabled = !session || !canSend;
  const length = draft.value.length;
  const counter = element('counter');
  counter.hidden = length < MAX_CHARS * 0.85;
  counter.textContent = `${length.toLocaleString()} / ${MAX_CHARS.toLocaleString()}`;
  counter.classList.toggle('over', length >= MAX_CHARS);
  const showStop = busy && canSend;
  element('stop').hidden = !showStop;
  element('stop').disabled = !connected || acting;
  element('send').hidden = showStop;
  element('send').disabled = !canSend || !connected || sending || busy || !draft.value.trim();
  element('newChat').disabled = !connected || creatingChat;
  element('drawerNewChat').disabled = !connected || creatingChat;
}

function renderAgentPicker(snapshot) {
  const agents = Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const wrap = element('agentPickerWrap');
  const choice = agentChoices.get(activeConversationId || '') || snapshot.agentId || agents[0]?.id || '';
  const signature = JSON.stringify(agents);
  if (agentPicker.dataset.signature !== signature) {
    agentPicker.dataset.signature = signature;
    agentPicker.replaceChildren(...agents.map(agent => new Option(agent.name, agent.id)));
  }
  if (agents.some(agent => agent.id === choice)) agentPicker.value = choice;
  wrap.hidden = projectMode || !canSend || agents.length < 2;
  const name = agents.find(agent => agent.id === agentPicker.value)?.name || '';
  element('subtitleAgent').textContent = projectMode ? (snapshotState?.mode === 'monitor' ? 'Monitoring' : 'Project') : name;
}
agentPicker.addEventListener('change', () => {
  agentChoices.set(activeConversationId || '', agentPicker.value);
  if (snapshotState) renderAgentPicker(snapshotState);
});

let draftTimer;
draft.addEventListener('input', () => {
  autosize();
  syncComposer();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 300);
});
// Enter sends with a hardware keyboard; touch keyboards keep Enter for new lines.
const finePointer = matchMedia('(pointer: fine)');
draft.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  if (event.ctrlKey || event.metaKey || (finePointer.matches && !event.shiftKey)) {
    event.preventDefault();
    element('send').click();
  }
});

element('composer').addEventListener('submit', async event => {
  event.preventDefault();
  if (element('send').disabled) return;
  const submitted = draft.value;
  const submittedKey = draftKey();
  sending = true;
  pendingScroll = true;
  feedback();
  syncComposer();
  try {
    const response = await post('messages', { body: submitted.trim(), ...roomField(), ...chosenAgent() });
    const detail = await response.json().catch(() => null);
    clearTimeout(draftTimer);
    writeStore('sessionStorage', submittedKey, '');
    if (draft.value === submitted) {
      draft.value = '';
      autosize();
    }
    saveDraft();
    if (multiMode && detail?.conversationId && detail.conversationId !== activeConversationId) {
      saveRoom(detail.conversationId);
      void connect();
    }
  } catch (error) {
    pendingScroll = false;
    handleActionError(error, 'Send could not be confirmed. Check the conversation before sending again.');
  } finally {
    sending = false;
    syncComposer();
  }
});

async function runAction(path, body, fallback) {
  if (acting) return false;
  acting = true;
  feedback();
  syncComposer();
  try {
    await post(path, body);
    return true;
  } catch (error) {
    handleActionError(error, fallback);
    return false;
  } finally {
    acting = false;
    if (snapshotState) renderSnapshot(snapshotState);
    else syncComposer();
  }
}
element('stop').addEventListener('click', () => runAction('cancel', roomField(), 'Could not reach the PC to stop the reply.'));
function regenerate() {
  pendingScroll = true;
  return runAction('regenerate', { ...roomField(), ...chosenAgent() }, 'Could not reach the PC to regenerate.');
}
function selectVersion(versions, offset) {
  const versionId = versions.ids[versions.index + offset];
  if (!versionId) return;
  void runAction('version', { ...roomField(), originalId: versions.originalId, versionId }, 'Could not switch versions.');
}

// ---------- Messages ----------
function createRow(message) {
  const el = document.createElement('article');
  el.className = 'message ' + message.role;
  const divider = document.createElement('div');
  divider.className = 'day-divider';
  divider.append(document.createElement('span'));
  const row = { role: message.role, el, divider, text: null, signature: null };
  row.body = document.createElement('div');
  row.body.dir = 'auto';
  row.actions = document.createElement('div');
  row.actions.className = 'message-actions';
  if (message.role === 'user') {
    row.body.className = 'bubble';
    el.append(row.body, row.actions);
  } else {
    row.meta = document.createElement('div');
    row.meta.className = 'message-meta';
    row.body.className = 'markdown';
    el.append(row.meta, row.body, row.actions);
  }
  return row;
}

function assistantMeta(row, message) {
  const avatar = document.createElement('span');
  avatar.className = 'agent-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'agent-name';
  name.textContent = message.agent || 'Assistant';
  const parts = [avatar, name];
  if (message.model && message.model !== message.agent) {
    const model = document.createElement('span');
    model.className = 'model-name';
    model.textContent = message.model;
    parts.push(model);
  }
  if (message.stopped) {
    const tag = document.createElement('span');
    tag.className = 'tag warning';
    tag.textContent = 'Stopped';
    parts.push(tag);
  }
  const date = parseDate(message.at);
  if (date) {
    const time = document.createElement('time');
    time.className = 'meta-time';
    time.dateTime = message.at;
    time.textContent = clockTime(date);
    parts.push(time);
  }
  row.meta.replaceChildren(...parts);
}

// Handlers read row.message so copy and edit use the latest text without rebuilding the buttons.
function rowActions(row, { last, canRegenerate }) {
  const { message } = row;
  const items = [];
  const idle = !busy && connected && !acting;
  if (message.role === 'user') {
    if (message.versions) {
      const { index, ids } = message.versions;
      const group = document.createElement('span');
      group.className = 'versions';
      const previous = actionButton('previous', 'Previous response', () => selectVersion(message.versions, -1));
      const next = actionButton('next', 'Next response', () => selectVersion(message.versions, 1));
      previous.disabled = !idle || !canSend || index <= 0;
      next.disabled = !idle || !canSend || index >= ids.length - 1;
      const count = document.createElement('span');
      count.textContent = `${index + 1} / ${ids.length}`;
      group.append(previous, count, next);
      items.push(group);
    }
    const date = parseDate(message.at);
    if (date) {
      const time = document.createElement('time');
      time.className = 'meta-time';
      time.dateTime = message.at;
      time.textContent = clockTime(date);
      items.push(time);
    }
    if (canSend) {
      items.push(actionButton('edit', 'Edit as a new message', () => {
        draft.value = row.message.text;
        autosize();
        saveDraft();
        syncComposer();
        draft.focus();
      }));
    }
    const copy = actionButton('copy', 'Copy message', async () => flashDone(copy, await copyToClipboard(row.message.text)));
    items.push(copy);
  } else {
    if (!message.failed) {
      const copy = actionButton('copy', 'Copy reply', async () => flashDone(copy, await copyToClipboard(row.message.text)));
      items.push(copy);
      if (navigator.share) items.push(actionButton('share', 'Share reply', () => navigator.share({ text: row.message.text }).catch(() => {})));
    }
    if (last && canRegenerate) {
      const retry = actionButton('retry', message.failed ? 'Try again' : 'Regenerate reply', () => regenerate(), { text: message.failed ? 'Try again' : '' });
      retry.disabled = !idle;
      items.push(retry);
    }
  }
  row.actions.replaceChildren(...items);
  row.actions.hidden = !items.length;
}

function renderMessages(list, { canRegenerate }) {
  const keep = new Set();
  let next = messages.firstChild;
  let previousDay = '';
  list.forEach((message, index) => {
    keep.add(message.id);
    let row = rows.get(message.id);
    if (!row || row.role !== message.role) {
      if (row) { row.el.remove(); row.divider.remove(); }
      row = createRow(message);
      rows.set(message.id, row);
    }
    const last = index === list.length - 1;
    row.message = message;
    row.el.classList.toggle('failed', Boolean(message.failed));
    if (row.text !== message.text) {
      row.text = message.text;
      if (message.role === 'user') row.body.textContent = message.text;
      else renderBody(row.body, message.text, message.id);
    }
    const signature = JSON.stringify([message.agent, message.model, message.at, message.stopped, message.failed, message.versions, last, canRegenerate, busy, connected, acting, canSend]);
    if (row.signature !== signature) {
      row.signature = signature;
      if (row.meta) assistantMeta(row, message);
      rowActions(row, { last, canRegenerate });
    }
    const date = parseDate(message.at);
    const day = date ? date.toDateString() : '';
    row.divider.hidden = !day || day === previousDay;
    if (day) {
      row.divider.firstChild.textContent = dayLabel(date);
      previousDay = day;
    }
    for (const node of [row.divider, row.el]) {
      if (node === next) next = node.nextSibling;
      else messages.insertBefore(node, next);
    }
  });
  for (const [id, row] of rows) {
    if (!keep.has(id)) {
      row.el.remove();
      row.divider.remove();
      rows.delete(id);
    }
  }
}

// ---------- Live reply ----------
const LIVE_STATUS = { thinking: 'Thinking', writing: 'Writing', working: 'Working', waiting: 'Waiting for a reply' };
function updateElapsed() {
  const status = snapshotState?.live?.status || 'waiting';
  const since = elapsed(snapshotState?.live?.since);
  element('liveStatusText').textContent = LIVE_STATUS[status] + (since ? ` · ${since}` : '');
}
function flushLive() {
  liveTimer = null;
  if (liveRendered === liveSource) return;
  const stick = nearBottom() || pendingScroll;
  liveRendered = liveSource;
  renderBody(element('liveText'), liveSource, 'live');
  if (stick) scrollToBottom();
  else if (liveSource) element('scrollDot').hidden = false;
}
function renderLive(snapshot) {
  const show = busy && !snapshot.projectRun;
  element('live').hidden = !show;
  clearInterval(elapsedTimer);
  if (!show) {
    liveSource = '';
    liveRendered = null;
    element('liveText').replaceChildren();
    return;
  }
  element('liveAgent').textContent = snapshot.live?.agent || agentPicker.selectedOptions[0]?.textContent || 'Assistant';
  updateElapsed();
  elapsedTimer = setInterval(updateElapsed, 1000);
  liveSource = snapshot.liveText || '';
  // Markdown re-renders at most a few times a second while text streams in.
  if (!liveTimer) liveTimer = setTimeout(flushLive, liveRendered === null ? 0 : 120);
}

// ---------- Project runs ----------
function renderProjectStatus(summary) {
  const panel = element('projectStatus');
  panel.hidden = !summary;
  if (!summary) return;
  const state = element('projectState');
  const latest = parseDate(summary.latestReplyAt);
  if (summary.mode) {
    state.className = 'pill running';
    state.textContent = 'Running · ' + summary.mode;
  } else if (latest) {
    state.className = 'pill ' + (summary.failed ? 'failed' : 'done');
    state.textContent = summary.failed ? 'Failed' : 'Idle';
  } else {
    state.className = 'pill';
    state.textContent = 'Waiting';
  }
  const text = summary.mode ? '' : latest ? `Last reply ${summary.failed ? 'failed' : 'finished'} ${shortTime(summary.latestReplyAt)}.` : 'Waiting for a project run.';
  if (element('projectSummary').textContent !== text) element('projectSummary').textContent = text;
  const chips = element('projectAgents');
  const chipSignature = JSON.stringify(summary.agents);
  if (chips.dataset.signature !== chipSignature) {
    chips.dataset.signature = chipSignature;
    chips.replaceChildren(...summary.agents.map(agent => {
      const item = document.createElement('li');
      if (/approval/i.test(agent.status)) item.className = 'waiting';
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      const name = document.createElement('span');
      name.textContent = agent.name;
      const status = document.createElement('span');
      status.textContent = agent.status;
      item.append(dot, name, status);
      return item;
    }));
  }
  const approvals = element('projectApprovals');
  const signature = JSON.stringify(summary.pending);
  if (approvals.dataset.signature === signature) return;
  approvals.dataset.signature = signature;
  approvals.replaceChildren();
  for (const approval of summary.pending) {
    const entry = document.createElement('article');
    entry.className = 'approval';
    const agent = document.createElement('span');
    agent.className = 'approval-agent';
    agent.textContent = approval.agent;
    const subject = document.createElement('h3');
    subject.textContent = approval.title;
    entry.append(agent, subject);
    if (approval.detail) {
      const details = document.createElement('details');
      details.open = approval.detail.length < 400;
      const summaryLine = document.createElement('summary');
      summaryLine.textContent = 'Details';
      const detail = document.createElement('pre');
      detail.textContent = approval.detail;
      details.append(summaryLine, detail);
      entry.append(details);
    }
    const options = document.createElement('div');
    options.className = 'approval-options';
    (approval.options || []).forEach((option, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = option.label;
      if (/\b(deny|reject|decline|cancel|abort|no)\b/i.test(option.label)) button.className = 'danger';
      else if (index === 0) button.className = 'primary';
      button.onclick = async () => {
        if (approvalRequests.has(approval.id)) return;
        approvalRequests.add(approval.id);
        for (const control of entry.querySelectorAll('button')) control.disabled = true;
        feedback();
        try {
          await post('approval', { id: approval.id, optionId: option.optionId });
          feedback('Approval response sent.', 'info');
        } catch (error) {
          for (const control of entry.querySelectorAll('button')) control.disabled = false;
          handleActionError(error, 'Could not reach the PC.');
        } finally { approvalRequests.delete(approval.id); }
      };
      options.append(button);
    });
    if (!approval.options?.length) {
      const note = document.createElement('p');
      note.className = 'approval-agent';
      note.textContent = 'Respond to this request in Convoke on the PC.';
      options.append(note);
    }
    entry.append(options);
    approvals.append(entry);
  }
}

// ---------- Chats drawer ----------
function setDrawerOpen(open) {
  chatDrawer.hidden = !open;
  element('drawerBackdrop').hidden = !open;
  element('toggleChats').setAttribute('aria-expanded', String(open));
  if (open) {
    renderChatList();
    chatDrawer.querySelector('.chat-item.active')?.scrollIntoView({ block: 'nearest' });
  } else if (chatDrawer.contains(document.activeElement)) {
    element('toggleChats').focus();
  }
}

function renderChatList() {
  const query = element('chatSearch').value.trim().toLowerCase();
  const list = query ? chatRooms.filter(room => `${room.title} ${room.preview || ''}`.toLowerCase().includes(query)) : chatRooms;
  const signature = JSON.stringify({ active: activeConversationId, query, list });
  if (chatList.dataset.signature === signature) return;
  chatList.dataset.signature = signature;
  chatList.replaceChildren();
  if (!list.length) {
    const empty = document.createElement('p');
    empty.className = 'chat-empty';
    empty.textContent = query ? 'No chats match your search.' : 'No Ask chats yet. Start one with New chat.';
    chatList.append(empty);
    return;
  }
  for (const room of list) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'chat-item' + (room.id === activeConversationId ? ' active' : '');
    if (room.id === activeConversationId) item.setAttribute('aria-current', 'true');
    const title = document.createElement('span');
    title.className = 'chat-item-title';
    title.textContent = room.title || 'New chat';
    const side = document.createElement('span');
    side.className = 'chat-item-time';
    if (room.busy) {
      side.className = 'chat-item-busy';
      side.innerHTML = '<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>';
      side.append('Replying');
    } else side.textContent = shortTime(room.at);
    item.append(title, side);
    if (room.preview) {
      const preview = document.createElement('span');
      preview.className = 'chat-item-preview';
      preview.textContent = room.preview;
      item.append(preview);
    }
    item.onclick = () => switchChat(room.id);
    chatList.append(item);
  }
}

function syncChats(snapshot) {
  multiMode = Boolean(snapshot.multi);
  element('toggleChats').hidden = !multiMode;
  element('newChat').hidden = !multiMode;
  if (!multiMode) {
    setDrawerOpen(false);
    return;
  }
  if (snapshot.conversationId !== undefined && (snapshot.conversationId || '') !== activeConversationId) {
    // The PC picked the room (first load or a new chat): keep what is being typed, else restore its draft.
    saveRoom(snapshot.conversationId || '');
    if (draft.value) saveDraft();
    else loadDraft();
  }
  chatRooms = Array.isArray(snapshot.conversations) ? snapshot.conversations : [];
  element('busyBadge').hidden = !chatRooms.some(room => room.busy && room.id !== activeConversationId);
  if (!chatDrawer.hidden) renderChatList();
}

function switchChat(id) {
  setDrawerOpen(false);
  if (!id || id === activeConversationId) return;
  saveDraft();
  saveRoom(id);
  loadDraft();
  clearThread();
  feedback();
  pendingScroll = true;
  void connect();
}

async function newChat() {
  if (creatingChat || !connected) return;
  creatingChat = true;
  feedback();
  syncComposer();
  try {
    const response = await post('conversations', {});
    const { conversationId } = await response.json();
    setDrawerOpen(false);
    if (conversationId) {
      saveDraft();
      saveRoom(conversationId);
      loadDraft();
      clearThread();
      await connect();
      draft.focus();
    }
  } catch (error) {
    handleActionError(error, 'Could not start a new chat.');
  } finally {
    creatingChat = false;
    syncComposer();
  }
}

// ---------- Snapshot ----------
function renderSnapshot(snapshot) {
  const stick = nearBottom() || pendingScroll;
  const previousLast = snapshotState?.messages?.at(-1)?.id;
  snapshotState = snapshot;
  syncChats(snapshot);
  projectMode = Boolean(snapshot.projectRun);
  element('title').textContent = snapshot.title || (multiMode ? 'New chat' : 'Convoke');
  document.title = (snapshot.title ? snapshot.title + ' · ' : '') + 'Convoke';
  busy = Boolean(snapshot.busy);
  canSend = snapshot.canSend !== false;
  renderAgentPicker(snapshot);
  renderProjectStatus(snapshot.projectRun);
  const list = Array.isArray(snapshot.messages) ? snapshot.messages : [];
  renderMessages(list, { canRegenerate: !projectMode && canSend });
  renderLive(snapshot);
  const empty = !projectMode && !list.length && !busy;
  element('emptyState').hidden = !empty;
  if (empty) {
    element('emptyTitle').textContent = 'Ask anything';
    const agent = agentPicker.selectedOptions[0]?.textContent;
    element('hint').textContent = `Replies run on your PC${agent ? ' with ' + agent : ''}. Code, tables, math and charts render here.`;
  }
  syncComposer();
  if (stick) scrollToBottom();
  else if (list.at(-1)?.id !== previousLast) element('scrollDot').hidden = false;
  // After this, staying pinned depends on where the reader is.
  if (list.length || !busy) pendingScroll = false;
  syncScrollButton();
}

// Use fetch so that the SSE request carries the same bearer header as the chat requests.
async function readEvents(response, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (lines.includes('event: revoked')) {
          requirePairing('This session has ended. ' + newLinkHint);
          return;
        }
        if (lines.includes('event: snapshot')) {
          const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
          renderSnapshot(JSON.parse(data));
          if (!connected) connection('Online', true);
        }
      }
    }
  } finally { reader.releaseLock(); }
}

async function connect() {
  disconnect();
  if (!session || document.hidden) return;
  const controller = new AbortController();
  const { signal } = controller;
  stream = controller;
  connection(everConnected ? 'Reconnecting…' : 'Connecting…');
  const query = activeConversationId ? '?conversationId=' + encodeURIComponent(activeConversationId) : '';
  try {
    const state = await request('state' + query, { signal });
    const snapshot = await state.json();
    if (signal.aborted) return;
    renderSnapshot(snapshot);
    connection('Online', true);
    const events = await request('events' + query, { signal, headers: { Accept: 'text/event-stream' } });
    await readEvents(events, signal);
  } catch (error) {
    if (signal.aborted) return;
    if (sessionDenied(error)) {
      requirePairing('This session has ended. ' + newLinkHint);
      return;
    }
  }
  if (!signal.aborted) {
    controller.abort();
    connection('Reconnecting…');
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  }
}

// ---------- Menu ----------
function setMenuOpen(open) {
  element('menu').hidden = !open;
  element('menuButton').setAttribute('aria-expanded', String(open));
  if (open) element('menu').querySelector('button')?.focus();
}
element('menuButton').addEventListener('click', event => {
  event.stopPropagation();
  setMenuOpen(element('menu').hidden);
});
document.addEventListener('click', event => {
  if (!element('menu').hidden && !element('menu').contains(event.target)) setMenuOpen(false);
});
element('themeItem').addEventListener('click', () => {
  prefs.theme = THEMES[(THEMES.indexOf(prefs.theme) + 1) % THEMES.length];
  savePrefs();
});
element('textSizeItem').addEventListener('click', () => {
  prefs.textSize = TEXT_SIZES[(TEXT_SIZES.indexOf(prefs.textSize) + 1) % TEXT_SIZES.length];
  savePrefs();
});
element('copyChatItem').addEventListener('click', async () => {
  setMenuOpen(false);
  const list = snapshotState?.messages || [];
  if (!list.length) { feedback('Nothing to copy yet.', 'info'); return; }
  const text = [`# ${snapshotState.title || 'Conversation'}`, ...list.map(message => `**${message.role === 'user' ? 'You' : message.agent || 'Assistant'}:**\n\n${message.text}`)].join('\n\n');
  feedback(await copyToClipboard(text) ? 'Conversation copied.' : 'Copy is not available in this browser.', 'info');
});

// ---------- Lightbox ----------
let lightboxZoom = 1;
let lightboxReturn = null;
function setZoom(zoom) {
  lightboxZoom = Math.min(4, Math.max(0.5, zoom));
  const content = element('lightboxStage').firstElementChild;
  if (!content) return;
  content.style.maxWidth = 'none';
  content.style.width = `${lightboxZoom * 100}%`;
}
async function openLightbox(title, build) {
  lightboxReturn = document.activeElement;
  element('lightboxTitle').textContent = title || 'Visual';
  const stage = element('lightboxStage');
  stage.replaceChildren();
  element('lightbox').hidden = false;
  try { await build(stage); } catch { stage.textContent = 'Unable to display this visual.'; }
  if (!stage.firstChild) return;
  setZoom(1);
  element('closeLightbox').focus();
}
function closeLightbox() {
  element('lightbox').hidden = true;
  element('lightboxStage').replaceChildren();
  lightboxReturn?.focus?.();
}
// Charts and diagrams from rich-content.js ask to open a zoomable view.
document.addEventListener('convoke-open-visual', event => {
  const { svg, title } = event.detail || {};
  if (typeof svg !== 'string') return;
  void openLightbox(title, async stage => {
    const { mountSvgMarkup } = await import('./inline-visuals.js');
    mountSvgMarkup(stage, svg);
  });
});
element('closeLightbox').addEventListener('click', closeLightbox);
element('zoomIn').addEventListener('click', () => setZoom(lightboxZoom * 1.4));
element('zoomOut').addEventListener('click', () => setZoom(lightboxZoom / 1.4));

// ---------- Global events ----------
element('toggleChats').addEventListener('click', () => setDrawerOpen(chatDrawer.hidden));
element('closeDrawer').addEventListener('click', () => setDrawerOpen(false));
element('drawerBackdrop').addEventListener('click', () => setDrawerOpen(false));
element('chatSearch').addEventListener('input', renderChatList);
element('newChat').addEventListener('click', newChat);
element('drawerNewChat').addEventListener('click', newChat);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!element('lightbox').hidden) closeLightbox();
  else if (!element('menu').hidden) { setMenuOpen(false); element('menuButton').focus(); }
  else if (!chatDrawer.hidden) setDrawerOpen(false);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && session) void connect();
});
window.addEventListener('online', () => { if (session) void connect(); });
window.addEventListener('offline', () => { if (session && !connected) connection('Offline'); });
window.addEventListener('pageshow', event => { if (event.persisted && session) void connect(); });
window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('token')) location.reload();
});

async function start() {
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (token) {
    saveSession('');
    saveRoom('');
    try {
      const result = await post('pair', { token });
      const { sessionToken } = await result.json();
      if (!sessionToken) throw new Error('Missing session.');
      saveSession(sessionToken);
    } catch (error) {
      requirePairing(error.status ? 'This link could not pair your phone. ' + newLinkHint : 'Could not reach the PC. Reopen the pairing link when you are connected.');
      return;
    }
  } else {
    session = readStore('sessionStorage', sessionKey);
    activeConversationId = readStore('sessionStorage', roomKey);
  }
  if (!session) {
    requirePairing(newLinkHint);
    return;
  }
  loadDraft();
  pendingScroll = true;
  await connect();
}
void start();
