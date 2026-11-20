import { enhanceMessage, renderStarred } from './message-features.js';
import './scroll-indicator.js';
import { usagePacing } from './usage-pacing.js';
import { installTokenUsage, renderTokenUsage, setUsageLimits } from './token-usage.js';
import { renderMarkdown } from './markdown.js';
import { enhanceRichContent, artifactDocument, copyText, downloadText, flashCopied, iconButton, whenHighlighterReady } from './rich-content.js';
import { MODEL_PRESETS, resolveModelPresets, routePreset } from './model-presets.js';
import { renderAntigravitySettings } from './antigravity-settings.js';
import { renderProviderAccount } from './cursor-settings.js';
import { conversationTurns, agentSegments, switchLabel } from './agent-switches.js';
import { CONVERSATION_SORT_MODES, conversationSortLabel, normalizeConversationSort, sortConversations } from './conversation-sort.js';
import { filterConversations } from './conversation-search.js';
import { installConversationDragDrop } from './conversation-drag.js';
import { acceptFiles, attachmentFileName, attachmentUrl, draggingFiles, formatBytes, pastedFiles } from './attachments.js';

const $ = id => document.getElementById(id);
function installWindowControls() {
  const desktop = globalThis.convokeDesktop;
  if (!desktop) return;
  document.documentElement.classList.add('desktop-frame');
  $('windowControls').hidden = false;
  const maximize = $('windowMaximize');
  const sync = maximized => {
    document.documentElement.classList.toggle('desktop-maximized', Boolean(maximized));
    maximize.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize');
    maximize.title = maximize.getAttribute('aria-label');
  };
  $('windowMinimize').onclick = () => desktop.minimize();
  maximize.onclick = () => desktop.toggleMaximize();
  $('windowClose').onclick = () => desktop.close();
  desktop.onMaximized(sync);
  desktop.isMaximized().then(sync).catch(() => {});
}
installWindowControls();
let state = null;
let currentRoomId = localStorage.getItem('teammates-room') || 'new';
let currentMode = 'ask';
// Compare and Discuss both send to a chosen list of agents, each with its own model.
const multiAgent = () => currentMode === 'compare' || currentMode === 'discuss';
const MENTION_ALIASES = { codex: 'codex', claude: 'claude', 'cursor-agent': 'cursor', antigravity: 'antigravity' };
// A running discussion keeps the composer open: a new message joins the chat the agents are reading.
const canInterject = () => busy && currentMode === 'discuss' && Boolean(state?.operations?.some(operation => operation.conversationId === room()?.id && operation.mode === 'discuss' && operation.accepting));
let busy = false;
let conversationMutation = false;
let pendingDeleteId;
let pendingRenameFolderId = null;
let pendingDeleteFolderId = null;
let pendingMoveRoomId = null;
let folderOpenState = {};
try {
  const saved = JSON.parse(localStorage.getItem('convoke-folder-open'));
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) folderOpenState = saved;
} catch {}
let conversationSort = normalizeConversationSort(localStorage.getItem('convoke-conversation-sort'));
let conversationSearch = '';
let archiveOpenBeforeSearch = false;
let timer;
const savedLegacyRuntimeId = localStorage.getItem('teammates-chat-runtime') || 'auto';
const legacyChatRuntimeId = savedLegacyRuntimeId === 'gemini' ? 'antigravity' : savedLegacyRuntimeId;
let chatRuntimeId = legacyChatRuntimeId;
let chatRuntimeSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-chat-runtimes-by-chat')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) chatRuntimeSelections = saved; } catch {}
let chatRuntimes = [];
const DEFAULT_RIGHT_WIDTH = 272;
const MIN_RIGHT_WIDTH = 240;
const DEFAULT_LEFT_WIDTH = 263;
const MIN_LEFT_WIDTH = 200;
const MAX_LEFT_WIDTH = 600;
let layoutPrefs = { leftCollapsed: false, rightCollapsed: false, rightWidth: DEFAULT_RIGHT_WIDTH, leftWidth: DEFAULT_LEFT_WIDTH };
let rightOverlayOpen = false;
// The new-chat screen starts with the right panel hidden. Left stays open if it was open in the conversation you left.
// Toggling panels there is temporary and leaves the saved layout alone.
let draftPanels = { left: false, right: false };
const inDraftView = () => Boolean(state) && onDraftScreen() && !auxiliaryHash();
const leftCollapsed = () => inDraftView() ? !draftPanels.left : layoutPrefs.leftCollapsed;
const wideLayout = matchMedia('(min-width:1151px)');
let layoutSave = Promise.resolve();
function renderPanels() {
  const auxiliary = ['#settings', '#status', '#usage'].includes(location.hash);
  const rightVisible = !auxiliary && (inDraftView() ? draftPanels.right : !layoutPrefs.rightCollapsed && (wideLayout.matches || rightOverlayOpen));
  const shell = document.querySelector('.shell');
  shell.classList.toggle('left-collapsed', leftCollapsed());
  shell.classList.toggle('right-collapsed', !rightVisible);
  $('inspector').classList.toggle('visible', rightVisible && !wideLayout.matches);
  for (const button of document.querySelectorAll('[data-toggle-sidebar]')) {
    button.setAttribute('aria-expanded', String(!leftCollapsed()));
    button.setAttribute('aria-label', leftCollapsed() ? 'Show left panel' : 'Hide left panel');
    button.title = button.getAttribute('aria-label');
  }
  $('toggleInfo').setAttribute('aria-expanded', String(rightVisible));
  $('toggleInfo').setAttribute('aria-label', rightVisible ? 'Hide right panel' : 'Show right panel');
  $('toggleInfo').title = $('toggleInfo').getAttribute('aria-label');
  applyLeftWidth();
  applyRightWidth();
  syncDiff();
}
// The conversation keeps at least this much room when the right panel is widened.
const MIN_CHAT_WIDTH = 380;
function maxRightWidth() {
  const left = wideLayout.matches && !leftCollapsed() ? $('sidebar').getBoundingClientRect().width : 0;
  const limit = wideLayout.matches ? window.innerWidth - left - MIN_CHAT_WIDTH : window.innerWidth - 40;
  return Math.max(MIN_RIGHT_WIDTH, Math.min(1600, Math.floor(limit)));
}
function clampRightWidth(width) { return Math.round(Math.min(maxRightWidth(), Math.max(MIN_RIGHT_WIDTH, Number(width) || DEFAULT_RIGHT_WIDTH))); }
// Applies a width for display only; the saved preference keeps the user's choice when the window narrows.
// Opening a preview widens the panel until it closes or is resized, without changing the saved width.
const PREVIEW_WIDTH = 560;
let previewWiden = false;
function applyRightWidth(width = previewWiden ? Math.max(layoutPrefs.rightWidth, PREVIEW_WIDTH) : layoutPrefs.rightWidth) {
  const clamped = clampRightWidth(width);
  document.querySelector('.shell').style.setProperty('--right-panel-width', `${clamped}px`);
  const resizer = $('inspectorResizer');
  resizer.setAttribute('aria-valuenow', String(clamped));
  resizer.setAttribute('aria-valuemin', String(MIN_RIGHT_WIDTH));
  resizer.setAttribute('aria-valuemax', String(maxRightWidth()));
  return clamped;
}
function setRightWidth(width, save = true) {
  previewWiden = false;
  layoutPrefs.rightWidth = applyRightWidth(width);
  if (save) saveLayout();
}
// The left panel has the same chat-width guarantee; it only resizes in the wide three-column layout.
function maxLeftWidth() {
  const right = wideLayout.matches && !$('inspector').closest('.right-collapsed') ? $('inspector').getBoundingClientRect().width : 0;
  return Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, Math.floor(window.innerWidth - right - MIN_CHAT_WIDTH)));
}
function clampLeftWidth(width) { return Math.round(Math.min(maxLeftWidth(), Math.max(MIN_LEFT_WIDTH, Number(width) || DEFAULT_LEFT_WIDTH))); }
function applyLeftWidth(width = layoutPrefs.leftWidth) {
  const clamped = clampLeftWidth(width);
  document.querySelector('.shell').style.setProperty('--left-panel-width', `${clamped}px`);
  const resizer = $('sidebarResizer');
  resizer.setAttribute('aria-valuenow', String(clamped));
  resizer.setAttribute('aria-valuemin', String(MIN_LEFT_WIDTH));
  resizer.setAttribute('aria-valuemax', String(maxLeftWidth()));
  return clamped;
}
function setLeftWidth(width, save = true) {
  layoutPrefs.leftWidth = applyLeftWidth(width);
  if (save) saveLayout();
}
// Shared drag/keyboard behaviour for panel edges. `side` is the screen edge the panel is anchored to.
function installPanelResizer({ resizer, panel, side, apply, set, clamp, current, min, max, reset }) {
  let dragging = null;
  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizer.setPointerCapture(event.pointerId);
    const rect = panel.getBoundingClientRect();
    dragging = { pointerId: event.pointerId, anchor: side === 'left' ? rect.left : rect.right };
    document.documentElement.classList.add('resizing-panel'); resizer.classList.add('dragging');
  });
  resizer.addEventListener('pointermove', event => {
    if (dragging?.pointerId !== event.pointerId) return;
    apply(side === 'left' ? event.clientX - dragging.anchor : dragging.anchor - event.clientX);
  });
  const finish = event => {
    if (dragging?.pointerId !== event.pointerId) return;
    dragging = null;
    document.documentElement.classList.remove('resizing-panel'); resizer.classList.remove('dragging');
    set(current());
  };
  resizer.addEventListener('pointerup', finish);
  resizer.addEventListener('pointercancel', finish);
  resizer.addEventListener('dblclick', () => set(reset));
  resizer.addEventListener('keydown', event => {
    const step = event.shiftKey ? 64 : 16;
    const width = clamp(current());
    const grow = side === 'left' ? 'ArrowRight' : 'ArrowLeft', shrink = side === 'left' ? 'ArrowLeft' : 'ArrowRight';
    const next = { [grow]: width + step, [shrink]: width - step, Home: max(), End: min }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    set(next);
  });
}
installPanelResizer({
  resizer: $('inspectorResizer'), panel: $('inspector'), side: 'right',
  apply: width => { previewWiden = false; layoutPrefs.rightWidth = applyRightWidth(width); },
  set: setRightWidth, clamp: clampRightWidth, current: () => layoutPrefs.rightWidth,
  min: MIN_RIGHT_WIDTH, max: maxRightWidth, reset: DEFAULT_RIGHT_WIDTH,
});
installPanelResizer({
  resizer: $('sidebarResizer'), panel: $('sidebar'), side: 'left',
  apply: width => { layoutPrefs.leftWidth = applyLeftWidth(width); },
  set: setLeftWidth, clamp: clampLeftWidth, current: () => layoutPrefs.leftWidth,
  min: MIN_LEFT_WIDTH, max: maxLeftWidth, reset: DEFAULT_LEFT_WIDTH,
});
window.addEventListener('resize', () => { applyLeftWidth(); applyRightWidth(); });
function saveLayout() {
  const settings = { ...layoutPrefs }; if (state) state.uiSettings = settings;
  layoutSave = layoutSave.then(() => request('/api/settings/layout', { method: 'PUT', body: JSON.stringify(settings) })).catch(error => toast('Could not save panel layout: ' + error.message));
  renderPanels();
}
for (const button of document.querySelectorAll('[data-toggle-sidebar]')) button.onclick = () => {
  if (inDraftView()) { draftPanels.left = !draftPanels.left; return renderPanels(); }
  layoutPrefs.leftCollapsed = !layoutPrefs.leftCollapsed; saveLayout();
};
wideLayout.addEventListener('change', () => { rightOverlayOpen = false; renderPanels(); });
// Right panel views: the workspace summary, or the project folder's uncommitted Git changes.
let inspectorTab = localStorage.getItem('convoke-inspector-tab') === 'diff' ? 'diff' : 'workspace';
let diffKey = '';
let diffGeneration = 0;
let diffPoll = null;
const DIFF_POLL_MS = 5000;
// The Preview tab exists only while an HTML or SVG code block is open in it.
const INSPECTOR_TABS = { workspace: ['inspectorTabWorkspace', 'inspectorWorkspace'], diff: ['inspectorTabDiff', 'inspectorDiff'], preview: ['inspectorTabPreview', 'inspectorPreview'] };
const inspectorTabs = () => Object.keys(INSPECTOR_TABS).filter(tab => !$(INSPECTOR_TABS[tab][0]).hidden);
function setInspectorTab(tab) {
  inspectorTab = inspectorTabs().includes(tab) ? tab : 'workspace';
  if (inspectorTab !== 'preview') localStorage.setItem('convoke-inspector-tab', inspectorTab);
  for (const [name, [id, view]] of Object.entries(INSPECTOR_TABS)) {
    const active = inspectorTab === name;
    $(id).setAttribute('aria-selected', String(active));
    $(id).tabIndex = active ? 0 : -1;
    $(view).hidden = !active;
  }
  diffKey = '';
  syncDiff();
}
for (const [name, [id]] of Object.entries(INSPECTOR_TABS)) {
  $(id).onclick = () => setInspectorTab(name);
  $(id).addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const tabs = inspectorTabs();
    const next = tabs[(tabs.indexOf(inspectorTab) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    setInspectorTab(next);
    $(INSPECTOR_TABS[next][0]).focus();
  });
}
// Artifact preview: a sandboxed frame on its own route renders the page sent to it by postMessage.
let artifact = null;
let artifactFrame = null;
const ARTIFACT_EXTENSIONS = { html: 'html', svg: 'svg' };
function artifactTitle(code, kind) {
  const title = kind === 'html' && code.match(/<title[^>]*>([^<]{1,120})<\/title>/i)?.[1]?.trim();
  return title || (kind === 'svg' ? 'SVG image' : 'HTML page');
}
function renderArtifact() {
  const body = $('previewBody');
  body.replaceChildren();
  artifactFrame = null;
  if (!artifact) return;
  $('previewTitle').textContent = artifact.title;
  $('previewShowRender').setAttribute('aria-pressed', String(!artifact.showCode));
  $('previewShowCode').setAttribute('aria-pressed', String(artifact.showCode));
  $('previewReload').hidden = artifact.showCode;
  if (artifact.showCode) {
    const pre = child(body, 'pre', 'preview-code');
    child(pre, 'code', '', artifact.code);
    return;
  }
  const frame = child(body, 'iframe', 'preview-frame');
  frame.title = artifact.title;
  frame.setAttribute('sandbox', 'allow-scripts allow-modals');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.src = '/artifact-frame';
  artifactFrame = frame;
}
window.addEventListener('message', event => {
  if (!artifact || !artifactFrame || event.source !== artifactFrame.contentWindow || !event.data?.convokeArtifactReady) return;
  // The frame has an opaque origin, so '*' is the only target that reaches it.
  artifactFrame.contentWindow.postMessage({ html: artifactDocument(artifact.kind, artifact.code) }, '*');
});
function openArtifact({ kind, code }) {
  artifact = { kind, code, title: artifactTitle(code, kind), showCode: false };
  previewWiden = true;
  $('inspectorTabPreview').hidden = false;
  setInspectorTab('preview');
  renderArtifact();
  if (inDraftView()) { draftPanels.right = true; renderPanels(); }
  else if (layoutPrefs.rightCollapsed) { layoutPrefs.rightCollapsed = false; rightOverlayOpen = true; saveLayout(); }
  else { rightOverlayOpen = true; renderPanels(); }
  $('toggleInfo').hidden = false;
}
function closeArtifact() {
  artifact = null;
  renderArtifact();
  $('inspectorTabPreview').hidden = true;
  if (inspectorTab === 'preview') setInspectorTab(localStorage.getItem('convoke-inspector-tab') === 'diff' ? 'diff' : 'workspace');
  previewWiden = false;
  applyRightWidth();
}
$('previewShowRender').onclick = () => { if (artifact) { artifact.showCode = false; renderArtifact(); } };
$('previewShowCode').onclick = () => { if (artifact) { artifact.showCode = true; renderArtifact(); } };
$('previewReload').onclick = () => renderArtifact();
$('previewClose').onclick = closeArtifact;
$('previewCopy').onclick = async () => { if (artifact) toast(await copyText(artifact.code) ? 'Code copied.' : 'Could not copy the code.'); };
$('previewDownload').onclick = () => {
  if (!artifact) return;
  const name = artifact.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'preview';
  downloadText(`${name}.${ARTIFACT_EXTENSIONS[artifact.kind]}`, artifact.code, artifact.kind === 'svg' ? 'image/svg+xml' : 'text/html');
};
$('refreshDiff').onclick = () => loadDiff();
function diffVisible() {
  return Boolean(state) && inspectorTab === 'diff' && $('toggleInfo').getAttribute('aria-expanded') === 'true' && !['#settings', '#status', '#usage'].includes(location.hash);
}
// Reloads when the conversation, its folder, or its running state changes, and polls while agents work.
function syncDiff() {
  const visible = diffVisible();
  const selected = visible ? room() : null;
  const running = Boolean(selected && state.operations?.some(operation => operation.conversationId === selected.id));
  if (running && !diffPoll) diffPoll = setInterval(() => { if (diffVisible()) loadDiff({ quiet: true }); }, DIFF_POLL_MS);
  if (!running && diffPoll) { clearInterval(diffPoll); diffPoll = null; }
  if (!visible) { diffKey = ''; return; }
  const key = JSON.stringify([selected?.id, selected?.draft ? draftProject?.path : selected?.project?.path, running]);
  if (key === diffKey) return;
  diffKey = key;
  loadDiff();
}
function diffMessage(text) {
  $('diffSummary').textContent = '';
  const body = $('diffBody'); body.replaceChildren();
  child(body, 'p', 'project-empty diff-empty', text);
}
async function loadDiff({ quiet = false } = {}) {
  const selected = room();
  const generation = ++diffGeneration;
  $('refreshDiff').disabled = false;
  if (!selected) return diffMessage('No conversation selected.');
  if (selected.draft) return diffMessage(draftProject ? 'Send the first message to see changes in this folder.' : 'Attach a Git project folder to see its uncommitted changes.');
  if (!selected.project) return diffMessage('Attach a Git project folder to see its uncommitted changes.');
  if (!quiet) {
    $('refreshDiff').disabled = true;
    if (diffShownFor !== selected.id) { diffShownFor = null; diffMessage('Reading changes…'); }
  }
  try {
    const result = await request(`/api/conversations/${encodeURIComponent(selected.id)}/diff`);
    if (generation !== diffGeneration || room()?.id !== selected.id) return;
    renderDiff(result);
    diffShownFor = selected.id;
  } catch (error) {
    if (generation === diffGeneration) { diffShownFor = null; diffMessage(error.message); }
  } finally {
    if (generation === diffGeneration) $('refreshDiff').disabled = false;
  }
}
let diffShownFor = null;
function fileStatus(file) {
  if (file.index === '?') return ['U', 'untracked', 'Untracked'];
  const code = file.worktree !== ' ' ? file.worktree : file.index;
  return {
    M: ['M', 'modified', 'Modified'], A: ['A', 'added', 'Added'], D: ['D', 'deleted', 'Deleted'],
    R: ['R', 'renamed', 'Renamed'], C: ['C', 'added', 'Copied'], U: ['!', 'conflict', 'Conflict'], T: ['T', 'modified', 'Type changed'],
  }[code] || [code, 'modified', 'Changed'];
}
// Splits a unified diff into per-file chunks keyed by the file's current path.
function splitDiff(text) {
  const chunks = [];
  for (const part of String(text || '').split(/^(?=diff --git )/m)) {
    if (!part.startsWith('diff --git ')) continue;
    const lines = part.replace(/\n$/, '').split('\n');
    const plus = lines.find(line => line.startsWith('+++ '));
    const minus = lines.find(line => line.startsWith('--- '));
    const header = lines[0].match(/^diff --git a\/(.*) b\/(.*)$/);
    let file = header?.[2] || lines[0].slice(11);
    if (plus && plus !== '+++ /dev/null') file = plus.slice(4).replace(/^b\//, '');
    else if (plus === '+++ /dev/null' && minus) file = minus.slice(4).replace(/^a\//, '');
    let added = 0, removed = 0;
    for (const line of lines) {
      if (line.startsWith('+') && !line.startsWith('+++ ')) added++;
      else if (line.startsWith('-') && !line.startsWith('--- ')) removed++;
    }
    chunks.push({ file: file.replace(/\t$/, ''), lines, added, removed });
  }
  return chunks;
}
const DIFF_OPEN_LINE_LIMIT = 1500;
const DIFF_META = /^(diff --git|index |--- |\+\+\+ |similarity index|dissimilarity index|rename (from|to) |copy (from|to) |new file mode|deleted file mode|old mode|new mode)/;
function renderDiff(result) {
  const body = $('diffBody');
  if (!result.repo) return diffMessage('This project folder is not a Git repository.');
  const summary = $('diffSummary'); summary.replaceChildren();
  if (result.branch) child(summary, 'span', 'diff-branch', result.branch).title = result.root || '';
  if (!result.files.length) {
    body.replaceChildren(); child(body, 'p', 'project-empty diff-empty', 'No uncommitted changes.');
    return;
  }
  const chunks = splitDiff(result.diff);
  const byFile = new Map(chunks.map(chunk => [chunk.file, chunk]));
  const totals = chunks.reduce((sum, chunk) => [sum[0] + chunk.added, sum[1] + chunk.removed], [0, 0]);
  child(summary, 'span', 'diff-count', `${result.files.length} file${result.files.length === 1 ? '' : 's'}`);
  child(summary, 'span', 'diff-added', `+${totals[0]}`);
  child(summary, 'span', 'diff-removed', `−${totals[1]}`);
  // Keep open/closed state across refreshes so polling does not undo the user's choices.
  const openState = new Map([...body.querySelectorAll('details.diff-file')].map(node => [node.dataset.file, node.open]));
  const scroll = body.scrollTop;
  body.replaceChildren();
  for (const file of result.files) {
    const chunk = byFile.get(file.path);
    const [letter, kind, label] = fileStatus(file);
    const details = child(body, 'details', 'diff-file'); details.dataset.file = file.path;
    const lineCount = chunk?.lines.length || 0;
    details.open = openState.has(file.path) ? openState.get(file.path) : lineCount > 0 && lineCount <= DIFF_OPEN_LINE_LIMIT;
    const head = child(details, 'summary', 'diff-file-head');
    const badge = child(head, 'span', `diff-status ${kind}`, letter); badge.title = label;
    const name = child(head, 'span', 'diff-file-name');
    const slash = file.path.lastIndexOf('/');
    child(name, 'span', 'diff-file-base', file.path.slice(slash + 1));
    if (slash >= 0) child(name, 'span', 'diff-file-dir', file.path.slice(0, slash));
    name.title = file.from ? `${file.from} → ${file.path}` : file.path;
    if (chunk) { child(head, 'span', 'diff-added', `+${chunk.added}`); child(head, 'span', 'diff-removed', `−${chunk.removed}`); }
    const content = child(details, 'div', 'diff-lines');
    if (!chunk) { child(content, 'div', 'diff-line meta', file.index === '?' ? 'Preview not available.' : 'No text changes.'); continue; }
    const fill = () => {
      if (content.childElementCount) return;
      const fragment = document.createDocumentFragment();
      for (const line of chunk.lines) {
        if (DIFF_META.test(line)) continue;
        const cls = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith(' ') ? 'context' : 'meta';
        fragment.append(elem('div', `diff-line ${cls}`, line || ' '));
      }
      content.append(fragment);
    };
    if (details.open) fill(); else details.addEventListener('toggle', fill, { once: true });
  }
  if (result.truncated) child(body, 'p', 'project-empty diff-empty', 'The diff is large, so only part of it is shown.');
  body.scrollTop = scroll;
}
let planUsage = [];
let usageTask;
let usageRefreshPending = false;
let usageGeneration = 0;
function refreshAccountUsage(runtimeId) {
  usageGeneration++;
  planUsage = planUsage.map(agent => agent.runtimeId === runtimeId ? { runtimeId, windows: [], status: 'unavailable', reason: 'Checking connected account...' } : agent);
  renderPlanUsage();
  loadPlanUsage(true);
}
function renderPlanUsage() {
  setUsageLimits(planUsage, { loading: Boolean(usageTask) && !planUsage.length });
  const cards = $('planUsageCards'); cards.replaceChildren();
  for (const agent of planUsage) {
    const name = chatRuntimeNames[agent.runtimeId] || agent.runtimeId;
    const card = child(cards, 'button', 'usage-card');
    card.type = 'button'; card.dataset.usageAgent = agent.runtimeId;
    card.setAttribute('popovertarget', 'planUsage');
    const fixedWindows = ['codex', 'claude'].includes(agent.runtimeId);
    const weekly = fixedWindows && agent.windows.find(window => window.windowDurationMins === 10080 || /^weekly$/i.test(window.label));
    const fiveHour = fixedWindows && agent.windows.find(window => window.windowDurationMins === 300 || /^5-hour$/i.test(window.label));
    const windows = fixedWindows ? [weekly || null, fiveHour || null, ...agent.windows.filter(window => window !== weekly && window !== fiveHour)] : agent.windows;
    const now = Date.now();
    const pacing = windows.map(window => agent.stale ? null : usagePacing(window, now));
    const dial = child(card, 'span', 'usage-dial');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 72 72'); svg.setAttribute('aria-hidden', 'true');
    dial.append(svg);
    for (let index = 0; index < 2; index++) {
      const window = windows[index];
      const known = Number.isFinite(window?.usedPercent);
      const rejected = window?.limitStatus === 'rejected';
      const percent = known ? Math.max(0, Math.min(100, window.usedPercent)) : rejected ? 100 : null;
      const ring = document.createElementNS(svg.namespaceURI, 'circle');
      ring.setAttribute('cx', '36'); ring.setAttribute('cy', '36');
      ring.setAttribute('r', index ? '25' : '32'); ring.setAttribute('pathLength', '100');
      ring.setAttribute('class', `usage-ring-track${percent === null ? ' usage-ring-unknown' : ''}`);
      svg.append(ring);
      if (percent !== null) {
        const fill = ring.cloneNode();
        fill.setAttribute('class', `usage-ring usage-ring-${index}${percent >= 90 ? ' usage-high' : ''}`);
        fill.setAttribute('stroke-dasharray', `${percent} 100`);
        fill.dataset.usedPercent = String(percent);
        svg.append(fill);
      }
      if (pacing[index]) {
        const pace = pacing[index];
        const angle = pace.elapsedPercent / 100 * Math.PI * 2;
        const radius = index ? 25 : 32;
        const marker = document.createElementNS(svg.namespaceURI, 'line');
        marker.setAttribute('class', `usage-pace-marker${pace.difference >= 1 ? ' usage-pace-ahead' : ''}`);
        for (const [end, r] of [[1, radius - 2.5], [2, radius + 2.5]]) {
          marker.setAttribute(`x${end}`, String(36 + Math.cos(angle) * r));
          marker.setAttribute(`y${end}`, String(36 + Math.sin(angle) * r));
        }
        marker.dataset.elapsedPercent = String(pace.elapsedPercent);
        svg.append(marker);
      }
    }
    const icon = child(dial, 'img', 'usage-agent-icon');
    icon.src = `/icons/${COMPANY_ICONS[agent.runtimeId] || 'gemini'}.svg`; icon.alt = '';
    if (agent.stale) card.classList.add('usage-is-stale');
    card.title = name;
    card.setAttribute('aria-label', `${name} usage${agent.stale ? ', stale' : ''}`);
    const showDetails = () => {
      const detail = $('planUsageDetail');
      detail.dataset.agent = agent.runtimeId; detail.replaceChildren();
      $('planUsageTitle').textContent = name;
      $('planUsagePlan').textContent = agent.plan || '';
      const entries = [...windows.entries()];
      if (fixedWindows) [entries[0], entries[1]] = [entries[1], entries[0]];
      for (const [index, window] of entries) {
        const row = child(detail, 'div', 'usage-bar-row');
        const label = child(row, 'div', 'usage-bar-heading');
        child(label, 'span', 'usage-bar-label', `${window?.bucket || name} / ${window?.label || (index === 0 ? 'Weekly' : '5-hour')}`);
        const percent = Number.isFinite(window?.usedPercent) ? Math.max(0, Math.min(100, window.usedPercent)) : window?.limitStatus === 'rejected' ? 100 : null;
        child(label, 'strong', 'usage-bar-value', Number.isFinite(window?.usedPercent) ? `${Math.round(window.usedPercent)}% used` : window?.limitStatus === 'rejected' ? 'Limit reached' : 'Unavailable');
        const bar = child(row, 'div', `usage-bar${percent === null ? ' usage-bar-unknown' : ''}`);
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-label', window?.label || (index === 0 ? 'Weekly' : '5-hour'));
        bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
        if (percent !== null) {
          bar.setAttribute('aria-valuenow', String(percent));
          const fill = child(bar, 'span', `usage-bar-fill usage-bar-fill-${index}${percent >= 90 ? ' usage-high' : ''}`);
          fill.style.width = `${percent}%`;
        } else bar.setAttribute('aria-valuetext', 'Unavailable');
        if (pacing[index]) {
          const tick = child(bar, 'span', `usage-bar-pace${pacing[index].difference >= 1 ? ' usage-pace-ahead' : ''}`);
          tick.style.left = `${pacing[index].elapsedPercent}%`;
          tick.title = pacing[index].status;
        }
        if (window?.resetsAt) {
          const reset = new Date(window.resetsAt);
          child(row, 'small', 'usage-bar-reset', `${reset.getTime() <= now ? 'Window ended' : 'Resets'} ${reset.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
        }
      }
      if (agent.updatedAt) child(detail, 'small', 'usage-bar-source', `${agent.source || 'Agent report'} / ${new Date(agent.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
      if (agent.stale || !agent.windows.length) {
        const status = child(detail, 'small', 'usage-bar-status', agent.stale ? 'Stale' : 'Unavailable');
        status.title = agent.reason || '';
      }
    };
    card.onclick = showDetails; card.onfocus = showDetails;
    if ($('planUsageDetail').dataset.agent === agent.runtimeId) showDetails();
  }

}
function loadPlanUsage(refresh = false) {
  if (usageTask) { usageRefreshPending ||= refresh; return usageTask; }
  const generation = usageGeneration;
  $('refreshPlanUsage').disabled = true;
  if (location.hash === '#usage' && document.querySelector('#usageMetricTabs [data-metric="limits"]')?.classList.contains('selected')) $('refreshTokenUsage').disabled = true;
  usageTask = (async () => {
    try {
      const result = await request(`/api/usage${refresh ? '?refresh=1' : ''}`);
      if (generation !== usageGeneration) return;
      planUsage = result.agents; renderPlanUsage(); setUsageLimits(planUsage);
      $('planUsageUpdated').hidden = true;
      $('planUsageUpdated').textContent = `Checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    } catch { $('planUsageUpdated').hidden = false; $('planUsageUpdated').textContent = 'Could not check plan usage. Try Refresh.'; setUsageLimits(planUsage, { error: 'Could not check plan limits. Try Refresh.' }); }
    finally {
      $('refreshPlanUsage').disabled = false; $('refreshTokenUsage').disabled = false; usageTask = null;
      if (usageRefreshPending) { usageRefreshPending = false; loadPlanUsage(true); }
    }
  })();
  return usageTask;
}

$('resetAgentMemory').onclick = async () => {
  if (busy || room().draft) return;
  try { await request(`/api/conversations/${room().id}/sessions`, { method: 'DELETE' }); toast('The next Ask will start a new agent session.'); }
  catch (error) { toast(error.message); }
};

$('refreshPlanUsage').onclick = () => loadPlanUsage(true);
document.addEventListener('usage-limits-open', event => loadPlanUsage(Boolean(event.detail?.refresh)));
$('planUsage').addEventListener('toggle', event => { if (event.newState === 'open') loadPlanUsage(); });
setInterval(() => { if (!document.hidden) loadPlanUsage(); }, 60000);
// Keep the sidebar's relative times current while nothing else re-renders it.
setInterval(() => { if (state && !document.hidden) renderNavigation(); }, 60000);
const chatRuntimeNames = { codex: 'Codex', claude: 'Claude', 'cursor-agent': 'Cursor', antigravity: 'Antigravity' };
const COMPANY_ICONS = { codex: 'openai', claude: 'claude', 'cursor-agent': 'cursor', cursor: 'cursor', antigravity: 'gemini', 'antigravity-desktop': 'gemini', gemini: 'gemini' };
const agentCompany = id => COMPANY_ICONS[String(id || '').replace(/^(local|model):/, '')] || null;
// Mirrors EFFORT_LEVELS in src/local-agents.js; the server validates the final value.
const THINKING_LEVELS = { codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], claude: ['low', 'medium', 'high', 'xhigh', 'max'] };
const THINKING_LABELS = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
// Thinking level chosen in a chat, per agent: { [conversationId]: { [runtimeId]: level } }. Blank uses the Settings default.
let chatEffortSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-chat-efforts')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) chatEffortSelections = saved; } catch {}
// Auto per chat: { [conversationId]: true }. Each message is sent with the preset its text is routed to.
let autoRouteSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-auto-route')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) autoRouteSelections = saved; } catch {}
// The preset the current draft routes to, or null when Auto is off. Comparisons pick their own agents.
function autoRoute() {
  if (!state || multiAgent() || autoRouteSelections[room()?.id] !== true) return null;
  return routePreset(modelPresets(), $('draft').value);
}
function chatEffort(id, roomId = room()?.id) {
  if (!id || !THINKING_LEVELS[id]) return '';
  const routed = roomId === room()?.id ? autoRoute() : null;
  const chosen = routed?.runtimeId === id ? routed.effort : chatEffortSelections[roomId]?.[id];
  if (chosen && THINKING_LEVELS[id].includes(chosen)) return chosen;
  return chatRuntimes.find(runtime => runtime.id === id)?.effort || '';
}
function saveChatEffort(id, effort) {
  const roomId = room()?.id; if (!roomId || !id) return;
  chatEffortSelections[roomId] = { ...chatEffortSelections[roomId], [id]: effort };
  localStorage.setItem('convoke-chat-efforts', JSON.stringify(chatEffortSelections));
  renderCompareAgents(); renderInspector();
}
// Fills a thinking-level select; the blank option names the Settings default it falls back to.
function fillEffortSelect(select, id, prefix = '') {
  select.replaceChildren();
  const saved = chatRuntimes.find(runtime => runtime.id === id)?.effort;
  const fallback = child(select, 'option', '', prefix + (saved ? `Default (${THINKING_LABELS[saved]})` : 'CLI default')); fallback.value = '';
  fallback.title = saved ? 'Thinking level saved for this agent in Settings.' : 'No level set in Settings, so the CLI picks one.';
  for (const level of THINKING_LEVELS[id] || []) { const option = child(select, 'option', '', prefix + THINKING_LABELS[level]); option.value = level; }
  // Keep "Default" selected rather than its resolved level, so later Settings changes still apply to this chat.
  const chosen = chatEffortSelections[room()?.id]?.[id];
  select.value = chosen && (THINKING_LEVELS[id] || []).includes(chosen) ? chosen : '';
}
let compareSelections = {};
try { const saved = JSON.parse(localStorage.getItem('teammates-compare-agents')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) compareSelections = saved; } catch {}
let compareModelSelections = {};
let chatModels = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-compare-models')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) compareModelSelections = saved; } catch {}
const validModelId = value => typeof value === 'string' && value.length <= 150 && (!value || /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value));
function compareModel(id) {
  return compareModelSelections[room().id]?.[id] ?? room().compareSettings?.models?.[id] ?? chatRuntimes.find(runtime => runtime.id === id)?.model ?? '';
}
let compareSettingsSave = Promise.resolve();
function persistCompareSettings() {
  const conversation = room(); if (conversation.draft) return;
  const runtimeIds = compareAgentIds();
  const settings = { runtimeIds, models: Object.fromEntries(runtimeIds.map(id => [id, compareModel(id)])) };
  conversation.compareSettings = settings;
  compareSettingsSave = compareSettingsSave.then(() => request(`/api/conversations/${conversation.id}/compare-settings`, { method: 'PUT', body: JSON.stringify(settings) })).catch(error => toast('Could not save comparison settings: ' + error.message));
}
function saveCompareModel(id, model) {
  compareModelSelections[room().id] = { ...compareModelSelections[room().id], [id]: model };
  localStorage.setItem('convoke-compare-models', JSON.stringify(compareModelSelections));
  persistCompareSettings();
  renderCompareAgents(); renderInspector();
}
let chatModelDefaults = {};
async function loadChatModels() {
  try { ({ models: chatModels, defaults: chatModelDefaults = {} } = await request('/api/chat/models')); if (state && !busy) { renderCompareAgents(); renderSinglePicker(); } }
  catch { /* Each agent still supports a default or a custom model ID. */ }
}
// Readable name for a model ID, using the catalog label when the ID is a known alias.
function modelName(id, model) { return (chatModels[id] || []).find(choice => choice.id === model)?.label || model; }
function choiceLabel(choice) { return choice.description ? `${choice.label} — ${choice.description}` : choice.label; }
// Text for the "no explicit model" option, naming the model it resolves to when known.
function defaultModelLabel(id) {
  if (id === 'cursor-agent' && chatRuntimes.find(runtime => runtime.id === id)?.transport === 'native') return 'SDK default (billing varies)';
  const configured = chatModelDefaults[id];
  if (id === 'cursor-agent') return configured ? `Default (${configured.label || modelName(id, configured.id)})${configured.premium ? '' : ' · billing varies'}` : 'CLI default (billing varies)';
  return configured ? `Default (${modelName(id, configured.id)})` : 'CLI default model';
}
function defaultModelTitle(id) {
  if (id === 'cursor-agent' && chatRuntimes.find(runtime => runtime.id === id)?.transport === 'native') return 'Cursor SDK selects the account default. Availability and billing depend on the connected SDK account.';
  const configured = chatModelDefaults[id];
  if (id === 'cursor-agent') {
    if (!configured) return 'No model found in your Cursor CLI config; Cursor picks one, and billing varies.';
    return `From your Cursor CLI config, ~/.cursor/cli-config.json (${configured.id}). ${configured.premium ? 'Covered by the Premium quota.' : 'Not in the Premium list, so billing varies.'}`;
  }
  if (!configured) return id === 'claude' ? 'No model set in Claude settings; Claude picks one for your plan.' : '';
  return configured.source === 'env' ? `From ANTHROPIC_MODEL (${configured.id}).` : `From "model" in your Claude settings.json (${configured.id}).`;
}
// Adds model options, nesting choices that name a group (e.g. Cursor's Grok 4.7 variants) under an optgroup.
function appendModelChoices(select, choices) {
  const groups = new Map();
  for (const choice of choices) {
    let parent = select;
    if (choice.group) {
      if (!groups.has(choice.group)) { const optgroup = child(select, 'optgroup'); optgroup.label = choice.group; groups.set(choice.group, optgroup); }
      parent = groups.get(choice.group);
    }
    const option = child(parent, 'option', '', choiceLabel(choice)); option.value = choice.id;
  }
}
// Cursor: model, thinking level, and speed are a single catalog ID (grok-4.7-xhigh-fast). The server
// splits each ID into { base, effort, fast }; these helpers recombine them by finding a real catalog ID.
const CURSOR_EFFORT_ORDER = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const cursorEffortLabel = effort => effort ? THINKING_LABELS[effort] || effort : 'Default';
const cursorVariants = () => (chatModels['cursor-agent'] || []).filter(choice => typeof choice.base === 'string');
const cursorVariant = model => model ? cursorVariants().find(choice => choice.id === model) : undefined;
function cursorBases() {
  const bases = new Map();
  for (const variant of cursorVariants()) if (!bases.has(variant.base)) bases.set(variant.base, { id: variant.base, label: variant.group || variant.base });
  return [...bases.values()];
}
function cursorEfforts(base) {
  const levels = new Set(cursorVariants().filter(variant => variant.base === base).map(variant => variant.effort));
  return CURSOR_EFFORT_ORDER.filter(level => levels.has(level));
}
const cursorHasSpeed = (base, effort, fast) => cursorVariants().some(variant => variant.base === base && variant.effort === effort && variant.fast === fast);
// Keeps the requested level and speed when that variant exists; otherwise the nearest sensible one.
function composeCursorModel(base, effort, fast) {
  const efforts = cursorEfforts(base);
  if (!efforts.length) return '';
  const level = efforts.includes(effort) ? effort : ['', 'high', 'medium'].find(candidate => efforts.includes(candidate)) ?? efforts[0];
  const matches = cursorVariants().filter(variant => variant.base === base && variant.effort === level);
  return (matches.find(variant => variant.fast === fast) || matches[0]).id;
}
// Fills a model select with Cursor base models; returns false when the catalog has no variants to split.
function fillCursorModelSelect(select, model, customLabel) {
  const bases = cursorBases();
  if (!bases.length) return false;
  select.replaceChildren();
  const defaults = child(select, 'option', '', defaultModelLabel('cursor-agent')); defaults.value = ''; defaults.title = defaultModelTitle('cursor-agent');
  for (const base of bases) { const option = child(select, 'option', '', base.label); option.value = base.id; }
  const variant = cursorVariant(model);
  if (model && !variant) { const option = child(select, 'option', '', `${model} (outside Premium list; billing varies)`); option.value = model; select.prepend(option); select.prepend(defaults); }
  const other = child(select, 'option', '', customLabel); other.value = '__custom__';
  select.value = variant ? variant.base : model;
  return true;
}
function fillCursorEffortSelect(select, variant, prefix = '') {
  select.replaceChildren();
  for (const level of variant ? cursorEfforts(variant.base) : []) { const option = child(select, 'option', '', prefix + cursorEffortLabel(level)); option.value = level; }
  select.value = variant?.effort ?? '';
}
// Standard / Fast tabs. Each tab is disabled when Cursor has no such variant at the chosen level.
function renderSpeedTabs(container, variant, disabled, onPick) {
  container.replaceChildren();
  for (const [fast, label] of [[false, 'Standard'], [true, 'Fast']]) {
    const tab = child(container, 'button', 'speed-tab', label); tab.type = 'button';
    tab.setAttribute('aria-pressed', String(Boolean(variant) && variant.fast === fast));
    const available = Boolean(variant) && cursorHasSpeed(variant.base, variant.effort, fast);
    tab.disabled = disabled || !available;
    tab.title = available ? (fast ? 'Faster responses; may use more of your plan.' : 'Standard speed.') : `No ${label.toLowerCase()} variant at this thinking level.`;
    tab.onclick = () => { if (variant.fast !== fast) onPick(composeCursorModel(variant.base, variant.effort, fast)); };
  }
}
// Web search per chat: { [conversationId]: true }. Mirrors the webSearch capability in src/provider-capabilities.js.
let WEB_SEARCH_AGENTS = ['codex', 'claude'];
let webSearchSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-web-search')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) webSearchSelections = saved; } catch {}
const webSearchOn = () => webSearchSelections[room()?.id] === true;
// Which agents in the current mode would search: the resolved agent, or every supporting agent in a comparison.
function webSearchTargets() {
  const ids = multiAgent() ? compareAgentIds() : currentMode === 'fusion' ? chatRuntimes.filter(r => r.enabled).map(r => r.id) : [resolvedRuntime()?.id].filter(Boolean);
  return { supported: ids.filter(id => WEB_SEARCH_AGENTS.includes(id)), unsupported: ids.filter(id => !WEB_SEARCH_AGENTS.includes(id)) };
}
function renderWebSearchToggle() {
  const toggle = $('webSearchToggle');
  const { supported, unsupported } = webSearchTargets();
  toggle.disabled = busy || !supported.length;
  toggle.setAttribute('aria-pressed', String(webSearchOn() && supported.length > 0));
  const skipped = unsupported.map(id => chatRuntimeNames[id]).join(' and ');
  toggle.title = !supported.length
    ? `${skipped || 'This agent'} can't search the web through this connection. Choose Codex, Claude, Cursor SDK, or Antigravity to use web search.`
    : `Let agents search the web and fetch pages in this chat.${skipped ? ` ${skipped} will answer without it.` : ''}`;
}
$('webSearchToggle').onclick = () => {
  const roomId = room()?.id; if (!roomId) return;
  if (webSearchOn()) delete webSearchSelections[roomId]; else webSearchSelections[roomId] = true;
  localStorage.setItem('convoke-web-search', JSON.stringify(webSearchSelections));
  renderCompareAgents(); renderInspector();
};
// Composer model per chat and agent: { [conversationId]: { [runtimeId]: model } }.
let chatModelSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-chat-models-by-chat')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) chatModelSelections = saved; } catch {}
// Before models were per chat, one choice per agent applied everywhere. Chats with no choice of their own still start from it.
let legacyChatModels = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-chat-models')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) legacyChatModels = saved; } catch {}
function saveChatRuntime(id) {
  const roomId = room()?.id; if (!roomId) return;
  chatRuntimeId = id;
  chatRuntimeSelections[roomId] = id;
  localStorage.setItem('convoke-chat-runtimes-by-chat', JSON.stringify(chatRuntimeSelections));
}
function restoreChatRuntime(roomId) {
  const savedId = chatRuntimeSelections[roomId] ?? legacyChatRuntimeId;
  const id = savedId === 'gemini' ? 'antigravity' : savedId;
  chatRuntimeId = id === 'auto' || Object.hasOwn(chatRuntimeNames, id) ? id : 'auto';
  $('chatRuntime').value = chatRuntimeId;
}
function resolvedRuntime() {
  const routed = autoRoute();
  if (routed) return chatRuntimes.find(r => r.id === routed.runtimeId);
  if (chatRuntimeId !== 'auto') return chatRuntimes.find(r => r.id === chatRuntimeId);
  return Object.keys(chatRuntimeNames).map(id => chatRuntimes.find(r => r.id === id)).find(r => r?.enabled);
}
// Model chosen in this chat's composer for a runtime; falls back to the earlier app-wide choice, then the Settings default.
function chatModel(id = resolvedRuntime()?.id, roomId = room()?.id) {
  if (!id) return '';
  const routed = roomId === room()?.id ? autoRoute() : null;
  const chosen = routed?.runtimeId === id ? routed.model : chatModelSelections[roomId]?.[id] ?? legacyChatModels[id];
  return typeof chosen === 'string' && validModelId(chosen) ? chosen : chatRuntimes.find(runtime => runtime.id === id)?.model ?? '';
}
function modelPresets() { return resolveModelPresets(chatRuntimes, chatModels, { project: projectApplies() }); }
function positionModelPopover() {
  const popover = $('singleAgentPicker');
  if (!popover.matches(':popover-open')) return;
  const trigger = $('modelPill').getBoundingClientRect();
  popover.style.left = `${Math.max(12, Math.min(trigger.right - popover.offsetWidth, innerWidth - popover.offsetWidth - 12))}px`;
  popover.style.top = `${Math.max(12, Math.min(trigger.top - popover.offsetHeight - 10, innerHeight - popover.offsetHeight - 12))}px`;
}
function renderModelSlider() {
  const presets = modelPresets();
  const id = resolvedRuntime()?.id;
  const selected = presets.findIndex(preset => preset && preset.runtimeId === id && preset.model === chatModel(id) && preset.effort === chatEffort(id));
  const preset = presets[selected];
  const auto = Boolean(autoRoute());
  const label = auto ? ['Auto', preset?.label].filter(Boolean).join(' · ') : preset?.label || 'Custom';
  const disabled = busy || !presets.some(Boolean);
  $('autoRouteToggle').disabled = disabled;
  $('autoRouteToggle').setAttribute('aria-pressed', String(auto));
  // Auto owns the agent, model, and thinking level, so the manual fields are put away.
  $('modelCustomDetails').hidden = auto;
  $('modelPresetName').textContent = label;
  const company = agentCompany(id);
  for (const icon of [$('modelPillIcon'), $('modelPresetIcon')]) {
    icon.hidden = !company;
    icon.dataset.company = company || '';
    if (company) icon.src = `/icons/${company}.svg`;
    else icon.removeAttribute('src');
  }
  $('modelPresetSlider').disabled = disabled;
  $('modelPresetSlider').value = selected < 0 ? 1 : selected;
  $('modelPresetSlider').setAttribute('aria-valuetext', preset ? `${label}: ${chatRuntimeNames[id]}, ${preset.model ? modelName(id, preset.model) : defaultModelLabel(id)}` : 'Custom settings; choose a preset to apply it');
  $('singleAgentPicker').dataset.custom = String(!preset);
  $('singleAgentPicker').dataset.level = String(Math.max(0, selected));
  const model = chatModel(id);
  $('modelPresetDescription').textContent = `${id ? chatRuntimeNames[id] + ' · ' + (model ? modelName(id, model) : defaultModelLabel(id)) : 'No enabled agent'}. ${auto ? 'Auto picks a level for each message from what you write. ' : ''}${preset?.description || 'Choose a preset, or configure your agent and model below.'}`;
  $('modelPresetUsage').textContent = !presets.some(Boolean) ? 'No preset available. Enable Codex, Claude, or Antigravity ACP in Settings, or choose a Cursor model under Custom.' : 'Uses your agent subscription · availability depends on your plan';
  [...$('modelSliderStops').children].forEach((button, index) => {
    button.disabled = disabled || !presets[index];
    button.setAttribute('aria-pressed', String(index === selected));
  });
  if ((busy || currentMode === 'compare') && $('singleAgentPicker').matches(':popover-open')) $('singleAgentPicker').hidePopover();
  positionModelPopover();
}
function applyModelPreset(index) {
  const preset = modelPresets()[index];
  const roomId = room()?.id;
  if (busy || !preset || !roomId) { renderModelSlider(); return; }
  setAutoRoute(false);
  saveChatRuntime(preset.runtimeId);
  chatModelSelections[roomId] = { ...chatModelSelections[roomId], [chatRuntimeId]: preset.model };
  chatEffortSelections[roomId] = { ...chatEffortSelections[roomId], [chatRuntimeId]: preset.effort };
  localStorage.setItem('convoke-chat-models-by-chat', JSON.stringify(chatModelSelections));
  localStorage.setItem('convoke-chat-efforts', JSON.stringify(chatEffortSelections));
  updateChatRuntimes({ runtimes: chatRuntimes });
  renderInspector(); renderPlanUsage();
}
function setAutoRoute(on) {
  const roomId = room()?.id; if (!roomId) return;
  if (on) autoRouteSelections[roomId] = true; else delete autoRouteSelections[roomId];
  localStorage.setItem('convoke-auto-route', JSON.stringify(autoRouteSelections));
}
$('autoRouteToggle').onclick = () => {
  if (busy) return;
  setAutoRoute(!autoRouteSelections[room()?.id]);
  renderCompareAgents(); renderInspector(); renderPlanUsage();
};
// Auto follows the draft, so the pill and picker show where the message will go as it is written.
$('draft').addEventListener('input', () => { if (autoRoute()) renderCompareAgents(); });
MODEL_PRESETS.forEach((preset, index) => {
  const button = child($('modelSliderStops'), 'button', 'model-slider-stop', preset.label);
  button.type = 'button'; button.onclick = () => applyModelPreset(index);
});
$('modelPresetSlider').addEventListener('input', event => applyModelPreset(Number(event.target.value)));
$('modelPresetSlider').addEventListener('click', event => { if ($('singleAgentPicker').dataset.custom === 'true') applyModelPreset(Number(event.target.value)); });
$('singleAgentPicker').addEventListener('toggle', positionModelPopover);
$('modelCustomDetails').addEventListener('toggle', positionModelPopover);
window.addEventListener('resize', positionModelPopover);
function renderSinglePicker() {
  const runtime = resolvedRuntime();
  const id = runtime?.id;
  // Model: catalog for the resolved agent, plus CLI default and a custom ID.
  const select = $('chatModel'); const custom = $('chatCustomModel');
  const model = chatModel(id);
  select.replaceChildren();
  const defaults = child(select, 'option', '', defaultModelLabel(id)); defaults.value = ''; defaults.title = defaultModelTitle(id);
  const choices = [...(id ? chatModels[id] || [] : [])];
  if (model && !choices.some(choice => choice.id === model)) choices.unshift({ id: model, label: id === 'cursor-agent' && runtime?.transport !== 'native' ? `${model} (outside Premium list; billing varies)` : model });
  appendModelChoices(select, choices);
  if (id) { const other = child(select, 'option', '', 'Custom model…'); other.value = '__custom__'; }
  select.value = model;
  select.disabled = busy || !runtime?.enabled;
  if (select.value !== '__custom__') custom.hidden = true;
  custom.disabled = busy;
  // Thinking: per chat and per agent. Cursor encodes it, and speed, in the model ID instead.
  const effortSelect = $('chatEffort');
  const cursorSplit = id === 'cursor-agent' && fillCursorModelSelect(select, model, 'Custom model…');
  const variant = cursorSplit ? cursorVariant(model) : undefined;
  if (cursorSplit) {
    // Hide Thinking when the model has no levels to choose from (e.g. Composer 2.5).
    $('chatEffortField').hidden = !variant || cursorEfforts(variant.base).length < 2;
    fillCursorEffortSelect(effortSelect, variant);
    effortSelect.disabled = busy || !runtime?.enabled || cursorEfforts(variant?.base).length < 2;
  } else {
    $('chatEffortField').hidden = !THINKING_LEVELS[id];
    fillEffortSelect(effortSelect, id);
    effortSelect.disabled = busy || !runtime?.enabled;
  }
  $('chatFastField').hidden = !variant;
  renderSpeedTabs($('chatSpeedTabs'), variant, busy || !runtime?.enabled, saveChatModel);
  const effort = chatEffort(id);
  // The composer shows one pill summarizing the choices; clicking it opens the pickers.
  const pill = $('modelPill');
  $('resetAgentMemory').hidden = !state || room().draft || currentMode !== 'ask' || runtime?.capabilities?.persistentSessions === false;
  $('resetAgentMemory').disabled = busy;
  $('modelPillText').textContent = runtime?.enabled ? [autoRoute() ? 'Auto' : '', chatRuntimeNames[id], model ? modelName(id, model) : defaultModelLabel(id), id !== 'cursor-agent' && effort ? THINKING_LABELS[effort] : ''].filter(Boolean).join(' · ') : 'Choose an agent';
  pill.title = 'Change agent, model, and thinking level for this chat';
  pill.disabled = busy;
  pill.classList.toggle('unavailable', !runtime?.enabled || projectBlocked());
  $('chatRuntimeHint').textContent = projectBlocked()
    ? `${chatRuntimeNames[id]} can't work in a project folder from Convoke. Choose Codex or Claude, or detach the folder.`
    : runtime?.enabled
    ? `${autoRoute() || chatRuntimeId === 'auto' ? 'Auto → ' : ''}${chatRuntimeNames[id]} · ${model ? modelName(id, model) : defaultModelLabel(id)}${effort ? ` · ${THINKING_LABELS[effort]} thinking` : ''}${webSearchOn() && WEB_SEARCH_AGENTS.includes(id) ? ' · Web search' : ''}`
    : 'Agent unavailable · check Status / Settings';
  if (runtime?.capabilities && runtime.enabled && !projectBlocked()) $('chatRuntimeHint').textContent += runtime.capabilities.persistentSessions ? ' - Ask remembers this conversation' : ' - Fresh session each reply';
  renderModelSlider();
}
function saveChatModel(model) {
  const id = resolvedRuntime()?.id; const roomId = room()?.id; if (!id || !roomId) return;
  chatModelSelections[roomId] = { ...chatModelSelections[roomId], [id]: model };
  localStorage.setItem('convoke-chat-models-by-chat', JSON.stringify(chatModelSelections));
  renderSinglePicker(); renderInspector();
}
$('chatModel').onchange = () => {
  const custom = $('chatCustomModel');
  const value = $('chatModel').value;
  if (value === '__custom__') { custom.hidden = false; custom.value = chatModel(); custom.focus(); return; }
  // A Cursor base model keeps the current thinking level and speed where that variant exists.
  if (resolvedRuntime()?.id === 'cursor-agent' && cursorBases().some(base => base.id === value)) {
    const current = cursorVariant(chatModel());
    return saveChatModel(composeCursorModel(value, current?.effort ?? '', current?.fast ?? false));
  }
  saveChatModel(value);
};
$('chatEffort').onchange = () => {
  const id = resolvedRuntime()?.id;
  const variant = id === 'cursor-agent' ? cursorVariant(chatModel(id)) : undefined;
  if (variant) return saveChatModel(composeCursorModel(variant.base, $('chatEffort').value, variant.fast));
  saveChatEffort(id, $('chatEffort').value);
};
$('chatCustomModel').addEventListener('input', () => $('chatCustomModel').setCustomValidity(''));
$('chatCustomModel').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); $('chatCustomModel').blur(); }
  if (event.key === 'Escape') { $('chatCustomModel').hidden = true; renderSinglePicker(); }
});
$('chatCustomModel').addEventListener('change', () => {
  const value = $('chatCustomModel').value.trim();
  if (!validModelId(value)) { $('chatCustomModel').setCustomValidity('Enter a valid model ID.'); $('chatCustomModel').reportValidity(); return; }
  saveChatModel(value);
});
function compareAgentIds() {
  const saved = compareSelections[room().id] ?? room().compareSettings?.runtimeIds;
  return Array.isArray(saved) ? [...new Set(saved.filter(id => Object.hasOwn(chatRuntimeNames, id)))] : chatRuntimes.filter(r => r.enabled).map(r => r.id);
}
function changeCompareAgents(ids) {
  compareSelections[room().id] = ids;
  localStorage.setItem('teammates-compare-agents', JSON.stringify(compareSelections));
  persistCompareSettings();
  renderModes(); renderInspector();
}
function positionComparePopover(panel) {
  const trigger = panel.parentElement.querySelector('.compare-agent-tab').getBoundingClientRect();
  panel.style.left = `${Math.max(12, Math.min(trigger.left, innerWidth - panel.offsetWidth - 12))}px`;
  panel.style.top = `${Math.max(12, Math.min(trigger.top - panel.offsetHeight - 8, innerHeight - panel.offsetHeight - 12))}px`;
}
window.addEventListener('resize', () => {
  document.querySelectorAll('.compare-agent-options:popover-open').forEach(positionComparePopover);
});
function renderCompareAgents() {
  if (!room()) return;
  const comparing = multiAgent();
  const discussing = currentMode === 'discuss';
  $('singleAgentPicker').hidden = currentMode !== 'ask';
  $('modelPill').hidden = currentMode !== 'ask';
  if (currentMode !== 'ask' || busy) { try { $('singleAgentPicker').hidePopover(); } catch {} }
  renderSinglePicker();
  $('compareAgentPicker').hidden = !comparing;
  const ids = compareAgentIds();
  const list = $('compareAgentList');
  const openPanel = list.querySelector(':popover-open');
  const reopen = comparing && !busy && openPanel?.dataset.room === room().id ? openPanel.dataset.agent : null;
  list.replaceChildren();
  for (const id of ids) {
    const runtime = chatRuntimes.find(r => r.id === id);
    const chip = child(list, 'div', `compare-agent-chip${runtime?.enabled ? '' : ' unavailable'}`);
    const model = compareModel(id);
    const tab = child(chip, 'button', 'compare-agent-tab'); tab.type = 'button'; tab.disabled = busy;
    const icon = child(tab, 'img', 'company-icon'); icon.alt = '';
    icon.dataset.company = agentCompany(id) || '';
    icon.src = `/icons/${icon.dataset.company}.svg`;
    child(tab, 'span', '', `${chatRuntimeNames[id]} · ${model ? modelName(id, model) : 'Default'}`);
    tab.title = `Configure ${chatRuntimeNames[id]}: ${model ? modelName(id, model) : defaultModelLabel(id)}`;
    tab.setAttribute('aria-haspopup', 'dialog'); tab.setAttribute('aria-expanded', 'false');
    const identity = child(chip, 'div', 'compare-agent-options');
    identity.id = `compare-options-${id}`; identity.popover = 'auto';
    identity.dataset.agent = id; identity.dataset.room = room().id;
    identity.setAttribute('role', 'dialog'); identity.setAttribute('aria-label', `${chatRuntimeNames[id]} settings`);
    tab.setAttribute('aria-controls', identity.id);
    tab.popoverTargetElement = identity;
    identity.addEventListener('beforetoggle', event => {
      tab.setAttribute('aria-expanded', String(event.newState === 'open'));
    });
    identity.addEventListener('toggle', event => { if (event.newState === 'open') positionComparePopover(identity); });
    const heading = child(identity, 'div', 'compare-options-heading');
    child(heading, 'strong', '', `${chatRuntimeNames[id]} settings`);
    const close = child(heading, 'button', 'icon-button', '×'); close.type = 'button';
    close.setAttribute('aria-label', `Close ${chatRuntimeNames[id]} settings`);
    close.onclick = () => { identity.hidePopover(); tab.focus(); };
    const modelLabel = child(identity, 'label', 'compare-model-field');
    child(modelLabel, 'span', 'sr-only', `${chatRuntimeNames[id]} model`);
    const modelSelect = child(modelLabel, 'select', 'compare-model-select');
    modelSelect.dataset.agent = id; modelSelect.setAttribute('aria-label', `${chatRuntimeNames[id]} model`);
    modelSelect.title = { codex: 'Options from the local Codex model catalog, saved settings, and custom model IDs.', antigravity: 'Models supplied by your Antigravity account. Sign in and refresh models in Settings.', claude: 'Claude model aliases, saved settings, and custom model IDs. Availability depends on your account.', 'cursor-agent': 'Premium quota: Grok 4.7, Grok 4.6, Grok 4.5, and Composer 2.5. Available variants are discovered from Cursor CLI. Other models require prepaid credit.' }[id];
    if (id === 'cursor-agent' && runtime?.transport === 'native') modelSelect.title = 'Models available to the Cursor SDK account. Availability and billing depend on that account.';
    modelSelect.disabled = busy || !runtime?.enabled;
    const cursorSplit = id === 'cursor-agent' && fillCursorModelSelect(modelSelect, model, 'Custom model (billing varies)…');
    if (!cursorSplit) {
      const defaults = child(modelSelect, 'option', '', defaultModelLabel(id)); defaults.value = ''; defaults.title = defaultModelTitle(id);
      const choices = [...(chatModels[id] || [])];
      if (model && !choices.some(choice => choice.id === model)) choices.unshift({ id: model, label: id === 'cursor-agent' && runtime?.transport !== 'native' ? `${model} (outside Premium list; billing varies)` : model });
      appendModelChoices(modelSelect, choices);
      const custom = child(modelSelect, 'option', '', id === 'cursor-agent' ? 'Custom model (billing varies)…' : 'Custom model…'); custom.value = '__custom__';
      modelSelect.value = model;
    }
    const customInput = child(modelLabel, 'input', 'compare-custom-model');
    customInput.hidden = true; customInput.value = model; customInput.placeholder = 'Enter model ID'; customInput.maxLength = 150;
    customInput.setAttribute('aria-label', `Custom model for ${chatRuntimeNames[id]}`);
    modelSelect.onchange = () => {
      if (modelSelect.value === '__custom__') { customInput.hidden = false; customInput.focus(); return; }
      if (cursorSplit && cursorBases().some(base => base.id === modelSelect.value)) {
        const current = cursorVariant(model);
        return saveCompareModel(id, composeCursorModel(modelSelect.value, current?.effort ?? '', current?.fast ?? false));
      }
      saveCompareModel(id, modelSelect.value);
    };
    const variant = cursorSplit ? cursorVariant(model) : undefined;
    if (variant && cursorEfforts(variant.base).length > 1) {
      const effortLabel = child(identity, 'label', 'compare-model-field');
      child(effortLabel, 'span', 'sr-only', 'Cursor thinking level');
      const effortSelect = child(effortLabel, 'select', 'compare-model-select compare-effort-select');
      effortSelect.dataset.agent = id; effortSelect.setAttribute('aria-label', 'Cursor thinking level');
      fillCursorEffortSelect(effortSelect, variant, 'Thinking: ');
      effortSelect.disabled = busy || !runtime?.enabled;
      effortSelect.onchange = () => saveCompareModel(id, composeCursorModel(variant.base, effortSelect.value, variant.fast));
    }
    if (variant) {
      const speed = child(identity, 'div', 'speed-tabs compare-speed-tabs'); speed.setAttribute('role', 'group'); speed.setAttribute('aria-label', 'Cursor speed');
      renderSpeedTabs(speed, variant, busy || !runtime?.enabled, choice => saveCompareModel(id, choice));
    }
    const applyCustom = () => {
      const value = customInput.value.trim();
      if (!validModelId(value)) { customInput.setCustomValidity('Enter a valid model ID.'); customInput.reportValidity(); return; }
      customInput.setCustomValidity(''); saveCompareModel(id, value);
    };
    customInput.oninput = () => customInput.setCustomValidity('');
    customInput.onchange = applyCustom;
    customInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); applyCustom(); } };
    if (THINKING_LEVELS[id]) {
      const effortLabel = child(identity, 'label', 'compare-model-field');
      child(effortLabel, 'span', 'sr-only', `${chatRuntimeNames[id]} thinking level`);
      const effortSelect = child(effortLabel, 'select', 'compare-model-select compare-effort-select');
      effortSelect.dataset.agent = id; effortSelect.setAttribute('aria-label', `${chatRuntimeNames[id]} thinking level`);
      effortSelect.title = 'Thinking level for this agent in this chat.';
      fillEffortSelect(effortSelect, id, 'Thinking: ');
      effortSelect.disabled = busy || !runtime?.enabled;
      effortSelect.onchange = () => saveChatEffort(id, effortSelect.value);
    }
    if (id === 'cursor-agent' && runtime?.transport !== 'native') child(identity, 'small', '', 'Premium quota · Grok 4.5–4.7 & Composer 2.5');
    if (!runtime?.enabled) child(identity, 'small', '', 'Unavailable · check Settings');
    const remove = child(chip, 'button', 'compare-agent-remove', '×'); remove.type = 'button'; remove.disabled = busy;
    remove.setAttribute('aria-label', `Remove ${chatRuntimeNames[id]} from comparison`);
    remove.onclick = () => changeCompareAgents(ids.filter(selected => selected !== id));
    if (reopen === id) { identity.showPopover(); positionComparePopover(identity); }
  }
  const available = chatRuntimes.filter(r => r.enabled && !ids.includes(r.id));
  const picker = $('compareAddAgent'); picker.replaceChildren();
  const placeholder = child(picker, 'option', '', available.length ? '+ Add agent…' : 'All available agents added'); placeholder.value = '';
  for (const runtime of available) { const option = child(picker, 'option', '', chatRuntimeNames[runtime.id]); option.value = runtime.id; }
  picker.disabled = busy || !available.length;
  picker.parentElement.hidden = !available.length;
  const missing = ids.some(id => !chatRuntimes.find(r => r.id === id)?.enabled);
  const webSkipped = webSearchOn() ? ids.filter(id => !WEB_SEARCH_AGENTS.includes(id)).map(id => chatRuntimeNames[id]) : [];
  $('compareAgentHint').textContent = missing ? 'Remove unavailable agents or enable them in Settings.' : ids.length < 2 ? discussing ? 'Add at least two agents to start a discussion.' : 'Add at least two agents to compare their answers.' : `${ids.length} agents ${discussing ? 'are in this chat' : 'will respond side by side'}.${webSkipped.length ? ` ${webSkipped.join(' and ')} will answer without web search.` : ''}`;
  $('compareAgentHint').hidden = !missing && ids.length >= 2 && !webSkipped.length;
  renderWebSearchToggle();
  $('sendButton').disabled = busy && !canInterject() || comparing && (ids.length < 2 || missing) || projectBlocked();
  renderPlanUsage();
}
$('compareAddAgent').onchange = () => { const id = $('compareAddAgent').value; if (id && !busy) changeCompareAgents([...compareAgentIds(), id]); };
function elem(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = String(text); return node; }
function child(parent, tag, cls, text) { const node = elem(tag, cls, text); parent.append(node); return node; }
function createAvatar(id, fallbackText) {
  const company = agentCompany(id);
  const isYou = id === 'you';
  const isFusion = id === 'fusion';
  const isModel = /^(model|local):/.test(id) || Boolean(company) || Object.hasOwn(chatRuntimeNames, id);
  const node = elem('div', `agent-avatar avatar-${isYou ? 'you' : isFusion ? 'fusion' : isModel ? 'model' : 'system'}`);
  if (company) {
    const icon = child(node, 'img', 'company-icon');
    icon.alt = '';
    icon.setAttribute('aria-hidden', 'true');
    icon.dataset.company = company;
    icon.src = `/icons/${company}.svg`;
  } else {
    node.textContent = fallbackText || (isYou ? 'Y' : isFusion ? '✧' : isModel ? '◈' : '●');
  }
  return node;
}
// A new conversation is saved when its first message is sent.
const DRAFT_ID = 'new';
let draftProject = null;
function draftRoom() {
  return { id: DRAFT_ID, draft: true, type: 'chat', title: 'New chat', project: draftProject };
}
function auxiliaryHash() { return ['#settings', '#status', '#usage'].includes(location.hash); }
function onDraftScreen() { return !currentRoomId || currentRoomId === DRAFT_ID; }
// Keep a real conversation selected even if one poll response briefly omits it; falling
// back to the draft would light up New chat and show the empty-chat hero mid-run.
function room() {
  if (onDraftScreen()) return draftRoom();
  return state?.conversations?.find(c => c.id === currentRoomId) || { id: currentRoomId, type: 'chat', title: $('roomTitle')?.textContent || 'Conversation' };
}
// Turns the draft into a real conversation, carrying over choices made on the new-chat screen.
async function createFromDraft(body) {
  // Show a provisional title immediately; the server replaces it with an agent-generated title after the first reply.
  const firstLine = body.split('\n').find(line => line.trim())?.trim() || 'New chat';
  const title = firstLine.length > 60 ? firstLine.slice(0, 57).trimEnd() + '…' : firstLine;
  const { room: created } = await request('/api/conversations', { method: 'POST', body: JSON.stringify({ title, autoTitle: true }) });
  for (const [selections, key] of [[chatRuntimeSelections, 'convoke-chat-runtimes-by-chat'], [compareSelections, 'teammates-compare-agents'], [compareModelSelections, 'convoke-compare-models'], [chatModelSelections, 'convoke-chat-models-by-chat'], [chatEffortSelections, 'convoke-chat-efforts'], [autoRouteSelections, 'convoke-auto-route'], [webSearchSelections, 'convoke-web-search']]) {
    if (!Object.hasOwn(selections, DRAFT_ID)) continue;
    selections[created.id] = selections[DRAFT_ID]; delete selections[DRAFT_ID];
    localStorage.setItem(key, JSON.stringify(selections));
  }
  if (draftProject) await request(`/api/conversations/${created.id}/project`, { method: 'PUT', body: JSON.stringify({ project: draftProject }) });
  draftProject = null;
  localStorage.removeItem(`convoke-draft:${DRAFT_ID}`);
  currentRoomId = created.id; localStorage.setItem('teammates-room', created.id);
  return created.id;
}
// A conversation that was last used as a group chat reopens as one.
function defaultMode() { return state?.messages.findLast(message => message.conversationId === currentRoomId && message.senderId === 'you')?.mode === 'discuss' ? 'discuss' : 'ask'; }
function setRoom(id) {
  $('conversationContextMenu').hidePopover();
  $('roomActionsMenu').hidePopover();
  if (['#settings', '#status', '#usage'].includes(location.hash)) location.hash = '#chat';
  if (id === DRAFT_ID && currentRoomId !== DRAFT_ID) draftPanels = { left: !layoutPrefs.leftCollapsed, right: false };
  if (id !== currentRoomId && artifact) closeArtifact();
  saveDraft();
  currentRoomId = id;
  restoreDraft();
  localStorage.setItem('teammates-room', id);
  currentMode = defaultMode();
  render();
}
async function request(url, opts = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const json = await res.json();
  if (json.state) state = json.state;
  if (!res.ok) throw new Error(json.error || 'Request failed');
  return json;
}
function toast(text) {
  clearTimeout(timer);
  const node = $('toast'); node.textContent = text; node.hidden = false;
  timer = setTimeout(() => { node.hidden = true; }, 5500);
}
// Last activity in a conversation: its newest message, or when it was created.
function conversationActivityTimes() {
  const times = new Map();
  for (const message of state.messages || []) {
    const t = Date.parse(message.createdAt);
    if (t > (times.get(message.conversationId) || 0)) times.set(message.conversationId, t);
  }
  return times;
}
function timeAgo(timestamp, now = Date.now()) {
  if (!Number.isFinite(timestamp)) return '';
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}
// Running conversations show a pulsing dot where the relative time otherwise sits.
function syncNavTime(node, c, running, times) {
  const timestamp = times.get(c.id) || Date.parse(c.createdAt);
  const text = running ? '●' : timeAgo(timestamp);
  const className = 'nav-time' + (running ? ' running' : '');
  if (node.className !== className) node.className = className;
  if (node.textContent !== text) node.textContent = text;
  node.title = running ? 'Running' : Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : '';
}
function navPinMark() {
  const mark = elem('span', 'nav-pin');
  mark.setAttribute('aria-hidden', 'true');
  mark.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
  return mark;
}
function syncConversationNavPin(button, c) {
  const pinned = Boolean(c.pinnedAt);
  button.classList.toggle('pinned', pinned);
  let pin = button.querySelector('.nav-pin');
  if (pinned) {
    if (!pin) {
      const mark = navPinMark();
      const meta = button.querySelector('.item-meta');
      if (meta) meta.before(mark);
      else button.querySelector('.item-name')?.before(mark);
    }
  } else {
    pin?.remove();
  }
}
function conversationNavButton(c, times = conversationActivityTimes()) {
  const button = elem('button', 'nav-item');
  button.dataset.roomId = c.id;
  button.draggable = true;
  button.title = 'Drag to a folder';
  if (c.id === currentRoomId) button.classList.add('active');
  const running = state.operations?.some(operation => operation.conversationId === c.id);
  if (c.pinnedAt) {
    button.append(navPinMark());
    button.classList.add('pinned');
  }
  const metadata = child(button, 'div', 'item-meta');
  child(metadata, 'span', 'item-name', c.title);
  syncNavTime(child(button, 'span', 'nav-time'), c, running, times);
  button.onclick = () => setRoom(c.id);
  return button;
}
// Two-character badge for a project folder: initials of its first two words, else its first two letters.
function folderAbbreviation(name) {
  const words = String(name || '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : Array.from(words[0] || '?').slice(0, 2).join('');
  return letters.toUpperCase();
}
function folderBadgeHue(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return hash % 360;
}
// Polling refreshes navigation often while an agent works. Rebuilding the whole list
// every tick empties #roomList for a frame, so New chat (just above it) visibly flashes.
let navStructureKey = '';
function navigationStructureKey(conversations = filterConversations(state.conversations, state.messages, conversationSearch)) {
  const times = conversationActivityTimes();
  const active = sortConversations(conversations.filter(c => !c.archivedAt), conversationSort, times);
  const archived = sortConversations(conversations.filter(c => c.archivedAt), conversationSort, times);
  // Titles are patched in place; including them here forced a full rebuild when auto-title landed.
  // Sorted ids are part of the key so Recent reorders when activity moves a chat.
  return JSON.stringify({
    folders: (state.folders || []).map(folder => [folder.id, folder.name]),
    rooms: active.map(c => [c.id, c.folderId || '', c.pinnedAt || '']),
    archived: archived.map(c => [c.id, c.pinnedAt || '']),
    sort: conversationSort,
    search: conversationSearch,
    current: currentRoomId,
    draftActive: onDraftScreen() && !auxiliaryHash(),
    agents: chatRuntimes.filter(r => r.enabled).length,
  });
}
function conversationNavNode(c) {
  return document.querySelector(`#roomList .nav-item[data-room-id="${CSS.escape(c.id)}"]`);
}
function syncConversationNavStatus(button, c, times) {
  const running = state.operations?.some(operation => operation.conversationId === c.id);
  button.classList.toggle('active', c.id === currentRoomId);
  syncConversationNavPin(button, c);
  const time = button.querySelector('.nav-time');
  if (time) syncNavTime(time, c, running, times);
  const name = button.querySelector('.item-name');
  if (name && name.textContent !== c.title) name.textContent = c.title;
}
// Progress polls only need running/title patches. Never tear down the list unless rows are missing.
function syncNavigationProgress() {
  if (!state) return;
  renderNavigation();
}
function updateConversationSearch() {
  const wasSearching = Boolean(conversationSearch.trim());
  conversationSearch = $('conversationSearch').value;
  const searching = Boolean(conversationSearch.trim());
  if (!wasSearching && searching) archiveOpenBeforeSearch = $('archivedRooms').open;
  if (wasSearching && !searching) $('archivedRooms').open = archiveOpenBeforeSearch;
  $('clearConversationSearch').hidden = !conversationSearch;
  if (state) renderNavigation();
}
$('conversationSearch').addEventListener('input', updateConversationSearch);
$('conversationSearch').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !event.currentTarget.value) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.value = '';
  updateConversationSearch();
});
$('clearConversationSearch').onclick = () => {
  $('conversationSearch').value = '';
  updateConversationSearch();
  $('conversationSearch').focus();
};
function syncConversationSortControl() {
  const button = $('conversationSortButton');
  const label = conversationSortLabel(conversationSort);
  const title = `Sort conversations · ${label}`;
  button.title = title;
  button.setAttribute('aria-label', title);
  const menu = $('conversationSortMenu');
  for (const option of menu.querySelectorAll('[data-sort]')) {
    option.setAttribute('aria-checked', String(option.dataset.sort === conversationSort));
  }
}
function positionConversationSortMenu() {
  const menu = $('conversationSortMenu');
  const trigger = $('conversationSortButton').getBoundingClientRect();
  menu.style.left = `${Math.max(12, Math.min(trigger.left, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(trigger.bottom + 6, innerHeight - menu.offsetHeight - 12))}px`;
}
function setConversationSort(mode) {
  conversationSort = normalizeConversationSort(mode);
  localStorage.setItem('convoke-conversation-sort', conversationSort);
  syncConversationSortControl();
  navStructureKey = '';
  if (state) renderNavigation();
}
function renderNavigation() {
  $('newChat').classList.toggle('active', onDraftScreen() && !auxiliaryHash());
  syncConversationSortControl();
  const times = conversationActivityTimes();
  const conversations = filterConversations(state.conversations, state.messages, conversationSearch);
  const searching = Boolean(conversationSearch.trim());
  const active = sortConversations(conversations.filter(c => !c.archivedAt), conversationSort, times);
  const archived = sortConversations(conversations.filter(c => c.archivedAt), conversationSort, times);
  const key = navigationStructureKey(conversations);
  const searchStatus = $('conversationSearchStatus');
  searchStatus.hidden = !searching;
  const statusText = conversations.length ? `${conversations.length} conversation${conversations.length === 1 ? '' : 's'} found` : 'No conversations found';
  if (searchStatus.textContent !== statusText) searchStatus.textContent = statusText;
  if (key === navStructureKey) {
    let intact = document.querySelectorAll('#roomList .nav-item[data-room-id]').length === active.length;
    for (const c of active) {
      const button = conversationNavNode(c);
      if (!button) { intact = false; break; }
      syncConversationNavStatus(button, c, times);
    }
    for (const c of archived) {
      const button = document.querySelector(`#archiveList .nav-item[data-room-id="${CSS.escape(c.id)}"]`);
      if (!button) { intact = false; break; }
      syncConversationNavStatus(button, c, times);
      button.title = c.title;
    }
    if (intact) return;
  }
  navStructureKey = key;
  const rooms = $('roomList'); rooms.replaceChildren();
  const folderIds = new Set((state.folders || []).map(folder => folder.id));
  for (const folder of state.folders || []) {
    const members = active.filter(c => c.folderId === folder.id);
    if (searching && !members.length) continue;
    const group = child(rooms, 'details', 'nav-folder');
    group.dataset.folderId = folder.id;
    group.open = searching || folderOpenState[folder.id] !== false;
    group.addEventListener('toggle', () => {
      if (searching || !group.isConnected) return;
      folderOpenState[folder.id] = group.open;
      localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
    });
    const summary = child(group, 'summary', 'nav-folder-summary');
    const badge = child(summary, 'span', 'folder-badge', folderAbbreviation(folder.name));
    badge.style.setProperty('--folder-hue', folderBadgeHue(folder.name));
    badge.setAttribute('aria-hidden', 'true');
    child(summary, 'span', 'item-name', folder.name);
    const actions = child(summary, 'span', 'nav-folder-actions');
    const rename = child(actions, 'button', 'icon-button nav-folder-action', '✎');
    rename.type = 'button';
    rename.title = 'Rename folder';
    rename.setAttribute('aria-label', 'Rename folder');
    rename.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      openRenameFolder(folder);
    };
    const remove = child(actions, 'button', 'icon-button nav-folder-action', '×');
    remove.type = 'button';
    remove.title = 'Delete folder';
    remove.setAttribute('aria-label', 'Delete folder');
    remove.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      openDeleteFolder(folder);
    };
    const nested = child(group, 'div', 'nav-folder-list');
    if (!members.length) child(nested, 'p', 'nav-folder-empty', 'No conversations yet');
    for (const c of members) nested.append(conversationNavButton(c, times));
  }
  for (const c of active.filter(c => !c.folderId || !folderIds.has(c.folderId))) rooms.append(conversationNavButton(c, times));
  $('archiveCount').textContent = archived.length;
  if (searching) $('archivedRooms').open = archived.length > 0;
  const archiveList = $('archiveList'); archiveList.replaceChildren();
  for (const c of archived) {
    const button = child(archiveList, 'button', 'nav-item' + (c.id === currentRoomId ? ' active' : '') + (c.pinnedAt ? ' pinned' : ''));
    button.dataset.roomId = c.id;
    button.title = c.title;
    child(button, 'span', 'nav-icon', '▤');
    if (c.pinnedAt) button.append(navPinMark());
    child(button, 'span', 'item-name', c.title);
    button.onclick = () => setRoom(c.id);
  }
  // The Agent status button shows each chat agent's logo, dimmed when that agent can't be used.
  const strip = $('agentAvailability'); strip.replaceChildren();
  const lines = [];
  for (const [id, name] of Object.entries(chatRuntimeNames)) {
    const runtime = chatRuntimes.find(r => r.id === id);
    const status = runtime?.enabled ? 'available' : runtime?.installed ? 'disabled' : 'not found';
    const logo = child(strip, 'img', 'company-icon agent-logo' + (runtime?.enabled ? '' : ' unavailable'));
    logo.src = `/icons/${agentCompany(id)}.svg`; logo.alt = ''; logo.dataset.company = agentCompany(id);
    lines.push(`${name}: ${status}`);
  }
  const statusLabel = ['Agent status', ...lines].join('\n');
  $('openStatus').title = statusLabel; $('openStatus').setAttribute('aria-label', `Agent status. ${lines.join(', ')}`);
}
function modelLabel(model, requestedModel) { return model ? `Model: ${model}` : requestedModel ? `Model: ${requestedModel} (selected)` : 'Model: CLI default (not disclosed)'; }
// Project folder attached to a conversation: { path, access: 'read' | 'edit' }.
let PROJECT_AGENTS = ['codex', 'claude'];
const projectName = project => String(project?.path || '').split(/[\\/]/).filter(Boolean).at(-1) || String(project?.path || '');
const accessLabel = project => project?.access === 'edit' ? 'Can edit' : 'Read-only';
// Ask runs in the folder; Compare and Synthesize stay conversational.
const projectApplies = () => Boolean(room()?.project) && currentMode === 'ask';
const projectBlocked = () => projectApplies() && Boolean(resolvedRuntime()) && !PROJECT_AGENTS.includes(resolvedRuntime().id);
const STEP_ICONS = { command: '❯', read: '◇', edit: '✎', search: '⌕', web: '◍', tool: '⚙' };
const STEP_STATUS = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const thinkingTraceOpen = new Map();
function thinkingTrace(parent, activity, key, { live = false } = {}) {
  const entries = activity?.entries.filter(entry => entry.kind === 'thinking' && entry.text.trim()) || [];
  if (!entries.length) return;
  const trace = child(parent, 'details', 'thinking-trace');
  trace.dataset.thinkingKey = key;
  trace.open = thinkingTraceOpen.get(key) ?? live;
  child(trace, 'summary', '', 'Thinking trace');
  const content = child(trace, 'div', 'thinking-trace-content');
  for (const entry of entries) child(content, 'div', 'bubble thinking-note').append(renderMarkdown(entry.text));
  if (activity.truncated) child(content, 'p', 'thinking-trace-limit', 'Some earlier or longer activity was shortened.');
}
// The work an agent did in a project folder, in order: what it said and each tool call.
function activityList(parent, entries, { live = false } = {}) {
  const list = child(parent, 'div', 'activity-list');
  const lastStep = entries.findLast(entry => entry.kind === 'step');
  for (const entry of entries) {
    if (entry.kind === 'thinking') continue;
    if (entry.kind === 'text') { child(list, 'div', 'activity-note bubble').append(renderMarkdown(entry.text)); continue; }
    const hasOutput = Boolean(entry.output);
    const step = child(list, hasOutput ? 'details' : 'div', `activity-step step-${entry.status}`);
    const row = child(step, hasOutput ? 'summary' : 'div', 'activity-row');
    child(row, 'span', 'activity-icon', STEP_ICONS[entry.action] || STEP_ICONS.tool).setAttribute('aria-hidden', 'true');
    child(row, 'span', 'activity-label', entry.label);
    if (entry.detail) child(row, 'code', 'activity-detail', entry.detail).title = entry.detail;
    child(row, 'span', 'activity-status', (STEP_STATUS[entry.status] || entry.status) + (entry.status === 'failed' && Number.isInteger(entry.exitCode) ? ` · exit ${entry.exitCode}` : ''));
    if (hasOutput) {
      child(step, 'pre', 'activity-output', entry.output);
      // The thread re-renders while an agent works, so only the newest output is kept open.
      step.open = live && entry === lastStep;
    }
  }
  return list;
}
function typingCard(parent, agent, waiting = false) {
  const card = child(parent, 'article', 'message typing-message');
  card.append(createAvatar(`local:${agent.runtimeId}`));
  const inner = child(card, 'div', 'message-body');
  child(inner, 'div', 'message-name', agentWorkName(agent));
  child(inner, 'div', 'model-label', (agent.model || agent.requestedModel ? modelLabel(agent.model, agent.requestedModel) : 'Model: awaiting agent') + (agent.project ? ` · ${projectName(agent.project)} · ${accessLabel(agent.project)}` : ''));
  thinkingTrace(inner, agent.activity, `${agent.replyToId}:${agent.runtimeId}:${agent.phase || 'answer'}`, { live: true });
  // In a discussion an agent may answer with the pass marker; that is not shown as a draft reply.
  // The avatar line an agent may end with is removed from the saved reply; hide it while it streams too.
  const entries = (agent.activity?.entries || []).map(entry => entry.kind === 'text' ? { ...entry, text: entry.text.replace(/\s*<!--\s*avatar\b[\s\S]*$/i, '') } : entry)
    .filter(entry => !(entry.kind === 'text' && !entry.text.trim()) && !(agent.phase === 'discussion' && entry.kind === 'text' && '[pass]'.startsWith(entry.text.trim().toLowerCase())));
  if (entries.some(entry => entry.kind !== 'thinking')) activityList(inner, entries, { live: true });
  const asking = agent.approvals?.length > 0;
  const status = child(inner, 'div', 'typing-status', waiting ? 'Waiting to respond…' : asking ? 'Waiting for your approval below' : `${agentWorkName(agent)} is ${agentDoing(agent)}`);
  if (!waiting && !asking) child(status, 'span', 'typing-dots', '•••');
  return card;
}
// A subagent is named by the model family its lead asked for (Gemini, Grok), not by the runtime serving it.
function agentWorkName(agent) {
  return agent.phase === 'subagent' ? `${agent.runtimeName} subagent` : chatRuntimeNames[agent.runtimeId] || agent.runtimeName;
}
function agentDoing(agent) {
  if (agent.phase === 'subagent') return `working for ${chatRuntimeNames[agent.leadRuntimeId] || 'the lead agent'}`;
  return agent.project ? 'working' : agent.phase === 'discussion' ? 'reading the chat' : 'typing';
}
// Headline above the centered composer in an empty conversation.
function heroTitle(selected) {
  if (selected.draft) return 'What should we build in Convoke?';
  return `What should we work on in ${selected.title}?`;
}
// An empty conversation shows the hero: headline, then the composer centered in the panel.
// The right-panel toggle stays off the hero / new-chat screen; the left toggle stays available.
function renderHero(show) {
  const selected = room();
  $('chatPage').classList.toggle('is-empty', show);
  $('chatHero').hidden = !show;
  syncChatPanelToggles();
  if (!show || !selected) return;
  $('heroTitle').textContent = heroTitle(selected);
  const subtitle = $('heroSubtitle'); subtitle.replaceChildren();
  if (selected.project) { subtitle.textContent = `Working in ${projectName(selected.project)} · ${accessLabel(selected.project)}`; return; }
  subtitle.append('or ');
  const attach = child(subtitle, 'button', 'hero-link', 'attach a project folder'); attach.type = 'button'; attach.onclick = openProjectDialog;
}
function syncChatPanelToggles() {
  const selected = state && room();
  const draft = !selected || selected.draft;
  const hideRight = draft || $('chatPage').classList.contains('is-empty');
  const leftToggle = $('chatPage').querySelector('[data-toggle-sidebar]');
  if (leftToggle) leftToggle.hidden = false;
  // New chat has no conversation title in the header; keep the left toggle alone.
  $('chatPage').querySelector('.room-ident').hidden = draft;
  $('toggleInfo').hidden = hideRight;
}
// Agent switches: the strip above the thread and the timeline in the right panel show which agents
// answered, in order, collapsing runs of prompts answered by the same agents.
function agentIcons(parent, ids) {
  const icons = child(parent, 'span', 'agent-switch-icons');
  for (const id of ids) {
    const icon = child(icons, 'img', 'company-icon'); icon.alt = '';
    icon.dataset.company = agentCompany(id) || ''; icon.src = `/icons/${icon.dataset.company}.svg`;
  }
  return icons;
}
const scrollToPrompt = id => $('messages').querySelector(`[data-message-id="${id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
const switchTime = at => at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
function renderAgentSwitches(segments) {
  const track = $('agentTrack'); track.replaceChildren();
  track.hidden = !segments.length;
  segments.forEach((segment, index) => {
    if (index) child(track, 'span', 'agent-track-arrow', '→').setAttribute('aria-hidden', 'true');
    const chip = child(track, 'button', `agent-track-step${segment.running ? ' running' : ''}${segment.failed ? ' failed' : ''}${index === segments.length - 1 ? ' current' : ''}`);
    chip.type = 'button';
    agentIcons(chip, segment.agents);
    child(chip, 'span', 'agent-track-name', segment.label);
    if (segment.turns.length > 1) child(chip, 'span', 'agent-track-count', `×${segment.turns.length}`);
    chip.title = `${segment.label} · ${segment.turns.length} prompt${segment.turns.length === 1 ? '' : 's'}${segment.running ? ' · replying now' : segment.failed ? ' · failed' : ''}`;
    chip.onclick = () => scrollToPrompt(segment.turns[0].id);
  });
  track.scrollLeft = track.scrollWidth;
  const timeline = $('agentTimeline'); timeline.replaceChildren();
  if (!segments.length) { child(timeline, 'li', 'project-empty', 'No replies yet. Each agent you use in this chat appears here, in order.'); return; }
  segments.forEach((segment, index) => {
    const item = child(timeline, 'li', `agent-timeline-item${segment.running ? ' running' : ''}${segment.failed ? ' failed' : ''}`);
    const button = child(item, 'button', 'agent-timeline-button'); button.type = 'button';
    button.onclick = () => scrollToPrompt(segment.turns[0].id);
    agentIcons(button, segment.agents);
    const text = child(button, 'span', 'agent-timeline-text');
    child(text, 'span', 'agent-timeline-label', index ? switchLabel(segments[index - 1], segment) : `Started with ${segment.label}`);
    const times = [switchTime(segment.firstAt), segment.turns.length > 1 ? switchTime(segment.lastAt) : ''].filter(Boolean);
    child(text, 'span', 'agent-timeline-meta', [`${segment.turns.length} prompt${segment.turns.length === 1 ? '' : 's'}`, [...new Set(times)].join('–'), segment.running ? 'replying now' : segment.failed ? 'failed' : ''].filter(Boolean).join(' · '));
  });
}
let messageCache = new Map();
let renderedRoom = null;
let highlightRevision = 0;
function reconcileThread(target, source) {
  let cursor = target.firstChild;
  for (const candidate of [...source.childNodes]) {
    const node = candidate.reusedNode || candidate;
    if (node !== cursor) target.insertBefore(node, cursor);
    else cursor = cursor.nextSibling;
  }
  while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}
function renderMessages({ preserveScroll = true } = {}) {
  const liveMessages = $('messages');
  const messages = document.createElement('div');
  const previousTop = liveMessages.scrollTop;
  const atBottom = liveMessages.scrollHeight - liveMessages.clientHeight - previousTop < 70;
  for (const trace of liveMessages.querySelectorAll('[data-thinking-key]')) thinkingTraceOpen.set(trace.dataset.thinkingKey, trace.open);
  const roomChanged = renderedRoom !== room()?.id;
  if (roomChanged) { messageCache.clear(); liveMessages.replaceChildren(); renderedRoom = room()?.id; }
  if (!room()) return;
  const nextCache = new Map();
  const items = state.messages.filter(m => m.conversationId === room().id);
  const operation = state.operations?.find(item => item.conversationId === room().id);
  const active = operation?.agents || [];
  const segments = agentSegments(conversationTurns(state.messages, room().id, operation));
  renderAgentSwitches(segments);
  const switchBefore = new Map(segments.slice(1).map((segment, index) => [segment.turns[0].id, switchLabel(segments[index], segment)]));
  const comparisonGroups = new Map();
  let legacyGroup = null;
  function comparisonGroup(id, ids = []) {
    if (!comparisonGroups.has(id)) {
      const group = child(messages, 'section', 'comparison-grid');
      group.setAttribute('aria-label', 'Agent comparison');
      const slots = new Map();
      for (const runtimeId of ids) {
        const slot = child(group, 'div', 'comparison-column'); slots.set(runtimeId, slot);
        if (operation?.replyToId === id) typingCard(slot, active.find(a => a.runtimeId === runtimeId) || { runtimeId }, !active.some(a => a.runtimeId === runtimeId));
      }
      comparisonGroups.set(id, { group, slots });
    }
    return comparisonGroups.get(id);
  }
  renderHero(!items.length && !active.length && !busy);
  for (const msg of items) {
    let parent = messages;
    if (msg.senderId === 'you') legacyGroup = null;
    if (msg.senderId !== 'you' && (msg.comparisonId || msg.kind === 'comparison')) {
      const id = msg.comparisonId || (legacyGroup ||= `legacy-${msg.id}`);
      const { group, slots } = comparisonGroup(id, msg.comparisonRuntimeIds);
      const runtimeId = msg.runtimeId || msg.senderId.replace('local:', '');
      if (!slots.has(runtimeId)) slots.set(runtimeId, child(group, 'div', 'comparison-column'));
      parent = slots.get(runtimeId); parent.replaceChildren();
    }
    if (switchBefore.get(msg.id)) child(messages, 'div', 'agent-switch', switchBefore.get(msg.id)).setAttribute('role', 'separator');
    const signature = JSON.stringify([msg, highlightRevision]);
    const cached = messageCache.get(msg.id);
    if (cached?.signature === signature) {
      const placeholder = child(parent, 'span', ''); placeholder.reusedNode = cached.node;
      nextCache.set(msg.id, cached);
      if (msg.senderId === 'you' && msg.comparisonId) comparisonGroup(msg.comparisonId, msg.comparisonRuntimeIds);
      continue;
    }
    const wrap = child(parent, 'article', `message ${msg.senderId === 'you' ? 'you' : ''} ${msg.kind || 'message'}`);
    wrap.dataset.messageId = msg.id;
    nextCache.set(msg.id, { signature, node: wrap });
    wrap.append(createAvatar(msg.senderId));
    const inner = child(wrap, 'div', 'message-body');
    const heading = child(inner, 'div', 'message-top');
    const runtimeName = chatRuntimeNames[msg.runtimeId] || msg.runtimeName;
    child(heading, 'span', 'message-name', senderName(msg));
    child(heading, 'time', 'time', new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (['comparison', 'fusion', 'task'].includes(msg.kind)) child(heading, 'span', 'kind-pill', msg.kind);
    if (runtimeName && !msg.senderId.startsWith('local:')) child(heading, 'span', 'kind-pill', runtimeName);
    if (msg.runtimeId || msg.senderId.startsWith('local:')) {
      const label = child(inner, 'div', 'model-label', modelLabel(msg.model, msg.requestedModel) + (msg.requestedEffort ? ` · Thinking: ${THINKING_LABELS[msg.requestedEffort] || msg.requestedEffort}` : '') + (msg.webSearch ? ' · Web search' : ''));
      label.title = msg.model ? 'Model reported by the agent.' : msg.requestedModel ? 'Model requested for this response. The CLI did not disclose the resolved model ID.' : 'The CLI returned no model metadata. Choose a model in Compare to request a specific model.';
    }
    thinkingTrace(inner, msg.activity, `${msg.replyToId || msg.id}:${msg.runtimeId}:${msg.comparisonId || msg.kind === 'comparison' ? 'comparison' : 'answer'}`);
    if (msg.project) {
      const work = msg.activity || { entries: [], changedFiles: [], stepCount: 0 };
      const files = work.changedFiles.length;
      const record = child(inner, 'details', 'activity-record');
      child(record, 'summary', '', `Worked in ${projectName(msg.project)} · ${accessLabel(msg.project)} · ${work.stepCount} step${work.stepCount === 1 ? '' : 's'}${files ? ` · ${files} file${files === 1 ? '' : 's'} changed` : ''}`);
      child(record, 'p', 'activity-path', msg.project.path);
      if (work.truncated) child(record, 'p', 'activity-path', 'Only the most recent steps were kept.');
      if (work.entries.length) activityList(record, work.entries);
      if (files) {
        child(record, 'div', 'activity-files-title', 'Files changed');
        const list = child(record, 'ul', 'activity-files');
        for (const file of work.changedFiles) child(list, 'li', '', file);
      }
    }
    if (msg.attachments?.length) renderMessageAttachments(inner, msg.attachments);
    const bubble = msg.body || !msg.attachments?.length ? child(inner, 'div', 'bubble') : null;
    bubble?.append(enhanceRichContent(renderMarkdown(msg.body, { conversationId: currentRoomId, project: room().project }), { key: msg.id, onPreview: openArtifact }));
    if (msg.webSearch && bubble) decorateSources(bubble);
    if (msg.readBy?.length) child(inner, 'div', 'read-by', `Seen by ${msg.readBy.map(id => chatRuntimeNames[id] || id).join(', ')}`).title = 'These agents read this message and chose not to reply.';
    if (msg.senderId === 'you') {
      const actions = child(inner, 'div', 'prompt-actions');
      for (const [action, label, title] of [
        ['edit', 'Edit prompt', 'Edit this prompt and resend using its original agent settings. The current conversation is saved as a separate chat.'],
        ['retry', 'Retry', 'Run this prompt again. The current conversation is saved as a separate chat before retrying. Project changes already made are kept.'],
        ['branch', 'Branch off', 'Open a new chat with the earlier context and this prompt ready to edit.'],
      ]) {
        const button = iconButton(action, label, 'prompt-action', { iconOnly: true });
        button.title = `${label}: ${title}`;
        actions.append(button);
        button.disabled = busy || conversationMutation || Boolean(operation) || Boolean(room().archivedAt);
        button.onclick = () => promptAction(msg, action);
      }
    }
    const replyActions = msg.senderId !== 'you' && msg.senderId !== 'system' && msg.body ? child(inner, 'div', 'prompt-actions reply-actions') : null;
    if (replyActions) {
      const copy = iconButton('copy', 'Copy', 'prompt-action', { iconOnly: true });
      copy.title = 'Copy this reply as Markdown';
      copy.onclick = async () => flashCopied(copy, await copyText(msg.body));
      replyActions.append(copy);
      // Ask replies can be regenerated; comparisons, syntheses and discussions have their own retries.
      const askPrompt = msg.replyToId && !msg.comparisonId && !msg.discussion && msg.senderId !== 'fusion'
        && items.find(item => item.id === msg.replyToId && item.senderId === 'you' && (item.mode || 'ask') === 'ask');
      if (askPrompt) {
        const regenerate = iconButton('retry', 'Regenerate', 'prompt-action', { iconOnly: true });
        replyActions.append(regenerate);
        regenerate.title = 'Regenerate: Run the prompt again with its original agent settings. The current conversation is saved as a separate chat first. Project changes already made are kept.';
        regenerate.disabled = busy || conversationMutation || Boolean(operation) || Boolean(room().archivedAt);
        regenerate.onclick = () => promptAction(askPrompt, 'retry');
      }
    }
    const synthesisPrompt = msg.replyToId && items.find(item => item.id === msg.replyToId && item.senderId === 'you' && item.mode === 'fusion');
    if (synthesisPrompt && (msg.comparisonId === synthesisPrompt.id || msg.senderId === 'fusion')) {
      const actions = replyActions || child(inner, 'div', 'prompt-actions');
      const button = iconButton('retry', msg.senderId === 'fusion' ? 'Retry synthesis' : 'Retry agent', 'prompt-action', { iconOnly: true });
      actions.append(button);
      button.title = msg.senderId === 'fusion' ? 'Retry synthesis: Synthesize the current agent answers again.' : 'Retry agent: Run this agent again, then regenerate the final synthesis using all current answers.';
      button.disabled = busy || conversationMutation || Boolean(operation) || Boolean(room().archivedAt);
      button.onclick = async () => {
        const source = room();
        if (busy || conversationMutation || source.archivedAt || state.operations?.some(item => item.conversationId === source.id)) return;
        setBusy(true, msg.senderId === 'fusion' ? 'Retrying synthesis...' : 'Retrying agent and refreshing synthesis...');
        renderMessages({ preserveScroll: true });
        await runPromptRequest(source.id, `/api/conversations/${source.id}/messages/${msg.id}/retry-synthesis`, {});
      };
    }
    enhanceMessage(wrap, msg, { quote: quoteToComposer, setStarred });
    if (msg.senderId === 'you' && msg.comparisonId) comparisonGroup(msg.comparisonId, msg.comparisonRuntimeIds);
  }
  for (const agent of active) {
    const grouped = comparisonGroups.get(operation.replyToId)?.slots.get(agent.runtimeId);
    if (grouped && agent.phase === 'comparison') { grouped.replaceChildren(); typingCard(grouped, agent); }
    else if (!grouped || operation.mode === 'fusion') typingCard(messages, agent);
  }
  // Comparison containers are stable too; reconcile their columns before the root.
  for (const group of messages.querySelectorAll('.comparison-grid')) {
    const key = [...comparisonGroups].find(([, value]) => value.group === group)?.[0];
    group.dataset.comparisonKey = key;
    const old = [...liveMessages.children].find(node => node.dataset.comparisonKey === key);
    if (old) {
      [...group.children].forEach((column, index) => { if (old.children[index]) { reconcileThread(old.children[index], column); column.reusedNode = old.children[index]; } });
      reconcileThread(old, group); group.reusedNode = old;
    } else {
      for (const placeholder of group.querySelectorAll('span')) if (placeholder.reusedNode) placeholder.replaceWith(placeholder.reusedNode);
    }
  }
  reconcileThread(liveMessages, messages);
  for (const button of liveMessages.querySelectorAll('.prompt-actions .prompt-action:not([title="Copy this reply as Markdown"])')) button.disabled = busy || conversationMutation || Boolean(operation) || Boolean(room().archivedAt);
  messageCache = nextCache;
  liveMessages.scrollTop = preserveScroll && !atBottom && !roomChanged ? previousTop : liveMessages.scrollHeight;
  updateJumpButton();
  renderCurrentStars();
}
// Code renders plain until the highlighter arrives, then the thread is drawn again once.
whenHighlighterReady().then(() => { highlightRevision++; if (state && room()) renderMessages({ preserveScroll: true }); });
function renderInspector() {
  const participants = $('participants'); participants.replaceChildren();
  const comparing = multiAgent();
  const ids = currentMode === 'fusion' ? chatRuntimes.filter(r => r.enabled).map(r => r.id) : comparing ? compareAgentIds() : [resolvedRuntime()?.id].filter(Boolean);
  for (const id of ids) {
    const agent = chatRuntimes.find(r => r.id === id);
    if (!agent) continue;
    const item = child(participants, 'div', 'inspector-person'); item.append(createAvatar(`local:${id}`));
    const info = child(item, 'div'); child(info, 'span', 'name', chatRuntimeNames[id]);
    child(info, 'span', 'role', agent.enabled ? currentMode === 'fusion' ? 'Best available model (automatic)' : modelName(id, chatModel(id)) || defaultModelLabel(id) : 'Unavailable');
  }
}
function renderModes() {
  const selected = room();
  $('roomTitle').textContent = selected.title;
  $('roomSubtitle').textContent = '';
  $('roomSubtitle').hidden = true;
  $('chatPage').classList.toggle('is-draft', Boolean(selected.draft));
  syncChatPanelToggles();
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === currentMode));
  const hints = { ask: 'Selected local CLI', compare: 'Independent answers ? Selected agents (minimum 2)', fusion: 'Best model from each enabled provider, then best overall model', discuss: `Group chat · Agents reply when they have something to add · ${compareAgentIds().map(id => '@' + MENTION_ALIASES[id]).join(', ')} or @all requires a reply` };
  $('draft').placeholder = currentMode === 'discuss' ? 'Message the group… @mention an agent to require a reply' : 'Message your agent…';
  const folder = selected.project ? projectApplies() ? ` · Works in ${projectName(selected.project)} (${accessLabel(selected.project).toLowerCase()})` : ' · Project folder not used in this mode' : '';
  $('modeHint').textContent = hints[currentMode] + folder;
  renderCompareAgents();
  renderProject();
}
function renderProject() {
  const selected = room(); if (!selected) return;
  const project = selected.project;
  const chip = $('projectChip');
  chip.textContent = project ? `${projectName(project)} · ${accessLabel(project)}` : 'Add project folder';
  chip.className = `project-chip${project ? ` attached access-${project.access}` : ''}`;
  chip.title = project ? `${project.path}\nAsk replies run in this folder. Click to change.` : 'Let Codex or Claude work inside a folder on this computer.';
  chip.disabled = busy;
  const panel = $('projectPanel'); panel.replaceChildren();
  if (!project) {
    child(panel, 'p', 'project-empty', 'No folder attached. Replies are conversation only.');
    const attach = child(panel, 'button', 'secondary-button', 'Attach a folder…'); attach.type = 'button'; attach.disabled = busy; attach.onclick = openProjectDialog;
    return;
  }
  child(panel, 'p', 'project-path', project.path).title = project.path;
  const access = child(panel, 'div', 'speed-tabs project-access'); access.setAttribute('role', 'group'); access.setAttribute('aria-label', 'Project access');
  for (const [value, label, title] of [['read', 'Read-only', 'Agents read and search files. They change nothing.'], ['edit', 'Can edit', 'Agents change files and run commands in this folder without asking each time.']]) {
    const tab = child(access, 'button', 'speed-tab', label); tab.type = 'button'; tab.title = title; tab.disabled = busy;
    tab.setAttribute('aria-pressed', String(project.access === value));
    tab.onclick = () => { if (project.access !== value) saveProject({ path: project.path, access: value }); };
  }
  child(panel, 'p', 'project-empty', project.access === 'edit' ? 'Agents can change files and run commands here.' : 'Agents can read this folder but not change it.');
  const change = child(panel, 'button', 'secondary-button', 'Change or detach…'); change.type = 'button'; change.disabled = busy; change.onclick = openProjectDialog;
}
async function saveProject(project) {
  const selected = room(); if (!selected || busy) return false;
  // The draft has no server record yet; its folder is attached when the chat is created.
  if (selected.draft) { draftProject = project; render(); return true; }
  try {
    await request(`/api/conversations/${selected.id}/project`, { method: 'PUT', body: JSON.stringify({ project }) });
    render();
    return true;
  } catch (error) { toast(error.message); return false; }
}
let projectSource = 'local';
function setProjectSource(source) {
  projectSource = source === 'git' ? 'git' : 'local';
  $('projectSourceLocal').setAttribute('aria-pressed', String(projectSource === 'local'));
  $('projectSourceGit').setAttribute('aria-pressed', String(projectSource === 'git'));
  $('projectLocalFields').hidden = projectSource !== 'local';
  $('projectGitFields').hidden = projectSource !== 'git';
  $('projectPath').required = projectSource === 'local';
  $('projectGitUrl').required = projectSource === 'git';
  const project = room()?.project;
  $('saveProject').textContent = projectSource === 'git' ? 'Clone & use' : project ? 'Save' : 'Use folder';
}
function openProjectDialog() {
  const project = room()?.project; if (busy || !room()) return;
  $('projectPath').value = project?.path || '';
  $('projectGitUrl').value = '';
  $('projectGitBranch').value = '';
  for (const input of document.querySelectorAll('[name="projectAccess"]')) input.checked = input.value === (project?.access || 'read');
  $('browseProject').hidden = !state.capabilities.folderPicker;
  $('detachProject').hidden = !project;
  setProjectSource('local');
  $('projectDialog').showModal();
  $('projectPath').focus();
}
$('projectChip').onclick = openProjectDialog;
$('closeProject').onclick = $('cancelProject').onclick = () => $('projectDialog').close();
$('projectSourceLocal').onclick = () => { setProjectSource('local'); $('projectPath').focus(); };
$('projectSourceGit').onclick = () => { setProjectSource('git'); $('projectGitUrl').focus(); };
$('browseProject').onclick = async () => {
  $('browseProject').disabled = true;
  try { const picked = await request('/api/project/pick', { method: 'POST', body: '{}' }); if (picked.path) $('projectPath').value = picked.path; }
  catch (error) { toast(error.message); }
  finally { $('browseProject').disabled = false; }
};
$('detachProject').onclick = async () => { if (await saveProject(null)) $('projectDialog').close(); };
$('projectForm').addEventListener('submit', async event => {
  event.preventDefault();
  const access = document.querySelector('[name="projectAccess"]:checked')?.value || 'read';
  if (projectSource === 'git') {
    const url = $('projectGitUrl').value.trim();
    const branch = $('projectGitBranch').value.trim();
    if (!url) { $('projectGitUrl').reportValidity(); return; }
    $('saveProject').disabled = true;
    try {
      const cloned = await request('/api/project/clone', { method: 'POST', body: JSON.stringify({ url, ...(branch ? { branch } : {}) }) });
      if (await saveProject({ path: cloned.path, access })) $('projectDialog').close();
    } catch (error) { toast(error.message); }
    finally { $('saveProject').disabled = false; }
    return;
  }
  if (await saveProject({ path: $('projectPath').value.trim(), access })) $('projectDialog').close();
});
function render() {
  if (!state) return;
  const selected = room();
  currentRoomId = selected?.id || null;
  restoreChatRuntime(currentRoomId);
  if (currentRoomId) localStorage.setItem('teammates-room', currentRoomId);
  else localStorage.removeItem('teammates-room');
  renderNavigation(); renderPage(); renderApprovals(); renderTokenUsage(state, currentRoomId);
  $('roomActionsButton').hidden = !selected || selected.draft;
  $('roomActionsButton').disabled = conversationMutation;
  if (!selected || selected.draft || conversationMutation) $('roomActionsMenu').hidePopover();
  $('moveRoom').disabled = $('renameRoom').disabled = conversationMutation;
  document.querySelector('.compose-area').hidden = !selected || Boolean(selected.archivedAt);
  $('pinRoom').textContent = selected?.pinnedAt ? 'Unpin' : 'Pin';
  $('pinRoom').disabled = conversationMutation;
  $('archiveRoom').textContent = selected?.archivedAt ? 'Restore' : 'Archive';
  const running = state.operations?.some(operation => operation.conversationId === selected?.id);
  $('archiveRoom').disabled = $('deleteRoom').disabled = busy || conversationMutation || running;
  syncConversationContextMenu();
  if (!selected) {
    renderHero(false);
    $('roomTitle').textContent = 'No conversation selected';
    $('roomSubtitle').textContent = 'Create a conversation or open an archived one';
    $('roomSubtitle').hidden = false;
    $('messages').replaceChildren();
    const empty = child($('messages'), 'div', 'empty');
    child(empty, 'p', '', 'Start a new chat, use + to create a conversation, or restore one from Archived.');
    $('participants').replaceChildren(); return;
  }
  renderModes(); renderInspector(); renderMessages();
  if (selected.archivedAt) {
    $('roomSubtitle').textContent = 'Archived conversation · Restore to continue chatting';
    $('roomSubtitle').hidden = false;
  }
}
function positionRoomActionsMenu() {
  const menu = $('roomActionsMenu');
  if (!menu.matches(':popover-open')) return;
  const trigger = $('roomActionsButton').getBoundingClientRect();
  menu.style.left = `${Math.max(12, Math.min(trigger.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(trigger.bottom + 6, innerHeight - menu.offsetHeight - 12))}px`;
}
$('roomActionsMenu').addEventListener('toggle', event => {
  const open = event.newState === 'open';
  $('roomActionsButton').setAttribute('aria-expanded', String(open));
  if (open) {
    positionRoomActionsMenu();
    $('roomActionsMenu').querySelector('button:not(:disabled)')?.focus();
  }
});
$('roomActionsMenu').addEventListener('click', event => {
  if (!event.target.closest('button:not(:disabled)')) return;
  $('roomActionsMenu').hidePopover();
  $('roomActionsButton').focus();
}, true);
function navigateActionMenu(event, menu) {
  if (event.key === 'Tab') { menu.hidePopover(); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const options = [...menu.querySelectorAll('button:not(:disabled)')];
  const index = options.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
  options[next]?.focus();
}
$('roomActionsMenu').addEventListener('keydown', event => navigateActionMenu(event, $('roomActionsMenu')));
$('roomActionsButton').addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  event.preventDefault();
  $('roomActionsMenu').showPopover();
});
window.addEventListener('resize', positionRoomActionsMenu);
let contextConversationId = null;
let contextConversationSource = null;
function contextConversation() {
  return state?.conversations.find(conversation => conversation.id === contextConversationId);
}
function conversationArchiveBlocked(conversation) {
  return conversationMutation || (busy && conversation.id === currentRoomId) || state.operations?.some(operation => operation.conversationId === conversation.id);
}
function syncConversationContextMenu() {
  const menu = $('conversationContextMenu');
  if (!menu.matches(':popover-open')) return;
  const selected = contextConversation();
  if (!selected || conversationMutation) { menu.hidePopover(); return; }
  $('contextRenameRoom').disabled = conversationMutation;
  $('contextPinRoom').textContent = selected.pinnedAt ? 'Unpin' : 'Pin';
  $('contextPinRoom').disabled = conversationMutation;
  $('contextArchiveRoom').textContent = selected.archivedAt ? 'Restore' : 'Archive';
  $('contextArchiveRoom').disabled = Boolean(conversationArchiveBlocked(selected));
}
document.addEventListener('contextmenu', event => {
  const source = event.target.closest('#roomList .nav-item[data-room-id], #archiveList .nav-item[data-room-id], #roomTitle');
  if (!source) return;
  const id = source.dataset.roomId || currentRoomId;
  const selected = state?.conversations.find(conversation => conversation.id === id);
  if (!selected || selected.draft) return;
  event.preventDefault();
  if (conversationMutation) return;
  contextConversationId = id;
  contextConversationSource = source;
  const menu = $('conversationContextMenu');
  menu.showPopover();
  syncConversationContextMenu();
  const rect = source.getBoundingClientRect();
  const x = event.clientX || rect.left;
  const y = event.clientY || rect.bottom;
  menu.style.left = `${Math.max(12, Math.min(x, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(y, innerHeight - menu.offsetHeight - 12))}px`;
  $('contextRenameRoom').focus();
});
$('conversationContextMenu').addEventListener('keydown', event => navigateActionMenu(event, $('conversationContextMenu')));
function closeConversationContextMenu() {
  $('conversationContextMenu').hidePopover();
  if (contextConversationSource?.isConnected) contextConversationSource.focus();
}
$('contextRenameRoom').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  openRenameConversation(selected);
};
$('contextPinRoom').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  pinConversation(selected);
};
$('contextArchiveRoom').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  archiveConversation(selected);
};
window.addEventListener('resize', () => $('conversationContextMenu').hidePopover());
async function pinConversation(selected) {
  if (!selected || selected.draft || conversationMutation) return;
  const pinned = !selected.pinnedAt;
  conversationMutation = true; render();
  try {
    await request('/api/conversations/' + selected.id, { method: 'PATCH', body: JSON.stringify({ pinned }) });
    toast(pinned ? 'Conversation pinned' : 'Conversation unpinned');
  } catch (error) { toast(error.message); }
  finally { conversationMutation = false; render(); }
}
$('pinRoom').onclick = () => pinConversation(room());
let pendingRenameId = null;
function openRenameConversation(selected) {
  if (!selected || selected.draft || conversationMutation) return;
  pendingRenameId = selected.id;
  $('renameRoomName').value = selected.title;
  $('renameRoomName').setCustomValidity('');
  $('renameRoomDialog').showModal();
  $('renameRoomName').focus(); $('renameRoomName').select();
}
$('renameRoom').onclick = () => openRenameConversation(room());
$('closeRenameRoom').onclick = $('cancelRenameRoom').onclick = () => $('renameRoomDialog').close();
$('renameRoomName').oninput = () => $('renameRoomName').setCustomValidity('');
$('renameRoomForm').onsubmit = async event => {
  event.preventDefault(); if (!pendingRenameId || conversationMutation) return;
  const title = $('renameRoomName').value.trim();
  if (!title) {
    $('renameRoomName').setCustomValidity('Enter a conversation name.');
    $('renameRoomName').reportValidity(); return;
  }
  conversationMutation = true; $('saveRenameRoom').disabled = true; render();
  try {
    await request('/api/conversations/' + pendingRenameId, { method: 'PATCH', body: JSON.stringify({ title }) });
    $('renameRoomDialog').close(); toast('Conversation renamed');
  } catch (error) { toast(error.message); }
  finally { conversationMutation = false; $('saveRenameRoom').disabled = false; render(); }
};
async function archiveConversation(selected) {
  if (!selected || selected.draft || conversationArchiveBlocked(selected)) return;
  const archived = !selected.archivedAt;
  conversationMutation = true; render();
  try {
    await request('/api/conversations/' + selected.id, { method: 'PATCH', body: JSON.stringify({ archived }) });
    if (archived) {
      if (currentRoomId === selected.id) currentRoomId = null;
      $('archivedRooms').open = true;
    }
    toast(archived ? 'Conversation archived' : 'Conversation restored');
  } catch (error) { toast(error.message); }
  finally { conversationMutation = false; render(); }
}
$('archiveRoom').onclick = () => archiveConversation(room());
$('deleteRoom').onclick = () => {
  const selected = room(); if (!selected || selected.draft || busy || conversationMutation) return;
  pendingDeleteId = selected.id;
  $('deleteRoomDescription').textContent = 'Delete “' + selected.title + '”? This cannot be undone.';
  $('deleteRoomDialog').showModal(); $('cancelDeleteRoom').focus();
};
$('cancelDeleteRoom').onclick = () => $('deleteRoomDialog').close();
$('deleteRoomForm').onsubmit = async event => {
  event.preventDefault(); if (!pendingDeleteId || conversationMutation) return;
  conversationMutation = true; $('confirmDeleteRoom').disabled = true;
  try {
    await request('/api/conversations/' + pendingDeleteId, { method: 'DELETE' });
    delete compareSelections[pendingDeleteId]; delete compareModelSelections[pendingDeleteId];
    localStorage.setItem('teammates-compare-agents', JSON.stringify(compareSelections));
    localStorage.setItem('convoke-compare-models', JSON.stringify(compareModelSelections));
    currentRoomId = null; $('deleteRoomDialog').close(); toast('Conversation deleted');
  } catch (error) { toast(error.message); }
  finally { conversationMutation = false; $('confirmDeleteRoom').disabled = false; render(); }
};
function setBusy(value, message = '') {
  busy = value; $('sendButton').disabled = value && !canInterject(); $('addRoom').disabled = value; $('addFolder').disabled = value;
  $('chatRuntime').disabled = value;
  $('operationState').hidden = !value;
  $('operationText').textContent = message;
  $('stopRun').disabled = false;
  // Leave the hero as soon as a message is sent, so the reply appears in the thread.
  if (value) renderHero(false);
  renderCompareAgents();
  if (state && room()) renderProject();
}
$('modeSwitch').addEventListener('click', event => {
  const button = event.target.closest('[data-mode]'); if (!button) return;
  currentMode = button.dataset.mode; renderModes(); renderInspector();
});
let chatPollTimer;
let chatPollTask;
function refreshChatProgress() {
  return chatPollTask ||= pollChatProgress().finally(() => { chatPollTask = null; });
}
// Approval cards are rebuilt only when the set of pending requests changes, so polling never replaces a button mid-click.
const APPROVAL_OPTION_LABELS = { allow_once: 'Allow once', allow_always: 'Allow for this chat', reject_once: 'Deny', reject_always: 'Always deny' };
let approvalsKey = '';
function approvalAction(kind) { return kind === 'search' ? 'search the web' : kind === 'fetch' ? 'open a web page' : 'use a tool'; }
function renderApprovals() {
  const conversationId = room()?.id;
  const operation = state?.operations?.find(item => item.conversationId === conversationId);
  const pending = (operation?.agents || []).flatMap(agent => (agent.approvals || []).map(item => ({ ...item, agent })));
  const key = `${conversationId}:${pending.map(item => item.id).join(',')}`;
  if (key === approvalsKey) return;
  approvalsKey = key;
  const panel = $('approvals'); panel.replaceChildren(); panel.hidden = !pending.length;
  for (const item of pending) {
    const name = agentWorkName(item.agent);
    const card = child(panel, 'section', 'approval-card');
    child(card, 'div', 'approval-title', `${name} wants to ${approvalAction(item.kind)}`);
    child(card, 'div', 'approval-tool', item.title);
    if (item.detail) child(card, 'pre', 'approval-detail', item.detail);
    const actions = child(card, 'div', 'approval-actions');
    const answer = async optionId => {
      for (const button of actions.querySelectorAll('button')) button.disabled = true;
      try { await request(`/api/conversations/${conversationId}/approvals/${item.id}`, { method: 'POST', body: JSON.stringify({ optionId }) }); }
      catch (error) { toast(error.message); }
      approvalsKey = ''; renderApprovals(); renderMessages({ preserveScroll: true });
    };
    for (const option of item.options) {
      const button = child(actions, 'button', option.kind.startsWith('allow') ? 'approval-allow' : 'approval-deny', option.name || APPROVAL_OPTION_LABELS[option.kind]);
      button.type = 'button'; button.onclick = () => answer(option.optionId);
    }
    const cancel = child(actions, 'button', 'approval-cancel', 'Cancel'); cancel.type = 'button'; cancel.onclick = () => answer(null);
  }
}
async function pollChatProgress() {
  try {
    state = await request('/api/state');
    syncNavigationProgress(); renderMessages({ preserveScroll: true }); renderApprovals();
    const operation = state.operations?.find(item => item.conversationId === room().id);
    $('operationText').textContent = operation?.agents.length ? operation.agents.map(agent => `${agentWorkName(agent)} is ${agent.project ? `working in ${projectName(agent.project)}` : agentDoing(agent)}`).join(' · ') : operation?.mode === 'discuss' ? 'Waiting for the next agent…' : 'Preparing response…';
    if (busy) $('sendButton').disabled = !canInterject();
  } catch { /* The submit request reports connection errors. */ }
}
// Stopping closes the request; the server ends the agent process when its client disconnects.
let runAbort;
$('stopRun').onclick = () => { $('stopRun').disabled = true; $('operationText').textContent = 'Stopping…'; runAbort?.abort(); };
// Files waiting in the composer. Each uploads as soon as it is added; the message sends their ids.
let composerFiles = [];
let composerFileKey = 0;
function renderAttachmentTray() {
  const tray = $('attachmentTray');
  tray.replaceChildren();
  tray.hidden = !composerFiles.length;
  for (const item of composerFiles) {
    const chip = child(tray, 'div', `attachment-chip ${item.status}`);
    chip.setAttribute('role', 'listitem');
    if (item.attachment?.kind === 'image') {
      const image = child(chip, 'img');
      image.src = attachmentUrl(item.attachment.id); image.alt = '';
    } else child(chip, 'span', 'attachment-icon', item.status === 'uploading' ? '…' : '📄').setAttribute('aria-hidden', 'true');
    const meta = child(chip, 'span', 'attachment-meta');
    child(meta, 'span', 'attachment-name', item.name).title = item.name;
    child(meta, 'span', 'attachment-size', item.status === 'uploading' ? 'Uploading…' : formatBytes(item.size));
    const remove = child(chip, 'button', 'attachment-remove', '×');
    remove.type = 'button'; remove.title = 'Remove'; remove.setAttribute('aria-label', `Remove ${item.name}`);
    remove.onclick = () => { composerFiles = composerFiles.filter(file => file !== item); renderAttachmentTray(); $('draft').focus(); };
  }
}
function setComposerFiles(items) { composerFiles = items; renderAttachmentTray(); }
// Quoted excerpts wait above the textarea and become Markdown blockquotes only when the message is sent.
let composerQuotes = [];
function renderQuoteTray() {
  const tray = $('quoteTray');
  tray.replaceChildren();
  tray.hidden = !composerQuotes.length;
  composerQuotes.forEach((text, index) => {
    const card = child(tray, 'div', 'quote-card');
    card.setAttribute('role', 'listitem');
    child(card, 'span', 'quote-text', text).title = text;
    const remove = child(card, 'button', 'attachment-remove', '×');
    remove.type = 'button'; remove.title = 'Remove quote'; remove.setAttribute('aria-label', 'Remove quote');
    remove.onclick = () => { setComposerQuotes(composerQuotes.filter((_, i) => i !== index)); $('draft').focus(); };
  });
}
function setComposerQuotes(items) { composerQuotes = items; renderQuoteTray(); saveDraft(); }
function withQuotes(text) {
  const quoted = composerQuotes.map(quote => quote.split('\n').map(line => `> ${line}`).join('\n'));
  return [...quoted, text].filter(Boolean).join('\n\n');
}
async function uploadComposerFile(item, file) {
  try {
    const response = await fetch('/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Attachment-Name': encodeURIComponent(item.name) }, body: file });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.attachment) throw new Error(json.error || 'Could not attach the file.');
    Object.assign(item, { status: 'ready', attachment: json.attachment, size: json.attachment.size });
  } catch (error) {
    // A refused file leaves the composer; the toast says why.
    composerFiles = composerFiles.filter(file => file !== item);
    toast(error.message);
  }
  renderAttachmentTray();
}
function addComposerFiles(files) {
  if (!files.length) return;
  if (!room() || room().archivedAt) { toast('Restore this conversation before attaching files.'); return; }
  const { accepted, rejected } = acceptFiles(files, composerFiles.length);
  if (rejected.length) toast(rejected[0].reason);
  const now = new Date();
  for (const file of accepted) {
    const item = { key: ++composerFileKey, name: attachmentFileName(file, now), size: file.size, status: 'uploading' };
    composerFiles.push(item);
    uploadComposerFile(item, file);
  }
  renderAttachmentTray();
}
$('attachButton').onclick = () => $('attachInput').click();
$('attachInput').addEventListener('change', () => { addComposerFiles([...$('attachInput').files]); $('attachInput').value = ''; $('draft').focus(); });
$('draft').addEventListener('paste', event => {
  const files = pastedFiles(event.clipboardData);
  if (!files.length) return;
  event.preventDefault();
  addComposerFiles(files);
});
{
  // Files dropped anywhere on the chat attach to the message; elsewhere they are ignored rather than opened.
  const panel = $('chatPage');
  let depth = 0;
  const leave = () => { depth = 0; panel.classList.remove('dropping'); };
  panel.addEventListener('dragenter', event => { if (!draggingFiles(event.dataTransfer)) return; event.preventDefault(); depth++; panel.classList.add('dropping'); });
  panel.addEventListener('dragover', event => { if (!draggingFiles(event.dataTransfer)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
  panel.addEventListener('dragleave', event => { if (!draggingFiles(event.dataTransfer)) return; if (--depth <= 0) leave(); });
  panel.addEventListener('drop', event => { if (!draggingFiles(event.dataTransfer)) return; event.preventDefault(); leave(); addComposerFiles([...event.dataTransfer.files]); $('draft').focus(); });
  for (const type of ['dragover', 'drop']) document.addEventListener(type, event => { if (draggingFiles(event.dataTransfer) && !panel.contains(event.target)) event.preventDefault(); });
}
function renderMessageAttachments(parent, attachments) {
  const list = child(parent, 'div', 'message-attachments');
  for (const item of attachments) {
    if (item.kind === 'image') {
      const button = child(list, 'button', 'attachment-thumb');
      button.type = 'button'; button.title = item.name; button.setAttribute('aria-label', `Open ${item.name}`);
      const image = child(button, 'img');
      image.src = attachmentUrl(item.id); image.alt = item.name; image.loading = 'lazy';
      button.onclick = () => {
        $('lightboxImage').src = attachmentUrl(item.id); $('lightboxImage').alt = item.name;
        $('saveLightbox').href = attachmentUrl(item.id);
        $('imageLightbox').showModal();
      };
    } else {
      const link = child(list, 'a', 'attachment-file');
      link.href = attachmentUrl(item.id); link.download = item.name; link.title = `Download ${item.name}`;
      child(link, 'span', '', `📄 ${item.name}`);
      child(link, 'small', '', formatBytes(item.size));
    }
  }
}
$('closeImageViewer').onclick = () => $('imageViewer').close();
$('imageViewer').addEventListener('click', event => { if (event.target === $('imageViewer')) $('imageViewer').close(); });
$('composerForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (composerFiles.some(item => item.status === 'uploading')) { toast('Wait for the files to finish attaching.'); return; }
  const typed = $('draft').value.trim();
  const sentQuotes = composerQuotes;
  const body = withQuotes(typed);
  const sentFiles = composerFiles.filter(item => item.status === 'ready');
  const attachments = sentFiles.length ? sentFiles.map(item => item.attachment.id) : undefined;
  if ((!body && !attachments) || !room() || room().archivedAt) return;
  if (busy) {
    if (!canInterject()) return;
    $('draft').value = ''; setComposerFiles([]); setComposerQuotes([]);
    try { await request(`/api/conversations/${room().id}/messages`, { method: 'POST', body: JSON.stringify({ body, mode: 'discuss', attachments }) }); renderMessages(); }
    catch (error) { if (!$('draft').value) $('draft').value = typed; if (!composerQuotes.length) setComposerQuotes(sentQuotes); if (!composerFiles.length) setComposerFiles(sentFiles); toast(error.message); }
    return;
  }
  if (multiAgent()) {
    for (const input of document.querySelectorAll('.compare-custom-model:not([hidden])')) {
      if (!validModelId(input.value.trim())) { input.setCustomValidity('Enter a valid model ID.'); input.reportValidity(); return; }
    }
  }
  if (room().draft) {
    try { await createFromDraft(typed || body || sentFiles[0].name); render(); }
    catch (error) { toast(error.message); return; }
  }
  const conversationId = room().id;
  const mode = currentMode;
  // The draft is cleared below, so Auto's choice for this message is read here.
  const routed = autoRoute();
  const runtimeId = routed?.runtimeId ?? chatRuntimeId;
  if (mode === 'ask' && !routed && !$('chatCustomModel').hidden) {
    const value = $('chatCustomModel').value.trim();
    if (!validModelId(value)) { $('chatCustomModel').setCustomValidity('Enter a valid model ID.'); $('chatCustomModel').reportValidity(); return; }
    saveChatModel(value);
  }
  const model = mode === 'ask' ? chatModel() : '';
  const effort = mode === 'ask' ? chatEffort(resolvedRuntime()?.id) : '';
  const webSearch = webSearchOn() && webSearchTargets().supported.length > 0;
  const multi = mode === 'compare' || mode === 'discuss';
  const compareRuntimeIds = multi ? compareAgentIds() : undefined;
  const compareModels = multi ? Object.fromEntries(compareRuntimeIds.map(id => [id, compareModel(id)])) : undefined;
  const compareEfforts = multi ? Object.fromEntries(compareRuntimeIds.filter(id => THINKING_LEVELS[id]).map(id => [id, chatEffort(id)])) : undefined;
  if (multi && (compareRuntimeIds.length < 2 || compareRuntimeIds.some(id => !chatRuntimes.find(r => r.id === id)?.enabled))) { renderCompareAgents(); return; }
  const working = projectApplies();
  if (projectBlocked()) { renderCompareAgents(); return; }
  setBusy(true, working ? `${chatRuntimeNames[resolvedRuntime()?.id] || 'A local agent'} is starting in ${projectName(room().project)}…` : mode === 'fusion' ? 'Comparing local agents and synthesizing…' : mode === 'compare' ? 'Comparing local agents…' : mode === 'discuss' ? 'Starting the discussion…' : `Waiting for ${chatRuntimeNames[resolvedRuntime()?.id] || 'a local agent'}…`);
  $('draft').value = ''; setComposerFiles([]); setComposerQuotes([]);
  await runPromptRequest(conversationId, `/api/conversations/${conversationId}/messages`, { body, mode, runtimeId, model, effort, webSearch, compareRuntimeIds, compareModels, compareEfforts, attachments }, working);
});
async function runPromptRequest(conversationId, url, payload, working = false) {
  // Work in a folder streams text and tool calls, so it is refreshed more often than a plain reply.
  chatPollTimer = setInterval(refreshChatProgress, working ? 250 : 500);
  runAbort = new AbortController();
  let stopped = false;
  try { await request(url, { method: 'POST', signal: runAbort.signal, body: JSON.stringify(payload) }); }
  catch (error) { stopped = error.name === 'AbortError'; toast(stopped ? working ? 'Stopped. Changes already made in the folder are kept.' : 'Stopped.' : error.message); }
  finally {
    clearInterval(chatPollTimer); await chatPollTask; await refreshChatProgress();
    // After a stop, the server needs a moment to end the agent process and record the outcome.
    for (let attempt = 0; stopped && attempt < 40 && state.operations?.some(operation => operation.conversationId === conversationId); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 150)); await refreshChatProgress();
    }
    setBusy(false); render(); loadPlanUsage(true);
  }
}
async function promptAction(prompt, action) {
  const source = room();
  if (busy || conversationMutation || source.archivedAt || state.operations?.some(item => item.conversationId === source.id)) return;
  if (action === 'edit') {
    // Attached files stay with the prompt, so a prompt that has them may be left without text.
    const hasFiles = Boolean(prompt.attachments?.length);
    editingPrompt = { conversationId: source.id, id: prompt.id, hasFiles };
    $('editPromptBody').value = prompt.body;
    $('editPromptBody').required = !hasFiles;
    $('editPromptDialog').showModal();
    $('editPromptBody').focus();
    return;
  }
  const url = `/api/conversations/${source.id}/messages/${prompt.id}/${action}`;
  setBusy(true, action === 'retry' ? 'Retrying prompt...' : 'Creating branch...');
  renderMessages({ preserveScroll: true });
  if (action === 'retry') {
    await runPromptRequest(source.id, url, {}, Boolean(source.project));
    return;
  }
  try {
    const { room: branch } = await request(url, { method: 'POST', body: '{}' });
    for (const [selections, key] of [[chatRuntimeSelections, 'convoke-chat-runtimes-by-chat'], [compareSelections, 'teammates-compare-agents'], [compareModelSelections, 'convoke-compare-models'], [chatModelSelections, 'convoke-chat-models-by-chat'], [chatEffortSelections, 'convoke-chat-efforts'], [autoRouteSelections, 'convoke-auto-route'], [webSearchSelections, 'convoke-web-search']]) {
      if (!Object.hasOwn(selections, source.id)) continue;
      selections[branch.id] = structuredClone(selections[source.id]);
      localStorage.setItem(key, JSON.stringify(selections));
    }
    setRoom(branch.id);
    currentMode = prompt.mode || 'ask';
    $('draft').value = prompt.body;
    setComposerFiles((prompt.attachments || []).map(attachment => ({ key: ++composerFileKey, name: attachment.name, size: attachment.size, status: 'ready', attachment })));
    toast('Branch created. Edit the prompt or send it to continue.');
  } catch (error) { toast(error.message); }
  finally { saveDraft(); growComposer(); setBusy(false); render(); $('draft').focus(); }
}
let editingPrompt = null;
$('closeEditPrompt').onclick = $('cancelEditPrompt').onclick = () => $('editPromptDialog').close();
$('editPromptDialog').addEventListener('close', () => { editingPrompt = null; });
$('editPromptForm').addEventListener('submit', async event => {
  event.preventDefault();
  const target = editingPrompt;
  const body = $('editPromptBody').value.trim();
  if (!target || (!body && !target.hasFiles) || busy || conversationMutation) return;
  const source = state.conversations.find(item => item.id === target.conversationId);
  if (!source || source.archivedAt || state.operations?.some(item => item.conversationId === source.id)) return;
  $('editPromptDialog').close();
  setBusy(true, 'Resending edited prompt...');
  renderMessages({ preserveScroll: true });
  await runPromptRequest(source.id, `/api/conversations/${source.id}/messages/${target.id}/edit`, { body }, Boolean(source.project));
});
$('draft').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('composerForm').requestSubmit(); } });
{
  const menu = $('conversationSortMenu');
  menu.replaceChildren();
  for (const mode of CONVERSATION_SORT_MODES) {
    const option = child(menu, 'button', 'conversation-sort-option', conversationSortLabel(mode));
    option.type = 'button';
    option.dataset.sort = mode;
    option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-checked', String(mode === conversationSort));
    option.onclick = () => {
      setConversationSort(mode);
      menu.hidePopover();
      $('conversationSortButton').focus();
    };
  }
  $('conversationSortMenu').addEventListener('toggle', event => {
    if (event.newState === 'open') positionConversationSortMenu();
  });
  syncConversationSortControl();
}
$('addRoom').onclick = () => {
  $('newRoomName').value = ''; $('newRoomDialog').showModal();
};
$('addFolder').onclick = () => {
  $('newFolderName').value = '';
  $('newFolderName').setCustomValidity('');
  $('newFolderDialog').showModal();
  $('newFolderName').focus();
};
$('newChat').onclick = () => { if (!busy) setRoom(DRAFT_ID); };
$('closeRoom').onclick = $('cancelRoom').onclick = () => $('newRoomDialog').close();
$('closeFolder').onclick = $('cancelFolder').onclick = () => $('newFolderDialog').close();
$('newFolderName').oninput = () => $('newFolderName').setCustomValidity('');
$('folderForm').addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('newFolderName').value.trim();
  if (!name) {
    $('newFolderName').setCustomValidity('Enter a folder name.');
    $('newFolderName').reportValidity();
    return;
  }
  try {
    const response = await request('/api/folders', { method: 'POST', body: JSON.stringify({ name }) });
    folderOpenState[response.folder.id] = true;
    localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
    $('newFolderDialog').close();
    toast('Folder created');
    render();
  } catch (err) { toast(err.message); }
});
function openRenameFolder(folder) {
  if (conversationMutation) return;
  pendingRenameFolderId = folder.id;
  $('renameFolderName').value = folder.name;
  $('renameFolderName').setCustomValidity('');
  $('renameFolderDialog').showModal();
  $('renameFolderName').focus();
  $('renameFolderName').select();
}
$('closeRenameFolder').onclick = $('cancelRenameFolder').onclick = () => $('renameFolderDialog').close();
$('renameFolderName').oninput = () => $('renameFolderName').setCustomValidity('');
$('renameFolderForm').onsubmit = async event => {
  event.preventDefault();
  if (!pendingRenameFolderId || conversationMutation) return;
  const name = $('renameFolderName').value.trim();
  if (!name) {
    $('renameFolderName').setCustomValidity('Enter a folder name.');
    $('renameFolderName').reportValidity();
    return;
  }
  conversationMutation = true;
  $('saveRenameFolder').disabled = true;
  render();
  try {
    await request('/api/folders/' + pendingRenameFolderId, { method: 'PATCH', body: JSON.stringify({ name }) });
    $('renameFolderDialog').close();
    toast('Folder renamed');
  } catch (error) { toast(error.message); }
  finally {
    conversationMutation = false;
    $('saveRenameFolder').disabled = false;
    render();
  }
};
function openDeleteFolder(folder) {
  if (conversationMutation) return;
  pendingDeleteFolderId = folder.id;
  $('deleteFolderDescription').textContent = 'Delete “' + folder.name + '”? Conversations inside it stay in the sidebar.';
  $('deleteFolderDialog').showModal();
  $('cancelDeleteFolder').focus();
}
$('cancelDeleteFolder').onclick = () => $('deleteFolderDialog').close();
$('deleteFolderForm').onsubmit = async event => {
  event.preventDefault();
  if (!pendingDeleteFolderId || conversationMutation) return;
  conversationMutation = true;
  $('confirmDeleteFolder').disabled = true;
  try {
    await request('/api/folders/' + pendingDeleteFolderId, { method: 'DELETE' });
    delete folderOpenState[pendingDeleteFolderId];
    localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
    $('deleteFolderDialog').close();
    toast('Folder deleted');
  } catch (error) { toast(error.message); }
  finally {
    conversationMutation = false;
    $('confirmDeleteFolder').disabled = false;
    render();
  }
};
$('moveRoom').onclick = () => {
  const selected = room();
  if (!selected || selected.draft || conversationMutation) return;
  pendingMoveRoomId = selected.id;
  const select = $('moveRoomFolder');
  select.replaceChildren();
  child(select, 'option', '', 'No folder').value = '';
  for (const folder of state.folders || []) {
    const option = child(select, 'option', '', folder.name);
    option.value = folder.id;
  }
  select.value = selected.folderId || '';
  $('moveRoomDialog').showModal();
  select.focus();
};
$('closeMoveRoom').onclick = $('cancelMoveRoom').onclick = () => $('moveRoomDialog').close();
installConversationDragDrop($('roomList'), {
  getConversation: id => state?.conversations.find(c => c.id === id),
  canMove: () => !conversationMutation,
  move: moveConversationToFolder,
});
async function moveConversationToFolder(id, folderId) {
  if (conversationMutation) return;
  conversationMutation = true;
  $('saveMoveRoom').disabled = true;
  render();
  try {
    await request('/api/conversations/' + id, { method: 'PATCH', body: JSON.stringify({ folderId }) });
    if (folderId) {
      folderOpenState[folderId] = true;
      localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
      const group = [...$('roomList').querySelectorAll('.nav-folder')].find(node => node.dataset.folderId === folderId);
      if (group) group.open = true;
    }
    $('moveRoomDialog').close();
    toast(folderId ? 'Moved to folder' : 'Removed from folder');
  } catch (error) { toast(error.message); }
  finally {
    conversationMutation = false;
    $('saveMoveRoom').disabled = false;
    render();
  }
}
$('moveRoomForm').onsubmit = async event => {
  event.preventDefault();
  if (!pendingMoveRoomId || conversationMutation) return;
  const folderId = $('moveRoomFolder').value || null;
  await moveConversationToFolder(pendingMoveRoomId, folderId);
};
$('roomForm').addEventListener('submit', async event => {
  event.preventDefault();
  const title = $('newRoomName').value.trim();
  try {
    const response = await request('/api/conversations', { method: 'POST', body: JSON.stringify({ title }) });
    $('newRoomDialog').close(); setRoom(response.room.id);
  } catch (err) { toast(err.message); }
});
$('toggleInfo').onclick = () => {
  const visible = $('toggleInfo').getAttribute('aria-expanded') === 'true';
  if (inDraftView()) { draftPanels.right = !visible; return renderPanels(); }
  layoutPrefs.rightCollapsed = visible; rightOverlayOpen = !visible; saveLayout();
};
function renderPage() {
  const settings = location.hash === '#settings';
  const status = location.hash === '#status';
  const usage = location.hash === '#usage';
  $('usagePage').hidden = !usage;
  const auxiliary = settings || status || usage;
  $('settingsPage').hidden = !settings;
  $('statusPage').hidden = !status;
  $('chatPage').hidden = auxiliary;
  $('inspector').classList.toggle('hidden', auxiliary);
  document.querySelector('.shell').classList.toggle('show-settings', auxiliary);
  $('openSettings').classList.toggle('active', settings);
  $('openStatus').classList.toggle('active', status);
  $('openUsage').classList.toggle('active', usage);
  for (const [id, active] of [['openSettings', settings], ['openStatus', status], ['openUsage', usage]]) {
    if (active) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  if (auxiliary) document.querySelectorAll('#agentList .active, #roomList .active').forEach(node => node.classList.remove('active'));
  renderPanels();
}
let statusLoading = false;
function updateChatRuntimes(result) {
  chatRuntimes = result.runtimes.filter(r => Object.hasOwn(chatRuntimeNames, r.id));
  WEB_SEARCH_AGENTS = chatRuntimes.filter(runtime => runtime.capabilities?.webSearch ?? ['codex', 'claude'].includes(runtime.id)).map(runtime => runtime.id);
  PROJECT_AGENTS = chatRuntimes.filter(runtime => runtime.capabilities?.projectRead ?? ['codex', 'claude'].includes(runtime.id)).map(runtime => runtime.id);
  const picker = $('chatRuntime'); picker.replaceChildren();
  const available = ['codex', 'claude', 'cursor-agent', 'antigravity'].map(id => chatRuntimes.find(r => r.id === id)).filter(r => r?.enabled);
  const automatic = child(picker, 'option', '', `Auto · ${available[0]?.name || 'no agent available'}`); automatic.value = 'auto';
  for (const [id, name] of Object.entries(chatRuntimeNames)) {
    const runtime = chatRuntimes.find(r => r.id === id);
    const option = child(picker, 'option', '', `${name}${runtime?.enabled ? '' : runtime?.installed ? ' · disabled' : ' · not found'}`);
    option.value = id; option.disabled = !runtime?.enabled;
  }
  if (!['auto', ...Object.keys(chatRuntimeNames)].includes(chatRuntimeId)) chatRuntimeId = 'auto';
  picker.value = chatRuntimeId;
  if (state) renderSinglePicker();
  if (state) { renderNavigation(); renderCompareAgents(); renderInspector(); }
}
$('chatRuntime').onchange = () => {
  saveChatRuntime($('chatRuntime').value);
  updateChatRuntimes({ runtimes: chatRuntimes });
};
async function loadChatRuntimes() {
  try { updateChatRuntimes(await request('/api/settings/runtimes')); }
  catch { $('chatRuntimeHint').textContent = 'Could not check agents. Open Agent status to retry.'; }
}
async function refreshAgentStatus() {
  if (statusLoading) return;
  statusLoading = true;
  $('refreshAgentStatus').disabled = true;
  $('agentStatusCards').setAttribute('aria-busy', 'true');
  $('agentStatusScan').textContent = 'Checking local installations…';
  try {
    const result = await request('/api/settings/runtimes');
    updateChatRuntimes(result);
    const cards = $('agentStatusCards'); cards.replaceChildren();
    const priority = ['codex', 'claude', 'cursor', 'cursor-agent', 'antigravity', 'gemini', 'opencode', 'antigravity-desktop'];
    for (const id of priority) {
      const runtime = result.runtimes.find(r => r.id === id);
      if (!runtime) continue;
      const status = !runtime.installed ? 'Not found' : runtime.enabled ? 'Available' : 'Disabled';
      const card = child(cards, 'article', 'agent-settings-card status-card');
      const heading = child(card, 'div', 'agent-settings-heading');
      heading.append(createAvatar(runtime.id, runtime.icon));
      const identity = child(heading, 'div', 'agent-settings-identity');
      child(identity, 'h3', '', runtime.name);
      child(identity, 'span', '', runtime.kind === 'acp' ? 'ACP agent' : runtime.kind === 'cli' ? 'Agent CLI' : 'Desktop app');
      child(heading, 'span', 'runtime-status ' + (runtime.enabled ? 'installed' : ''), status);
      const facts = child(card, 'dl', 'status-facts');
      for (const [label, value] of [['Installation', runtime.installed ? 'Detected' : 'Not detected'], ['Workspace', runtime.selected ? 'Enabled' : 'Disabled'], ['Chat', Object.hasOwn(chatRuntimeNames, id) ? runtime.enabled ? 'Ready to try' : 'Unavailable' : 'No chat adapter'], ['Sign-in', 'Checked when you send']]) {
        const row = child(facts, 'div'); child(row, 'dt', '', label); child(row, 'dd', '', value);
      }
      if (runtime.executablePath) child(card, 'p', 'runtime-path', runtime.executablePath);
      else child(card, 'p', 'runtime-missing', runtime.source === 'bundled-sdk' ? 'Uses the bundled provider SDK.' : 'No executable found in the scanned locations.');
      if (runtime.error) child(card, 'p', 'runtime-error', runtime.error);
      child(card, 'a', 'status-configure', 'Configure →').href = '#settings';
    }
    $('agentStatusSummary').textContent = `${chatRuntimes.filter(r => r.enabled).length} chat CLIs enabled · ${result.runtimes.filter(r => r.installed).length} installations detected`;
    $('agentStatusScan').textContent = `Last checked ${new Date(result.scannedAt).toLocaleTimeString()} · PATH and common install locations. WSL installations are not scanned.`;
  } catch (error) {
    $('agentStatusScan').textContent = 'Check failed: ' + error.message + '. Displayed results may be out of date. Refresh to retry.';
  } finally {
    statusLoading = false; $('refreshAgentStatus').disabled = false;
    $('agentStatusCards').setAttribute('aria-busy', 'false');
  }
}
$('refreshAgentStatus').onclick = refreshAgentStatus;
setInterval(() => { if (location.hash === '#status' && !document.hidden) refreshAgentStatus(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && location.hash === '#status') refreshAgentStatus(); });
let runtimeState = null;
let runtimeLoading = false;
function renderRuntimeSettings() {
  const cards = $('runtimeCards'); cards.replaceChildren();
  for (const runtime of runtimeState.runtimes) {
    const card = child(cards, 'fieldset', 'agent-settings-card runtime-card'); card.dataset.runtime = runtime.id;
    child(card, 'legend', 'sr-only', runtime.name);
    const heading = child(card, 'div', 'agent-settings-heading');
    heading.append(createAvatar(runtime.id, runtime.icon));
    const identity = child(heading, 'div', 'agent-settings-identity');
    child(identity, 'strong', '', runtime.name);
    child(identity, 'span', '', runtime.vendor + ' · ' + (runtime.kind === 'acp' ? 'ACP agent' : runtime.kind === 'cli' ? 'Agent CLI' : 'Desktop app'));
    child(heading, 'span', 'runtime-status ' + (runtime.installed ? 'installed' : ''), runtime.installed ? 'Detected' : 'Not found');
    const toggle = child(heading, 'label', 'availability-toggle');
    const enabled = child(toggle, 'input'); enabled.type = 'checkbox'; enabled.name = 'enabled'; enabled.checked = runtime.selected;
    child(toggle, 'span', '', 'Enable');
    if (runtime.executablePath) child(card, 'p', 'runtime-path', runtime.executablePath);
    else child(card, 'p', 'runtime-missing', runtime.source === 'bundled-sdk' ? 'Uses the bundled provider SDK.' : runtime.source === 'bundled-sdk' ? 'Uses the bundled provider SDK.' : 'No executable found in the scanned locations.');
    if (runtime.error) child(card, 'p', 'runtime-error', runtime.error);
    if (['codex', 'claude', 'cursor-agent'].includes(runtime.id)) {
      const field = child(card, 'label', 'settings-field'); child(field, 'span', '', 'Connection');
      const select = child(field, 'select'); select.name = 'transport';
      for (const [id, label] of [['native', 'Native integration'], ['cli', 'CLI compatibility (fresh sessions)']]) { const option = child(select, 'option', '', label); option.value = id; }
      select.value = runtime.transport || 'native';
      child(field, 'small', '', 'Native Ask sessions remember earlier turns. Compare always starts independently. Save changes to apply a different connection.');
    }
    if (runtime.transport !== 'cli' && ['codex', 'cursor-agent'].includes(runtime.id)) renderProviderAccount(card, request, { provider: runtime.id === 'cursor-agent' ? 'cursor' : 'codex', onChanged: () => { loadChatModels(); refreshAccountUsage(runtime.id); } });
    if (runtime.id === 'antigravity') renderAntigravitySettings(card, request, { installed: runtime.installed, onChanged: () => { scanRuntimes(); loadChatModels(); refreshAccountUsage(runtime.id); } });
    if (Object.hasOwn(chatRuntimeNames, runtime.id)) {
      const modelField = child(card, 'label', 'settings-field runtime-model');
      child(modelField, 'span', '', 'Chat model');
      const modelInput = child(modelField, 'input'); modelInput.name = 'model'; modelInput.value = runtime.model || ''; modelInput.maxLength = 150;
      modelInput.placeholder = 'CLI default';
      child(modelField, 'small', '', 'Optional model ID passed to this agent. Leave blank to use its default.');
      const effortField = child(card, 'label', 'settings-field runtime-model');
      child(effortField, 'span', '', 'Thinking level');
      const effortSelect = child(effortField, 'select'); effortSelect.name = 'effort';
      const levels = THINKING_LEVELS[runtime.id] || [];
      const fallback = child(effortSelect, 'option', '', 'CLI default'); fallback.value = '';
      for (const level of levels) { const option = child(effortSelect, 'option', '', THINKING_LABELS[level]); option.value = level; }
      effortSelect.value = runtime.effort || '';
      effortSelect.disabled = !levels.length;
      child(effortField, 'small', '', runtime.id === 'antigravity'
        ? 'Antigravity manages thinking through its model settings. Convoke does not override it.'
        : runtime.id === 'cursor-agent'
        ? 'Cursor sets thinking level through the model ID (for example, a -high or -xhigh variant). Pick one in the model list.'
        : runtime.id === 'codex'
          ? 'How long Codex reasons before answering. Not every model supports every level. Your config.toml setting is not used.'
          : 'How much Claude thinks before answering. Higher levels are slower and use more of your plan. Your settings.json level is not used.');
    }
    const details = child(card, 'details', 'runtime-details'); child(details, 'summary', '', 'Custom executable path');
    const label = child(details, 'label', 'settings-field'); child(label, 'span', '', runtime.name + ' executable path');
    const input = child(label, 'input'); input.name = 'executablePath'; input.value = runtime.configuredPath; input.maxLength = 2048;
    input.placeholder = runtime.executablePath || (runtimeState.platform === 'win32' ? 'C:\\path\\to\\agent.exe' : '/absolute/path/to/agent');
    child(label, 'small', '', 'Optional. Leave blank for automatic discovery. Enter a file path, without command arguments.');
    if (runtime.kind === 'desktop') child(card, 'p', 'runtime-caption', 'Desktop installation detected separately from an agent CLI. For Cursor chat, install Cursor CLI.');
    else if (!Object.hasOwn(chatRuntimeNames, runtime.id)) child(card, 'p', 'runtime-caption', 'Installation discovery only. A chat adapter is not connected for this CLI.');
  }
  $('runtimeCount').textContent = runtimeState.runtimes.filter(r => r.installed).length + ' detected';
  $('scanStatus').textContent = 'Last scanned ' + new Date(runtimeState.scannedAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) + ' · PATH and common install locations on this computer. WSL installations are not scanned.';
}
async function scanRuntimes() {
  if (runtimeLoading) return;
  runtimeLoading = true; $('scanRuntimes').disabled = true; $('saveRuntimeSettings').disabled = true;
  $('scanStatus').textContent = 'Scanning installed runtimes…';
  try {
    runtimeState = await request('/api/settings/runtimes'); renderRuntimeSettings(); updateChatRuntimes(runtimeState);
    $('settingsStatus').textContent = 'Runtime preferences are saved on this computer.';
  } catch (error) { $('scanStatus').textContent = 'Scan failed: ' + error.message; }
  finally { runtimeLoading = false; $('scanRuntimes').disabled = false; $('saveRuntimeSettings').disabled = !runtimeState; }
}
$('scanRuntimes').onclick = scanRuntimes;
$('runtimeSettingsForm').addEventListener('input', () => { $('settingsStatus').textContent = 'You have unsaved changes. Save to apply paths and availability. Rescan reloads saved preferences.'; });
$('runtimeSettingsForm').addEventListener('submit', async event => {
  event.preventDefault(); if (runtimeLoading || !runtimeState) return;
  const runtimes = [...document.querySelectorAll('[data-runtime]')].map(card => ({ id: card.dataset.runtime, enabled: card.elements.namedItem('enabled').checked, executablePath: card.elements.namedItem('executablePath').value.trim(), model: card.elements.namedItem('model')?.value.trim() || '', effort: card.elements.namedItem('effort')?.value || '', ...(card.elements.namedItem('transport') ? { transport: card.elements.namedItem('transport').value } : {}) }));
  runtimeLoading = true; $('saveRuntimeSettings').disabled = true; $('scanRuntimes').disabled = true;
  try {
    runtimeState = await request('/api/settings/runtimes', { method: 'PUT', body: JSON.stringify({ runtimes }) });
    renderRuntimeSettings(); updateChatRuntimes(runtimeState); loadChatModels(); planUsage = []; usageGeneration++; renderPlanUsage(); loadPlanUsage(true); $('settingsStatus').textContent = 'Runtime preferences saved.';
  } catch (error) { $('settingsStatus').textContent = error.message; }
  finally { runtimeLoading = false; $('saveRuntimeSettings').disabled = false; $('scanRuntimes').disabled = false; }
});
installTokenUsage(request, setRoom);
// Desktop avatars: the setting lives on the server so the avatars' own menu and this page stay in step.
async function loadAvatarSettings() {
  if (!state?.capabilities.desktopAvatars) return;
  $('avatarSettings').hidden = false;
  try { showAvatarSettings((await request('/api/pet')).settings); } catch { /* keep the last values shown */ }
}
function showAvatarSettings(settings) {
  $('avatarsEnabled').checked = settings.enabled;
  $('avatarsEnabledState').textContent = settings.enabled ? 'On' : 'Off';
  // While avatars are off, their other options have nothing to apply to.
  $('avatarOptions').hidden = !settings.enabled;
  $('avatarsOffHelp').hidden = settings.enabled;
  $('avatarSize').value = settings.size;
  $('avatarInteractions').checked = settings.interactions;
  $('avatarInteractions').disabled = !settings.enabled;
  $('avatarExpressions').checked = settings.expressions;
  $('avatarExpressions').disabled = !settings.enabled;
  $('avatarSize').disabled = $('avatarLineUp').disabled = !settings.enabled;
}
async function saveAvatarSettings(patch) {
  try { showAvatarSettings((await request('/api/settings/pet', { method: 'PUT', body: JSON.stringify(patch) })).settings); }
  catch (error) { toast('Could not change avatars: ' + error.message); loadAvatarSettings(); }
}
$('avatarsEnabled').addEventListener('change', event => saveAvatarSettings({ enabled: event.target.checked }));
$('avatarInteractions').addEventListener('change', event => saveAvatarSettings({ interactions: event.target.checked }));
$('avatarExpressions').addEventListener('change', event => saveAvatarSettings({ expressions: event.target.checked }));
$('avatarSize').addEventListener('change', event => saveAvatarSettings({ size: event.target.value }));
$('avatarLineUp').addEventListener('click', () => saveAvatarSettings({ lineUp: true }));
globalThis.convokeNavigation?.onOpenConversation(id => { if (state?.conversations.some(conversation => conversation.id === id)) setRoom(id); });
window.addEventListener('hashchange', () => { render(); if (location.hash === '#settings') loadAvatarSettings(); if (location.hash === '#settings' && !runtimeState) scanRuntimes(); if (location.hash === '#status') refreshAgentStatus(); });
try {
  state = await request('/api/state');
  layoutPrefs = { ...layoutPrefs, ...state.uiSettings };
  setInspectorTab(inspectorTab);
  currentRoomId = DRAFT_ID;
  currentMode = defaultMode();
  render();
  migrateLocalStars();
  loadChatRuntimes();
  loadChatModels();
  loadPlanUsage();
  if (location.hash === '#settings') { scanRuntimes(); loadAvatarSettings(); }
  if (location.hash === '#status') refreshAgentStatus();
} catch (err) { toast(`Cannot connect to local workspace: ${err.message}`); }

// Composer drafts are local to each conversation and survive reloads.
function saveDraft() {
  try {
    localStorage.setItem(`convoke-draft:${currentRoomId}`, $('draft').value);
    if (composerQuotes.length) localStorage.setItem(`convoke-quotes:${currentRoomId}`, JSON.stringify(composerQuotes));
    else localStorage.removeItem(`convoke-quotes:${currentRoomId}`);
  } catch { /* storage may be full */ }
}
function growComposer() {
  const input = $('draft'); input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 320)}px`;
}
function restoreDraft() {
  $('draft').value = localStorage.getItem(`convoke-draft:${currentRoomId}`) || ''; growComposer();
  let quotes = [];
  try { quotes = JSON.parse(localStorage.getItem(`convoke-quotes:${currentRoomId}`) || '[]'); } catch { /* ignore a corrupt entry */ }
  composerQuotes = Array.isArray(quotes) ? quotes.filter(quote => typeof quote === 'string') : [];
  renderQuoteTray();
}
$('draft').addEventListener('input', () => { saveDraft(); growComposer(); });
$('composerForm').addEventListener('submit', () => setTimeout(() => { saveDraft(); growComposer(); }, 0));
restoreDraft();
window.addEventListener('beforeunload', saveDraft);
function updateJumpButton() {
  const thread = $('messages');
  $('jumpLatest').hidden = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 70;
}
$('messages').addEventListener('scroll', updateJumpButton, { passive: true });
$('jumpLatest').onclick = () => $('messages').scrollTo({ top: $('messages').scrollHeight, behavior: 'smooth' });
// Shortcut hints name the modifier the keydown handler below actually accepts on this platform.
if (/Mac|iPhone|iPad/.test(navigator.platform)) for (const node of document.querySelectorAll('[data-mod-key]')) node.textContent = '⌘';
document.addEventListener('keydown', event => {
  if (event.isComposing || event.repeat) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && ['k', 'n'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    if (event.key.toLowerCase() === 'n') $('newChat').click();
    else { if (leftCollapsed()) document.querySelector('[data-toggle-sidebar]').click(); $('conversationSearch').focus(); $('conversationSearch').select(); }
  }
  if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !$('stopRun').hidden && busy) $('stopRun').click();
});
function decorateSources(bubble) {
  const urls = new Map();
  for (const link of bubble.querySelectorAll('a[href]')) {
    let url; try { url = new URL(link.href); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || link.querySelector('img')) continue;
    if (!urls.has(url.href)) urls.set(url.href, urls.size + 1);
    const title = link.title || (link.textContent.trim() !== url.href ? link.textContent.trim() : url.hostname);
    const number = urls.get(url.href);
    link.classList.add('source-chip');
    link.title = `${title} (${url.hostname})\n${url.href}`;
    link.setAttribute('aria-label', `Source ${number}: ${title} (${url.hostname})`);
    link.replaceChildren();
    const badge = child(link, 'span', 'source-number', String(number));
    badge.setAttribute('aria-hidden', 'true');
    const site = child(link, 'span', 'source-site');
    site.setAttribute('aria-hidden', 'true');
    const fallback = child(site, 'span', 'source-fallback', url.hostname.replace(/^www\./, '').slice(0, 1).toUpperCase());
    const icon = child(site, 'img');
    icon.alt = ''; icon.referrerPolicy = 'no-referrer'; icon.loading = 'lazy';
    icon.onload = () => { fallback.hidden = true; };
    icon.onerror = () => icon.remove();
    icon.src = `${url.origin}/favicon.ico`;
    child(link, 'span', 'source-title', title || url.hostname);
  }
}
$('messages').addEventListener('click', event => {
  const image = event.target.closest('img.chat-image, .attachment-image img');
  if (!image) return;
  event.preventDefault();
  const preview = $('lightboxImage'); preview.src = image.src; preview.alt = image.alt;
  $('saveLightbox').href = image.src;
  $('imageLightbox').showModal();
});
$('closeLightbox').onclick = () => $('imageLightbox').close();
$('copyLightbox').onclick = async () => {
  try {
    const response = await fetch($('lightboxImage').src);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('Image copied');
  } catch { toast('Unable to copy this image. Try saving it instead.'); }
};
$('exportMarkdown').onclick = () => {
  const content = state.messages.filter(m => m.conversationId === room().id).map(m => `## ${m.senderId === 'you' ? 'You' : m.runtimeName || m.senderId}\n\n${m.body || ''}` + (m.attachments || []).map(a => `\n\n[${a.name || "Attachment"}](${attachmentUrl(a.id)})`).join('')).join('\n\n---\n\n');
  downloadText('conversation.md', `# ${room().title}\n\n${content}`, 'text/markdown'); $('roomActionsMenu').hidePopover();
};
$('exportPdf').onclick = () => { $('roomActionsMenu').hidePopover(); window.print(); };

$('imageLightbox').addEventListener('click', event => { if (event.target === $('imageLightbox')) $('imageLightbox').close(); });
$('lightboxImage').onclick = () => $('lightboxImage').classList.toggle('actual-size');

function quoteToComposer(text) {
  const input = $('draft');
  if (withQuotes(input.value).length + text.length + 4 > input.maxLength) return toast('The quote exceeds the composer limit');
  if (!composerQuotes.includes(text)) setComposerQuotes([...composerQuotes, text]);
  input.focus();
}
function senderName(msg) {
  const runtimeName = chatRuntimeNames[msg.runtimeId] || msg.runtimeName;
  return msg.senderId === 'you' ? 'You' : msg.senderId === 'fusion' ? 'Synthesis' : msg.senderId.startsWith('local:') ? chatRuntimeNames[msg.senderId.slice(6)] || msg.senderId.slice(6) : msg.senderId.startsWith('model:') ? msg.senderId.replace('model:', '') : runtimeName || (msg.senderId === 'system' ? 'System' : msg.senderId);
}
async function setStarred(id, starred) {
  const msg = state?.messages?.find(item => item.id === id);
  if (!msg) return;
  const previous = msg.starredAt;
  // Show the change at once; the server's state replaces it when the request returns.
  if (starred) msg.starredAt = previous || new Date().toISOString(); else delete msg.starredAt;
  renderCurrentStars();
  try { await request(`/api/conversations/${encodeURIComponent(msg.conversationId)}/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ starred }) }); }
  catch (error) {
    const current = state?.messages?.find(item => item.id === id);
    if (current) { if (previous) current.starredAt = previous; else delete current.starredAt; }
    toast(error.message);
  }
  renderCurrentStars();
}
// Stars used to live in localStorage; move any that this origin still has onto the server once.
async function migrateLocalStars() {
  let ids;
  try { ids = JSON.parse(localStorage.getItem('convoke-stars') || 'null'); } catch { ids = null; }
  if (!Array.isArray(ids)) return;
  const known = new Map((state?.messages || []).map(msg => [msg.id, msg]));
  for (const id of ids) {
    const msg = known.get(id);
    if (!msg || msg.starredAt) continue;
    try { await request(`/api/conversations/${encodeURIComponent(msg.conversationId)}/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ starred: true }) }); }
    catch { return; }
  }
  try { localStorage.removeItem('convoke-stars'); } catch {}
  render();
}
function renderCurrentStars() {
  renderStarred((state?.messages || []).filter(msg => msg.conversationId === room()?.id), { senderName, renderMarkdown, jump: id => {
    const message = [...$('messages').querySelectorAll('[data-message-id]')].find(node => node.dataset.messageId === id);
    message?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } });
}
