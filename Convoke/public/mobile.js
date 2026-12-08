// Convoke phone page: one paired phone reads and continues shared chats through /mobile/* only.
import { agentPfpPreset, createPfp } from '/teammate-pfp.js';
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
const MODE_NAMES = { ask: 'Ask', compare: 'Compare', fusion: 'Synthesize', discuss: 'Discuss' };

const rows = new Map();
const approvalRequests = new Set();
// Mode and agents picked on this phone, per conversation. The PC's last choices are the default.
const choices = new Map();
// Compare cards: the answer shown, a stable tab order, and synthesized cards the reader opened.
const groupTabs = new Map();
const groupOrder = new Map();
const expandedGroups = new Set();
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
// Full sharing (HTTPS): every agent, Compare, Synthesize, projects and approvals.
let fullMode = false;
let drawerTab = 'chats';
let drawerProject = '';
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
  sparkle: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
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
  for (const row of rows.values()) { row.text = null; row.key = null; }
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
  fullMode = false;
  snapshotState = null;
  setDrawerOpen(false);
  setSheetOpen(false);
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
const agentList = (snapshot = snapshotState) => (Array.isArray(snapshot?.agents) ? snapshot.agents : []);
// A project chat asks agents that can work in its folder.
const askableAgents = (snapshot = snapshotState) => (snapshot?.project ? agentList(snapshot).filter(agent => agent.project) : agentList(snapshot));
const agentName = (id, snapshot = snapshotState) => agentList(snapshot).find(agent => agent.id === id)?.name || '';

function currentChoice(snapshot = snapshotState) {
  const saved = choices.get(activeConversationId || '') || {};
  const agents = agentList(snapshot);
  const modes = snapshot?.full ? snapshot.modes || ['ask'] : ['ask'];
  const mode = [saved.mode, snapshot?.mode].find(item => modes.includes(item)) || 'ask';
  const askable = askableAgents(snapshot);
  const agentId = [saved.agentId, snapshot?.agentId].find(id => askable.some(agent => agent.id === id)) || askable[0]?.id || '';
  const picked = (saved.compareIds || snapshot?.compareIds || []).filter(id => agents.some(agent => agent.id === id));
  return { mode, modes, agentId, compareIds: picked.length >= 2 ? picked : agents.map(agent => agent.id) };
}
function updateChoice(patch) {
  const { mode, agentId, compareIds } = currentChoice();
  choices.set(activeConversationId || '', { mode, agentId, compareIds, ...patch });
  renderChoice();
}
// The request fields for the current choice. Tool-free chats only name an agent.
function choiceFields({ regenerating = false } = {}) {
  const choice = currentChoice();
  if (!fullMode) return choice.agentId && agentList().length > 1 ? { runtimeId: choice.agentId } : {};
  if (regenerating) return choice.mode === 'ask' && choice.agentId ? { runtimeId: choice.agentId } : {};
  if (choice.mode === 'compare') return { mode: 'compare', compareRuntimeIds: choice.compareIds };
  if (choice.mode === 'fusion') return { mode: 'fusion' };
  return { mode: 'ask', ...(choice.agentId ? { runtimeId: choice.agentId } : {}) };
}
function choiceLabel(choice) {
  if (choice.mode === 'compare') return `Compare · ${choice.compareIds.length}`;
  if (choice.mode === 'fusion') return 'Synthesize';
  return agentName(choice.agentId) || 'Agent';
}
function agentDot(id) {
  const dot = document.createElement('span');
  dot.className = 'agent-dot';
  dot.dataset.agent = id || '';
  return dot;
}

function renderChoice() {
  const snapshot = snapshotState;
  const button = element('modeButton');
  const agents = agentList(snapshot);
  button.hidden = !snapshot || projectMode || !canSend || (fullMode ? !agents.length : agents.length < 2);
  if (!snapshot) return;
  const choice = currentChoice(snapshot);
  const ids = choice.mode === 'ask' ? [choice.agentId] : choice.mode === 'compare' ? choice.compareIds : agents.map(agent => agent.id);
  element('modeDots').replaceChildren(...ids.slice(0, 4).map(agentDot));
  element('modeLabel').textContent = choiceLabel(choice);
  button.classList.toggle('synthesize', choice.mode === 'fusion');
  button.setAttribute('aria-label', `Reply with: ${choiceLabel(choice)}. Change`);
  element('subtitleAgent').textContent = projectMode ? (snapshot.mode === 'monitor' ? 'Monitoring' : 'Project') : snapshot.project?.name || (agents.length ? choiceLabel(choice) : '');
  const projectName = snapshot.project?.name;
  draft.placeholder = choice.mode === 'compare' ? `Ask ${choice.compareIds.length} agents…`
    : choice.mode === 'fusion' ? 'Ask every agent…'
    : projectName ? `Message ${projectName}…` : 'Message…';
  renderSheet();
}

// ---------- Mode and agent sheet ----------
function setSheetOpen(open) {
  const sheet = element('agentSheet');
  if (open === !sheet.hidden) return;
  sheet.hidden = !open;
  element('sheetBackdrop').hidden = !open;
  element('modeButton').setAttribute('aria-expanded', String(open));
  if (open) {
    renderSheet();
    (sheet.querySelector('[aria-checked=true]:not([disabled])') || element('closeSheet')).focus();
  } else if (sheet.contains(document.activeElement) || document.activeElement === document.body) {
    element('modeButton').focus();
  }
}
let sheetNotice = '';
function renderSheet() {
  if (element('agentSheet').hidden || !snapshotState) return;
  const snapshot = snapshotState;
  const choice = currentChoice(snapshot);
  const agents = agentList(snapshot);
  const tabs = element('modeTabs');
  tabs.hidden = choice.modes.length < 2;
  for (const button of tabs.querySelectorAll('[data-mode]')) {
    button.hidden = !choice.modes.includes(button.dataset.mode);
    button.setAttribute('aria-checked', String(button.dataset.mode === choice.mode));
  }
  element('agentSheetTitle').textContent = choice.modes.length > 1 ? 'Reply with' : 'Agent';
  const project = snapshot.project?.name;
  const hint = element('modeHint');
  hint.classList.toggle('warning', Boolean(sheetNotice));
  hint.textContent = sheetNotice || {
    ask: project ? `One agent works in ${project} on your PC, with the project's saved permissions.` : 'One agent answers.',
    compare: 'Each selected agent answers on its own, side by side.' + (project ? ' They answer from the conversation without opening the project folder.' : ''),
    fusion: 'Every enabled agent answers, then the best available model combines them into one reply.',
  }[choice.mode];
  const list = element('agentOptions');
  list.setAttribute('role', choice.mode === 'ask' ? 'radiogroup' : 'group');
  list.setAttribute('aria-label', 'Agents');
  list.replaceChildren(...agents.map(agent => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'agent-option';
    const blocked = choice.mode === 'ask' && snapshot.project && !agent.project;
    const checked = choice.mode === 'ask' ? agent.id === choice.agentId : choice.mode === 'compare' ? choice.compareIds.includes(agent.id) : true;
    option.setAttribute('role', choice.mode === 'ask' ? 'radio' : 'checkbox');
    option.setAttribute('aria-checked', String(checked && !blocked));
    option.disabled = blocked || choice.mode === 'fusion';
    const text = document.createElement('span');
    text.className = 'agent-option-text';
    const name = document.createElement('span');
    name.textContent = agent.name;
    text.append(name);
    if (blocked) {
      const note = document.createElement('small');
      note.textContent = 'Cannot work in project folders';
      text.append(note);
    }
    const mark = document.createElement('span');
    mark.className = 'agent-option-mark';
    mark.innerHTML = iconSvg('check');
    option.append(agentDot(agent.id), text, mark);
    option.addEventListener('click', () => {
      sheetNotice = '';
      if (choice.mode === 'ask') {
        updateChoice({ agentId: agent.id });
        setSheetOpen(false);
        return;
      }
      const ids = choice.compareIds.includes(agent.id) ? choice.compareIds.filter(id => id !== agent.id) : [...choice.compareIds, agent.id];
      if (ids.length < 2) {
        sheetNotice = 'Compare needs at least two agents.';
        renderSheet();
        return;
      }
      updateChoice({ compareIds: agents.map(item => item.id).filter(id => ids.includes(id)) });
    });
    return option;
  }));
}
element('modeButton').addEventListener('click', () => setSheetOpen(element('agentSheet').hidden));
element('closeSheet').addEventListener('click', () => setSheetOpen(false));
element('sheetBackdrop').addEventListener('click', () => setSheetOpen(false));
element('modeTabs').addEventListener('click', event => {
  const button = event.target.closest('[data-mode]');
  if (!button) return;
  sheetNotice = '';
  updateChoice({ mode: button.dataset.mode });
});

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
  const submittedRoom = activeConversationId || '';
  sending = true;
  pendingScroll = true;
  feedback();
  syncComposer();
  try {
    const response = await post('messages', { body: submitted.trim(), ...roomField(), ...choiceFields() });
    const detail = await response.json().catch(() => null);
    clearTimeout(draftTimer);
    writeStore('sessionStorage', submittedKey, '');
    if (draft.value === submitted) {
      draft.value = '';
      autosize();
    }
    saveDraft();
    if (multiMode && detail?.conversationId && detail.conversationId !== activeConversationId) {
      // A chat started from the phone keeps the mode and agents chosen for it.
      if (choices.has(submittedRoom)) choices.set(detail.conversationId, choices.get(submittedRoom));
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
  return runAction('regenerate', { ...roomField(), ...choiceFields({ regenerating: true }) }, 'Could not reach the PC to regenerate.');
}
function synthesize(promptId) {
  pendingScroll = true;
  return runAction('synthesize', { ...roomField(), promptId }, 'Could not reach the PC to synthesize.');
}
function selectVersion(versions, offset) {
  const versionId = versions.ids[versions.index + offset];
  if (!versionId) return;
  void runAction('version', { ...roomField(), originalId: versions.originalId, versionId }, 'Could not switch versions.');
}

// ---------- Messages ----------
function newDivider() {
  const divider = document.createElement('div');
  divider.className = 'day-divider';
  divider.append(document.createElement('span'));
  return divider;
}
function createRow(message) {
  const el = document.createElement('article');
  el.className = 'message ' + message.role;
  const row = { role: message.role, el, divider: newDivider(), text: null, signature: null };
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

function timeElement(at) {
  const date = parseDate(at);
  if (!date) return null;
  const time = document.createElement('time');
  time.className = 'meta-time';
  time.dateTime = at;
  time.textContent = clockTime(date);
  return time;
}
function tag(text, kind = '') {
  const span = document.createElement('span');
  span.className = 'tag' + (kind ? ' ' + kind : '');
  span.textContent = text;
  return span;
}
function avatar(agentId) {
  const span = document.createElement('span');
  span.className = 'agent-avatar';
  span.dataset.agent = agentId || '';
  span.setAttribute('aria-hidden', 'true');
  return span;
}
function metaParts(message) {
  const name = document.createElement('span');
  name.className = 'agent-name';
  name.textContent = message.agent || 'Assistant';
  const parts = [avatar(message.synthesis ? 'fusion' : message.agentId), name];
  const detail = message.synthesis && message.by ? 'by ' + message.by : message.model && message.model !== message.agent ? message.model : '';
  if (detail) {
    const model = document.createElement('span');
    model.className = 'model-name';
    model.textContent = detail;
    parts.push(model);
  }
  if (message.stopped) parts.push(tag('Stopped', 'warning'));
  else if (message.failed) parts.push(tag('Failed', 'danger'));
  const time = timeElement(message.at);
  if (time) parts.push(time);
  return parts;
}

function replyActions(message, { last, canRegenerate }) {
  const items = [];
  const idle = !busy && connected && !acting;
  if (!message.failed) {
    const copy = actionButton('copy', 'Copy reply', async () => flashDone(copy, await copyToClipboard(message.text)));
    items.push(copy);
    if (navigator.share) items.push(actionButton('share', 'Share reply', () => navigator.share({ text: message.text }).catch(() => {})));
  }
  if (last && canRegenerate) {
    const retry = actionButton('retry', message.failed ? 'Try again' : 'Regenerate reply', () => regenerate(), { text: message.failed ? 'Try again' : '' });
    retry.disabled = !idle;
    items.push(retry);
  }
  return items;
}

// Handlers read row.message so copy and edit use the latest text without rebuilding the buttons.
function rowActions(row, { last, canRegenerate }) {
  const { message } = row;
  const items = [];
  const idle = !busy && connected && !acting;
  if (message.role === 'user') {
    if (message.mode && MODE_NAMES[message.mode]) {
      const pill = document.createElement('span');
      pill.className = 'mode-pill ' + message.mode;
      pill.textContent = MODE_NAMES[message.mode];
      items.push(pill);
    }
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
    const time = timeElement(message.at);
    if (time) items.push(time);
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
    items.push(...replyActions(message, { last, canRegenerate }));
  }
  row.actions.replaceChildren(...items);
  row.actions.hidden = !items.length;
}

function updateMessageRow(row, message, { last, canRegenerate }) {
  row.message = message;
  row.el.classList.toggle('failed', Boolean(message.failed));
  row.el.classList.toggle('synthesis', Boolean(message.synthesis));
  if (row.text !== message.text) {
    row.text = message.text;
    if (message.role === 'user') row.body.textContent = message.text;
    else renderBody(row.body, message.text, message.id);
  }
  const signature = JSON.stringify([message.agent, message.agentId, message.model, message.by, message.mode, message.at, message.stopped, message.failed, message.versions, last, canRegenerate, busy, connected, acting, canSend]);
  if (row.signature !== signature) {
    row.signature = signature;
    if (row.meta) row.meta.replaceChildren(...metaParts(message));
    rowActions(row, { last, canRegenerate });
  }
}

// System notes: why a run did not finish, or what the PC did.
function createNoteRow() {
  const el = document.createElement('div');
  el.className = 'note';
  el.setAttribute('role', 'note');
  const icon = document.createElement('span');
  icon.className = 'note-icon';
  icon.innerHTML = iconSvg('alert');
  const body = document.createElement('span');
  body.className = 'note-text';
  body.dir = 'auto';
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  el.append(icon, body, actions);
  return { role: 'note', el, divider: newDivider(), body, actions, text: null, signature: null };
}
function updateNoteRow(row, message, { last, canRegenerate }) {
  row.el.classList.toggle('failed', Boolean(message.failed));
  if (row.text !== message.text) {
    row.text = message.text;
    row.body.textContent = message.text;
  }
  const signature = JSON.stringify([last, canRegenerate, busy, connected, acting, message.failed]);
  if (row.signature === signature) return;
  row.signature = signature;
  const items = [];
  if (last && canRegenerate && message.failed) {
    const retry = actionButton('retry', 'Try again', () => regenerate(), { text: 'Try again' });
    retry.disabled = busy || !connected || acting;
    items.push(retry);
  }
  row.actions.replaceChildren(...items);
  row.actions.hidden = !items.length;
}

// ---------- Compare cards ----------
// Answers to one Compare or Synthesize prompt share a card with a tab per agent. Agents still
// running join the card as live tabs.
function displayItems(list, snapshot) {
  const items = [];
  const groups = new Map();
  const groupFor = (id, at) => {
    let group = groups.get(id);
    if (!group) {
      group = { kind: 'group', id: 'group:' + id, groupId: id, entries: [], live: [], at };
      groups.set(id, group);
      if (at === undefined) {
        const promptIndex = items.findIndex(item => item.id === id);
        items.splice(promptIndex >= 0 ? promptIndex + 1 : items.length, 0, group);
      } else items.push(group);
    }
    return group;
  };
  for (const message of list) {
    if (message.role === 'assistant' && message.group) groupFor(message.group, message.at || null).entries.push(message);
    else items.push({ kind: message.role === 'system' ? 'note' : 'message', id: message.id, message });
  }
  const live = snapshot?.live;
  if (busy && live?.turnId && live.agents?.length) {
    const group = groupFor(live.turnId);
    const answered = new Set(group.entries.map(entry => entry.agentId));
    group.live = live.agents.filter(agent => !answered.has(agent.id));
  }
  for (const group of groups.values()) {
    const order = groupOrder.get(group.groupId) || [];
    for (const id of [...group.entries.map(entry => entry.agentId || entry.id), ...group.live.map(agent => agent.id)]) {
      if (!order.includes(id)) order.push(id);
    }
    groupOrder.set(group.groupId, order);
    group.tabs = order.map(id => {
      const entry = group.entries.find(item => (item.agentId || item.id) === id);
      if (entry) return { id, name: entry.agent || 'Agent', entry };
      const agent = group.live.find(item => item.id === id);
      return agent ? { id, name: agent.name, live: agent } : null;
    }).filter(Boolean);
  }
  return items;
}

function createGroupRow() {
  const el = document.createElement('section');
  el.className = 'compare-card';
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'compare-head';
  const tabs = document.createElement('div');
  tabs.className = 'compare-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Agent answers');
  const panel = document.createElement('div');
  panel.className = 'compare-panel';
  panel.setAttribute('role', 'tabpanel');
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  const body = document.createElement('div');
  body.className = 'markdown';
  body.dir = 'auto';
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  panel.append(meta, body, actions);
  const footer = document.createElement('div');
  footer.className = 'compare-footer';
  el.append(head, tabs, panel, footer);
  const row = { role: 'group', el, divider: newDivider(), head, tabs, panel, meta, body, actions, footer, text: null, key: null, signature: null, timer: null };
  head.addEventListener('click', () => {
    if (!row.collapsible) return;
    if (expandedGroups.has(row.groupId)) expandedGroups.delete(row.groupId);
    else expandedGroups.add(row.groupId);
    if (snapshotState) renderSnapshot(snapshotState);
  });
  return row;
}

// Streaming answers re-render a few times a second; finished answers render at once.
function setGroupBody(row, text, key, live) {
  row.pendingText = text;
  row.pendingKey = key;
  if (row.key === key && row.text === text) return;
  const apply = () => {
    row.timer = null;
    if (row.key === row.pendingKey && row.text === row.pendingText) return;
    const stick = live && (nearBottom() || pendingScroll);
    row.text = row.pendingText;
    row.key = row.pendingKey;
    renderBody(row.body, row.text, row.key);
    if (stick) scrollToBottom();
  };
  if (!live || row.key !== key) {
    clearTimeout(row.timer);
    apply();
  } else if (!row.timer) row.timer = setTimeout(apply, 150);
}

const LIVE_STATUS = { thinking: 'Thinking', writing: 'Writing', working: 'Working', waiting: 'Waiting for a reply', approval: 'Needs your approval' };

function updateGroupRow(row, group, { last, canRegenerate, prompt, synthesized }) {
  row.groupId = group.groupId;
  const running = group.live.length;
  row.collapsible = synthesized && !running;
  const collapsed = row.collapsible && !expandedGroups.has(group.groupId);
  const savedTab = groupTabs.get(group.groupId);
  const selected = group.tabs.find(tab => tab.id === savedTab) || group.tabs.find(tab => tab.entry && !tab.entry.failed) || group.tabs[0];
  const synthesizable = Boolean(prompt?.synthesizable) && fullMode && canSend;
  const signature = JSON.stringify([
    group.tabs.map(tab => [tab.id, tab.name, tab.entry?.id, tab.entry?.failed, tab.entry?.stopped, tab.entry?.model, tab.entry?.at, tab.live?.status, tab.live?.detail]),
    selected?.id, collapsed, row.collapsible, last, canRegenerate, synthesizable, busy, connected, acting, canSend,
  ]);
  row.el.classList.toggle('collapsed', collapsed);
  row.el.classList.toggle('running', running > 0);
  if (row.signature !== signature) {
    row.signature = signature;
    const count = group.tabs.length;
    const title = document.createElement('span');
    title.className = 'compare-title';
    title.innerHTML = iconSvg('columns');
    title.append(synthesized ? `${count} agent answer${count === 1 ? '' : 's'}` : `Compare · ${count} agent${count === 1 ? '' : 's'}`);
    const status = document.createElement('span');
    status.className = 'compare-status';
    status.textContent = running ? `${count - running} of ${count} done` : '';
    const parts = [title, status];
    if (row.collapsible) {
      const chevron = document.createElement('span');
      chevron.className = 'compare-chevron';
      chevron.innerHTML = iconSvg('chevron');
      parts.push(chevron);
    }
    row.head.replaceChildren(...parts);
    row.head.disabled = !row.collapsible;
    row.head.setAttribute('aria-expanded', String(!collapsed));
    row.tabs.replaceChildren(...group.tabs.map(tab => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'compare-tab' + (tab.entry?.failed ? ' failed' : '') + (tab.live ? ' live' : '');
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab === selected));
      const name = document.createElement('span');
      name.textContent = tab.name;
      button.append(agentDot(tab.id), name);
      if (tab.live) {
        const typing = document.createElement('span');
        typing.className = 'typing';
        typing.setAttribute('aria-hidden', 'true');
        typing.innerHTML = '<i></i><i></i><i></i>';
        button.append(typing);
      } else if (tab.entry?.failed) {
        const mark = document.createElement('span');
        mark.className = 'tab-mark';
        mark.textContent = '!';
        button.append(mark);
      }
      button.addEventListener('click', () => {
        groupTabs.set(group.groupId, tab.id);
        if (snapshotState) renderSnapshot(snapshotState);
      });
      return button;
    }));
    if (selected?.entry) {
      row.meta.replaceChildren(...metaParts(selected.entry));
      row.actions.replaceChildren(...replyActions(selected.entry, { last: false, canRegenerate: false }));
    } else if (selected?.live) {
      const label = document.createElement('span');
      label.className = 'live-status';
      label.innerHTML = '<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>';
      const text = document.createElement('span');
      text.className = 'live-status-text';
      text.textContent = LIVE_STATUS[selected.live.status] + (selected.live.detail ? ` · ${selected.live.detail}` : '');
      label.append(text);
      const name = document.createElement('span');
      name.className = 'agent-name';
      name.textContent = selected.name;
      row.meta.replaceChildren(avatar(selected.id), name, label);
      row.actions.replaceChildren();
    } else {
      row.meta.replaceChildren();
      row.actions.replaceChildren();
    }
    row.actions.hidden = !row.actions.childElementCount;
    const footer = [];
    if (synthesizable) {
      const synth = actionButton('sparkle', 'Synthesize these answers', () => synthesize(group.groupId), { text: 'Synthesize' });
      synth.classList.add('synthesize-button');
      synth.disabled = busy || !connected || acting;
      footer.push(synth);
    }
    if (last && canRegenerate && !running) {
      const retry = actionButton('retry', 'Ask these agents again', () => regenerate(), { text: 'Run again' });
      retry.disabled = busy || !connected || acting;
      footer.push(retry);
    }
    row.footer.replaceChildren(...footer);
    row.footer.hidden = !footer.length;
  }
  row.el.classList.toggle('failed-answer', Boolean(selected?.entry?.failed));
  if (selected) setGroupBody(row, selected.entry ? selected.entry.text : selected.live.text, selected.entry ? selected.entry.id : 'live:' + selected.id, Boolean(selected.live));
}

function renderMessages(list, { canRegenerate }) {
  const items = displayItems(list, snapshotState);
  const prompts = new Map(list.filter(message => message.role === 'user').map(message => [message.id, message]));
  const synthesizedGroups = new Set(list.filter(message => message.synthesis && !message.failed).map(message => message.replyTo));
  const keep = new Set();
  let next = messages.firstChild;
  let previousDay = '';
  items.forEach((item, index) => {
    keep.add(item.id);
    const role = item.kind === 'message' ? item.message.role : item.kind;
    let row = rows.get(item.id);
    if (!row || row.role !== role) {
      if (row) { clearTimeout(row.timer); row.el.remove(); row.divider.remove(); }
      row = item.kind === 'group' ? createGroupRow() : item.kind === 'note' ? createNoteRow() : createRow(item.message);
      rows.set(item.id, row);
    }
    const last = index === items.length - 1;
    if (item.kind === 'group') updateGroupRow(row, item, { last, canRegenerate, prompt: prompts.get(item.groupId), synthesized: synthesizedGroups.has(item.groupId) });
    else if (item.kind === 'note') updateNoteRow(row, item.message, { last, canRegenerate });
    else updateMessageRow(row, item.message, { last, canRegenerate });
    const date = parseDate(item.kind === 'group' ? item.entries[0]?.at || prompts.get(item.groupId)?.at : item.message.at);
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
      clearTimeout(row.timer);
      row.el.remove();
      row.divider.remove();
      rows.delete(id);
    }
  }
}

// ---------- Live reply ----------
function updateElapsed() {
  const live = snapshotState?.live || {};
  const since = elapsed(live.since);
  element('liveStatusText').textContent = (LIVE_STATUS[live.status] || LIVE_STATUS.waiting) + (live.detail ? ` · ${live.detail}` : '') + (since ? ` · ${since}` : '');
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
  const live = snapshot.live || {};
  // While only Compare answers stream, their card shows the progress.
  const compareOnly = !live.agent && Boolean(live.agents?.length);
  const show = busy && !snapshot.projectRun && !compareOnly;
  element('live').hidden = !show;
  clearInterval(elapsedTimer);
  if (!show) {
    liveSource = '';
    liveRendered = null;
    element('liveText').replaceChildren();
    return;
  }
  const choice = currentChoice(snapshot);
  element('liveAgent').textContent = live.agent ? live.agent + (live.by ? ` · ${live.by}` : '') : agentName(choice.agentId, snapshot) || 'Assistant';
  element('liveAvatar').dataset.agent = live.agentId || (live.agent ? '' : choice.agentId);
  updateElapsed();
  elapsedTimer = setInterval(updateElapsed, 1000);
  liveSource = snapshot.liveText || '';
  // Markdown re-renders at most a few times a second while text streams in.
  if (!liveTimer) liveTimer = setTimeout(flushLive, liveRendered === null ? 0 : 120);
}

// ---------- Approvals ----------
function renderApprovals(container, pending) {
  const list = Array.isArray(pending) ? pending : [];
  const signature = JSON.stringify(list);
  if (container.dataset.signature === signature) return false;
  container.dataset.signature = signature;
  container.replaceChildren();
  for (const approval of list) {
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
      if (option.kind?.startsWith('reject') || /\b(deny|reject|decline|cancel|abort|no)\b/i.test(option.label)) button.className = 'danger';
      else if (option.kind === 'allow_once' || (!option.kind && index === 0)) button.className = 'primary';
      button.onclick = async () => {
        if (approvalRequests.has(approval.id)) return;
        approvalRequests.add(approval.id);
        for (const control of entry.querySelectorAll('button')) control.disabled = true;
        feedback();
        try {
          await post('approval', { id: approval.id, optionId: option.optionId, ...roomField() });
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
    container.append(entry);
  }
  return list.length > 0;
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
  renderApprovals(element('projectApprovals'), summary.pending);
}

// ---------- Chats drawer ----------
function setDrawerOpen(open) {
  chatDrawer.hidden = !open;
  element('drawerBackdrop').hidden = !open;
  element('toggleChats').setAttribute('aria-expanded', String(open));
  if (open) {
    // Open where the current chat lives: its project, or the plain chats.
    const project = chatRooms.find(room => room.id === activeConversationId)?.project;
    drawerTab = project ? 'projects' : 'chats';
    drawerProject = project?.key || '';
    renderChatList();
    chatDrawer.querySelector('.chat-item.active')?.scrollIntoView({ block: 'nearest' });
  } else if (chatDrawer.contains(document.activeElement)) {
    element('toggleChats').focus();
  }
}

function projectGroups() {
  const groups = new Map();
  for (const room of chatRooms) {
    if (!room.project) continue;
    let group = groups.get(room.project.key);
    if (!group) groups.set(room.project.key, group = { key: room.project.key, name: room.project.name, rooms: [], at: '', busy: false });
    group.rooms.push(room);
    if (room.at > group.at) group.at = room.at;
    group.busy ||= room.busy;
  }
  return [...groups.values()].sort((a, b) => b.at.localeCompare(a.at));
}

function busyMark() {
  const side = document.createElement('span');
  side.className = 'chat-item-busy';
  side.innerHTML = '<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>';
  side.append('Replying');
  return side;
}
function chatItem(room, { showProject = false } = {}) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'chat-item' + (room.id === activeConversationId ? ' active' : '');
  if (room.id === activeConversationId) item.setAttribute('aria-current', 'true');
  const title = document.createElement('span');
  title.className = 'chat-item-title';
  title.textContent = room.title || 'New chat';
  let side;
  if (room.busy) side = busyMark();
  else {
    side = document.createElement('span');
    side.className = 'chat-item-time';
    side.textContent = shortTime(room.at);
  }
  item.append(title, side);
  if (showProject && room.project) {
    const project = document.createElement('span');
    project.className = 'chat-item-project';
    project.innerHTML = iconSvg('folder');
    project.append(room.project.name);
    item.append(project);
  }
  if (room.preview) {
    const preview = document.createElement('span');
    preview.className = 'chat-item-preview';
    preview.textContent = room.preview;
    item.append(preview);
  }
  item.onclick = () => switchChat(room.id);
  return item;
}
function emptyNote(text) {
  const empty = document.createElement('p');
  empty.className = 'chat-empty';
  empty.textContent = text;
  return empty;
}

function renderChatList() {
  const query = element('chatSearch').value.trim().toLowerCase();
  const groups = fullMode ? projectGroups() : [];
  if (!groups.length) { drawerTab = 'chats'; drawerProject = ''; }
  if (drawerProject && !groups.some(group => group.key === drawerProject)) drawerProject = '';
  const tabs = element('drawerTabs');
  tabs.hidden = !groups.length || Boolean(query);
  for (const button of tabs.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', String(button.dataset.tab === drawerTab));
  const signature = JSON.stringify({ active: activeConversationId, query, drawerTab, drawerProject, chatRooms, connected, creatingChat });
  if (chatList.dataset.signature === signature) return;
  chatList.dataset.signature = signature;
  if (query) {
    const matches = chatRooms.filter(room => `${room.title} ${room.preview || ''} ${room.project?.name || ''}`.toLowerCase().includes(query));
    chatList.replaceChildren(...(matches.length ? matches.map(room => chatItem(room, { showProject: true })) : [emptyNote('No chats match your search.')]));
    return;
  }
  if (drawerTab === 'projects' && drawerProject) {
    const group = groups.find(item => item.key === drawerProject);
    const head = document.createElement('div');
    head.className = 'drawer-project-head';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'icon-button';
    back.setAttribute('aria-label', 'All projects');
    back.innerHTML = iconSvg('previous');
    back.onclick = () => { drawerProject = ''; renderChatList(); };
    const name = document.createElement('h3');
    name.textContent = group.name;
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'pill-button subtle';
    add.innerHTML = iconSvg('plus');
    add.append('New');
    add.setAttribute('aria-label', `New chat in ${group.name}`);
    add.disabled = !connected || creatingChat;
    add.onclick = () => newChat({ project: group.key });
    head.append(back, name, add);
    chatList.replaceChildren(head, ...group.rooms.map(room => chatItem(room)));
    return;
  }
  if (drawerTab === 'projects') {
    chatList.replaceChildren(...groups.map(group => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'chat-item project-item' + (group.rooms.some(room => room.id === activeConversationId) ? ' active' : '');
      const title = document.createElement('span');
      title.className = 'chat-item-title';
      title.innerHTML = iconSvg('folder');
      title.append(group.name);
      let side;
      if (group.busy) side = busyMark();
      else {
        side = document.createElement('span');
        side.className = 'chat-item-time';
        side.textContent = shortTime(group.at);
      }
      const count = document.createElement('span');
      count.className = 'chat-item-preview';
      count.textContent = `${group.rooms.length} chat${group.rooms.length === 1 ? '' : 's'}` + (group.rooms[0]?.title ? ` · ${group.rooms[0].title}` : '');
      item.append(title, side, count);
      item.onclick = () => { drawerProject = group.key; renderChatList(); chatList.scrollTop = 0; };
      return item;
    }));
    return;
  }
  const plain = chatRooms.filter(room => !room.project);
  chatList.replaceChildren(...(plain.length ? plain.map(room => chatItem(room)) : [emptyNote(fullMode ? 'No chats yet. Start one with New chat.' : 'No Ask chats yet. Start one with New chat.')]));
}
element('drawerTabs').addEventListener('click', event => {
  const button = event.target.closest('[data-tab]');
  if (!button || button.dataset.tab === drawerTab) return;
  drawerTab = button.dataset.tab;
  drawerProject = '';
  renderChatList();
});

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

// A new chat from inside a project opens in that project.
async function newChat({ project = '' } = {}) {
  if (creatingChat || !connected) return;
  creatingChat = true;
  feedback();
  syncComposer();
  if (!chatDrawer.hidden) renderChatList();
  try {
    const response = await post('conversations', project ? { project } : {});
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
    if (!chatDrawer.hidden) renderChatList();
  }
}

// ---------- Snapshot ----------
function emptyCopy(snapshot) {
  const choice = currentChoice(snapshot);
  if (snapshot.project) return [`Ask about ${snapshot.project.name}`, choice.mode === 'ask'
    ? 'Agents work in this project folder on your PC, with its saved permissions. Approvals show up here.'
    : 'Compare and Synthesize answer from the conversation without opening the folder.'];
  if (choice.mode === 'compare') return ['Compare agents', `${choice.compareIds.map(id => agentName(id, snapshot)).filter(Boolean).join(', ')} each answer, side by side.`];
  if (choice.mode === 'fusion') return ['Synthesize', 'Every enabled agent answers, then one reply combines the best of them.'];
  const agent = agentName(choice.agentId, snapshot);
  return ['Ask anything', `Replies run on your PC${agent ? ' with ' + agent : ''}. Code, tables, math and charts render here.`];
}

let mobileBriefKey = '';
function renderMobileBrief(brief) {
  const container = element('mobileBrief');
  if (!container) return false;
  const decisions = Array.isArray(brief?.decisions) ? brief.decisions : [];
  if (!decisions.length) {
    mobileBriefKey = '';
    container.replaceChildren();
    container.hidden = true;
    return false;
  }
  const key = decisions.map(d => `${d.id}:${d.payloadSha256}`).join('|') + `:${brief?.canResolve}`;
  if (key === mobileBriefKey) return true;
  mobileBriefKey = key;
  container.replaceChildren();
  container.hidden = false;

  const heading = document.createElement('div');
  heading.className = 'mobile-brief-head';
  const title = document.createElement('strong');
  title.textContent = `Today’s Brief · ${decisions.length} decision${decisions.length === 1 ? '' : 's'}`;
  heading.append(title);
  if (brief.quietCount > 0) {
    const quiet = document.createElement('span');
    quiet.className = 'mobile-brief-quiet';
    quiet.textContent = `${brief.quietCount} quiet`;
    heading.append(quiet);
  }
  container.append(heading);

  for (const dec of decisions) {
    const card = document.createElement('article');
    card.className = 'mobile-decision-card';
    card.dataset.decisionId = dec.id;

    const top = document.createElement('div');
    top.className = 'mobile-decision-top';
    top.append(createPfp({
      preset: dec.pfp?.preset || agentPfpPreset(dec.teammateId),
      state: 'needs',
      label: dec.teammateName || 'Teammate',
      statusText: dec.title,
      interactive: true,
    }));
    const info = document.createElement('div');
    info.className = 'mobile-decision-info';
    const who = document.createElement('span');
    who.className = 'mobile-decision-who';
    who.textContent = `${dec.teammateName || 'Teammate'} · Tier 3`;
    const h3 = document.createElement('h3');
    h3.textContent = dec.title || 'Approval needed';
    info.append(who, h3);
    if (dec.destination) {
      const dest = document.createElement('code');
      dest.className = 'mobile-decision-dest';
      dest.textContent = dec.destination;
      info.append(dest);
    }
    top.append(info);
    card.append(top);

    if (dec.question) {
      const q = document.createElement('p');
      q.className = 'mobile-decision-question';
      q.textContent = dec.question;
      card.append(q);
    }
    if (dec.payloadPreview) {
      const pre = document.createElement('pre');
      pre.className = 'mobile-decision-preview';
      pre.textContent = dec.payloadPreview;
      card.append(pre);
    }

    if (brief.canResolve) {
      const reviseBox = document.createElement('div');
      reviseBox.className = 'mobile-decision-revise';
      reviseBox.hidden = true;
      const input = document.createElement('textarea');
      input.rows = 2;
      input.placeholder = 'Feedback & rule to remember…';
      const rememberWrap = document.createElement('label');
      rememberWrap.className = 'mobile-decision-remember';
      const remember = document.createElement('input');
      remember.type = 'checkbox';
      remember.checked = true;
      rememberWrap.append(remember, document.createTextNode(' Remember rule in RULES.md'));
      const sendRevise = document.createElement('button');
      sendRevise.type = 'button';
      sendRevise.className = 'pill-button';
      sendRevise.textContent = 'Send revision';
      reviseBox.append(input, rememberWrap, sendRevise);
      card.append(reviseBox);

      const actions = document.createElement('div');
      actions.className = 'mobile-decision-actions';
      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'pill-button mobile-approve-btn';
      approveBtn.textContent = 'Approve';
      const reviseBtn = document.createElement('button');
      reviseBtn.type = 'button';
      reviseBtn.className = 'pill-button';
      reviseBtn.textContent = 'Revise & remember';
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'pill-button';
      dismissBtn.textContent = 'Dismiss';
      actions.append(approveBtn, reviseBtn, dismissBtn);
      card.append(actions);

      const sendDecision = async payload => {
        for (const btn of card.querySelectorAll('button')) btn.disabled = true;
        try {
          await post('decision', { id: dec.id, ...payload });
          mobileBriefKey = '';
        } catch (error) {
          showFeedback(error.message || 'Could not resolve decision.');
          for (const btn of card.querySelectorAll('button')) btn.disabled = false;
        }
      };

      approveBtn.onclick = () => void sendDecision({ action: 'approve', expectedSha256: dec.payloadSha256 });
      dismissBtn.onclick = () => void sendDecision({ action: 'dismiss' });
      reviseBtn.onclick = () => {
        reviseBox.hidden = !reviseBox.hidden;
        if (!reviseBox.hidden) input.focus();
      };
      sendRevise.onclick = () => {
        const feedback = input.value.trim();
        if (!feedback) { input.focus(); return; }
        void sendDecision({ action: 'revise', feedback, rememberRule: remember.checked ? feedback : false });
      };
    }

    container.append(card);
  }
  return true;
}

function renderSnapshot(snapshot) {
  const stick = nearBottom() || pendingScroll;
  const previousLast = snapshotState?.messages?.at(-1)?.id;
  snapshotState = snapshot;
  fullMode = Boolean(snapshot.full);
  syncChats(snapshot);
  projectMode = Boolean(snapshot.projectRun);
  element('title').textContent = snapshot.title || (multiMode ? 'New chat' : 'Convoke');
  document.title = (snapshot.title ? snapshot.title + ' · ' : '') + 'Convoke';
  busy = Boolean(snapshot.busy);
  canSend = snapshot.canSend !== false;
  renderChoice();
  renderProjectStatus(snapshot.projectRun);
  renderMobileBrief(snapshot.brief);
  const list = Array.isArray(snapshot.messages) ? snapshot.messages : [];
  renderMessages(list, { canRegenerate: !projectMode && canSend });
  renderLive(snapshot);
  const approvals = element('approvals');
  const waiting = renderApprovals(approvals, fullMode ? snapshot.approvals : []);
  approvals.hidden = !approvals.childElementCount;
  const empty = !projectMode && !list.length && !busy;
  element('emptyState').hidden = !empty;
  if (empty) {
    const [title, hint] = emptyCopy(snapshot);
    element('emptyTitle').textContent = title;
    element('hint').textContent = hint;
  }
  syncComposer();
  if (stick || waiting) scrollToBottom();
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
  const speaker = message => (message.role === 'user' ? 'You' : message.role === 'system' ? 'Note' : message.agent || 'Assistant');
  const text = [`# ${snapshotState.title || 'Conversation'}`, ...list.map(message => `**${speaker(message)}:**\n\n${message.text}`)].join('\n\n');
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
// The header's New chat stays in the current project; the drawer's follows the open project.
element('newChat').addEventListener('click', () => newChat({ project: snapshotState?.project?.key || '' }));
element('drawerNewChat').addEventListener('click', () => newChat({ project: drawerTab === 'projects' ? drawerProject : '' }));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!element('lightbox').hidden) closeLightbox();
  else if (!element('agentSheet').hidden) setSheetOpen(false);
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
