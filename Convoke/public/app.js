import { enhanceMessage, renderStarred, renderReactionBar, openCopyFormatMenu, cleanBubbleContents } from './message-features.js';
import { updateScrollTimeline } from './scroll-indicator.js';
import { usagePacing } from './usage-pacing.js';
import { installTokenUsage, renderTokenUsage, setUsageLimits } from './token-usage.js';
import { renderContextMeter } from './context-meter.js';
import { renderMarkdown } from './markdown.js';
import { enhanceRichContent, artifactDocument, copyText, downloadText, flashCopied, iconButton, whenHighlighterReady } from './rich-content.js';
import { stalledProjectTest } from './test-progress.js';
import { MODEL_PRESETS, THINKING_LEVELS, resolveModelPresets, routeChatAuto, routeTask, recordAutoFailure, activeAutoBlocks } from './model-presets.js';
import { renderAntigravitySettings } from './antigravity-settings.js';
import { setCloseIcon } from './close-icon.js';
import { renderProviderAccount } from './cursor-settings.js';
import { mountSvgMarkup } from './inline-visuals.js';
import { conversationTurns, agentSegments, switchLabel } from './agent-switches.js';
import { CONVERSATION_SORT_MODES, conversationSortLabel, normalizeConversationSort, sortConversations } from './conversation-sort.js';
import { filterConversations } from './conversation-search.js';
import { installConversationDragDrop } from './conversation-drag.js';
import { acceptFiles, attachmentFileName, attachmentUrl, draggingFiles, formatBytes, pastedFiles, shouldAttachPastedText, pastedTextFileName } from './attachments.js';
import { parseSlashCommand, renderCommandTokens, installMentionAutocomplete } from './mention-autocomplete.js';
import { clearThreadHighlights, highlightThreadMatches, setActiveMatch } from './thread-search.js';
import { installTerminalDrawer } from './terminal-drawer.js';
import { installWorkspaceFiles } from './workspace-files.js';
import { installProjectPreview } from './project-preview.js';
import { installMcpApps } from './mcp-apps.js';
import { childChatsForMessage, installSideChats } from './side-chats.js';
import { installDictation } from './dictation.js';
import { installWindowCapture } from './window-capture.js';
import { desktopPromptLink, parsePromptLink, webPromptLink } from './prompt-links.js';
import { setSideChatHandler } from './message-features.js';
import { installPullRequests } from './pull-requests.js';
import { installPullRequestQueue } from './pr-queue.js';
import { groupConversations, snoozeActive, snoozeLabel, snoozePresets } from './thread-groups.js';
import { installCommandPalette } from './command-palette.js';
import { installWorkspaceTools } from './workspace-tools.js';
import { installSchedulesPanel } from './schedules-panel.js';
import { installMemoryPanel } from './memory-panel.js';
import { installPromptApps } from './prompt-apps-panel.js';
import { installPhoneSharing } from './phone-sharing.js';
import { installTeamSharing, teamAccessLabel } from './team-sharing.js';
import { installPluginPanels } from './plugin-panels.js';
import { installRemoteMachines, remoteLabel } from './remote-machines.js';
import { dayKey, formatDayLabel, slugifyFilename, exportConversationMarkdown, normalizeReadingPrefs, growFrom } from './chat-helpers.js';
import { installTooltips } from './tooltip.js';
import { activeMessages, responseVersions } from './response-versions.js';
import { effectiveTaskStatus, folderTasks, folderTaskSummary, taskAttention, renderTasksWorkbench, renderTasksInspector, renderMessageTodoUpdates } from './project-tasks.js';
import { parseWorkbenchHash, workbenchHash, folderFeatures, featureCounts, featureFormValues, folderRepositoryPaths, roadmapRevision, renderProposalInbox, renderRoadmap, renderFeatureDetail, renderMessageFeatureProposals, discoveryFor, discoveryFormValues, discoveryPayload, executionFor, executionFormValues, executionPayload, executionRuntimes } from './features.js';
import { estimateParallelUsage, recordQuotaObservation, selectSynthesisForecastParticipants, topProviderIds, formatForecastPercent, formatForecastRange } from './usage-forecast.js';
import { normalizeNotificationPrefs, deriveAttentionItems, detectCompletedRuns, shouldSendDesktopNotification, formatDesktopNotification, normalizeAttentionInbox, mergeAttentionInbox, finishedAttentionKey, attentionClearKeys } from './attention-inbox.js';
import { renderResearchStrip, renderResearchInspector } from './research-panel.js';
import { installBrief } from './brief.js';
import { installTeammates, parseTeammateHash } from './teammates.js';
import { renderTeammateDraftCard, teammateDraftPrefill } from './teammate-draft-card.js';
import { installMultiRepo } from './multi-repo.js';
import { installSpaces, parseSpaceHash } from './spaces.js';
import { installAgentNetwork, parseAgentNetworkHash } from './agent-network.js';
import { installChannelsSettings } from './channels-settings.js';
import { activityStepView } from './activity-display.js';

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
const teamSharing = globalThis.convokeNavigation ? installTeamSharing({ request, child, toast, copyText, confirmAction, getState: () => state, getRoom: id => state?.conversations?.find(item => item.id === id), onChange: () => render() }) : null;
if (globalThis.convokeNavigation) {
  installPhoneSharing({ request, rooms: () => state?.conversations || [], currentRoom: () => room()?.id, copyText });
}
// Ctrl/⌘+J terminal drawer under the chat, for conversations attached to a Git project.
const terminalDrawer = installTerminalDrawer({ getRoom: () => room(), request, toast, onHide: () => { if (!$('draft').disabled) $('draft').focus({ preventScroll: true }); } });
const workspaceFiles = installWorkspaceFiles({ panel: $('inspectorFiles'), child, request, addComment: addWorkspaceComment });
const projectPreview = installProjectPreview({
  panel: $('inspectorLive'),
  child,
  candidateLabel: tree => {
    const prompt = state.messages.find(message => message.id === tree.turnId)?.body || tree.turnId;
    return (chatRuntimeNames[tree.label] || 'Synthesis') + ' / ' + prompt.slice(0, 48);
  },
  openTerminal: terminalDrawer.openProjectTerminal,
  request, toast,
  addToDraft: context => addDraftContext(context),
  askNote: (info, accept) => confirmAction('Comment on element', [info.tag + (info.name ? ' “' + info.name + '”' : ''), info.selector, info.url].filter(Boolean).join('\n'), true, accept, { confirmLabel: 'Add to message' }),
});
// Views that the user's MCP servers provide for their tools, shown under the tool call.
const mcpApps = installMcpApps({
  request, child,
  openLink: url => window.open(url, '_blank', 'noopener'),
  onMessage: text => { appendToDraft(text); toast('The app suggested a message. Review it, then send.'); },
  theme: () => matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
});
// Side chats: ask about part of a reply in a drawer without adding to the conversation.
const sideChats = installSideChats({
  drawer: $('sideChatDrawer'), title: $('sideChatTitle'), quote: $('sideChatQuote'), list: $('sideChatMessages'), form: $('sideChatForm'), input: $('sideChatInput'),
  sendButton: $('sideChatSend'), bringBackButton: $('sideChatBringBack'), openButton: $('sideChatOpen'), closeButton: $('sideChatClose'),
  child, renderMarkdown: text => renderMarkdown(text), getState: () => state, isBusy: id => roomBusy(id), toast,
  send: (chat, body) => runPromptRequest(chat.id, `/api/conversations/${encodeURIComponent(chat.id)}/messages`, {
    body, mode: 'ask', runtimeId: chat.preferredRuntimeId || resolvedRuntime()?.id, model: chat.preferredModel || '', effort: '', webSearch: false,
  }, { working: Boolean(chat.project), label: 'Side chat…' }),
  bringBack: (chat, text) => {
    if (room()?.id !== chat.parentId) setRoom(chat.parentId);
    if (currentMode !== 'ask' && currentMode !== 'discuss') { currentMode = 'ask'; renderModes(); }
    setComposerQuotes([...composerQuotes, text]);
    toast('Added the side chat’s answer to your message.');
    $('draft').focus();
  },
  openChat: id => setRoom(id),
});
async function startSideChat(text, messageId) {
  const selected = room();
  if (!selected || selected.draft || selected.archivedAt || !messageId) return;
  if (selected.parentId) { toast('Start side chats from the main conversation.'); return; }
  try {
    const result = await request(`/api/conversations/${encodeURIComponent(selected.id)}/side-chats`, { method: 'POST', body: JSON.stringify({ messageId, quote: text, runtimeId: resolvedRuntime()?.id, model: chatModel() }) });
    state = result.state;
    render();
    sideChats.open(result.conversation.id);
  } catch (error) { toast(error.message); }
}
setSideChatHandler(startSideChat);
function renderParentBanner(selected) {
  const parent = selected?.parentId && state.conversations.find(item => item.id === selected.parentId);
  $('parentChatBanner').hidden = !parent;
  if (!parent) return;
  const kind = selected.subagent ? `${chatRuntimeNames[selected.subagent.runtimeId] || 'Subagent'} subagent chat` : 'Side chat';
  $('parentChatText').textContent = `${kind} from “${parent.title}”. Continue it here; the main chat is not changed.`;
  $('parentChatBack').onclick = () => setRoom(parent.id);
}
// Links under a message to the side chats and subagent chats that came from it.
function renderChildLinks(parent, chats) {
  if (!chats.length) return;
  const row = child(parent, 'div', 'child-chat-links');
  for (const chat of chats) {
    const link = child(row, 'button', 'child-chat-link', chat.sideChat ? 'Side chat: ' + chat.sideChat.quote.replace(/\s+/g, ' ').slice(0, 60) : chat.title);
    link.type = 'button';
    link.title = chat.sideChat ? 'Open this side chat' : 'Open this subagent’s chat to read or continue it';
    link.onclick = () => chat.sideChat ? sideChats.open(chat.id) : setRoom(chat.id);
  }
}
const pullRequests = installPullRequests({
  panel: $('inspectorPullRequests'),
  child, request, getRoom: () => room(), canSend: (selected, link) => Boolean(pullRequestAgent(selected, link)),
  confirmFeedback: confirmPullRequestFeedback,
  toast,
  watchAgent: (selected, link) => pullRequestWatchAgent(selected, link),
  agentName: id => chatRuntimeNames[id] || id,
  confirm: (title, detail, accept) => confirmAction(title, detail, false, accept, { confirmLabel: 'Merge' }),
  canEdit: selected => Boolean(selected && !selected.archivedAt && projectMode(selected.project) !== 'read'),
});
const pullRequestQueue = installPullRequestQueue({
  body: $('reviewsPageBody'), child, request, toast, timeAgo: value => timeAgo(value),
  openLinked: (conversationId, linkId) => {
    pullRequests.select(conversationId, linkId);
    setRoom(conversationId);
    openWorkspacePanel('prs');
  },
  startWorktree: (project, url) => startPullRequestWorktree(project, url),
});
const workspaceTools = installWorkspaceTools({ request, child, toast, getRoom: () => room() });
const schedulePanel = installSchedulesPanel({ request, child, toast,
  conversations: () => state?.conversations || [], agents: () => chatRuntimes.filter(runtime => runtime.enabled),
});
const memoryPanel = installMemoryPanel({ request, child, toast, conversations: () => state?.conversations || [] });
const channelsSettings = installChannelsSettings({ request, child, toast });
const promptApps = installPromptApps({ request, child, toast, getRoom: () => room(), run: runPromptApp });
const remoteMachines = installRemoteMachines({
  request, child, toast, confirmAction,
  getState: () => state,
  getRoom: () => room(),
  openTerminal: selected => terminalDrawer.openRemoteTerminal(selected),
  // Text in the message box becomes the agent's first task; it is cleared once the terminal opens.
  async startAgent(selected, agent) {
    const draft = $('draft');
    const task = selected.id === room()?.id ? draft.value.trim() : '';
    const terminal = await terminalDrawer.openRemoteTerminal(selected, { agent, ...(task ? { prompt: task } : {}) });
    if (terminal && task && draft.value.trim() === task) { draft.value = ''; saveDraft(); growComposer(); }
  },
  showDiff: (text, title) => openArtifact({ kind: 'text', code: text, title, filename: 'remote-changes.diff' }),
  onFilterChange: () => { navStructureKey = ''; if (state) renderNavigation(); },
});
const pluginPanels = installPluginPanels({
  request, child, toast, confirmAction, activeMessages,
  getRoom: () => room(),
  getState: () => state,
  getAttention: () => latestAttention,
  isRunning: id => Boolean(state?.operations?.some(op => op.conversationId === id)),
  insertDraft(text) {
    const draft = $('draft');
    if (!state || auxiliaryHash() || !room() || draft.disabled) return false;
    draft.value = draft.value.trim() ? `${draft.value.trimEnd()}\n\n${text}` : text;
    saveDraft(); growComposer();
    draft.focus();
    return true;
  },
  openConversation(id) {
    if (!state?.conversations?.some(item => item.id === id && !item.archivedAt)) throw new Error('That conversation is not available.');
    if (auxiliaryHash()) location.hash = '#chat';
    setRoom(id);
    return true;
  },
  registerTab: (...args) => registerInspectorTab(...args),
  unregisterTab: name => unregisterInspectorTab(name),
});
const refreshWorkspaceState = async () => {
  try {
    const next = await request('/api/state');
    state = next;
    syncAttention({ notify: false });
    render();
  } catch {}
};
const openTeammateView = (id, tab = 'chat') => {
  const target = `#teammate/${encodeURIComponent(id)}${tab && tab !== 'chat' ? `/${tab}` : ''}`;
  if (location.hash === target) render();
  else location.hash = target;
};
const teammatesController = installTeammates({
  sidebarList: $('teammateList'),
  addBtn: $('addTeammate'),
  pageRoot: $('teammatePageBody'),
  dialog: $('teammateDialog'),
  request,
  child,
  toast,
  confirmAction,
  getState: () => state,
  getRuntimes: () => chatRuntimes,
  onOpenBrief: () => { location.hash = '#brief'; },
  onOpenTeammate: openTeammateView,
  onOpenConversation: id => {
    location.hash = '#chat';
    setRoom(id);
  },
  onRefreshState: refreshWorkspaceState,
});
const openSpaceView = id => {
  const target = `#space/${encodeURIComponent(id)}`;
  if (location.hash === target) render();
  else location.hash = target;
};
const spacesController = installSpaces({
  sidebarList: $('spaceList'),
  addBtn: $('addSpace'),
  pageRoot: $('spacePageBody'),
  titleEl: $('spacePageTitle'),
  metaEl: $('spacePageMeta'),
  dialog: $('spaceDialog'),
  request,
  child,
  toast,
  confirmAction,
  getState: () => state,
  renderMarkdown,
  onOpenSpace: openSpaceView,
  onOpenTeammate: openTeammateView,
  onRefreshState: refreshWorkspaceState,
});
const agentNetworkController = installAgentNetwork({
  pageRoot: $('agentNetworkPageBody'),
  badge: $('agentNetworkBadge'),
  request,
  child,
  toast,
  confirmAction,
  copyText,
  downloadText,
  getState: () => state,
});
const briefController = installBrief({
  body: $('briefPageBody'),
  badge: $('briefBadge'),
  request,
  child,
  toast,
  getState: () => state,
  getAttention: () => latestAttention,
  onOpenConversation: id => {
    location.hash = '#chat';
    setRoom(id);
  },
  onOpenTeammate: openTeammateView,
  onOpenFolderProposals: folderId => {
    location.hash = workbenchHash(folderId, 'proposals');
  },
  onNewTeammate: prefill => teammatesController.openCreateModal(prefill),
  onNewChat: () => {
    location.hash = '#chat';
    setRoom(DRAFT_ID);
  },
  onRefreshState: refreshWorkspaceState,
});
if (globalThis.convokeBackground) {
  $('backgroundSettings').hidden = false;
  $('stopBackgroundRuntime').onclick = () => confirmAction('Stop the background runtime?', 'This stops active runs and terminals and ends phone sharing.', false, async () => {
    try {
      if (!await globalThis.convokeBackground.stop()) toast('The background runtime is unavailable.');
    } catch (error) { toast(error.message, { tone: 'error' }); }
  }, { confirmLabel: 'Stop and quit' });
}
// The desktop app can attach to an always-on `convoke serve` host instead of this computer's runtime.
if (globalThis.convokeRuntimeHost) {
  $('runtimeHostSettings').hidden = false;
  void globalThis.convokeRuntimeHost.get().then(host => {
    if (!host) return;
    $('runtimeHostBadge').textContent = host.kind === 'remote' ? `Attached to ${host.label}` : 'This computer';
    $('runtimeHostError').hidden = !host.error;
    $('runtimeHostError').textContent = host.error || '';
    $('runtimeHostLocal').hidden = host.kind !== 'remote' && !host.error;
    if (host.kind === 'remote') {
      $('runtimeHostUrl').value = host.url;
      $('runtimeHostLabel').value = host.label;
      // Stopping applies only to this computer's runtime; a server keeps running for other devices.
      $('backgroundSettings').hidden = true;
    }
  }).catch(() => {});
  $('runtimeHostForm').onsubmit = async event => {
    event.preventDefault();
    const button = $('runtimeHostAttach');
    button.disabled = true;
    try {
      const result = await globalThis.convokeRuntimeHost.attach({ url: $('runtimeHostUrl').value, token: $('runtimeHostToken').value, label: $('runtimeHostLabel').value });
      if (!result?.ok) toast(result?.error || 'Could not attach to that host.', { tone: 'error' });
      else { $('runtimeHostToken').value = ''; toast('Attached. Convoke is restarting…'); }
    } catch (error) { toast(error.message, { tone: 'error' }); }
    finally { button.disabled = false; }
  };
  $('runtimeHostLocal').onclick = () => confirmAction('Use this computer?', 'Convoke restarts on this computer’s runtime. Teammates on the server keep running there.', false, async () => {
    const result = await globalThis.convokeRuntimeHost.useLocal().catch(error => ({ ok: false, error: error.message }));
    if (!result?.ok) toast(result?.error || 'Could not switch hosts.', { tone: 'error' });
  }, { confirmLabel: 'Use this computer' });
}
let readingPrefs = { width: 'standard', fontSize: 'medium' };
try {
  readingPrefs = normalizeReadingPrefs(JSON.parse(localStorage.getItem('convoke-reading-prefs') || 'null'));
} catch {}
function applyReadingPrefs() {
  document.documentElement.dataset.readingWidth = readingPrefs.width;
  document.documentElement.dataset.fontSize = readingPrefs.fontSize;
  if ($('readingWidthSelector')) $('readingWidthSelector').value = readingPrefs.width;
  if ($('fontSizeSelector')) $('fontSizeSelector').value = readingPrefs.fontSize;
  const wideToggle = $('toggleWideView');
  if (wideToggle) {
    const label = readingPrefs.width === 'wide' ? 'Standard reading width' : 'Wide reading width';
    wideToggle.setAttribute('aria-pressed', String(readingPrefs.width === 'wide'));
    wideToggle.setAttribute('aria-label', label);
    wideToggle.title = label;
  }
}
applyReadingPrefs();
$('readingWidthSelector')?.addEventListener('change', () => {
  readingPrefs = normalizeReadingPrefs({ ...readingPrefs, width: $('readingWidthSelector').value });
  try { localStorage.setItem('convoke-reading-prefs', JSON.stringify(readingPrefs)); } catch {}
  applyReadingPrefs();
});
$('fontSizeSelector')?.addEventListener('change', () => {
  readingPrefs = normalizeReadingPrefs({ ...readingPrefs, fontSize: $('fontSizeSelector').value });
  try { localStorage.setItem('convoke-reading-prefs', JSON.stringify(readingPrefs)); } catch {}
  applyReadingPrefs();
});
$('toggleWideView')?.addEventListener('click', () => {
  readingPrefs = normalizeReadingPrefs({ ...readingPrefs, width: readingPrefs.width === 'wide' ? 'standard' : 'wide' });
  try { localStorage.setItem('convoke-reading-prefs', JSON.stringify(readingPrefs)); } catch {}
  applyReadingPrefs();
});
let improvingPrompt = false;
// Suggest next prompt: after an agent replies, ask for the likely next user message and show it
// as ghost text in the empty composer. Tab accepts it. Off by default since each one is a request.
let suggestPromptOn = false;
try { suggestPromptOn = localStorage.getItem('convoke-suggest-prompt') === '1'; } catch {}
const promptSuggestions = new Map(); // roomId -> { afterId, text }
const requestedSuggestions = new Set(); // `${roomId}:${afterId}` already asked for
function syncSuggestPromptSetting() {
  if ($('suggestPromptEnabled')) $('suggestPromptEnabled').checked = suggestPromptOn;
  if ($('suggestPromptState')) $('suggestPromptState').textContent = suggestPromptOn ? 'On' : 'Off';
}
syncSuggestPromptSetting();
$('suggestPromptEnabled')?.addEventListener('change', event => {
  suggestPromptOn = event.target.checked;
  try { localStorage.setItem('convoke-suggest-prompt', suggestPromptOn ? '1' : '0'); } catch {}
  syncSuggestPromptSetting();
  syncPromptSuggestion();
});
// The agent reply a suggestion would follow, or null when the composer should stay plain.
function suggestionAnchor() {
  const selected = room();
  if (!suggestPromptOn || !state || !selected || selected.draft || selected.archivedAt || roomBusy(selected.id)) return null;
  if ($('draft').value || composerQuotes.length) return null;
  const last = threadMessages(selected.id).findLast(item => !['info', 'error'].includes(item.kind) && item.senderId !== 'system' && String(item.body || '').trim());
  return last && last.senderId !== 'you' ? { roomId: selected.id, afterId: last.id } : null;
}
function currentSuggestion() {
  const anchor = suggestionAnchor();
  const cached = anchor && promptSuggestions.get(anchor.roomId);
  return cached && cached.afterId === anchor.afterId ? cached.text : '';
}
function syncPromptSuggestion() {
  const input = $('draft');
  if (!input) return;
  const anchor = suggestionAnchor();
  const text = currentSuggestion();
  const base = currentMode === 'discuss' ? 'Message the group…' : 'Message your agent…';
  input.placeholder = text || base;
  document.querySelector('.composer')?.classList.toggle('has-suggestion', Boolean(text));
  if ($('suggestTabHint')) $('suggestTabHint').hidden = !text;
  if (!anchor || text || (freeOnlyEnabled() && !autoRoute())) return;
  const key = `${anchor.roomId}:${anchor.afterId}`;
  if (requestedSuggestions.has(key)) return;
  requestedSuggestions.add(key);
  const runtimeId = resolvedRuntime()?.id || 'auto';
  fetch(`/api/conversations/${encodeURIComponent(anchor.roomId)}/suggest-prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtimeId, ...(freeOnlyEnabled() ? { freeModel: autoRoute().model } : {}) }) })
    .then(res => res.ok ? res.json() : null)
    .then(result => {
      if (!result?.suggestion || result.afterId !== anchor.afterId) return;
      promptSuggestions.set(anchor.roomId, { afterId: anchor.afterId, text: result.suggestion });
      syncPromptSuggestion();
    })
    .catch(() => {}); // A missing suggestion just leaves the normal placeholder.
}
function acceptPromptSuggestion() {
  const text = currentSuggestion();
  if (!text) return false;
  const input = $('draft');
  input.value = text;
  input.setSelectionRange(text.length, text.length);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
let state = null;
let currentRoomId = localStorage.getItem('teammates-room') || 'new';
let currentMode = 'ask';
// Compare and Discuss both send to a chosen list of agents, each with its own model.
const multiAgent = () => currentMode === 'compare' || currentMode === 'discuss';
const andList = names => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
const MENTION_ALIASES = { codex: 'codex', claude: 'claude', 'cursor-agent': 'cursor', antigravity: 'antigravity', 'opencode-go': 'opencode-go', 'opencode-zen': 'opencode-zen', openrouter: 'openrouter' };
// Each OpenCode model provider is its own agent, run through the OpenCode CLI.
const OPENCODE_AGENTS = ['opencode-go', 'opencode-zen', 'openrouter'];
// Concurrency is tracked per conversation so other chats and New Chat remain usable while an agent replies.
const activeRuns = new Map();
const messageQueues = new Map();
const composerReplyTo = new Map();
// Attention inbox & desktop notification state (initialized before top-level bootstrap).
const isDesktopApp = Boolean(globalThis.convokeNotifications?.supported);
let notificationPrefs = normalizeNotificationPrefs(null, { isDesktop: isDesktopApp });
try {
  notificationPrefs = normalizeNotificationPrefs(JSON.parse(localStorage.getItem('convoke-notification-prefs') || 'null'), { isDesktop: isDesktopApp });
} catch {}
function readStoredAttention() {
  try {
    return normalizeAttentionInbox({
      dismissed: JSON.parse(localStorage.getItem('convoke-attention-dismissed') || '[]'),
      finished: JSON.parse(localStorage.getItem('convoke-attention-finished') || '[]'),
    });
  } catch {
    return normalizeAttentionInbox(null);
  }
}
const storedAttention = readStoredAttention();
const dismissedAttention = new Set(storedAttention.dismissed);
const finishedRooms = new Map(storedAttention.finished.map(entry => [entry.conversationId, entry]));
let attentionSavedStamp = '';
let attentionSaveTimer = 0;
const notifiedAttentionKeys = new Set();
let attentionSeeded = false;
let prevOperationsSnapshot = [];
let inboxFilter = 'all';
let latestAttention = { items: [], runningCount: 0, counts: { total: 0, approval: 0, issue: 0, finished: 0 }, byRoom: {} };
let mentionController = null;
let threadFindOpen = false;
let threadFindQuery = '';
let threadFindMarks = [];
let threadFindIndex = -1;
const roomOperation = (id = room()?.id) => id && id !== DRAFT_ID ? state?.operations?.find(operation => operation.conversationId === id) : null;
const roomBusy = (id = room()?.id) => Boolean(id && id !== DRAFT_ID && (activeRuns.has(id) || roomOperation(id)));
const anyRunning = () => activeRuns.size > 0 || Boolean(state?.operations?.length);
const hasComposerContent = () => $('draft').value.trim().length > 0 || composerFiles.some(file => file.status === 'ready') || composerQuotes.length > 0;
// A running discussion keeps the composer open: a new message joins the chat the agents are reading.
const canInterject = (id = room()?.id) => roomBusy(id) && currentMode === 'discuss' && Boolean(roomOperation(id)?.mode === 'discuss' && roomOperation(id)?.accepting);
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
  const auxiliary = auxiliaryHash();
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
let livePreviewWiden = false;
function applyRightWidth(width = Math.max(layoutPrefs.rightWidth, previewWiden ? PREVIEW_WIDTH : 0, livePreviewWiden && inspectorTab === 'live' ? 720 : 0)) {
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
  livePreviewWiden = false;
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
  apply: width => { previewWiden = false; livePreviewWiden = false; layoutPrefs.rightWidth = applyRightWidth(width); },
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
// Right panel views: workspace summary, project tasks, or the project folder's uncommitted Git changes.
const PLUGIN_TAB = /^plugin:[a-z][a-z0-9-]{1,39}:[a-z][a-z0-9-]{0,39}$/;
let preferredInspectorTab = ['workspace', 'tasks', 'research', 'diff', 'files'].includes(localStorage.getItem('convoke-inspector-tab')) || PLUGIN_TAB.test(localStorage.getItem('convoke-inspector-tab') || '')
  ? localStorage.getItem('convoke-inspector-tab')
  : 'workspace';
let inspectorTab = 'workspace';
let diffProject = null;
let diffKey = '';
let diffGeneration = 0;
let diffPoll = null;
const DIFF_POLL_MS = 5000;
let researchDiffSha = '';
let researchDiffText = '';
let researchDiffLoading = false;
let researchDirection = 'lower';
let researchFinalizeMode = 'squash';
// The Preview tab exists only while an HTML or SVG code block is open in it.
const INSPECTOR_TABS = {
  workspace: ['inspectorTabWorkspace', 'inspectorWorkspace'],
  tasks: ['inspectorTabTasks', 'inspectorTasks'],
  research: ['inspectorTabResearch', 'inspectorResearch'],
  diff: ['inspectorTabDiff', 'inspectorDiff'],
  files: ['inspectorTabFiles', 'inspectorFiles'],
  preview: ['inspectorTabPreview', 'inspectorPreview'],
  live: ['inspectorTabLive', 'inspectorLive'],
  prs: ['inspectorTabPullRequests', 'inspectorPullRequests'],
};
const inspectorTabs = () => Object.keys(INSPECTOR_TABS).filter(tab => !$(INSPECTOR_TABS[tab][0]).hidden);
function currentResearchAvailable() {
  return Boolean(room()?.research);
}
function renderInspectorTabs(diffAvailable, expanded, liveAvailable, tasksAvailable = currentTasksAvailable(), researchAvailable = currentResearchAvailable()) {
  const diffTab = $('inspectorTabDiff');
  const filesTab = $('inspectorTabFiles');
  const filesAvailable = diffProject?.single === true && Boolean(!room()?.draft && !parseWslFolder(room()?.project?.path));
  const tasksTab = $('inspectorTabTasks');
  const researchTab = $('inspectorTabResearch');
  const liveTab = $('inspectorTabLive');
  const prTab = $('inspectorTabPullRequests');
  const prsAvailable = Boolean(room()?.pullRequests?.length);
  const moveFocus = expanded && (
    (!diffAvailable && (diffTab === document.activeElement || $('inspectorDiff').contains(document.activeElement))) ||
    (!filesAvailable && (filesTab === document.activeElement || $('inspectorFiles').contains(document.activeElement))) ||
    (!tasksAvailable && (tasksTab === document.activeElement || $('inspectorTasks').contains(document.activeElement))) ||
    (!researchAvailable && (researchTab === document.activeElement || $('inspectorResearch').contains(document.activeElement))) ||
    (!liveAvailable && (liveTab === document.activeElement || $('inspectorLive').contains(document.activeElement))) ||
    (!prsAvailable && (prTab === document.activeElement || $('inspectorPullRequests').contains(document.activeElement)))
  );
  diffTab.hidden = !diffAvailable;
  filesTab.hidden = !filesAvailable;
  tasksTab.hidden = !tasksAvailable;
  researchTab.hidden = !researchAvailable;
  liveTab.hidden = !liveAvailable;
  prTab.hidden = !prsAvailable;
  const sticky = ['preview', 'live', 'prs'].includes(inspectorTab) || PLUGIN_TAB.test(inspectorTab);
  if (!INSPECTOR_TABS[inspectorTab] || !sticky || $(INSPECTOR_TABS[inspectorTab][0]).hidden) {
    if (preferredInspectorTab === 'research' && researchAvailable) inspectorTab = 'research';
    else if (preferredInspectorTab === 'diff' && diffAvailable) inspectorTab = 'diff';
    else if (preferredInspectorTab === 'files' && filesAvailable) inspectorTab = 'files';
    else if (preferredInspectorTab === 'tasks' && tasksAvailable) inspectorTab = 'tasks';
    else if (PLUGIN_TAB.test(preferredInspectorTab) && INSPECTOR_TABS[preferredInspectorTab]) inspectorTab = preferredInspectorTab;
    else inspectorTab = 'workspace';
  }
  pluginTabShow.get(inspectorTab)?.();
  for (const [name, [id, view]] of Object.entries(INSPECTOR_TABS)) {
    const active = inspectorTab === name;
    $(id).setAttribute('aria-selected', String(active));
    $(id).tabIndex = active ? 0 : -1;
    $(view).hidden = !active;
  }
  if (moveFocus) $('inspectorTabWorkspace').focus();
}
function setInspectorTab(tab) {
  if (!inspectorTabs().includes(tab)) return;
  inspectorTab = tab;
  pluginTabShow.get(tab)?.();
  livePreviewWiden = tab === 'live';
  if (!['preview', 'live', 'prs'].includes(tab)) {
    preferredInspectorTab = tab;
    localStorage.setItem('convoke-inspector-tab', tab);
  }
  diffKey = '';
  syncDiff();
  applyRightWidth();
  if (tab === 'tasks') renderTasksInspectorView();
  if (tab === 'research') renderResearchViews();
}
function bindInspectorTab(name) {
  const [id] = INSPECTOR_TABS[name];
  $(id).onclick = () => setInspectorTab(name);
  $(id).addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const tabs = inspectorTabs();
    if (tabs.length < 2) return;
    const next = tabs[(tabs.indexOf(inspectorTab) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    setInspectorTab(next);
    $(INSPECTOR_TABS[next][0]).focus();
  });
}
for (const name of Object.keys(INSPECTOR_TABS)) bindInspectorTab(name);
// Plugin panels add and remove their own tabs; `onShow` loads a panel the first time it opens.
const pluginTabShow = new Map();
function registerInspectorTab(name, tabId, viewId, onShow) {
  if (!PLUGIN_TAB.test(name)) return;
  INSPECTOR_TABS[name] = [tabId, viewId];
  pluginTabShow.set(name, onShow);
  bindInspectorTab(name);
  if (state) syncDiff();
}
function unregisterInspectorTab(name) {
  delete INSPECTOR_TABS[name];
  pluginTabShow.delete(name);
  if (inspectorTab === name) inspectorTab = 'workspace';
  if (state) syncDiff();
}
// Artifact preview: a sandboxed frame renders HTML/SVG; text attachments open in code view.
let artifact = null;
let artifactFrame = null;
const ARTIFACT_EXTENSIONS = { html: 'html', svg: 'svg', text: 'txt', react: 'jsx' };
const PREVIEW_TAILWIND_KEY = 'convoke-preview-tailwind';
let reactBuild = 0;
function artifactTitle(code, kind, explicitTitle) {
  if (explicitTitle) return explicitTitle;
  if (kind === 'react') {
    const name = code.match(/export\s+default\s+(?:function|class)\s+([A-Z][\w$]*)/)?.[1] || code.match(/export\s+default\s+([A-Z][\w$]*)\s*;?\s*$/m)?.[1] || (/\bfunction\s+App\b|\b(?:const|let)\s+App\s*=/.test(code) ? 'App' : '');
    return name ? `${name} component` : 'React component';
  }
  const title = kind === 'html' && code.match(/<title[^>]*>([^<]{1,120})<\/title>/i)?.[1]?.trim();
  return title || (kind === 'svg' ? 'SVG image' : kind === 'text' ? 'Text file' : 'HTML page');
}
function previewTailwind() { try { return localStorage.getItem(PREVIEW_TAILWIND_KEY) === '1'; } catch { return false; } }
// React previews compile on the local server first; the frame then runs the built page.
async function buildReactPreview(body, current) {
  const build = ++reactBuild;
  const status = child(body, 'p', 'preview-status', 'Building preview…');
  status.setAttribute('role', 'status');
  try {
    const result = await request('/api/artifacts/react', { method: 'POST', body: JSON.stringify({ code: current.code, language: current.language || 'jsx', tailwind: previewTailwind() }) });
    if (build !== reactBuild || artifact !== current || current.showCode) return;
    current.html = result.html;
    const missing = Array.isArray(result.missing) ? result.missing : [];
    $('previewMissing').hidden = !missing.length;
    $('previewMissing').textContent = missing.length ? `Not included in the preview, shown as outlined placeholders: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''}.` : '';
    status.remove();
    mountArtifactFrame(body);
  } catch (error) {
    if (build !== reactBuild || artifact !== current) return;
    status.className = 'preview-status preview-error';
    status.setAttribute('role', 'alert');
    status.textContent = error.message;
  }
}
function mountArtifactFrame(body) {
  const frame = child(body, 'iframe', 'preview-frame');
  frame.title = artifact.title;
  frame.setAttribute('sandbox', 'allow-scripts allow-modals');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.src = '/artifact-frame';
  artifactFrame = frame;
}
function renderArtifact() {
  const body = $('previewBody');
  body.replaceChildren();
  artifactFrame = null;
  reactBuild++;
  $('previewMissing').hidden = true;
  $('previewTailwind').hidden = artifact?.kind !== 'react' || Boolean(artifact?.showCode);
  if (!artifact) return;
  const isText = artifact.kind === 'text';
  const modeSwitch = document.querySelector('.preview-mode');
  if (modeSwitch) modeSwitch.hidden = isText;
  $('previewTitle').textContent = artifact.title;
  $('previewShowRender').setAttribute('aria-pressed', String(!artifact.showCode));
  $('previewShowCode').setAttribute('aria-pressed', String(artifact.showCode));
  $('previewReload').hidden = isText || artifact.showCode;
  $('previewTailwind').setAttribute('aria-pressed', String(previewTailwind()));
  if (isText || artifact.showCode) {
    const pre = child(body, 'pre', 'preview-code');
    child(pre, 'code', '', artifact.code);
    return;
  }
  if (artifact.kind === 'react') { void buildReactPreview(body, artifact); return; }
  mountArtifactFrame(body);
}
window.addEventListener('message', event => {
  if (!artifact || !artifactFrame || event.source !== artifactFrame.contentWindow || !event.data?.convokeArtifactReady) return;
  // The frame has an opaque origin, so '*' is the only target that reaches it.
  artifactFrame.contentWindow.postMessage({ html: artifact.kind === 'react' ? artifact.html : artifactDocument(artifact.kind, artifact.code) }, '*');
});
function openArtifact({ kind, code, title, filename, language }) {
  artifact = { kind, code, language: language || '', title: artifactTitle(code, kind, title), filename: filename || '', showCode: kind === 'text' };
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
  const modeSwitch = document.querySelector('.preview-mode');
  if (modeSwitch) modeSwitch.hidden = false;
  if (inspectorTab === 'preview') syncDiff();
  previewWiden = false;
  applyRightWidth();
}
$('previewShowRender').onclick = () => { if (artifact && artifact.kind !== 'text') { artifact.showCode = false; renderArtifact(); } };
$('previewShowCode').onclick = () => { if (artifact) { artifact.showCode = true; renderArtifact(); } };
$('previewReload').onclick = () => renderArtifact();
$('previewTailwind').onclick = () => {
  try { localStorage.setItem(PREVIEW_TAILWIND_KEY, previewTailwind() ? '0' : '1'); } catch {}
  renderArtifact();
};
$('previewClose').onclick = closeArtifact;
$('previewCopy').onclick = async () => { if (artifact) toast(await copyText(artifact.code) ? 'Copied.' : 'Could not copy.'); };
$('previewDownload').onclick = () => {
  if (!artifact) return;
  const name = artifact.filename || ((artifact.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'preview') + `.${ARTIFACT_EXTENSIONS[artifact.kind] || 'txt'}`);
  downloadText(name, artifact.code, artifact.kind === 'svg' ? 'image/svg+xml' : artifact.kind === 'html' ? 'text/html' : artifact.kind === 'react' ? 'text/javascript' : 'text/plain');
};
$('refreshDiff').onclick = () => loadDiff();
function inspectorOpen() {
  return Boolean(state) && $('toggleInfo').getAttribute('aria-expanded') === 'true' && !auxiliaryHash();
}
function diffVisible() {
  return inspectorTab === 'diff' && inspectorOpen();
}
function openWorkspacePanel(tab) {
  if (tab === 'diff' || tab === 'files' || tab === 'workspace') {
    preferredInspectorTab = tab;
    localStorage.setItem('convoke-inspector-tab', tab);
  }
  if (!inspectorOpen()) {
    if (inDraftView()) draftPanels.right = true;
    else {
      layoutPrefs.rightCollapsed = false;
      rightOverlayOpen = true;
    }
    renderPanels();
  }
  if (!inspectorTabs().includes(tab)) inspectorTab = tab;
  setInspectorTab(tab);
}
function pullRequestAgent(selected, link) {
  if (!selected || selected.archivedAt || selected.project?.path !== link.projectPath || roomBusy(selected.id)) return null;
  const candidate = selected.worktrees?.find(tree => tree.id === link.candidateId && tree.source === link.projectPath);
  if (link.candidateId && !candidate) return null;
  const eligible = chatRuntimes.filter(runtime => runtime.enabled && PROJECT_AGENTS.includes(runtime.id));
  return eligible.find(runtime => runtime.id === candidate?.runtimeId)?.id
    || eligible.find(runtime => runtime.id === resolvedRuntime()?.id)?.id
    || eligible[0]?.id;
}
// The agent a watched PR wakes: the one that built the candidate, else the chat's current pick.
function pullRequestWatchAgent(selected, link) {
  if (!selected || selected.archivedAt || selected.project?.path !== link.projectPath) return null;
  const candidate = selected.worktrees?.find(tree => tree.id === link.candidateId && tree.source === link.projectPath);
  if (link.candidateId && !candidate) return null;
  const eligible = chatRuntimes.filter(runtime => runtime.enabled && PROJECT_AGENTS.includes(runtime.id));
  return eligible.find(runtime => runtime.id === candidate?.runtimeId)?.id
    || eligible.find(runtime => runtime.id === resolvedRuntime()?.id)?.id
    || eligible[0]?.id || null;
}
function confirmPullRequestFeedback(link, prompt) {
  const selected = room();
  const runtimeId = pullRequestAgent(selected, link);
  if (!runtimeId || $('reviewDialog').open) return;
  const name = chatRuntimeNames[runtimeId] || runtimeId;
  confirmAction('Send pull request feedback', `Send to ${name} in ${link.branch}. Review the context below before sending.`, true, body => {
    if (room()?.id !== selected.id || pullRequestAgent(room(), link) !== runtimeId) return toast('The pull request conversation is no longer ready to send.');
    void runPromptRequest(selected.id, `/api/conversations/${encodeURIComponent(selected.id)}/messages`,
      { body, mode: 'ask', runtimeId, reviewPullRequest: link.id },
      { working: true, label: `${name} is reviewing pull request feedback…` });
  }, { initialValue: prompt, inputLabel: 'Agent message', confirmLabel: `Send to ${name}` });
}
// Reloads when the conversation, its folder, or its running state changes, and polls while agents work.
function syncDiff() {
  const expanded = inspectorOpen();
  const selected = state ? room() : null;
  const folder = selected?.project?.path;
  const running = Boolean(folder && state.operations?.some(operation => operation.conversationId === selected.id));
  if (!folder || diffProject?.path !== folder) diffProject = null;
  if (expanded && folder && (diffProject?.id !== selected.id || diffProject.running !== running)) {
    const check = { id: selected.id, path: folder, running, repo: diffProject?.path === folder && diffProject.repo,
      single: diffProject?.path === folder && diffProject.single };
    diffProject = check;
    request('/api/project/git-status', { method: 'POST', body: JSON.stringify({ path: folder }) }).catch(() => null).then(result => {
      if (diffProject !== check) return;
      check.repo = result?.repo === true || result?.multi === true;
      check.single = result?.repo === true;
      syncDiff();
    });
  }
  const repo = diffProject?.repo === true;
  const live = projectPreview.enabled && repo && !selected?.draft && !selected?.archivedAt;
  const wasLive = inspectorTab === 'live';
  renderInspectorTabs(repo, expanded, live);
  projectPreview.sync(expanded && inspectorTab === 'live' ? selected : null);
  pullRequests.sync(expanded && inspectorTab === 'prs' ? selected : null);
  workspaceFiles.sync(expanded && inspectorTab === 'files' ? selected : null, selected && selectedTrees.get(selected.id));
  if (wasLive && inspectorTab !== 'live') applyRightWidth();
  const visible = expanded && inspectorTab === 'diff';
  if (visible && running && !diffPoll) diffPoll = setInterval(() => loadDiff({ quiet: true }), DIFF_POLL_MS);
  if ((!visible || !running) && diffPoll) { clearInterval(diffPoll); diffPoll = null; }
  if (!visible) { diffKey = ''; return; }
  if (!selected.worktrees?.some(tree => tree.id === selectedTrees.get(selected.id) && tree.source === folder)) selectedTrees.delete(selected.id);
  const key = JSON.stringify([selected.id, selected.project.access, selected.worktrees?.length, folder, running]);
  if (key === diffKey) return;
  diffKey = key;
  loadDiff();
}
function diffMessage(text) {
  $('diffSummary').textContent = '';
  const body = $('diffBody'); body.replaceChildren();
  child(body, 'p', 'project-empty diff-empty', text);
}
const selectedTrees = new Map();
const diffSelections = new Map();
function reviewUrl(id, treeId) {
  return '/api/conversations/' + encodeURIComponent(id) + '/diff' + (treeId ? '?candidate=' + encodeURIComponent(treeId) : '');
}
async function loadDiff({ quiet = false } = {}) {
  if (!diffVisible()) return;
  const selected = room();
  const folder = selected?.project?.path;
  if (!folder || folder !== diffProject?.path || selected.id !== diffProject.id) return;
  const generation = ++diffGeneration;
  const shownFor = JSON.stringify([selected.id, folder]);
  const treeId = selectedTrees.get(selected.id);
  let selection = diffSelections.get(selected.id) || { source: 'working' };
  if (selection.source === 'turn' && !state.messages.some(message => message.id === selection.revision && message.workspaceChanges)) {
    diffSelections.delete(selected.id);
    selection = { source: 'working' };
  }
  const isCurrent = () => generation === diffGeneration && diffVisible() && room()?.id === selected.id && room()?.project?.path === folder;
  $('refreshDiff').disabled = false;
  if (selected.draft) return diffMessage('Send the first message to see changes in this folder.');
  if (!quiet) {
    $('refreshDiff').disabled = true;
    if (diffShownFor !== shownFor) { diffShownFor = null; diffMessage('Reading changes…'); }
  }
  try {
    const query = new URLSearchParams({ source: selection.source });
    if (treeId) query.set('candidate', treeId);
    if (selection.revision) query.set('revision', selection.revision);
    const result = await request(reviewUrl(selected.id) + '?' + query);
    if (!isCurrent()) return;
    if (!result.repo && !treeId) {
      diffProject = { ...diffProject, repo: false };
      diffShownFor = null;
      syncDiff();
      return;
    }
    renderDiff(result);
    diffShownFor = shownFor;
  } catch (error) {
    if (isCurrent()) { diffShownFor = null; diffMessage(error.message); }
  } finally {
    if (generation === diffGeneration) $('refreshDiff').disabled = false;
  }
}
function setDiffSelection(id, source, revision) {
  diffSelections.set(id, { source, revision });
  void loadDiff();
}
function renderDiffSources(result, conversation) {
  const controls = $('diffSources');
  const active = diffSelections.get(conversation.id);
  const key = JSON.stringify([conversation.id, active, result.turns, result.commits, result.branchBase]);
  if (controls.dataset.key === key) return;
  controls.dataset.key = key;
  controls.replaceChildren();
  const add = (options, label, value, change, disabled = false) => {
    const picker = child(controls, 'select', 'review-target');
    picker.setAttribute('aria-label', label);
    picker.replaceChildren(...options.map(item => new Option(item.label, item.id)));
    picker.value = value;
    picker.disabled = disabled;
    picker.onchange = () => change(picker.value);
    return picker;
  };
  const choices = [{ id: 'working', label: 'Uncommitted' }];
  if (result.turns?.length) choices.push({ id: 'turn', label: 'Turn changes' });
  if (result.branchBase) choices.push({ id: 'branch', label: 'Branch changes' });
  if (result.commits?.length) choices.push({ id: 'commit', label: 'Commits' });
  const source = active?.source || 'working';
  if (choices.length > 1) {
    add(choices, 'Diff source', source, next =>
      setDiffSelection(conversation.id, next, next === 'turn' ? result.turns.at(-1)?.id : next === 'commit' ? result.commits[0]?.id : undefined));
  }
  if (source === 'turn') add([...result.turns].reverse(), 'Turn', active?.revision, id => setDiffSelection(conversation.id, source, id));
  if (source === 'commit') {
    const commits = result.commits.map(item => ({ ...item, label: item.id.slice(0, 8) + ' · ' + item.label }));
    add(commits, 'Commit', active?.revision, id => setDiffSelection(conversation.id, source, id));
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
function confirmAction(title, detail, input, accept, { commit = false, optional = false, confirmLabel = 'Confirm', initialValue = '', inputLabel = commit ? 'Commit message' : 'Comment' } = {}) {
  const dialog = $('reviewDialog');
  const field = $('reviewInput');
  $('reviewTitle').textContent = title;
  $('reviewDetail').textContent = detail;
  $('reviewField').hidden = !input;
  $('reviewInputLabel').textContent = inputLabel;
  $('reviewConfirm').textContent = confirmLabel;
  field.value = initialValue;
  field.rows = initialValue ? 12 : 4;
  field.placeholder = commit ? 'Leave blank to generate a message' : optional ? 'Optional' : '';
  dialog.returnValue = '';
  dialog.onclose = () => {
    if (dialog.open) return;
    dialog.onclose = null;
    const text = field.value.trim();
    if (dialog.returnValue === 'accept' && (!input || commit || optional || text)) accept(text);
  };
  dialog.showModal();
  if (input) field.focus();
}
function renderCandidateComparison(body, conversation, group, patches, editable) {
  body.replaceChildren();
  const comparison = child(body, 'div', 'candidate-comparison');
  const toolbar = child(comparison, 'div', 'preview-toolbar');
  const runButton = child(toolbar, 'button', 'secondary-button', 'Verify candidates…');
  runButton.type = 'button';
  runButton.hidden = !editable || group.length < 2;
  const status = child(toolbar, 'span', 'pr-meta');
  status.setAttribute('role', 'status');
  const columns = child(comparison, 'div', 'review-columns');
  const outcomes = new Map();
  patches.forEach((patch, index) => {
    const col = child(columns, 'section', '');
    child(col, 'strong', '', chatRuntimeNames[group[index].label] || group[index].label);
    outcomes.set(group[index].id, child(col, 'div', 'candidate-result'));
    child(col, 'pre', '', patch.patch || 'No changes from base.');
  });
  if (group.length < 2) return;
  const endpoint = `/api/conversations/${encodeURIComponent(conversation.id)}/verification/${encodeURIComponent(group[0].turnId)}`;
  let run, posting = false, poll, revision = 0;
  const shownOutcomes = new Map();
  function show(result) {
    if (!comparison.isConnected) return;
    run = result;
    const running = posting || Boolean(run?.running);
    runButton.disabled = running;
    status.textContent = run ? (running ? 'Running · ' : 'Last run · ') + run.command : running ? 'Starting verification…' : '';
    for (const [id, outcome] of outcomes) {
      const item = run?.results.find(result => result.candidateId === id);
      const key = JSON.stringify(item || { running });
      if (shownOutcomes.get(id) === key) continue;
      shownOutcomes.set(id, key);
      outcome.replaceChildren();
      if (!item) { if (running) child(outcome, 'p', 'pr-meta', 'Waiting for result…'); continue; }
      const code = Number.isInteger(item.code) ? ' · Exit ' + item.code : '';
      child(outcome, 'p', 'pr-meta', item.outcome + code);
      const details = child(outcome, 'details');
      child(details, 'summary', '', 'Command output');
      child(details, 'pre', 'pr-excerpt', item.log || 'No output.');
    }
    clearTimeout(poll);
    if (running) poll = setTimeout(refresh, 1200);
  }
  async function refresh() {
    if (!comparison.isConnected) return;
    const check = ++revision;
    try {
      const result = await request(endpoint);
      if (check === revision) show(result.verification);
    }
    catch (error) { if (!posting && comparison.isConnected) status.textContent = error.message; }
  }
  runButton.onclick = () => confirmAction('Verify candidate worktrees', 'Run the same shell command in each candidate worktree. Each run has a two-minute limit.', true, async command => {
    if (!comparison.isConnected || posting || run?.running) return;
    revision++;
    posting = true;
    show({ command, running: true, results: [] });
    try {
      const result = await request(endpoint, { method: 'POST', body: JSON.stringify({ command }) });
      revision++;
      posting = false;
      show(result.verification);
    } catch (error) {
      posting = false;
      await refresh();
      toast(error.message, { tone: 'error' });
    }
  }, { inputLabel: 'Build or test command', confirmLabel: 'Run in all worktrees', initialValue: run?.command || '' });
  void refresh();
}
function renderDiff(result) {
  const body = $('diffBody');
  if (!result.repo) return diffMessage('This project folder is not a Git repository.');
  const summary = $('diffSummary'); summary.replaceChildren();
  const conversation = room();
  renderDiffSources(result, conversation);
  const id = conversation.id;
  const treeId = selectedTrees.get(id);
  const tree = result.candidates?.find(item => item.id === treeId);
  const busy = roomBusy(id);
  const edits = result.source !== 'working' ? false : Boolean(conversation.project && projectMode(conversation.project) !== 'read');
  const button = (parent, label, callback) => {
    const el = child(parent, 'button', 'secondary-button', label);
    el.type = 'button'; el.disabled = busy;
    el.onclick = callback;
    return el;
  };
  const reviewRequest = (action, file, message) => request(reviewUrl(id, treeId), {
    method: 'POST', body: JSON.stringify({ action, file, message, expectedBranch: result.branch, projectPath: conversation.project.path }),
  });
  const action = async (action, file, message) => {
    try {
      const response = await reviewRequest(action, file, message);
      if (response.pullRequest) {
        const link = response.pullRequest;
        const current = state.conversations.find(item => item.id === id);
        if (current && !current.pullRequests?.some(item => item.id === link.id)) (current.pullRequests ??= []).push(link);
        if (room()?.id === id && inspectorOpen()) {
          pullRequests.select(id, link.id);
          syncDiff();
          setInspectorTab('prs');
        }
        toast(response.message, { actionLabel: 'Copy PR link', onAction: () => navigator.clipboard.writeText(response.message).catch(() => toast(response.message)) });
      } else {
        const linked = ['merge', 'commit', 'commit-push'].includes(action)
          ? (state?.projectTasks || []).find(item => item.conversationId === id && item.status !== 'done')
          : null;
        if (linked) {
          toast(response.message || 'Git action completed.', {
            actionLabel: 'Mark TODO done',
            onAction: () => toggleTaskDone(linked, effectiveTaskStatus(state, linked)),
          });
        } else {
          toast(response.message || 'Git action completed.');
        }
      }
    } catch (error) { toast(error.message); }
    finally { if (room()?.id === id) await loadDiff(); }
  };
  if (result.candidates?.length) {
    const picker = child(summary, 'select', 'review-target');
    picker.setAttribute('aria-label', 'Review worktree');
    picker.add(new Option('Attached project', ''));
    for (const item of result.candidates) {
      const prompt = state.messages.find(message => message.id === item.turnId)?.body || item.turnId;
      picker.add(new Option((chatRuntimeNames[item.label] || 'Synthesis') + ' / ' + prompt.slice(0, 48), item.id));
    }
    picker.value = treeId || '';
    picker.onchange = () => { selectedTrees.set(id, picker.value); setDiffSelection(id, 'working'); };
    if (tree) {
      button(summary, 'Compare diffs', async () => {
        const group = result.candidates.filter(item => item.turnId === tree.turnId);
        try {
          const patches = await Promise.all(group.map(item => request(reviewUrl(id, item.id))));
          if (room()?.id !== id || selectedTrees.get(id) !== treeId) return;
          renderCandidateComparison(body, conversation, group, patches, edits && !conversation.archivedAt);
        } catch (error) { toast(error.message); }
      });
      if (edits && result.patch) button(summary, 'Merge this one', () => confirmAction('Apply candidate changes?', 'Stage the complete candidate diff in the attached project.', false, () => action('merge')));
      if (edits && result.patch) button(summary, 'Save recovery branch', () => confirmAction('Save candidate to a recovery branch?', 'Capture the candidate’s committed and uncommitted changes on a new local branch. You can integrate it into the project later.', false, () => action('recover'), { confirmLabel: 'Save branch' }));
    }
  }
  if (projectPreview.enabled && !conversation.archivedAt) {
    const launch = child(summary, 'button', 'secondary-button', 'Live app');
    launch.type = 'button';
    launch.onclick = () => {
      projectPreview.select(conversation, tree?.id || '');
      setInspectorTab('live');
    };
  }
  if (edits) {
    if (result.files.some(f => f.worktree !== ' ')) button(summary, 'Stage all', () => action('stage-all'));
    if (result.files.some(f => ![' ', '?'].includes(f.index))) {
      button(summary, 'Commit staged', () => confirmAction('Commit staged changes', result.branch, true, msg => action('commit', null, msg), { commit: true, confirmLabel: 'Commit' }));
      if (result.branch) button(summary, 'Commit and push', () => confirmAction('Commit and push staged changes?', 'Publish to origin/' + result.branch + '.', true, msg => action('commit-push', null, msg), { commit: true, confirmLabel: 'Commit and push' }));
    }
    if (result.branch) button(summary, 'Push branch', () => confirmAction('Push branch?', 'Publish local commits to origin/' + result.branch + '.', false, () => action('push')));
    if (result.branch) button(summary, 'Open PR', () => confirmAction('Publish branch and open PR?', 'Publish commits from ' + result.branch + ' to origin and open a GitHub pull request. On the default branch, Convoke publishes a separate review branch.', false, () => action('pr')));
  }
  if (result.branch) child(summary, 'span', 'diff-branch', result.branch).title = result.root || '';
  if (!result.files.length) {
    body.replaceChildren(); child(body, 'p', 'project-empty diff-empty', result.source === 'working' ? 'No uncommitted changes.' : 'No changes in this selection.');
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
    if (edits) {
      const actions = child(details, 'div', 'review-actions');
      if (file.worktree !== ' ') button(actions, 'Stage', () => action('stage', file.path));
      if (![' ', '?'].includes(file.index)) button(actions, 'Unstage', () => action('unstage', file.path));
      button(actions, 'Revert', () => confirmAction('Discard changes?', 'Discard staged and unstaged changes to ' + file.path, false, () => action('revert', file.path)));
    }
    const content = child(details, 'div', 'diff-lines');
    if (!chunk) { child(content, 'div', 'diff-line meta', file.index === '?' ? 'Preview not available.' : 'No text changes.'); continue; }
    const fill = () => {
      if (content.childElementCount) return;
      const fragment = document.createDocumentFragment();
      let before = 0, after = 0;
      for (const line of chunk.lines) {
        if (DIFF_META.test(line)) continue;
        const cls = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith(' ') ? 'context' : 'meta';
        const row = elem('div', `diff-line ${cls}`, line || ' ');
        const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
        if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]); }
        if (['add', 'del', 'context'].includes(cls)) {
          const location = file.path + ':' + (cls === 'del' ? before + ' (removed)' : after);
          if (cls !== 'add') before++;
          if (cls !== 'del') after++;
          if (!conversation.archivedAt) button(row, 'Comment', () => addWorkspaceComment(id, treeId, location, line));
        }
        fragment.append(row);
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
let planUsageLoadedAt = 0;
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
    const name = agent.runtimeId === 'antigravity-cli' ? 'Antigravity CLI' : chatRuntimeNames[agent.runtimeId] || agent.runtimeId;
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
        const status = child(detail, 'small', 'usage-bar-status', ['antigravity-cli', ...OPENCODE_AGENTS].includes(agent.runtimeId) && agent.reason ? agent.reason : agent.stale ? 'Stale' : 'Unavailable');
        status.title = agent.reason || '';
      }
    };
    card.onclick = () => { lastPlanUsageTrigger = card; showDetails(); };
    card.onfocus = showDetails;
    if ($('planUsageDetail').dataset.agent === agent.runtimeId) showDetails();
  }
  renderUsageForecast();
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
      planUsage = result.agents; planUsageLoadedAt = Date.now(); renderPlanUsage(); setUsageLimits(planUsage);
      if (autoRouteEnabled() && !roomBusy()) renderSinglePicker();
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
  if (roomBusy() || room().draft) return;
  try {
    await request(`/api/conversations/${room().id}/sessions?mode=ask`, { method: 'DELETE' });
    renderConversationContext();
    toast('The next Ask will start a new agent session.');
  }
  catch (error) { toast(error.message); }
};

let lastPlanUsageTrigger = null;
function positionPlanUsagePopover() {
  const trigger = lastPlanUsageTrigger?.isConnected ? lastPlanUsageTrigger : $('planUsageCards')?.querySelector('.usage-card');
  positionAnchoredPopover($('planUsage'), trigger, { prefer: 'below', align: 'right', gap: 8 });
}
$('refreshPlanUsage').onclick = () => loadPlanUsage(true);
document.addEventListener('usage-limits-open', event => loadPlanUsage(Boolean(event.detail?.refresh)));
$('planUsage').addEventListener('toggle', event => {
  if (event.newState === 'open') {
    positionPlanUsagePopover();
    loadPlanUsage();
  }
});
window.addEventListener('resize', positionPlanUsagePopover);
// Plan checks can start provider CLIs, so poll only while someone is using the window.
// Replies bring their own fresh limits, and the server caches reads.
const PLAN_USAGE_POLL_MS = 5 * 60000;
const RECENT_INTERACTION_MS = 2 * 60000;
let lastInteractionAt = Date.now();
for (const type of ['pointerdown', 'keydown', 'wheel']) addEventListener(type, () => { lastInteractionAt = Date.now(); }, { capture: true, passive: true });
const windowInUse = () => !document.hidden && (document.hasFocus() || Date.now() - lastInteractionAt < RECENT_INTERACTION_MS);
setInterval(() => { if (windowInUse()) loadPlanUsage(); }, PLAN_USAGE_POLL_MS);
// Polls skipped while the window was in the background are caught up on return.
addEventListener('focus', () => { if (Date.now() - planUsageLoadedAt >= PLAN_USAGE_POLL_MS) loadPlanUsage(); });
// Keep the sidebar's relative times current while nothing else re-renders it.
setInterval(() => { if (state && !document.hidden) renderNavigation(); }, 60000);
const chatRuntimeNames = { codex: 'Codex', claude: 'Claude', 'cursor-agent': 'Cursor', antigravity: 'Antigravity', 'opencode-go': 'OpenCode Go', 'opencode-zen': 'OpenCode Zen', openrouter: 'OpenRouter' };
const COMPANY_ICONS = { codex: 'openai', claude: 'claude', 'cursor-agent': 'cursor', cursor: 'cursor', antigravity: 'gemini', 'antigravity-desktop': 'gemini', gemini: 'gemini', 'opencode-go': 'opencode', 'opencode-zen': 'opencode', openrouter: 'openrouter' };
const agentCompany = id => COMPANY_ICONS[String(id || '').replace(/^(local|model):/, '')] || null;
const THINKING_LABELS = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
// Thinking level chosen in a chat, per agent: { [conversationId]: { [runtimeId]: level } }. Blank uses the Settings default.
let chatEffortSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-chat-efforts')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) chatEffortSelections = saved; } catch {}
// A saved true selects Auto. 'free' constrains Auto to free OpenRouter models.
let autoRouteSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-auto-route')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) autoRouteSelections = saved; } catch {}
// Auto's last route per chat: { [conversationId]: { category, tier, runtimeId, model } }. Short follow-ups keep
// its level of work, and Auto stays on its model unless another is clearly better.
let autoLastRoutes = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-auto-last')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) autoLastRoutes = saved; } catch {}
function rememberAutoRoute(conversationId, routed) {
  if (!conversationId || !routed?.basis) return;
  autoLastRoutes[conversationId] = { ...routed.basis, runtimeId: routed.runtimeId, model: routed.model || '' };
  try { localStorage.setItem('convoke-auto-last', JSON.stringify(autoLastRoutes)); } catch {}
}
// Models that failed under Auto in this session, skipped until their block expires: [{ runtimeId, model, until }].
let autoBlocks = [];
// The preset the current draft routes to, or null when Auto is off. Comparisons pick their own agents.
function freeOnlyEnabled() {
  return currentMode === 'ask' && autoRouteSelections[room()?.id] === 'free';
}
function unavailableRouteMessage() {
  if (!freeOnlyEnabled()) return 'Auto could not find an available model for this message.';
  if (projectApplies()) return 'Free OpenRouter models cannot work in an attached project folder.';
  if (webSearchSelections[room()?.id] === true) return 'Turn off Web search to use a free OpenRouter model.';
  if (composerFiles.some(file => file.attachment?.kind === 'image')) return 'The OpenRouter connection accepts text attachments only.';
  return 'No free OpenRouter model is available. Check enabled models and the daily free request limit in Settings.';
}
function autoRouteEnabled() {
  return Boolean(state && currentMode === 'ask' && (autoRouteSelections[room()?.id] === true || freeOnlyEnabled()));
}
// The same transcript is used for every picker refresh while the user types.
let progressCache;
function routeAuto(conversationId, text, { project = false, webSearch = false, projectPath, freeOnly, hasImages } = {}) {
  const previous = autoLastRoutes[conversationId];
  let stalledTest;
  if (projectPath && previous && THINKING_LEVELS[previous.runtimeId]) {
    if (!progressCache || progressCache.messages !== state.messages || progressCache.conversationId !== conversationId
      || progressCache.projectPath !== projectPath || progressCache.previous !== previous) {
      progressCache = { messages: state.messages, conversationId, projectPath, previous,
        result: stalledProjectTest(threadMessages(conversationId), projectPath, previous) };
    }
    stalledTest = progressCache.result;
  }
  return routeChatAuto({ runtimes: chatRuntimes, catalogs: chatModels, benchmarks: chatBenchmarks, text, project, webSearch, webSearchAgents: WEB_SEARCH_AGENTS, planUsage,
    previous, stalledTest, freeOnly, hasImages, blocked: activeAutoBlocks(autoBlocks) });
}
// Only an explicit opt-in affects routing. By default, the chosen agent can search if it supports it.
function autoRouteOptions() {
  return { project: projectApplies(), projectPath: room()?.project?.path, freeOnly: freeOnlyEnabled(), hasImages: composerFiles.some(file => file.attachment?.kind === 'image'), webSearch: webSearchSelections[room()?.id] === true };
}
function autoRoute() {
  if (!autoRouteEnabled()) return null;
  return routeAuto(room()?.id, $('draft').value, autoRouteOptions());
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
function fillEffortSelect(select, id, prefix = '', chosen = chatEffortSelections[room()?.id]?.[id]) {
  select.replaceChildren();
  const saved = chatRuntimes.find(runtime => runtime.id === id)?.effort;
  const fallback = child(select, 'option', '', prefix + (saved ? `Default (${THINKING_LABELS[saved]})` : 'CLI default')); fallback.value = '';
  fallback.title = saved ? 'Thinking level saved for this agent in Settings.' : 'No level set in Settings, so the CLI picks one.';
  for (const level of THINKING_LEVELS[id] || []) { const option = child(select, 'option', '', prefix + THINKING_LABELS[level]); option.value = level; }
  // Keep "Default" selected rather than its resolved level, so later Settings changes still apply to this chat.
  select.value = chosen && (THINKING_LEVELS[id] || []).includes(chosen) ? chosen : '';
}
let draftDiscussion = {};
const discussionSaves = new Set();
const discussionSettings = (selected = room()) => selected.draft ? draftDiscussion : selected.discussion || {};
const enabledChatIds = () => chatRuntimes.filter(runtime => runtime.enabled).map(runtime => runtime.id);
const initialDiscussionSettings = () => ({ ...(chatRuntimes.length ? { runtimeIds: enabledChatIds() } : {}), webSearch: true });
async function updateDiscussion(selected, patch) {
  const defaults = selected.discussion ? {} : initialDiscussionSettings();
  const { discussion } = await request(`/api/conversations/${selected.id}/discussion`, { method: 'PATCH', body: JSON.stringify({ ...defaults, ...patch }) });
  const saved = state.conversations.find(item => item.id === selected.id);
  if (saved) saved.discussion = discussion;
}
async function saveDiscussionSettings(patch) {
  const selected = room();
  if (selected.draft) {
    draftDiscussion = { ...draftDiscussion, ...patch,
      ...(patch.models ? { models: { ...draftDiscussion.models, ...patch.models } } : {}),
      ...(patch.efforts ? { efforts: { ...draftDiscussion.efforts, ...patch.efforts } } : {}) };
    renderModes(); renderInspector();
    return;
  }
  if (discussionSaves.has(selected.id) || roomBusy(selected.id)) return;
  discussionSaves.add(selected.id);
  renderModes();
  try { await updateDiscussion(selected, patch); }
  catch (error) { toast(error.message, { tone: 'error' }); }
  finally {
    discussionSaves.delete(selected.id);
    if (room()?.id === selected.id) { renderModes(); renderInspector(); }
  }
}
let compareSelections = {};
try { const saved = JSON.parse(localStorage.getItem('teammates-compare-agents')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) compareSelections = saved; } catch {}
let compareModelSelections = {};
let chatModels = {};
let discoveredChatModels = {};
// Artificial Analysis scores for catalog models: { [runtimeId]: { [modelId]: scores } }.
let chatBenchmarks = {}, benchmarkStatus = null;
try { const saved = JSON.parse(localStorage.getItem('convoke-compare-models')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) compareModelSelections = saved; } catch {}
const validModelId = value => typeof value === 'string' && value.length <= 150 && (!value || /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value));
function compareModel(id) {
  const fallback = chatRuntimes.find(runtime => runtime.id === id)?.model ?? '';
  return currentMode === 'discuss' ? discussionSettings().models?.[id] ?? fallback
    : compareModelSelections[room().id]?.[id] ?? room().compareSettings?.models?.[id] ?? fallback;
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
  if (currentMode === 'discuss') return saveDiscussionSettings({ models: { [id]: model } });
  compareModelSelections[room().id] = { ...compareModelSelections[room().id], [id]: model };
  localStorage.setItem('convoke-compare-models', JSON.stringify(compareModelSelections));
  persistCompareSettings();
  renderCompareAgents(); renderInspector();
}
let chatModelDefaults = {};
async function loadChatModels() {
  try {
    const payload = await request('/api/chat/models');
    chatModels = payload.models || {};
    discoveredChatModels = payload.discoveredModels || chatModels;
    chatModelDefaults = payload.defaults || {};
    chatBenchmarks = payload.benchmarks || {};
    benchmarkStatus = payload.benchmarkInfo || null;
    if (state && !roomBusy()) { renderCompareAgents(); renderSinglePicker(); }
    showBenchmarkSettings(benchmarkStatus);
    refreshRuntimeModelsSections();
  }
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
  if (OPENCODE_AGENTS.includes(id)) return configured.source === 'settings' ? `Your default for ${chatRuntimeNames[id]} in Settings (${configured.id}).` : `Convoke's starting model for ${chatRuntimeNames[id]} (${configured.id}). Set your own default in Settings.`;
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
// Web search defaults to on. Store explicit per-chat choices as { [conversationId]: boolean }.
let WEB_SEARCH_AGENTS = ['codex', 'claude'];
let webSearchSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-web-search')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) webSearchSelections = saved; } catch {}
const webSearchOn = () => (currentMode === 'discuss' ? discussionSettings().webSearch : webSearchSelections[room()?.id]) !== false;
// Which agents in the current mode would search: the resolved agent, or every supporting agent in a comparison.
function webSearchTargets() {
  const ids = multiAgent() ? compareAgentIds() : currentMode === 'fusion' ? enabledGroupRuntimes().map(r => r.id) : [resolvedRuntime()?.id].filter(Boolean);
  return { supported: ids.filter(id => WEB_SEARCH_AGENTS.includes(id)), unsupported: ids.filter(id => !WEB_SEARCH_AGENTS.includes(id)) };
}
function renderWebSearchToggle() {
  const toggle = $('webSearchToggle');
  const { supported, unsupported } = webSearchTargets();
  const required = autoRouteEnabled() && webSearchSelections[room()?.id] === true;
  toggle.disabled = roomBusy() || (!supported.length && !required) || (currentMode === 'discuss' && discussionSaves.has(room()?.id));
  toggle.setAttribute('aria-pressed', String(required || (webSearchOn() && supported.length > 0)));
  const skipped = andList(unsupported.map(id => chatRuntimeNames[id]));
  toggle.title = !supported.length
    ? `${skipped || 'This agent'} can't search the web through this connection. Choose Codex, Claude, Cursor SDK, or Antigravity to use web search.`
    : `Let agents search the web and fetch pages in this chat.${skipped ? ` ${skipped} will answer without it.` : ''}`;
  if (required && !supported.length) toggle.title = 'Turn off required Web search to allow models without search.';
}
$('webSearchToggle').onclick = () => {
  const roomId = room()?.id; if (!roomId) return;
  if (currentMode === 'discuss') return saveDiscussionSettings({ webSearch: !webSearchOn() });
  webSearchSelections[roomId] = !webSearchOn();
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
  // Subagent and side chats start on the agent and model that ran them.
  const preferred = state?.conversations?.find(item => item.id === roomId);
  if (preferred?.preferredRuntimeId && !Object.hasOwn(chatRuntimeSelections, roomId) && Object.hasOwn(chatRuntimeNames, preferred.preferredRuntimeId)) {
    chatRuntimeSelections[roomId] = preferred.preferredRuntimeId;
    if (preferred.preferredModel && !chatModelSelections[roomId]) chatModelSelections[roomId] = { [preferred.preferredRuntimeId]: preferred.preferredModel };
  }
  const savedId = chatRuntimeSelections[roomId] ?? legacyChatRuntimeId;
  const id = savedId === 'gemini' ? 'antigravity' : savedId;
  chatRuntimeId = id === 'auto' || Object.hasOwn(chatRuntimeNames, id) ? id : 'auto';
  $('chatRuntime').value = chatRuntimeId;
}
function resolvedRuntime() {
  const routed = autoRoute();
  if (autoRouteEnabled()) return chatRuntimes.find(r => r.id === routed?.runtimeId);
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
function positionAnchoredPopover(popover, trigger, { prefer = 'below', align = 'left', gap = 6, margin = 12 } = {}) {
  if (!popover?.matches(':popover-open')) return;
  const rect = trigger?.getBoundingClientRect?.();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const rawLeft = align === 'right' ? rect.right - width : rect.left;
  const left = Math.max(margin, Math.min(rawLeft, innerWidth - width - margin));
  const spaceAbove = rect.top - margin;
  const spaceBelow = innerHeight - rect.bottom - margin;
  const placeAbove = prefer === 'above'
    ? (height + gap <= spaceAbove || spaceAbove >= spaceBelow)
    : (height + gap > spaceBelow && spaceAbove > spaceBelow);
  const rawTop = placeAbove ? rect.top - height - gap : rect.bottom + gap;
  const top = Math.max(margin, Math.min(rawTop, innerHeight - height - margin));
  popover.style.right = 'auto';
  popover.style.bottom = 'auto';
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
  growFrom(popover, align === 'right' ? rect.right : rect.left, placeAbove ? rect.top : rect.bottom);
}
function syncMenuDividers(menu) {
  if (!menu) return;
  let seenVisibleItem = false;
  let pendingDivider = null;
  for (const el of menu.children) {
    if (el.classList.contains('menu-divider')) {
      el.hidden = true;
      if (seenVisibleItem) pendingDivider = el;
    } else if (!el.hidden) {
      if (pendingDivider) { pendingDivider.hidden = false; pendingDivider = null; }
      seenVisibleItem = true;
    }
  }
}
function positionModelPopover() {
  positionAnchoredPopover($('singleAgentPicker'), $('modelPill'), { prefer: 'above', align: 'right', gap: 10 });
}
function renderModelSlider() {
  const presets = modelPresets();
  const id = resolvedRuntime()?.id;
  const routed = autoRoute();
  const auto = autoRouteEnabled();
  const byCategory = Boolean(routed?.category);
  const selected = auto && !byCategory ? MODEL_PRESETS.findIndex(preset => preset.label === routed?.label)
    : presets.findIndex(preset => preset && preset.runtimeId === id && preset.model === chatModel(id) && preset.effort === chatEffort(id));
  const preset = auto && !byCategory ? routed : presets[selected];
  const label = auto ? [freeOnlyEnabled() ? 'Free only' : 'Auto', byCategory ? routed.label : preset?.label].filter(Boolean).join(' · ') : preset?.label || 'Custom';
  const isBusy = roomBusy();
  const disabled = isBusy || !presets.some(Boolean);
  $('autoRouteToggle').disabled = isBusy || (!auto && !presets.some(Boolean));
  $('autoRouteToggle').setAttribute('aria-pressed', String(auto && !freeOnlyEnabled()));
  $('freeRouteToggle').disabled = isBusy;
  $('freeRouteToggle').setAttribute('aria-pressed', String(freeOnlyEnabled()));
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
  $('modelPresetDescription').textContent = `${id ? chatRuntimeNames[id] + ' · ' + (model ? modelName(id, model) : defaultModelLabel(id)) : 'No enabled agent'}. ${byCategory ? routed.description : `${auto ? 'Auto picks a level for each message from what you write. ' : ''}${preset?.description || 'Choose a preset, or configure your agent and model below.'}`}`;
  $('modelPresetUsage').textContent = !presets.some(Boolean) ? 'No preset available. Check enabled agents and available models in Settings.' : 'Usage and limits depend on the selected provider and model.';
  if (auto && !routed) $('modelPresetDescription').textContent = unavailableRouteMessage();
  [...$('modelSliderStops').children].forEach((button, index) => {
    button.disabled = disabled || !presets[index];
    button.setAttribute('aria-pressed', String(index === selected));
  });
  if ((isBusy || currentMode === 'compare') && $('singleAgentPicker').matches(':popover-open')) $('singleAgentPicker').hidePopover();
  positionModelPopover();
}
function applyModelPreset(index) {
  const preset = modelPresets()[index];
  const roomId = room()?.id;
  if (roomBusy() || !preset || !roomId) { renderModelSlider(); return; }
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
  if (on) autoRouteSelections[roomId] = on; else delete autoRouteSelections[roomId];
  localStorage.setItem('convoke-auto-route', JSON.stringify(autoRouteSelections));
}
$('autoRouteToggle').onclick = () => {
  if (roomBusy()) return;
  setAutoRoute(autoRouteSelections[room()?.id] !== true);
  renderCompareAgents(); renderInspector(); renderPlanUsage();
};
$('freeRouteToggle').onclick = () => {
  if (roomBusy()) return;
  setAutoRoute(freeOnlyEnabled() ? false : 'free');
  renderCompareAgents(); renderInspector(); renderPlanUsage();
};
// Auto follows the draft, so the pill and picker show where the message will go as it is written.
$('draft').addEventListener('input', () => { if (autoRouteEnabled()) renderCompareAgents(); });
MODEL_PRESETS.forEach((preset, index) => {
  const button = child($('modelSliderStops'), 'button', 'model-slider-stop', preset.label);
  button.type = 'button'; button.onclick = () => applyModelPreset(index);
});
$('modelPresetSlider').addEventListener('input', event => applyModelPreset(Number(event.target.value)));
$('modelPresetSlider').addEventListener('click', event => { if ($('singleAgentPicker').dataset.custom === 'true') applyModelPreset(Number(event.target.value)); });
$('singleAgentPicker').addEventListener('toggle', event => {
  $('modelPill')?.setAttribute('aria-expanded', String(event.newState === 'open'));
  if (event.newState === 'open') positionModelPopover();
});
$('modelCustomDetails').addEventListener('toggle', positionModelPopover);
window.addEventListener('resize', positionModelPopover);
function renderSinglePicker() {
  const isBusy = roomBusy();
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
  select.disabled = isBusy || !runtime?.enabled;
  if (select.value !== '__custom__') custom.hidden = true;
  custom.disabled = isBusy;
  // Thinking: per chat and per agent. Cursor encodes it, and speed, in the model ID instead.
  const effortSelect = $('chatEffort');
  const cursorSplit = id === 'cursor-agent' && fillCursorModelSelect(select, model, 'Custom model…');
  const variant = cursorSplit ? cursorVariant(model) : undefined;
  if (cursorSplit) {
    // Hide Thinking when the model has no levels to choose from (e.g. Composer 2.5).
    $('chatEffortField').hidden = !variant || cursorEfforts(variant.base).length < 2;
    fillCursorEffortSelect(effortSelect, variant);
    effortSelect.disabled = isBusy || !runtime?.enabled || cursorEfforts(variant?.base).length < 2;
  } else {
    $('chatEffortField').hidden = !THINKING_LEVELS[id];
    fillEffortSelect(effortSelect, id);
    effortSelect.disabled = isBusy || !runtime?.enabled;
  }
  $('chatFastField').hidden = !variant;
  renderSpeedTabs($('chatSpeedTabs'), variant, isBusy || !runtime?.enabled, saveChatModel);
  const effort = chatEffort(id);
  // The composer shows one pill summarizing the choices; clicking it opens the pickers.
  const pill = $('modelPill');
  $('resetAgentMemory').hidden = !state || room().draft || currentMode !== 'ask' || runtime?.capabilities?.persistentSessions === false;
  $('resetAgentMemory').disabled = isBusy;
  $('chatRuntime').disabled = isBusy;
  $('modelPillText').textContent = runtime?.enabled ? [freeOnlyEnabled() ? 'Free only' : autoRoute() ? 'Auto' : '', chatRuntimeNames[id], model ? modelName(id, model) : defaultModelLabel(id), id !== 'cursor-agent' && effort ? THINKING_LABELS[effort] : ''].filter(Boolean).join(' · ') : freeOnlyEnabled() ? 'Free only unavailable' : 'Choose an agent';
  pill.title = 'Change agent, model, and thinking level for this chat';
  pill.disabled = isBusy;
  pill.classList.toggle('unavailable', !runtime?.enabled || projectBlocked());
  $('chatRuntimeHint').textContent = projectBlocked()
    ? `${chatRuntimeNames[id]} needs a project-capable connection in Settings to work in this folder.`
    : runtime?.enabled
    ? `${autoRoute() || chatRuntimeId === 'auto' ? 'Auto → ' : ''}${chatRuntimeNames[id]} · ${model ? modelName(id, model) : defaultModelLabel(id)}${effort ? ` · ${THINKING_LABELS[effort]} thinking` : ''}${webSearchOn() && WEB_SEARCH_AGENTS.includes(id) ? ' · Web search' : ''}`
    : 'Agent unavailable · check Status / Settings';
  if (runtime?.capabilities && runtime.enabled && !projectBlocked()) $('chatRuntimeHint').textContent += runtime.capabilities.persistentSessions ? ' - Ask remembers this conversation' : ' - Fresh session each reply';
  renderModelSlider();  renderConversationContext();
}
// Ask follows the chosen agent. Group modes show the fullest of the agents in play.
function renderConversationContext() {
  const id = currentMode === 'ask' ? resolvedRuntime()?.id : null;
  const ids = currentMode === 'ask' ? (id ? [id] : []) : currentMode === 'fusion' ? enabledGroupRuntimes().map(r => r.id) : compareAgentIds();
  renderContextMeter($('contextMeter'), { state, roomId: room()?.id, mode: currentMode, ids, focusId: id, names: chatRuntimeNames });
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
let compareWorktrees = false;
function worktreeMode() {
  return Boolean(room()?.project && currentMode !== 'ask' && (currentMode === 'discuss' ? discussionSettings().worktrees : compareWorktrees));
}
function enabledGroupRuntimes() {
  return chatRuntimes.filter(runtime => runtime.enabled && (!worktreeMode() || PROJECT_AGENTS.includes(runtime.id)));
}
function compareAgentIds() {
  if (worktreeMode()) return enabledGroupRuntimes().map(runtime => runtime.id);
  const selected = room();
  const saved = currentMode === 'discuss' ? discussionSettings(selected).runtimeIds : compareSelections[selected.id] ?? selected.compareSettings?.runtimeIds;
  return Array.isArray(saved) ? [...new Set(saved.filter(id => Object.hasOwn(chatRuntimeNames, id)))] : currentMode === 'compare' ? topProviderIds(enabledChatIds()) : enabledChatIds();
}
function changeCompareAgents(ids) {
  if (currentMode === 'discuss') return saveDiscussionSettings({ runtimeIds: ids });
  compareSelections[room().id] = ids;
  localStorage.setItem('teammates-compare-agents', JSON.stringify(compareSelections));
  persistCompareSettings();
  renderModes(); renderInspector();
}
function positionComparePopover(panel) {
  const trigger = panel.parentElement?.querySelector('.compare-agent-tab');
  positionAnchoredPopover(panel, trigger, { prefer: 'above', align: 'left', gap: 8 });
}
window.addEventListener('resize', () => {
  document.querySelectorAll('.compare-agent-options:popover-open').forEach(positionComparePopover);
});
function renderCompareAgents() {
  if (!room()) return;
  const isBusy = roomBusy();
  const comparing = multiAgent();
  const discussing = currentMode === 'discuss';
  const configuring = isBusy || (discussing && discussionSaves.has(room().id));
  $('singleAgentPicker').hidden = currentMode !== 'ask';
  $('modelPill').hidden = currentMode !== 'ask';
  if (currentMode !== 'ask' || isBusy) { try { $('singleAgentPicker').hidePopover(); } catch {} }
  renderSinglePicker();
  $('compareAgentPicker').hidden = !comparing;
  const ids = compareAgentIds();
  const list = $('compareAgentList');
  list.setAttribute('aria-label', discussing ? 'Discuss participants' : 'Agents in this comparison');
  $('compareAddLabel').textContent = discussing ? 'Add participant to Discuss' : 'Add agent to comparison';
  const openPanel = list.querySelector(':popover-open');
  const reopen = comparing && !isBusy && openPanel?.dataset.room === room().id ? openPanel.dataset.agent : null;
  list.replaceChildren();
  for (const id of ids) {
    const runtime = chatRuntimes.find(r => r.id === id);
    const chip = child(list, 'div', `compare-agent-chip${runtime?.enabled ? '' : ' unavailable'}`);
    const model = compareModel(id);
    const tab = child(chip, 'button', 'compare-agent-tab'); tab.type = 'button'; tab.disabled = configuring;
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
    const close = setCloseIcon(child(heading, 'button', 'icon-button'), 14); close.type = 'button';
    close.setAttribute('aria-label', `Close ${chatRuntimeNames[id]} settings`);
    close.onclick = () => { identity.hidePopover(); tab.focus(); };
    const modelLabel = child(identity, 'label', 'compare-model-field');
    child(modelLabel, 'span', 'sr-only', `${chatRuntimeNames[id]} model`);
    const modelSelect = child(modelLabel, 'select', 'compare-model-select');
    modelSelect.dataset.agent = id; modelSelect.setAttribute('aria-label', `${chatRuntimeNames[id]} model`);
    modelSelect.title = { codex: 'Options from the local Codex model catalog, saved settings, and custom model IDs.', antigravity: 'Models supplied by your Antigravity account. Sign in and refresh models in Settings.', claude: 'Claude model aliases, saved settings, and custom model IDs. Availability depends on your account.', 'cursor-agent': 'Premium quota: Grok 4.7, Grok 4.6, Grok 4.5, and Composer 2.5. Available variants are discovered from Cursor CLI. Other models require prepaid credit.', 'opencode-go': 'OpenCode Go models, covered by your Go subscription. Runs through the OpenCode CLI.', 'opencode-zen': 'OpenCode Zen models, billed to your OpenCode balance. Runs through the OpenCode CLI.', openrouter: 'OpenRouter models, using the OpenRouter key connected in OpenCode. Free models end in (free).' }[id];
    if (id === 'cursor-agent' && runtime?.transport === 'native') modelSelect.title = 'Models available to the Cursor SDK account. Availability and billing depend on that account.';
    modelSelect.disabled = configuring || !runtime?.enabled;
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
      effortSelect.disabled = configuring || !runtime?.enabled;
      effortSelect.onchange = () => saveCompareModel(id, composeCursorModel(variant.base, effortSelect.value, variant.fast));
    }
    if (variant) {
      const speed = child(identity, 'div', 'speed-tabs compare-speed-tabs'); speed.setAttribute('role', 'group'); speed.setAttribute('aria-label', 'Cursor speed');
      renderSpeedTabs(speed, variant, configuring || !runtime?.enabled, choice => saveCompareModel(id, choice));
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
      fillEffortSelect(effortSelect, id, 'Thinking: ', discussing ? discussionSettings().efforts?.[id] ?? '' : undefined);
      effortSelect.disabled = configuring || !runtime?.enabled;
      effortSelect.onchange = () => discussing ? saveDiscussionSettings({ efforts: { [id]: effortSelect.value } }) : saveChatEffort(id, effortSelect.value);
    }
    if (id === 'cursor-agent' && runtime?.transport !== 'native') child(identity, 'small', '', 'Premium quota · Grok 4.5–4.7 & Composer 2.5');
    if (!runtime?.enabled) child(identity, 'small', '', 'Unavailable · check Settings');
    const remove = setCloseIcon(child(chip, 'button', 'compare-agent-remove'), 13); remove.type = 'button'; remove.hidden = worktreeMode(); remove.disabled = configuring;
    remove.setAttribute('aria-label', `Remove ${chatRuntimeNames[id]} from ${discussing ? 'Discuss' : 'comparison'}`);
    remove.onclick = () => changeCompareAgents(ids.filter(selected => selected !== id));
    if (reopen === id) {
      identity.style.transition = 'none';
      identity.showPopover(); positionComparePopover(identity);
      requestAnimationFrame(() => { identity.style.transition = ''; });
    }
  }
  const available = enabledGroupRuntimes().filter(r => !ids.includes(r.id));
  const picker = $('compareAddAgent'); picker.replaceChildren();
  const placeholder = child(picker, 'option', '', available.length ? '+ Add agent…' : 'All available agents added'); placeholder.value = '';
  for (const runtime of available) { const option = child(picker, 'option', '', chatRuntimeNames[runtime.id]); option.value = runtime.id; }
  picker.disabled = configuring || !available.length;
  picker.parentElement.hidden = !available.length;
  const missing = ids.some(id => !chatRuntimes.find(r => r.id === id)?.enabled);
  // Only worth noting when another selected agent will search.
  const webSkipped = webSearchOn() && ids.some(id => WEB_SEARCH_AGENTS.includes(id)) ? ids.filter(id => !WEB_SEARCH_AGENTS.includes(id)).map(id => chatRuntimeNames[id]) : [];
  $('compareAgentHint').textContent = worktreeMode() && ids.length < 2 ? 'Enable two agents with project-folder access in Settings to use worktrees.' : missing ? 'Remove unavailable agents or enable them in Settings.' : ids.length < 2 ? discussing ? 'Add at least two agents to start a discussion.' : 'Add at least two agents to compare their answers.' : `${ids.length} agents ${discussing ? 'are in this chat' : 'will respond side by side'}.${webSkipped.length ? ` ${andList(webSkipped)} will answer without web search.` : ''}`;
  $('compareAgentHint').hidden = !missing && ids.length >= 2 && !webSkipped.length;
  renderWebSearchToggle();
  syncSendButton();
  renderPlanUsage();
}
// ─── Parallel Usage Forecasts ───
let quotaCalibration = {};
try {
  const saved = JSON.parse(localStorage.getItem('convoke-quota-calibration') || '{}');
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) quotaCalibration = saved;
} catch {}
let currentUsageForecast = null;

function saveQuotaCalibration() {
  try { localStorage.setItem('convoke-quota-calibration', JSON.stringify(quotaCalibration)); } catch {}
}

function currentHistoryChars() {
  const selected = room();
  if (!selected || selected.draft) return 0;
  return threadMessages(selected.id).reduce((sum, msg) => sum + String(msg.body || '').length, 0);
}

function forecastParticipantsForCurrentMode() {
  if (currentMode === 'fusion') {
    return selectSynthesisForecastParticipants(chatRuntimes, chatModels, {
      worktrees: worktreeMode(),
      projectAgents: PROJECT_AGENTS,
      limit: 3,
    });
  }
  if (currentMode === 'compare' || currentMode === 'discuss') {
    const ids = compareAgentIds().filter(id => chatRuntimes.find(r => r.id === id)?.enabled);
    const participants = ids.map(id => {
      const runtime = chatRuntimes.find(r => r.id === id);
      const selectedModel = currentMode === 'discuss'
        ? (discussionSettings().models?.[id] ?? runtime?.model ?? '')
        : (compareModel(id) || runtime?.model || '');
      const effort = currentMode === 'discuss'
        ? (discussionSettings().efforts?.[id] ?? '')
        : (THINKING_LEVELS[id] ? chatEffort(id) : '');
      return {
        runtimeId: id,
        name: chatRuntimeNames[id] || id,
        model: selectedModel,
        modelLabel: selectedModel ? modelName(id, selectedModel) : defaultModelLabel(id),
        effort,
      };
    });
    return { participants, synthesizerId: null };
  }
  return { participants: [], synthesizerId: null };
}

function computeCurrentForecast() {
  const selected = room();
  if (!state || !selected || selected.archivedAt || currentMode === 'ask') return null;
  const { participants, synthesizerId } = forecastParticipantsForCurrentMode();
  if (participants.length < 2) return null;
  return estimateParallelUsage({
    mode: currentMode,
    participants,
    synthesizerId,
    planUsage,
    tokenAnalytics: state.tokenAnalytics,
    draftText: $('draft')?.value || '',
    attachmentCount: composerFiles.filter(file => file.status === 'ready').length,
    historyChars: currentHistoryChars(),
    worktrees: worktreeMode(),
    webSearch: webSearchOn(),
    calibration: quotaCalibration,
  });
}

function positionUsageForecastPopover() {
  positionAnchoredPopover($('usageForecastPopover'), $('usageForecastTrigger'), { prefer: 'above', align: 'left', gap: 8 });
}

function formatForecastUsd(amount) {
  if (!Number.isFinite(amount) || amount <= 0) return '';
  if (amount < 0.01) return '<$0.01';
  return `~$${amount.toFixed(2)}`;
}

function renderUsageForecastDetail() {
  const detail = $('usageForecastDetail');
  const badge = $('usageForecastBadge');
  const note = $('usageForecastNote');
  if (!detail) return;
  detail.replaceChildren();
  const forecast = currentUsageForecast;
  if (!forecast) {
    badge.textContent = '';
    note.textContent = 'Select at least two agents in Compare, Synthesize, or Discuss to estimate quota impact.';
    return;
  }
  const modeNames = { compare: 'Compare', fusion: 'Synthesize', discuss: 'Discuss' };
  const callsLabel = forecast.mode === 'discuss'
    ? `1–${forecast.maxCalls} replies`
    : `${forecast.totalCalls} call${forecast.totalCalls === 1 ? '' : 's'}`;
  badge.textContent = `${modeNames[forecast.mode] || forecast.mode} · ${callsLabel}`;

  for (const item of forecast.items) {
    const row = child(detail, 'div', `forecast-agent-row forecast-level-${item.level}`);
    const head = child(row, 'div', 'forecast-agent-head');
    const ident = child(head, 'div', 'forecast-agent-ident');
    const company = agentCompany(item.runtimeId);
    if (company) {
      const icon = child(ident, 'img', 'company-icon');
      icon.src = `/icons/${company}.svg`; icon.alt = '';
    }
    child(ident, 'strong', '', item.name);
    const metaParts = [item.modelLabel];
    if (item.effort) metaParts.push(`${item.effort} thinking`);
    if (item.roleNote) metaParts.push(item.roleNote);
    child(ident, 'span', 'forecast-agent-meta', metaParts.join(' · '));
    const badges = child(head, 'div', 'forecast-agent-badges');
    if (item.calls >= 2 && forecast.mode === 'fusion') child(badges, 'span', 'forecast-pill', '2× calls');
    if (item.reason) child(badges, 'span', `forecast-pill is-${item.level}`, item.reason);

    if (item.windows.length) {
      for (const win of item.windows.slice(0, 2)) {
        const winRow = child(row, 'div', 'forecast-window-row');
        const labelRow = child(winRow, 'div', 'usage-bar-heading');
        const deltaText = forecast.mode === 'discuss'
          ? formatForecastRange(win.estimatedMinPercent, win.estimatedMaxPercent)
          : formatForecastPercent(win.estimatedPercent);
        child(labelRow, 'span', 'usage-bar-label', `${win.title}${win.stale ? ' (stale)' : ''}`);
        const valueText = win.currentPercent !== null
          ? `${deltaText} (${Math.round(win.currentPercent)}% → ${Math.round(win.projectedPercent)}%)`
          : `${deltaText} est.`;
        child(labelRow, 'strong', 'usage-bar-value', valueText);

        const bar = child(winRow, 'div', `usage-bar forecast-bar${win.currentPercent === null ? ' usage-bar-unknown' : ''}`);
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-label', `${item.name} ${win.title} projected usage`);
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', '100');
        if (win.currentPercent !== null) {
          bar.setAttribute('aria-valuenow', String(Math.round(win.projectedPercent)));
          const currentFill = child(bar, 'span', `usage-bar-fill${win.currentPercent >= 90 ? ' usage-high' : ''}`);
          currentFill.style.width = `${win.currentPercent}%`;
          const deltaWidth = Math.max(0, Math.min(100 - win.currentPercent, win.estimatedPercent));
          if (deltaWidth > 0) {
            const deltaFill = child(bar, 'span', `forecast-bar-delta is-${win.level}`);
            deltaFill.style.left = `${win.currentPercent}%`;
            deltaFill.style.width = `${deltaWidth}%`;
          }
        }
        if (win.pace) {
          const tick = child(bar, 'span', `usage-bar-pace${win.pace.difference >= 1 ? ' usage-pace-ahead' : ''}`);
          tick.style.left = `${win.pace.elapsedPercent}%`;
          tick.title = win.pace.status;
        }
        if (win.resetIn) {
          child(winRow, 'small', 'usage-bar-reset', win.resetIn === 'resets now' ? 'Window resetting now' : `Resets in ${win.resetIn}`);
        }
      }
    } else {
      child(row, 'small', 'usage-bar-status', 'Plan quota unavailable for this agent.');
    }
    if (item.quotaSourceNote) child(row, 'small', 'usage-bar-reset', item.quotaSourceNote);
    if (item.estimatedCostUsd !== null) {
      child(row, 'small', 'usage-bar-reset', `API-equivalent avg: ${formatForecastUsd(item.estimatedCostUsd)}`);
    }
  }

  const notes = ['Estimates use model tier, thinking level, prompt/context size, and current quota windows.'];
  if (worktreeMode()) notes.push('Worktrees include extra headroom for multi-step file & tool turns.');
  if (forecast.calibratedCount > 0) notes.push(`Calibrated from ${forecast.calibratedCount} recent quota reading${forecast.calibratedCount === 1 ? '' : 's'}.`);
  if (forecast.totalEstimatedCostUsd !== null) notes.push(`Combined API-equivalent estimate: ${formatForecastUsd(forecast.totalEstimatedCostUsd)}.`);
  note.textContent = notes.join(' ');
}

function renderUsageForecast() {
  const bar = $('usageForecast');
  if (!bar) return;
  currentUsageForecast = computeCurrentForecast();
  if (!currentUsageForecast) {
    bar.hidden = true;
    bar.classList.remove('is-caution', 'is-danger');
    try { $('usageForecastPopover')?.hidePopover(); } catch {}
    return;
  }
  bar.hidden = false;
  bar.classList.toggle('is-caution', currentUsageForecast.level === 'caution');
  bar.classList.toggle('is-danger', currentUsageForecast.level === 'danger');
  $('usageForecastText').textContent = currentUsageForecast.summaryText;
  const costBadge = $('usageForecastCost');
  const costText = currentUsageForecast.totalEstimatedCostUsd !== null ? `${formatForecastUsd(currentUsageForecast.totalEstimatedCostUsd)} eq.` : '';
  costBadge.textContent = costText;
  costBadge.hidden = !costText;
  if ($('usageForecastPopover')?.matches(':popover-open')) {
    renderUsageForecastDetail();
    positionUsageForecastPopover();
  }
}

$('usageForecastPopover')?.addEventListener('beforetoggle', event => {
  $('usageForecastTrigger')?.setAttribute('aria-expanded', String(event.newState === 'open'));
  if (event.newState === 'open') renderUsageForecastDetail();
});
$('usageForecastPopover')?.addEventListener('toggle', event => {
  if (event.newState === 'open') positionUsageForecastPopover();
});
window.addEventListener('resize', positionUsageForecastPopover);
$('compareAddAgent').onchange = () => { const id = $('compareAddAgent').value; if (id && !roomBusy()) changeCompareAgents([...compareAgentIds(), id]); };
function elem(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = String(text); return node; }
function child(parent, tag, cls, text) { const node = elem(tag, cls, text); parent.append(node); return node; }
const AVATAR_ICONS = {
  you: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  fusion: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/></svg>',
  model: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 12l8 9 8-9-8-9Z"/></svg>',
  system: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><path d="M12 9v3"/><path d="M12 15h.01"/></svg>',
};
function teammateAvatar(name) {
  const initials = String(name).split(/\s+/).filter(Boolean).slice(0, 2).map(word => [...word][0]).join('').toUpperCase() || '?';
  const node = elem('div', 'agent-avatar avatar-teammate', initials);
  node.setAttribute('aria-hidden', 'true');
  return node;
}
function createAvatar(id, fallbackText) {
  const company = agentCompany(id);
  const isYou = id === 'you';
  const isFusion = id === 'fusion';
  const isModel = /^(model|local):/.test(id) || Boolean(company) || Object.hasOwn(chatRuntimeNames, id);
  const role = isYou ? 'you' : isFusion ? 'fusion' : isModel ? 'model' : 'system';
  const node = elem('div', `agent-avatar avatar-${role}`);
  if (company) {
    const icon = child(node, 'img', 'company-icon');
    icon.alt = '';
    icon.setAttribute('aria-hidden', 'true');
    icon.dataset.company = company;
    icon.src = `/icons/${company}.svg`;
  } else if (fallbackText) {
    node.textContent = fallbackText;
  } else {
    node.innerHTML = AVATAR_ICONS[role];
  }
  return node;
}
// A draft becomes a conversation when its first message or room notes are saved.
const DRAFT_ID = 'new';
let draftProject = null;
let draftAskWorktree = null;
function draftRoom() {
  return { id: DRAFT_ID, draft: true, type: 'chat', title: 'New chat', project: draftProject };
}
const SETTINGS_TABS = ['general', 'agents', 'automation', 'extensions', 'network'];
const SETTINGS_HASH_ALIASES = {
  notifications: { tab: 'general', target: 'notificationSettings' },
  appearance: { tab: 'general', target: 'appearanceTitle' },
  avatars: { tab: 'general', target: 'avatarSettings' },
  runtimes: { tab: 'agents', target: 'runtimeSettingsForm' },
  routing: { tab: 'agents', target: 'benchmarkSettingsTitle' },
  templates: { tab: 'automation', target: 'promptAppsTitle' },
  memory: { tab: 'automation', target: 'savedMemoryTitle' },
  schedules: { tab: 'automation', target: 'scheduleTitle' },
  tools: { tab: 'extensions', target: 'workspaceToolsTitle' },
  plugins: { tab: 'extensions', target: 'pluginsTitle' },
  machines: { tab: 'network', target: 'remoteMachinesSettings' },
  team: { tab: 'network', target: 'teamSettings' },
  phone: { tab: 'network', target: 'phoneSharingSettings' },
};
let activeSettingsTab = 'general';
let wasOnSettings = false;
let lastSettingsHash = '';
function isSettingsHash(hash = location.hash) {
  return hash === '#settings' || hash.startsWith('#settings/');
}
function parseSettingsHash(hash = location.hash) {
  const raw = hash.startsWith('#settings/') ? hash.slice('#settings/'.length).trim().toLowerCase() : '';
  if (!raw) return { tab: activeSettingsTab, target: null };
  if (SETTINGS_TABS.includes(raw)) return { tab: raw, target: null };
  if (Object.hasOwn(SETTINGS_HASH_ALIASES, raw)) return SETTINGS_HASH_ALIASES[raw];
  return { tab: 'general', target: null };
}
function setSettingsTab(tab, { updateHash = false, scrollTarget = null, resetScroll = false } = {}) {
  const next = SETTINGS_TABS.includes(tab) ? tab : 'general';
  activeSettingsTab = next;
  for (const button of document.querySelectorAll('#settingsNav [data-settings-tab]')) {
    const selected = button.dataset.settingsTab === next;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  for (const pane of document.querySelectorAll('#settingsBody [data-settings-pane]')) {
    pane.hidden = pane.dataset.settingsPane !== next;
  }
  if (updateHash) {
    const targetHash = next === 'general' ? '#settings' : `#settings/${next}`;
    if (location.hash !== targetHash) history.replaceState(null, '', targetHash);
    lastSettingsHash = location.hash;
  }
  if (scrollTarget) {
    requestAnimationFrame(() => document.getElementById(scrollTarget)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  } else if (resetScroll && $('settingsPage')) {
    $('settingsPage').scrollTop = 0;
  }
}
$('settingsNav')?.addEventListener('click', event => {
  const tab = event.target.closest('[data-settings-tab]');
  if (!tab) return;
  setSettingsTab(tab.dataset.settingsTab, { updateHash: true, resetScroll: true });
});
$('settingsNav')?.addEventListener('keydown', event => {
  const keys = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabs = [...document.querySelectorAll('#settingsNav [data-settings-tab]')];
  const index = tabs.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + delta + tabs.length) % tabs.length;
  const target = tabs[next];
  if (target) {
    setSettingsTab(target.dataset.settingsTab, { updateHash: true, resetScroll: true });
    target.focus();
  }
});
function tasksFolderHash() {
  return parseWorkbenchHash(location.hash)?.folderId || null;
}
function isBriefHash(hash = location.hash) {
  return !hash || hash === '#brief';
}
function auxiliaryHash() { return isSettingsHash() || ['#status', '#usage', '#reviews'].includes(location.hash) || Boolean(parseAgentNetworkHash()) || isBriefHash() || Boolean(parseTeammateHash()) || Boolean(parseSpaceHash()) || Boolean(tasksFolderHash()); }
function onDraftScreen() { return !currentRoomId || currentRoomId === DRAFT_ID; }
// Keep a real conversation selected even if one poll response briefly omits it; falling
// back to the draft would light up New chat and show the empty-chat hero mid-run.
function room() {
  if (onDraftScreen()) return draftRoom();
  return state?.conversations?.find(c => c.id === currentRoomId) || { id: currentRoomId, type: 'chat', title: $('roomTitle')?.textContent || 'Conversation' };
}
function roomMessages(id) {
  return (state?.messages || []).filter(message => message.conversationId === id);
}
function threadMessages(id) {
  return activeMessages(roomMessages(id));
}
// Turns the draft into a real conversation, carrying over choices made on the new-chat screen.
async function createFromDraft(body) {
  // Show a provisional title immediately; the server replaces it with an agent-generated title after the first reply.
  const firstLine = body.split('\n').find(line => line.trim())?.trim() || 'New chat';
  const title = firstLine.length > 60 ? firstLine.slice(0, 57).trimEnd() + '…' : firstLine;
  const discussion = currentMode === 'discuss' ? { ...initialDiscussionSettings(), ...draftDiscussion } : undefined;
  const askWorktree = currentMode === 'ask' ? draftAskWorktree : null;
  const { room: created } = await request('/api/conversations', { method: 'POST', body: JSON.stringify({ title, autoTitle: true, project: draftProject, discussion, askWorktree: askWorktree || undefined }) });
  for (const [selections, key] of [[chatRuntimeSelections, 'convoke-chat-runtimes-by-chat'], [compareSelections, 'teammates-compare-agents'], [compareModelSelections, 'convoke-compare-models'], [chatModelSelections, 'convoke-chat-models-by-chat'], [chatEffortSelections, 'convoke-chat-efforts'], [autoRouteSelections, 'convoke-auto-route'], [webSearchSelections, 'convoke-web-search']]) {
    if (!Object.hasOwn(selections, DRAFT_ID)) continue;
    selections[created.id] = selections[DRAFT_ID]; delete selections[DRAFT_ID];
    localStorage.setItem(key, JSON.stringify(selections));
  }
  draftProject = null;
  draftAskWorktree = null;
  draftDiscussion = {};
  localStorage.removeItem(`convoke-draft:${DRAFT_ID}`);
  currentRoomId = created.id; localStorage.setItem('teammates-room', created.id);
  return created.id;
}
function defaultMode() { return room().discussion && !room().askWorkspace ? 'discuss' : 'ask'; }
function setRoom(id) {
  $('conversationContextMenu').hidePopover();
  $('roomActionsMenu').hidePopover();
  const space = id && id !== DRAFT_ID ? (state?.spaces || []).find(item => item.conversationId === id) : null;
  if (space) { openSpaceView(space.id); return; }
  if (auxiliaryHash()) location.hash = '#chat';
  if (id === DRAFT_ID && currentRoomId !== DRAFT_ID) draftPanels = { left: !layoutPrefs.leftCollapsed, right: false };
  if (id !== currentRoomId && artifact) closeArtifact();
  if (id !== currentRoomId && threadFindOpen) closeThreadFind({ restoreFocus: false });
  saveDraft();
  if (id !== currentRoomId) {
    if (composerFiles.length) composerFilesByRoom.set(currentRoomId, composerFiles);
    else composerFilesByRoom.delete(currentRoomId);
    composerFiles = composerFilesByRoom.get(id) || [];
    composerFilesByRoom.delete(id);
    renderAttachmentTray();
  }
  currentRoomId = id;
  if (id && id !== DRAFT_ID && noteFinishedRead(id)) persistAttentionInbox({ immediate: true });
  restoreDraft();
  localStorage.setItem('teammates-room', id);
  currentMode = defaultMode();
  render();
  syncAttention({ notify: false });
}
async function request(url, opts = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const json = await res.json();
  if (json.state) state = Array.isArray(json.state.operations) ? json.state : { ...json.state, operations: state?.operations || [] };
  if (!res.ok) throw Object.assign(new Error(json.error || 'Request failed'), { status: res.status, stale: Boolean(json.stale) });
  return json;
}
// One toast at a time. One with a button, or an error, comes back after whatever interrupts it.
const toastStack = $('toast'); // moves into an open dialog, so look it up once
const waitingToasts = [];
let currentToast = null;
function placeToasts() {
  // A modal dialog makes the rest of the page inert, so the toast goes inside it.
  const host = [...document.querySelectorAll('dialog:modal')].at(-1) || document.body;
  const covered = host !== document.body || document.querySelector(':popover-open:not(.toast-stack, .tooltip)');
  if (toastStack.parentElement !== host) host.append(toastStack);
  else if (covered && toastStack.matches(':popover-open')) toastStack.hidePopover(); // back to the top of the top layer
  if (!toastStack.matches(':popover-open')) toastStack.showPopover();
}
function runToast(entry) {
  clearTimeout(entry.timer);
  entry.timer = null;
  if (entry.item.matches(':hover') || entry.item.contains(document.activeElement)) return;
  entry.started = Date.now();
  entry.timer = setTimeout(() => dismissToast(entry), entry.remaining);
}
function holdToast(entry) {
  if (!entry.timer) return;
  clearTimeout(entry.timer);
  entry.timer = null;
  entry.remaining -= Date.now() - entry.started;
}
function showToast(entry) {
  currentToast = entry;
  placeToasts();
  entry.item.classList.remove('leaving');
  toastStack.append(entry.item);
  runToast(entry);
}
function leaveToast(item) {
  item.classList.add('leaving');
  setTimeout(() => {
    if (!item.classList.contains('leaving')) return;
    item.remove();
    if (!toastStack.childElementCount && toastStack.matches(':popover-open')) toastStack.hidePopover();
  }, 160);
}
function nextToast() {
  if (!currentToast && waitingToasts.length) showToast(waitingToasts.pop());
}
function dismissToast(entry, advance = true) {
  clearTimeout(entry.timer);
  if (currentToast !== entry) return;
  currentToast = null;
  leaveToast(entry.item);
  if (advance) nextToast();
}
function toast(text, { actionLabel, onAction, duration = 6000, tone } = {}) {
  const message = String(text || '');
  const item = document.createElement('div');
  item.className = `toast-item${tone === 'error' ? ' toast-error' : ''}`;
  const entry = { item, message, keep: tone === 'error', remaining: duration, timer: null };
  child(item, 'span', 'toast-message', message);
  if (actionLabel && typeof onAction === 'function') {
    entry.keep = true;
    const action = child(item, 'button', 'toast-action', actionLabel);
    action.type = 'button';
    action.onclick = () => { dismissToast(entry, false); void (async () => onAction())().finally(nextToast); };
  }
  const close = setCloseIcon(child(item, 'button', 'toast-close'), 13);
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.onclick = () => dismissToast(entry);
  item.addEventListener('pointerenter', () => holdToast(entry));
  item.addEventListener('pointerleave', () => { if (currentToast === entry) runToast(entry); });
  item.addEventListener('focusin', () => holdToast(entry));
  item.addEventListener('focusout', () => { if (currentToast === entry) runToast(entry); });
  const previous = currentToast;
  if (previous) {
    holdToast(previous);
    if (previous.keep && previous.message !== message) {
      previous.remaining = Math.max(previous.remaining, 2000);
      waitingToasts.push(previous);
      if (waitingToasts.length > 3) waitingToasts.shift();
    }
    leaveToast(previous.item);
  }
  showToast(entry);
}
// A toast inside a dialog moves back to the page when the dialog closes.
document.addEventListener('close', event => {
  if (currentToast && event.target.contains?.(toastStack)) placeToasts();
}, true);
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
// Running conversations show a pulsing dot; conversations needing attention show a status marker.
function syncNavTime(node, c, running, times) {
  const timestamp = times.get(c.id) || Date.parse(c.createdAt);
  const attention = !running ? latestAttention?.byRoom?.[c.id] || null : null;
  const text = running ? '●' : attention ? '●' : timeAgo(timestamp);
  const className = running
    ? 'nav-time running'
    : attention
      ? `nav-time needs-attention urgency-${attention.urgency}`
      : 'nav-time';
  if (node.className !== className) node.className = className;
  if (node.textContent !== text) node.textContent = text;
  node.title = running
    ? 'Running'
    : attention
      ? `${attention.label}${attention.summary ? ` · ${attention.summary}` : ''}`
      : Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : '';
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
  if (c.remote) {
    const machine = child(metadata, 'span', 'nav-machine', remoteMachines.machineName(c.remote.machineId));
    machine.title = `Remote folder on ${remoteMachines.machineName(c.remote.machineId)}: ${c.remote.path}`;
  }
  if (c.team) {
    const shared = child(metadata, 'span', 'nav-team', 'Team');
    shared.title = teamAccessLabel(c.team.access);
  }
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
function attentionTimesByRoom() {
  const times = new Map();
  for (const item of latestAttention?.items || []) {
    if (!item.conversationId) continue;
    // Approvals are live and always count; other items count from when they happened.
    const time = item.kind === 'approval' ? Infinity : Number(item.timestamp) || 0;
    if (time > (times.get(item.conversationId) ?? -1)) times.set(item.conversationId, time);
  }
  return times;
}
// Working, Snoozed, and everything else, for the visible conversations.
// Subagent and side chats are listed under their parent chat, not in the sidebar, while it exists.
const childChat = c => Boolean(c.parentId && state.conversations.some(item => item.id === c.parentId));
function navigationGroups(conversations, times = conversationActivityTimes()) {
  conversations = conversations.filter(c => !childChat(c));
  const active = sortConversations(conversations.filter(c => !c.archivedAt), conversationSort, times);
  const groups = groupConversations(active, {
    runningIds: new Set((state.operations || []).map(operation => operation.conversationId)),
    attentionTimes: attentionTimesByRoom(),
    searching: Boolean(conversationSearch.trim()),
  });
  return { ...groups, archived: sortConversations(conversations.filter(c => c.archivedAt), conversationSort, times) };
}
function navigationStructureKey(conversations = filterConversations(state.conversations, state.messages, conversationSearch, { openId: currentRoomId }).filter(c => c.id === currentRoomId || remoteMachines.matches(c))) {
  const times = conversationActivityTimes();
  const { working, snoozed, rest: active, archived } = navigationGroups(conversations, times);
  // Titles are patched in place; including them here forced a full rebuild when auto-title landed.
  // Sorted ids are part of the key so Recent reorders when activity moves a chat.
  return JSON.stringify({
    folders: (state.folders || []).map(folder => [folder.id, folder.name]),
    folderTasks: (state.folders || []).map(folder => {
      const summary = folderTaskSummary(state, folder.id);
      return [folder.id, summary.open, summary.needsYou, summary.running];
    }),
    tasksHash: tasksFolderHash() || '',
    rooms: active.map(c => [c.id, c.folderId || '', c.pinnedAt || '', c.remote?.machineId || '', c.team?.access || '']),
    working: working.map(c => [c.id, c.remote?.machineId || '', c.team?.access || '']),
    snoozed: snoozed.map(c => [c.id, c.snoozedUntil]),
    machineFilter: remoteMachines.filter,
    machines: (state.machines || []).map(machine => [machine.id, machine.name]),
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
  button.classList.toggle('active', !auxiliaryHash() && c.id === currentRoomId);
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
  positionAnchoredPopover($('conversationSortMenu'), $('conversationSortButton'), { prefer: 'below', align: 'left', gap: 6 });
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
  const conversations = filterConversations(state.conversations, state.messages, conversationSearch, { openId: currentRoomId }).filter(c => c.id === currentRoomId || remoteMachines.matches(c));
  remoteMachines.renderFilter();
  const searching = Boolean(conversationSearch.trim());
  const { working, snoozed, rest: active, archived } = navigationGroups(conversations, times);
  const key = navigationStructureKey(conversations);
  const searchStatus = $('conversationSearchStatus');
  searchStatus.hidden = !searching;
  const statusText = conversations.length ? `${conversations.length} conversation${conversations.length === 1 ? '' : 's'} found` : 'No conversations found';
  if (searchStatus.textContent !== statusText) searchStatus.textContent = statusText;
  if (key === navStructureKey) {
    let intact = document.querySelectorAll('#roomList .nav-item[data-room-id]').length === active.length + working.length;
    for (const c of [...working, ...active]) {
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
    for (const c of snoozed) {
      const button = document.querySelector(`#snoozedList .nav-item[data-room-id="${CSS.escape(c.id)}"]`);
      if (!button) { intact = false; break; }
      syncConversationNavStatus(button, c, times);
    }
    if (intact) return;
  }
  navStructureKey = key;
  const rooms = $('roomList'); rooms.replaceChildren();
  if (working.length) {
    const section = child(rooms, 'div', 'nav-working');
    section.setAttribute('role', 'group');
    section.setAttribute('aria-label', 'Working');
    const head = child(section, 'p', 'nav-section-label', 'Working');
    child(head, 'span', 'nav-section-count', String(working.length));
    for (const c of working) section.append(conversationNavButton(c, times));
  }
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
    const rename = child(actions, 'button', 'icon-button nav-folder-action');
    rename.type = 'button';
    rename.title = 'Rename folder';
    rename.setAttribute('aria-label', 'Rename folder');
    rename.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    rename.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      openRenameFolder(folder);
    };
    const remove = child(actions, 'button', 'icon-button nav-folder-action');
    remove.type = 'button';
    remove.title = 'Delete folder';
    remove.setAttribute('aria-label', 'Delete folder');
    setCloseIcon(remove, 13);
    remove.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      openDeleteFolder(folder);
    };
    const add = child(summary, 'button', 'icon-button nav-folder-action nav-folder-new-chat');
    add.type = 'button';
    add.title = `New chat in ${folder.name}`;
    add.setAttribute('aria-label', add.title);
    add.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    add.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      openFolderChat(folder);
    };
    const nested = child(group, 'div', 'nav-folder-list');
    if (!searching) {
      const summary = folderTaskSummary(state, folder.id);
      const activeTasks = tasksFolderHash() === folder.id;
      const tasksBtn = child(nested, 'button', `nav-item nav-folder-tasks${activeTasks ? ' active' : ''}`);
      tasksBtn.type = 'button';
      tasksBtn.dataset.folderTasksId = folder.id;
      tasksBtn.title = `Tasks & brief for ${folder.name}`;
      if (activeTasks) tasksBtn.setAttribute('aria-current', 'page');
      const tasksIcon = child(tasksBtn, 'span', 'nav-icon');
      tasksIcon.setAttribute('aria-hidden', 'true');
      tasksIcon.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>';
      child(tasksBtn, 'span', 'item-name', 'Tasks');
      if (summary.needsYou > 0) child(tasksBtn, 'span', 'nav-task-alert', `${summary.needsYou}!`);
      if (summary.open > 0) child(tasksBtn, 'span', 'nav-task-count', String(summary.open));
      tasksBtn.onclick = () => openFolderTasks(folder.id);
    }
    if (!members.length) child(nested, 'p', 'nav-folder-empty', 'No conversations yet');
    for (const c of members) nested.append(conversationNavButton(c, times));
  }
  for (const c of active.filter(c => !c.folderId || !folderIds.has(c.folderId))) rooms.append(conversationNavButton(c, times));
  $('snoozedRooms').hidden = !snoozed.length;
  $('snoozeCount').textContent = snoozed.length;
  const snoozedList = $('snoozedList'); snoozedList.replaceChildren();
  for (const c of snoozed) {
    const button = conversationNavButton(c, times);
    button.draggable = false;
    button.title = `${c.title}\nSnoozed until ${new Date(c.snoozedUntil).toLocaleString()}`;
    const until = child(button.querySelector('.item-meta'), 'span', 'nav-snooze-until', snoozeLabel(c.snoozedUntil));
    until.setAttribute('aria-label', 'Snoozed until ' + new Date(c.snoozedUntil).toLocaleString());
    snoozedList.append(button);
  }
  $('archiveCount').textContent = archived.length;
  if (searching) $('archivedRooms').open = archived.length > 0;
  const archiveList = $('archiveList'); archiveList.replaceChildren();
  for (const c of archived) {
    const button = child(archiveList, 'button', 'nav-item' + (c.id === currentRoomId ? ' active' : '') + (c.pinnedAt ? ' pinned' : ''));
    button.dataset.roomId = c.id;
    button.title = c.title;
    const archiveIcon = child(button, 'span', 'nav-icon');
    archiveIcon.setAttribute('aria-hidden', 'true');
    archiveIcon.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>';
    if (c.pinnedAt) button.append(navPinMark());
    child(button, 'span', 'item-name', c.title);
    button.onclick = () => setRoom(c.id);
  }
  // The Agent status button lists each chat agent's availability in its tooltip.
  const lines = [];
  for (const [id, name] of Object.entries(chatRuntimeNames)) {
    const runtime = chatRuntimes.find(r => r.id === id);
    lines.push(`${name}: ${runtime?.enabled ? 'available' : runtime?.installed ? 'disabled' : 'not found'}`);
  }
  const statusLabel = ['Agent status', ...lines].join('\n');
  $('openStatus').title = statusLabel; $('openStatus').setAttribute('aria-label', `Agent status. ${lines.join(', ')}`);
}
function modelLabel(model, requestedModel) { return model ? `Model: ${model}` : requestedModel ? `Model: ${requestedModel} (selected)` : 'Model: CLI default (not disclosed)'; }
// Legacy edit projects already allowed edits and commands without prompting.
let PROJECT_AGENTS = ['codex', 'claude'];
const projectName = project => String(project?.path || '').split(/[\\/]/).filter(Boolean).at(-1) || String(project?.path || '');
const projectPermissions = [
  ['ask', 'Ask', 'Ask before edits, deletions, and shell commands.'],
  ['auto', 'Auto', 'Allow ordinary edits. Ask before deletions and shell commands.'],
  ['approve-all', 'Approve all', 'Allow edits, deletions, and shell commands without prompting.'],
];
const projectMode = project => project?.access === 'edit' ? 'approve-all' : project?.access || 'auto';
const accessLabel = project => projectPermissions.find(([mode]) => mode === projectMode(project))?.[1] || 'Read-only';
// Ask runs in the folder; Compare and Synthesize stay conversational.
const projectApplies = () => Boolean(room()?.project) && currentMode === 'ask';
const projectBlocked = () => projectApplies() && Boolean(resolvedRuntime()) && !PROJECT_AGENTS.includes(resolvedRuntime().id);
const STEP_ICONS = {
  command: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  read: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  web: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"/></svg>',
  browser: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="M7 6.5h.01M10 6.5h.01"/></svg>',
  tool: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>',
};
const STEP_STATUS = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const thinkingTraceOpen = new Map();
const activityStepOpen = new Map();
function thinkingTrace(parent, activity, key, { live = false, previous = null } = {}) {
  const entries = activity?.entries.filter(entry => entry.kind === 'thinking' && entry.text.trim()) || [];
  if (!entries.length) return;
  const trace = previous || child(parent, 'details', `thinking-trace${live ? ' is-live' : ''}`);
  if (!previous) {
    trace.dataset.thinkingKey = key;
    trace.open = thinkingTraceOpen.get(key) ?? live;
    child(trace, 'summary', '', 'Thinking trace');
  }
  const content = elem('div', 'thinking-trace-content');
  for (const entry of entries) child(content, 'div', 'bubble thinking-note').append(renderMarkdown(entry.text));
  if (activity.truncated) child(content, 'p', 'thinking-trace-limit', 'Some earlier or longer activity was shortened.');
  if (previous) trace.lastElementChild.replaceWith(content);
  else trace.append(content);
  return trace;
}
function renderPlanCard(parent, entry) {
  const details = child(parent, 'details', 'activity-plan');
  details.open = true;
  const summary = child(details, 'summary', '');
  child(summary, 'span', '', 'Plan');
  if (entry.items?.length) {
    const done = entry.items.filter(item => item.status === 'completed').length;
    child(summary, 'span', 'activity-plan-count', `${done}/${entry.items.length}`);
    const list = child(details, 'ul', 'plan-items');
    for (const item of entry.items) {
      const li = child(list, 'li', `plan-item plan-${item.status || 'pending'}`);
      const mark = item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '●' : '○';
      child(li, 'span', 'plan-mark', mark).setAttribute('aria-hidden', 'true');
      child(li, 'span', '', item.text);
    }
  } else if (entry.text) {
    child(details, 'div', 'activity-plan-text bubble').append(renderMarkdown(entry.text));
  }
}
// The work an agent did in a project folder, in order: what it said and each tool call.
function activityList(parent, entries, { live = false, keyPrefix = '', previous = null } = {}) {
  const list = elem('div', 'activity-list');
  const priorRows = previous ? [...previous.children] : [];
  const lastStep = entries.findLast(entry => entry.kind === 'step');
  entries.forEach((entry, index) => {
    if (entry.kind === 'thinking') return;
    const signature = live ? JSON.stringify([entry, highlightRevision]) : null;
    const prior = priorRows[index];
    if (prior && prior.activitySignature === signature) {
      child(list, 'span', '').reusedNode = prior;
      return;
    }
    if (entry.kind === 'plan') {
      renderPlanCard(list, entry);
      const plan = list.lastElementChild;
      plan.activitySignature = signature;
      if (prior?.classList.contains('activity-plan')) plan.open = prior.open;
      return;
    }
    if (entry.kind === 'text') {
      const note = child(list, 'div', 'activity-note bubble');
      note.activitySignature = signature;
      note.append(renderMarkdown(entry.text));
      return;
    }
    const hasOutput = Boolean(entry.output);
    const view = activityStepView(entry);
    const step = child(list, hasOutput ? 'details' : 'div', `activity-step step-${entry.status}`);
    step.activitySignature = signature;
    const row = child(step, hasOutput ? 'summary' : 'div', 'activity-row');
    const stepIcon = child(row, 'span', 'activity-icon');
    stepIcon.setAttribute('aria-hidden', 'true');
    stepIcon.innerHTML = STEP_ICONS[view.action] || STEP_ICONS.tool;
    const label = child(row, 'span', 'activity-label', view.label);
    if (view.label) label.title = view.label;
    if (view.detail) child(row, 'code', 'activity-detail', view.detail).title = view.detail;
    child(row, 'span', 'activity-status', (STEP_STATUS[entry.status] || entry.status) + (entry.status === 'failed' && Number.isInteger(entry.exitCode) ? ` · exit ${entry.exitCode}` : ''));
    if (hasOutput) {
      child(step, 'pre', 'activity-output', entry.output);
      const stepKey = `${keyPrefix}:${index}:${entry.label}:${entry.detail || ''}`;
      step.activityKey = stepKey;
      step.open = prior?.activityKey === stepKey ? prior.open : (activityStepOpen.get(stepKey) ?? (live && entry === lastStep));
      step.addEventListener('toggle', () => activityStepOpen.set(stepKey, step.open));
    }
    if (entry.mcp) mcpApps.attach(step, entry);
  });
  if (previous) {
    reconcileThread(previous, list);
    return previous;
  }
  parent.append(list);
  return list;
}
function cleanLiveText(text, isDiscussion = false) {
  let out = String(text ?? '');
  if (isDiscussion) {
    out = out.replace(/^\s*<!--\s*new:[\s\S]*?(?:-->[ \t]*(?:\r?\n|$)|$)/i, '');
    if (/^\s*<!--?\s*(?:n(?:ew?)?)?$/i.test(out)) return '';
  }
  return out.replace(/\s*<!--\s*(?:avatar\b|room-decision:)[\s\S]*$/i, '');
}
function createTypingCard(agent) {
  const card = elem('article', 'message typing-message');
  card.append(createAvatar(`local:${agent.runtimeId}`));
  const inner = child(card, 'div', 'message-body');
  const heading = child(inner, 'div', 'message-top');
  if (agent.phase === 'comparison' && agent.runtimeId && agentCompany(agent.runtimeId)) {
    const company = agentCompany(agent.runtimeId);
    const badge = child(heading, 'img', 'company-icon comparison-agent-icon');
    badge.alt = '';
    badge.setAttribute('aria-hidden', 'true');
    badge.dataset.company = company;
    badge.src = `/icons/${company}.svg`;
  }
  child(heading, 'span', 'message-name', agentWorkName(agent));
  return { card, inner, heading, model: child(inner, 'div', 'model-label'), parts: new Map() };
}
function updateTypingCard(view, agent, waiting) {
  const { card, inner, heading, model, parts } = view;
  const label = (agent.model || agent.requestedModel ? modelLabel(agent.model, agent.requestedModel) : 'Model: awaiting agent') + (agent.project ? ` · ${projectName(agent.project)} · ${accessLabel(agent.project)}` : '');
  if (model.textContent !== label) model.textContent = label;
  const content = elem('div', '');
  child(content, 'span', '').reusedNode = heading;
  child(content, 'span', '').reusedNode = model;
  const part = (key, signature, draw) => {
    const cached = parts.get(key);
    const node = cached?.signature === signature ? cached.node : draw(cached?.node);
    if (node && node.parentNode !== content) child(content, 'span', '').reusedNode = node;
    if (cached?.signature !== signature) parts.set(key, { signature, node });
  };
  const thoughtEntries = (agent.activity?.entries || []).filter(entry => entry.kind === 'thinking' && entry.text.trim());
  part('thinking', JSON.stringify([thoughtEntries.map(entry => entry.text), agent.activity?.truncated, highlightRevision]), previous =>
    thinkingTrace(content, agent.activity, `${agent.replyToId}:${agent.runtimeId}:${agent.phase || 'answer'}`, { live: true, previous }));
  // In a discussion an agent may answer with the pass marker or novelty header; hide those while streaming.
  // The avatar and room-decision lines an agent may end with are removed from the saved reply; hide them too.
  const entries = (agent.activity?.entries || [])
    .map(entry => entry.kind === 'text' ? { ...entry, text: cleanLiveText(entry.text, agent.phase === 'discussion') } : entry)
    .filter(entry => !(entry.kind === 'text' && !entry.text.trim()) && !(agent.phase === 'discussion' && entry.kind === 'text' && '[pass]'.startsWith(entry.text.trim().toLowerCase())));
  const nonThinking = entries.filter(entry => entry.kind !== 'thinking');
  // The trailing text entry is the live reply itself; earlier entries (tools, plans, pre-tool notes) stay in the activity list.
  const streamingReply = !waiting && nonThinking.at(-1)?.kind === 'text' ? nonThinking.at(-1) : null;
  const activityEntries = streamingReply ? nonThinking.slice(0, -1) : nonThinking;
  part('activity', JSON.stringify([activityEntries, highlightRevision]), previous => activityEntries.length
    ? activityList(content, activityEntries, { live: true, keyPrefix: `live:${agent.replyToId}:${agent.runtimeId}`, previous })
    : null);
  card.classList.toggle('is-streaming', Boolean(streamingReply));
  part('reply', JSON.stringify([streamingReply?.text, highlightRevision]), previous => {
    if (!streamingReply) return null;
    const bubble = previous || elem('div', 'bubble streaming-bubble');
    const formatted = renderMarkdown(streamingReply.text, { conversationId: currentRoomId, project: room()?.project });
    const currentBlocks = [...bubble.childNodes];
    [...formatted.childNodes].forEach((block, index) => {
      if (block.isEqualNode(currentBlocks[index])) block.reusedNode = currentBlocks[index];
    });
    reconcileThread(bubble, formatted);
    return bubble;
  });
  const asking = agent.approvals?.length > 0;
  const statusText = streamingReply && !asking ? '' : waiting ? 'Waiting to respond…' : asking ? 'Waiting for your approval below' : `${agentWorkName(agent)} is ${agentDoing(agent)}`;
  part('status', statusText, () => {
    if (!statusText) return null;
    const status = elem('div', 'typing-status', statusText);
    if (!waiting && !asking) child(status, 'span', 'typing-dots', '•••');
    return status;
  });
  reconcileThread(inner, content);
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
  if (selected.draft || (selected.autoTitle && selected.title === 'New chat')) return 'What should we build in Convoke?';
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
let renderedAgentSegments = '';
function renderAgentSwitches(segments) {
  const key = JSON.stringify(segments);
  if (key === renderedAgentSegments) return;
  renderedAgentSegments = key;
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
let liveCardViews = new Map();
let threadDecorations = new Map();
let renderedRoom = null;
let highlightRevision = 0;
const threadAtBottom = thread => thread.scrollHeight - thread.clientHeight - thread.scrollTop <= 2;
function reconcileThread(target, source) {
  const desired = [...source.childNodes].map(candidate => candidate.reusedNode || candidate);
  const retained = new Set(desired);
  // Remove obsolete nodes first so they never force stable siblings to move.
  for (const node of [...target.childNodes]) if (!retained.has(node)) node.remove();
  let cursor = target.firstChild;
  for (const node of desired) {
    if (node !== cursor) target.insertBefore(node, cursor);
    else cursor = cursor.nextSibling;
  }
}
function renderMessages({ preserveScroll = true } = {}) {
  const liveMessages = $('messages');
  const messages = document.createElement('div');
  const previousTop = liveMessages.scrollTop;
  const atBottom = threadAtBottom(liveMessages);
  for (const trace of liveMessages.querySelectorAll('[data-thinking-key]')) thinkingTraceOpen.set(trace.dataset.thinkingKey, trace.open);
  const roomChanged = renderedRoom !== room()?.id;
  if (roomChanged) {
    messageCache.clear();
    liveCardViews.clear();
    threadDecorations.clear();
    liveMessages.replaceChildren();
    renderedRoom = room()?.id;
  }
  if (!room()) {
    updateScrollTimeline([], messageCache);
    return;
  }
  const currentRoom = room();
  const isBusy = roomBusy(currentRoom.id);
  const nextCache = new Map();
  const nextLiveViews = new Map();
  const nextDecorations = new Map();
  const liveCardCounts = new Map();
  function typingCard(parent, agent, waiting = false, slot = null) {
    const identity = JSON.stringify([slot, waiting, agent.replyToId, agent.runtimeId, agent.runtimeName, agent.phase, agent.leadRuntimeId, agent.task]);
    const occurrence = liveCardCounts.get(identity) || 0;
    liveCardCounts.set(identity, occurrence + 1);
    const key = `${identity}:${occurrence}`;
    const view = liveCardViews.get(key) || createTypingCard(agent);
    child(parent, 'span', '').reusedNode = view.card;
    updateTypingCard(view, agent, waiting);
    nextLiveViews.set(key, view);
  }
  function decorate(key, create) {
    const node = threadDecorations.get(key) || create();
    child(messages, 'span', '').reusedNode = node;
    nextDecorations.set(key, node);
  }
  const history = roomMessages(currentRoom.id);
  const versions = responseVersions(history);
  const items = activeMessages(history, { versions });
  const byId = new Map(history.map(item => [item.id, item]));
  const answeredPrompts = new Set(history.map(item => item.replyToId));
  const operation = state.operations?.find(item => item.conversationId === currentRoom.id);
  const active = operation?.agents || [];
  const retryPrompt = operation?.responseVersionOf && items.find(item => (item.responseVersionOf || item.id) === operation.responseVersionOf);
  const retryIndex = retryPrompt && items.findLastIndex(item => item === retryPrompt || item.replyToId === retryPrompt.id);
  const retryBefore = retryPrompt && items[retryIndex + 1];
  const segments = agentSegments(conversationTurns(items, currentRoom.id, retryPrompt ? { ...operation, replyToId: retryPrompt.id } : operation));
  renderAgentSwitches(segments);
  const switchBefore = new Map(segments.slice(1).map((segment, index) => [segment.turns[0].id, switchLabel(segments[index], segment)]));
  const comparisonGroups = new Map();
  const comparisonFooters = new Map();
  let legacyGroup = null;
  function comparisonGroup(id, ids = []) {
    if (!comparisonGroups.has(id)) {
      const group = child(messages, 'section', 'comparison-grid');
      group.setAttribute('aria-label', 'Agent comparison');
      const slots = new Map();
      for (const runtimeId of ids) {
        const slot = child(group, 'div', 'comparison-column'); slots.set(runtimeId, slot);
        const agent = operation?.replyToId === id && active.find(a => a.runtimeId === runtimeId);
        if (operation?.replyToId === id && agent?.phase !== 'comparison') typingCard(slot, agent || { runtimeId }, !agent, id);
      }
      comparisonGroups.set(id, { group, slots });
      const prompt = byId.get(id);
      const hasFusion = items.some(item => item.replyToId === id && item.senderId === 'fusion');
      const completedAnswers = items.filter(item => item.replyToId === id && item.kind === 'comparison');
      if (prompt?.mode === 'compare' && completedAnswers.length >= 1 && !hasFusion && operation?.replyToId !== id && !isBusy && !currentRoom.archivedAt) {
        decorate(`comparison:${id}`, () => {
          const footer = elem('div', 'comparison-footer');
          const synth = iconButton('sparkle', 'Synthesize these answers', 'synthesize-compare-button');
          const { participants: synthPool, synthesizerId } = selectSynthesisForecastParticipants(chatRuntimes, chatModels);
          const synthTarget = synthPool.find(p => p.runtimeId === synthesizerId) || synthPool[0];
          const synthForecast = synthTarget ? estimateParallelUsage({
            mode: 'synthesize_compare',
            participants: [{ ...synthTarget, peerCount: completedAnswers.length }],
            synthesizerId: synthTarget.runtimeId,
            planUsage,
            tokenAnalytics: state?.tokenAnalytics,
            historyChars: completedAnswers.reduce((sum, ans) => sum + String(ans.body || '').length, 0),
            calibration: quotaCalibration,
          }) : null;
          const synthWin = synthForecast?.items?.[0]?.primaryWindow;
          const synthEst = synthWin
            ? ` (est. ${formatForecastPercent(synthWin.estimatedPercent)} of ${synthTarget.name}'s ${synthWin.shortLabel})`
            : '';
          synth.title = `Combine these completed answers into one synthesized recommendation${synthEst}`;
          synth.onclick = () => synthesizeComparePrompt(prompt.id);
          footer.append(synth);
          return footer;
        });
        comparisonFooters.set(id, nextDecorations.get(`comparison:${id}`));
      }
    }
    return comparisonGroups.get(id);
  }
  renderHero(!items.length && !active.length && !isBusy);
  const lastItem = items.at(-1);
  let lastDayKey = '';
  for (const msg of items) {
    if (msg === retryBefore) for (const agent of active) typingCard(messages, agent);
    const original = byId.get(msg.responseVersionOf) || msg;
    const turnVersions = msg.senderId === 'you' ? versions.get(original.id)?.filter(item => item === msg || item === original || answeredPrompts.has(item.id)) : null;
    const versionIndex = turnVersions?.indexOf(msg);
    let parent = messages;
    if (msg.senderId === 'you') legacyGroup = null;
    if (msg.senderId !== 'you' && (msg.comparisonId || msg.kind === 'comparison')) {
      const id = msg.comparisonId || (legacyGroup ||= `legacy-${msg.id}`);
      const { group, slots } = comparisonGroup(id, msg.comparisonRuntimeIds);
      const runtimeId = msg.runtimeId || msg.senderId.replace('local:', '');
      if (!slots.has(runtimeId)) slots.set(runtimeId, child(group, 'div', 'comparison-column'));
      parent = slots.get(runtimeId); parent.replaceChildren();
    }
    if (parent === messages) {
      const replyPrompt = byId.get(msg.replyToId);
      const date = byId.get(replyPrompt?.responseVersionOf)?.createdAt || original.createdAt;
      const dk = dayKey(date);
      if (dk && dk !== lastDayKey) {
        lastDayKey = dk;
        const label = formatDayLabel(date);
        decorate(JSON.stringify(['day', msg.id, label]), () => {
          const divider = elem('div', 'day-divider');
          divider.setAttribute('role', 'separator');
          child(divider, 'span', '', label);
          return divider;
        });
      }
    }
    const switchText = switchBefore.get(msg.id);
    if (switchText) decorate(JSON.stringify(['switch', msg.id, switchText]), () => {
      const divider = elem('div', 'agent-switch', switchText);
      divider.setAttribute('role', 'separator');
      return divider;
    });
    const isLastPaused = Boolean(msg.senderId === 'system' && msg.discussPaused && msg === lastItem && !isBusy && !currentRoom.archivedAt);
    const hasBackup = Boolean(msg.backupRoomId && state.conversations.some(c => c.id === msg.backupRoomId));
    const childChats = childChatsForMessage(state.conversations, currentRoom.id, msg);
    const signature = JSON.stringify([msg, original === msg ? null : original, turnVersions?.map(item => item.id), highlightRevision, isLastPaused, Boolean(msg.comparisonId && comparisonFooters.has(msg.comparisonId)), hasBackup, childChats.map(chat => [chat.id, chat.title])]);
    const cached = messageCache.get(msg.id);
    if (cached?.signature === signature) {
      const placeholder = child(parent, 'span', ''); placeholder.reusedNode = cached.node;
      nextCache.set(msg.id, cached);
      if (msg.senderId === 'you' && msg.comparisonId) comparisonGroup(msg.comparisonId, msg.comparisonRuntimeIds);
      continue;
    }
    const wrap = child(parent, 'article', `message ${msg.senderId === 'you' ? 'you' : ''}${msg.member ? ' teammate' : ''} ${msg.kind || 'message'}`);
    wrap.dataset.messageId = msg.id;
    nextCache.set(msg.id, { signature, node: wrap });
    wrap.append(msg.member ? teammateAvatar(teammateName(msg.member)) : createAvatar(msg.senderId));
    const inner = child(wrap, 'div', 'message-body');
    const heading = child(inner, 'div', 'message-top');
    const runtimeName = chatRuntimeNames[msg.runtimeId] || msg.runtimeName;
    if (msg.kind === 'comparison' && msg.runtimeId && agentCompany(msg.runtimeId)) {
      const company = agentCompany(msg.runtimeId);
      const badge = child(heading, 'img', 'company-icon comparison-agent-icon');
      badge.alt = '';
      badge.setAttribute('aria-hidden', 'true');
      badge.dataset.company = company;
      badge.src = `/icons/${company}.svg`;
    }
    child(heading, 'span', 'message-name', senderName(msg));
    const timeNode = child(heading, 'time', 'time', new Date(original.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (original.createdAt) { timeNode.dateTime = original.createdAt; timeNode.title = new Date(original.createdAt).toLocaleString(); }
    if (['comparison', 'fusion', 'task', 'summary'].includes(msg.kind)) child(heading, 'span', 'kind-pill', msg.kind === 'summary' ? 'Compacted summary' : msg.kind);
    if (msg.scheduled) child(heading, 'span', 'kind-pill', 'Scheduled');
    if (msg.pullRequestWatch) child(heading, 'span', 'kind-pill', msg.senderId === 'you' ? 'PR watch' : 'Pull request');
    if (runtimeName && !msg.senderId.startsWith('local:')) child(heading, 'span', 'kind-pill', runtimeName);
    if (msg.runtimeId || msg.senderId.startsWith('local:')) {
      const sessionLabel = msg.sessionMode === 'resumed' ? ' · Session resumed' : msg.sessionMode === 'started' ? ' · New session' : '';
      const label = child(inner, 'div', 'model-label', modelLabel(msg.model, msg.requestedModel) + (msg.requestedEffort ? ` · Thinking: ${THINKING_LABELS[msg.requestedEffort] || msg.requestedEffort}` : '') + (msg.webSearch ? ' · Web search' : '') + sessionLabel);
      label.title = msg.model ? 'Model reported by the agent.' : msg.requestedModel ? 'Model requested for this response. The CLI did not disclose the resolved model ID.' : 'The CLI returned no model metadata. Choose a model in Compare to request a specific model.';
    }
    if (msg.replyToMessageId) {
      const target = byId.get(msg.replyToMessageId);
      const ref = child(inner, 'button', 'reply-ref');
      ref.type = 'button';
      const excerptText = target?.body ? String(target.body).replace(/\s+/g, ' ').trim() : 'Original message';
      const clipped = excerptText.length > 90 ? `${excerptText.slice(0, 89).trimEnd()}…` : excerptText;
      ref.textContent = `↩ ${target ? senderName(target) : 'Message'}: ${clipped}`;
      ref.title = 'Jump to referenced message';
      ref.onclick = () => jumpToMessage(msg.replyToMessageId);
    }
    thinkingTrace(inner, msg.activity, `${msg.replyToId || msg.id}:${msg.runtimeId}:${msg.comparisonId || msg.kind === 'comparison' ? 'comparison' : 'answer'}`);
    if (msg.project) {
      const work = msg.activity || { entries: [], changedFiles: [], stepCount: 0 };
      const files = work.changedFiles.length;
      const record = child(inner, 'details', 'activity-record');
      child(record, 'summary', '', `Worked in ${projectName(msg.project)} · ${accessLabel(msg.project)} · ${work.stepCount} step${work.stepCount === 1 ? '' : 's'}${files ? ` · ${files} file${files === 1 ? '' : 's'} changed` : ''}`);
      child(record, 'p', 'activity-path', msg.project.path);
      if (work.truncated) child(record, 'p', 'activity-path', 'Only the most recent steps were kept.');
      if (work.entries.length) activityList(record, work.entries, { keyPrefix: `saved:${msg.id}` });
      if (files) {
        child(record, 'div', 'activity-files-title', 'Files changed');
        const list = child(record, 'ul', 'activity-files');
        for (const file of work.changedFiles) child(list, 'li', '', file);
      }
    }
    if (msg.attachments?.length) renderMessageAttachments(inner, msg.attachments);
    const bubble = msg.body || !msg.attachments?.length ? child(inner, 'div', 'bubble') : null;
    const parsedCommand = bubble && msg.senderId === 'you' && (!msg.mode || msg.mode === 'ask') ? parseSlashCommand(msg.body || '') : null;
    if (parsedCommand) {
      const hasBody = Boolean(parsedCommand.body.trim());
      bubble.classList.add('has-command');
      if (!hasBody) bubble.classList.add('command-only');
      const header = child(bubble, 'div', 'chat-command-header');
      renderCommandTokens(child(header, 'div', 'chat-command cmd-tokens'), parsedCommand, { showIcons: true });
      if (hasBody) {
        const bodyEl = child(bubble, 'div', 'chat-command-body');
        bodyEl.append(enhanceRichContent(renderMarkdown(parsedCommand.body, { conversationId: currentRoomId, project: currentRoom.project }), { key: msg.id, onPreview: openArtifact }));
      }
    } else if (msg.kind === 'teammate-draft' && msg.teammateDraft && bubble) {
      bubble.classList.add('has-teammate-draft');
      renderTeammateDraftCard(bubble, msg, {
        child,
        runtimeName: id => chatRuntimeNames[id] || id,
        teammateName: id => state.teammates?.find(tm => tm.id === id)?.name || null,
        disabled: Boolean(currentRoom.archivedAt),
        onCreate: createTeammateFromDraft,
        onEdit: draftMsg => teammatesController.openCreateModal(teammateDraftPrefill(draftMsg.teammateDraft, { conversationId: draftMsg.conversationId, messageId: draftMsg.id })),
        onRefine: () => {
          const input = $('draft');
          if (currentMode !== 'ask') { currentMode = 'ask'; renderModes(); renderInspector(); }
          input.value = '/teammate ';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        },
        onDismiss: draftMsg => settleTeammateDraft(draftMsg, 'dismiss'),
        onOpen: draftMsg => openTeammateView(draftMsg.teammateDraft.teammateId),
      });
    } else if (msg.body) {
      bubble?.append(enhanceRichContent(renderMarkdown(msg.body, { conversationId: currentRoomId, project: currentRoom.project }), { key: msg.id, onPreview: openArtifact }));
    }
    if (msg.webSearch && bubble) decorateSources(bubble);
    if (msg.readBy?.length) child(inner, 'div', 'read-by', `Seen by ${msg.readBy.map(id => chatRuntimeNames[id] || id).join(', ')}`).title = 'These agents read this message and chose not to reply.';
    if (msg.todoUpdates?.length) {
      renderMessageTodoUpdates(inner, msg, {
        disabled: Boolean(currentRoom.archivedAt),
        onDecision: decideMessageTodoUpdate,
        onOpenFolder: folderId => openFolderTasks(folderId),
      });
    }
    if (msg.featureProposals?.length) {
      renderMessageFeatureProposals(inner, msg, { state, onOpen: feature => openWorkbench(feature.folderId, 'feature', feature.id) });
    }
    if (hasBackup) {
      const row = child(inner, 'div', 'prompt-actions');
      const openBackup = child(row, 'button', 'prompt-action content-action', 'View full backup');
      openBackup.type = 'button';
      openBackup.onclick = () => setRoom(msg.backupRoomId);
    }
    if (isLastPaused) {
      const row = child(inner, 'div', 'prompt-actions discuss-continue-row');
      const cont = child(row, 'button', 'discuss-continue content-action', 'Continue discussion');
      cont.type = 'button';
      child(cont, 'span', '', ' →');
      cont.onclick = () => continueDiscussion();
    }
    // A teammate's post to people (not a request to agents) has no prompt actions.
    if (msg.senderId === 'you' && !msg.teamNote) {
      const actions = child(inner, 'div', 'prompt-actions');
      for (const [action, label, title] of [
        ['edit', 'Edit prompt', 'Edit this prompt and resend using its original agent settings. The current conversation is saved as a separate chat.'],
        ['retry', 'Retry', 'Generate another response to this prompt in this chat. Project changes already made are kept.'],
        ['branch', 'Branch off', 'Open a new chat with the earlier context and this prompt ready to edit.'],
      ]) {
        const button = iconButton(action, label, 'prompt-action', { iconOnly: true });
        button.title = `${label}: ${title}`;
        actions.append(button);
        button.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
        button.onclick = () => promptAction(msg, action);
      }
      if (msg.workspaceChanges) {
        const changes = child(actions, 'button', 'prompt-action turn-changes-button', 'Turn changes');
        changes.type = 'button';
        changes.onclick = () => {
          const tree = currentRoom.worktrees?.find(item => item.path === msg.workspaceChanges.folder);
          if (!tree && currentRoom.project?.path !== msg.workspaceChanges.folder) {
            toast('Attach the original project to view this turn’s changes.');
            return;
          }
          selectedTrees.set(currentRoom.id, tree?.id || '');
          diffSelections.set(currentRoom.id, { source: 'turn', revision: msg.id });
          openWorkspacePanel('diff');
        };
      }
      const del = iconButton('trash', 'Delete turn', 'prompt-action', { iconOnly: true });
      del.title = 'Delete this prompt and its replies (with Undo)';
      del.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
      del.onclick = () => deleteMessage(msg);
      actions.append(del);
      if (turnVersions?.length > 1) {
        const chooser = child(inner, 'div', 'response-versions');
        chooser.dataset.responseVersionRoot = original.id;
        chooser.setAttribute('role', 'group');
        chooser.setAttribute('aria-label', 'Response versions');
        const count = elem('span', 'response-version-count', `${versionIndex + 1} of ${turnVersions.length}`);
        count.setAttribute('aria-live', 'polite');
        for (const [direction, offset, label] of [['previous', -1, 'Previous response version'], ['next', 1, 'Next response version']]) {
          const button = iconButton(direction, label, 'response-version-button', { iconOnly: true });
          const target = turnVersions[versionIndex + offset];
          button.dataset.versionDirection = direction;
          if (target) {
            button.dataset.versionId = target.id;
            button.onclick = () => switchResponseVersion(original, target.id, direction);
          }
          chooser.append(button);
          if (offset < 0) chooser.append(count);
        }
      }
    }
    const replyActions = msg.senderId !== 'you' && msg.senderId !== 'system' && msg.body ? child(inner, 'div', 'prompt-actions reply-actions') : null;
    if (replyActions) {
      const copy = iconButton('copy', 'Copy', 'prompt-action copy-action', { iconOnly: true });
      copy.title = 'Copy as Markdown (Shift+click for formatted, right-click for options)';
      copy.onclick = async event => {
        if (event.shiftKey) {
          const clean = cleanBubbleContents(bubble);
          flashCopied(copy, await copyText(clean.text || msg.body, clean.html || undefined));
        } else {
          flashCopied(copy, await copyText(msg.body));
        }
      };
      copy.addEventListener('contextmenu', event => {
        event.preventDefault();
        openCopyFormatMenu(copy, { markdown: msg.body, bubble, event, onCopied: ok => flashCopied(copy, ok) });
      });
      replyActions.append(copy);
      // Ask replies can be regenerated; comparisons, syntheses and discussions have their own retries.
      const askPrompt = msg.replyToId && !msg.comparisonId && !msg.discussion && msg.senderId !== 'fusion'
        && items.find(item => item.id === msg.replyToId && item.senderId === 'you' && (item.mode || 'ask') === 'ask');
      if (askPrompt) {
        const regenerate = iconButton('retry', 'Regenerate', 'prompt-action', { iconOnly: true });
        replyActions.append(regenerate);
        regenerate.title = 'Generate another response with the original agent settings. Project changes already made are kept.';
        regenerate.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
        regenerate.onclick = () => promptAction(askPrompt, 'retry');
      }
      if (msg.kind === 'comparison' && msg.runtimeId) {
        const cont = iconButton('continue', `Continue with ${runtimeName || msg.runtimeId}`, 'prompt-action continue-action');
        cont.title = `Switch to Ask with ${runtimeName || msg.runtimeId}${msg.model || msg.requestedModel ? ` (${msg.model || msg.requestedModel})` : ''}`;
        cont.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
        cont.onclick = () => continueWithAgent(msg);
        replyActions.append(cont);
      }
    }
    const synthesisPrompt = msg.replyToId && items.find(item => item.id === msg.replyToId && item.senderId === 'you' && (item.mode === 'fusion' || (item.mode === 'compare' && item.synthesisConfig)));
    if (synthesisPrompt && (msg.comparisonId === synthesisPrompt.id || msg.senderId === 'fusion')) {
      const actions = replyActions || child(inner, 'div', 'prompt-actions');
      const button = iconButton('retry', msg.senderId === 'fusion' ? 'Retry synthesis' : 'Retry agent', 'prompt-action', { iconOnly: true });
      actions.append(button);
      button.title = msg.senderId === 'fusion' ? 'Retry synthesis: Synthesize the current agent answers again.' : 'Retry agent: Run this agent again, then regenerate the final synthesis using all current answers.';
      button.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
      button.onclick = async () => {
        const source = room();
        if (roomBusy(source.id) || conversationMutation || source.archivedAt) return;
        await runPromptRequest(source.id, `/api/conversations/${source.id}/messages/${msg.id}/retry-synthesis`, {}, {
          label: msg.senderId === 'fusion' ? 'Retrying synthesis...' : 'Retrying agent and refreshing synthesis...',
        });
      };
    } else if (msg.kind === 'error') {
      const actions = replyActions || child(inner, 'div', 'prompt-actions');
      const linkedPrompt = msg.replyToId
        ? items.find(item => item.id === msg.replyToId && item.senderId === 'you')
        : items.slice(0, items.indexOf(msg)).findLast(item => item.senderId === 'you');
      if (linkedPrompt) {
        const retryErr = iconButton('retry', 'Retry prompt', 'prompt-action');
        retryErr.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
        retryErr.onclick = () => promptAction(linkedPrompt, 'retry');
        actions.append(retryErr);
      }
      const dismissErr = iconButton('trash', 'Dismiss error', 'prompt-action', { iconOnly: true });
      dismissErr.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
      dismissErr.onclick = () => deleteMessage(msg);
      actions.append(dismissErr);
    }
    enhanceMessage(wrap, original, {
      quote: quoteToComposer,
      addTodo: addSelectionToTodo,
      canTodo: () => {
        const current = room();
        return Boolean(current && !current.draft && !current.archivedAt && current.folderId && state?.folders?.some(f => f.id === current.folderId));
      },
      setStarred,
      onReply: setReplyTarget,
      onReact: toggleReaction,
      isDiscuss: Boolean(msg.discussion || msg.mode === 'discuss'),
    });
    renderChildLinks(wrap.querySelector('.message-body') || wrap, childChats);
    if (msg.senderId === 'you' && msg.comparisonId) comparisonGroup(msg.comparisonId, msg.comparisonRuntimeIds);
  }
  for (const agent of retryBefore ? [] : active) {
    const grouped = comparisonGroups.get(operation.replyToId)?.slots.get(agent.runtimeId);
    if (grouped && agent.phase === 'comparison') { grouped.replaceChildren(); typingCard(grouped, agent, false, operation.replyToId); }
    else if (!grouped || operation.mode === 'fusion') typingCard(messages, agent);
  }
  // Comparison containers are stable too; reconcile their columns before the root.
  for (const group of messages.querySelectorAll('.comparison-grid')) {
    const key = [...comparisonGroups].find(([, value]) => value.group === group)?.[0];
    group.dataset.comparisonKey = key;
    const old = [...liveMessages.children].find(node => node.dataset.comparisonKey === key);
    [...group.children].forEach((column, index) => {
      const currentColumn = old?.children[index];
      reconcileThread(currentColumn || column, column);
      if (currentColumn) column.reusedNode = currentColumn;
    });
    if (old) { reconcileThread(old, group); group.reusedNode = old; }
  }
  reconcileThread(liveMessages, messages);
  for (const button of liveMessages.querySelectorAll('.prompt-actions .prompt-action:not(.copy-action):not(.reply-action):not(.react-action):not(.star-action)')) {
    button.disabled = isBusy || conversationMutation || Boolean(operation) || Boolean(currentRoom.archivedAt);
  }
  for (const button of liveMessages.querySelectorAll('.response-version-button')) {
    button.disabled = !button.dataset.versionId || isBusy || conversationMutation || Boolean(operation);
  }
  messageCache = nextCache;
  liveCardViews = nextLiveViews;
  threadDecorations = nextDecorations;
  if (!preserveScroll || atBottom || roomChanged) liveMessages.scrollTop = liveMessages.scrollHeight;
  else if (liveMessages.scrollTop !== previousTop) liveMessages.scrollTop = previousTop;
  updateScrollTimeline(items, nextCache);
  if (threadFindOpen) applyThreadFindHighlights({ scroll: false });
  syncThreadFindVisibility();
  updateJumpButton();
  renderCurrentStars();
}
// Code renders plain until the highlighter arrives, then the thread is drawn again once.
whenHighlighterReady().then(() => { highlightRevision++; if (state && room()) renderMessages({ preserveScroll: true }); });
function renderInspector() {
  const participants = $('participants'); participants.replaceChildren();
  const comparing = multiAgent();
  const ids = currentMode === 'fusion' ? enabledGroupRuntimes().map(r => r.id) : comparing ? compareAgentIds() : [resolvedRuntime()?.id].filter(Boolean);
  for (const id of ids) {
    const agent = chatRuntimes.find(r => r.id === id);
    if (!agent) continue;
    const item = child(participants, 'div', 'inspector-person'); item.append(createAvatar(`local:${id}`));
    const info = child(item, 'div'); child(info, 'span', 'name', chatRuntimeNames[id]);
    child(info, 'span', 'role', agent.enabled ? currentMode === 'fusion' ? 'Best available model (automatic)' : modelName(id, comparing ? compareModel(id) : chatModel(id)) || defaultModelLabel(id) : 'Unavailable');
  }
  renderSessionInspector();
  renderTasksInspectorView();
}
function renderSessionInspector() {
  const section = $('sessionSection');
  const panel = $('sessionPanel');
  if (!section || !panel || !state) return;
  const selected = room();
  if (!selected || selected.draft) {
    section.hidden = true;
    panel.replaceChildren();
    return;
  }
  const items = threadMessages(selected.id);
  const substantive = items.filter(m => !['info', 'error'].includes(m.kind));
  const latestAsk = items.findLast(m => m.senderId !== 'you' && m.senderId !== 'system' && m.kind !== 'comparison' && !m.discussion && m.sessionMode);
  const isBusy = roomBusy(selected.id);
  section.hidden = false;
  panel.replaceChildren();
  const mode = currentMode === 'discuss' ? 'discuss' : 'ask';
  const modeNote = mode === 'discuss' ? 'Native agents resume their Discuss sessions' : latestAsk?.sessionMode === 'resumed'
    ? `Resumed ${chatRuntimeNames[latestAsk.runtimeId] || latestAsk.runtimeId || 'agent'} session`
    : latestAsk?.sessionMode === 'started'
      ? `Started fresh ${chatRuntimeNames[latestAsk.runtimeId] || latestAsk.runtimeId || 'agent'} session`
      : 'Native Ask turns resume memory automatically';
  child(panel, 'p', 'project-empty', `${modeNote} · ${items.length} message${items.length === 1 ? '' : 's'}`);
  const row = child(panel, 'div', 'session-panel-actions');
  const reset = child(row, 'button', 'secondary-button', 'Reset memory');
  reset.type = 'button';
  reset.disabled = isBusy;
  reset.onclick = async () => {
    try {
      await request(`/api/conversations/${selected.id}/sessions?mode=${mode}`, { method: 'DELETE' });
      renderConversationContext();
      toast(mode === 'discuss' ? 'The next discussion will start new agent sessions.' : 'The next Ask will start a new agent session.');
    }
    catch (error) { toast(error.message, { tone: 'error' }); }
  };
  const compact = child(row, 'button', 'secondary-button', 'Compact');
  compact.type = 'button';
  compact.disabled = isBusy || Boolean(selected.archivedAt) || substantive.length < 4;
  compact.title = substantive.length < 4 ? 'Send a couple of exchanges before compacting' : 'Summarize earlier messages while keeping a backup branch';
  compact.onclick = () => compactConversation(selected);
}
function renderModes() {
  const selected = room();
  $('roomTitle').textContent = selected.title;
  $('roomSubtitle').textContent = '';
  $('roomSubtitle').hidden = true;
  $('chatPage').classList.toggle('is-draft', Boolean(selected.draft));
  $('chatPage').classList.toggle('is-discuss', currentMode === 'discuss');
  syncChatPanelToggles();
  document.querySelectorAll('#modeSwitch [data-mode]').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === currentMode);
    b.disabled = Boolean(selected.askWorkspace && b.dataset.mode !== 'ask');
  });
  const hints = { ask: 'Type / for commands', compare: 'Independent answers · Selected agents (minimum 2)', fusion: 'Best model from each enabled provider, then best overall model', discuss: '@mention an agent to request a reply' };
  syncPromptSuggestion();
  const folder = selected.project ? projectApplies() ? ` · Works in ${projectName(selected.project)} (${accessLabel(selected.project).toLowerCase()})` : worktreeMode() ? ' · Isolated Git worktrees' : ' · Conversation only' : '';
  $('modeHint').textContent = hints[currentMode] + folder;
  syncDraftCommand();
  if (document.activeElement !== $('draft')) mentionController?.close();
  else if (mentionController?.isOpen()) mentionController.refresh();
  renderCompareAgents();
  renderProject();
  renderRoomNotes();
  renderLinkedTaskBanner();
  renderUsageForecast();
}
function renderRoomNotes() {
  const selected = room();
  const notes = discussionSettings(selected).notes || '';
  const discussing = currentMode === 'discuss';
  $('addRoomNotes').hidden = !discussing;
  $('pinnedRoomNotes').hidden = !discussing || !notes;
  $('roomNotesPreview').textContent = notes.replace(/\s+/g, ' ').slice(0, 220);
}
let editingRoomNotes = null;
function openRoomNotes() {
  const selected = room();
  const notes = discussionSettings(selected).notes || '';
  const readOnly = Boolean(selected.archivedAt);
  editingRoomNotes = { selected, notes };
  $('roomNotesText').readOnly = readOnly;
  $('roomNotesText').value = notes;
  $('saveRoomNotes').hidden = readOnly;
  $('cancelRoomNotes').textContent = readOnly ? 'Close' : 'Cancel';
  $('roomNotesDialog').showModal();
  $('roomNotesText').focus();
}
$('addRoomNotes').onclick = $('pinnedRoomNotes').onclick = openRoomNotes;
$('cancelRoomNotes').onclick = () => $('roomNotesDialog').close();
$('roomNotesDialog').addEventListener('close', () => { editingRoomNotes = null; });
$('roomNotesForm').onsubmit = async event => {
  event.preventDefault();
  const editor = editingRoomNotes;
  const notes = $('roomNotesText').value.trim();
  const save = $('saveRoomNotes');
  if (!editor || editor.selected.archivedAt || save.disabled) return;
  if (notes === editor.notes) { $('roomNotesDialog').close(); return; }
  save.disabled = true;
  try {
    if (editor.selected.draft) {
      draftDiscussion = { ...draftDiscussion, notes };
      await createFromDraft($('draft').value);
      saveDraft();
    } else await updateDiscussion(editor.selected, { notes, expectedNotes: editor.notes });
    const completed = editingRoomNotes === editor;
    if (completed) $('roomNotesDialog').close();
    render();
    if (completed && currentMode === 'discuss') $(notes ? 'pinnedRoomNotes' : 'addRoomNotes').focus();
  } catch (error) { toast(error.message, { tone: 'error' }); }
  finally { save.disabled = false; }
};
function renderProject() {
  const selected = room(); if (!selected) return;
  const isBusy = roomBusy(selected.id);
  const project = selected.project;
  const remote = selected.remote;
  const workspace = selected.askWorkspace;
  const worktreeButton = $('askWorktreeButton');
  worktreeButton.hidden = !project || workspace || currentMode !== 'ask' || Boolean(remote || selected.archivedAt || parseWslFolder(project.path)) || projectMode(project) === 'read';
  worktreeButton.disabled = isBusy;
  worktreeButton.textContent = selected.draft && draftAskWorktree ? 'Worktree from ' + draftAskWorktree.label : selected.draft ? 'New worktree' : 'New worktree chat';
  $('newProjectChat').hidden = !project?.path || selected.draft;
  const chip = $('projectChip');
  chip.textContent = workspace ? workspace.branch : remote ? remoteLabel(remote, state.machines) : project ? `${projectName(project)} · ${accessLabel(project)}` : 'Add project folder';
  chip.className = `project-chip${project ? ` attached access-${projectMode(project)}` : ''}${remote ? ' attached remote' : ''}`;
  chip.title = workspace ? `${workspace.branch}\n${workspace.path}\nOpen workspace actions` : remote ? `${remoteMachines.machineName(remote.machineId)}:${remote.path}\nRemote folder over SSH. Terminals and agents you start here run on that machine. Click to change.` : project ? `${project.path}\nAsk replies run in this folder. Click to change.` : 'Let an agent work inside a folder on this computer or on a remote machine.';
  $('worktreeOption').hidden = !project || currentMode === 'ask';
  $('useWorktrees').checked = worktreeMode();
  $('useWorktrees').disabled = currentMode === 'discuss' && (isBusy || discussionSaves.has(selected.id));
  chip.disabled = isBusy;
  const panel = $('projectPanel'); panel.replaceChildren();
  if (!selected.draft) {
    const tools = child(panel, 'button', 'secondary-button', 'Tools and skills…');
    tools.type = 'button';
    tools.disabled = Boolean(selected.archivedAt);
    tools.onclick = workspaceTools.openScope;
  }
  if (remote && !selected.draft) {
    remoteMachines.renderRemotePanel(panel, selected, { busy: isBusy, change: openProjectDialog });
    return;
  }
  if (!project) {
    child(panel, 'p', 'project-empty', 'No folder attached. Replies are conversation only.');
    const attach = child(panel, 'button', 'secondary-button', 'Attach a folder…'); attach.type = 'button'; attach.disabled = isBusy; attach.onclick = openProjectDialog;
    return;
  }
  child(panel, 'p', 'project-path', project.path).title = project.path;
  const access = child(panel, 'div', 'speed-tabs project-access'); access.setAttribute('role', 'group'); access.setAttribute('aria-label', 'Project access');
  for (const [value, label, title] of projectPermissions) {
    const tab = child(access, 'button', 'speed-tab', label); tab.type = 'button'; tab.title = title; tab.disabled = isBusy;
    tab.setAttribute('aria-pressed', String(projectMode(project) === value));
    tab.onclick = () => { if (project.access !== value) saveProject({ path: project.path, access: value }); };
  }
  child(panel, 'p', 'project-empty', projectPermissions.find(([mode]) => mode === projectMode(project))?.[2] || 'Read-only until you choose a permission mode.');
  if (workspace) {
    renderAskWorktreeActions(panel, selected, isBusy);
    return;
  }
  const change = child(panel, 'button', 'secondary-button', 'Change or detach…'); change.type = 'button'; change.disabled = isBusy; change.onclick = openProjectDialog;
  multiRepo.render(panel, selected, { busy: isBusy });
}
let worktreeOptionsRequest = 0;
let worktreeOptions = null;
let worktreeSource = 'branch';
function setAskWorktreeSource(source) {
  worktreeSource = source;
  $('askWorktreeFromBranch').setAttribute('aria-pressed', String(source === 'branch'));
  $('askWorktreeFromPullRequest').setAttribute('aria-pressed', String(source === 'pr'));
  $('askWorktreeBranchFields').hidden = source !== 'branch';
  $('askWorktreePullRequestFields').hidden = source !== 'pr';
}
async function loadAskWorktreeOptions(ref, { pullRequest } = {}) {
  const requestId = ++worktreeOptionsRequest;
  const project = room()?.project;
  const dialog = $('askWorktreeDialog');
  const select = $('askWorktreeBase');
  const status = $('askWorktreeStatus');
  const scriptToggle = $('askWorktreeEnableScripts');
  worktreeOptions = null;
  $('chooseAskWorktree').disabled = true;
  $('askWorktreeScripts').hidden = true;
  select.disabled = true;
  if (worktreeSource === 'pr' && !pullRequest) {
    status.textContent = 'Enter a pull request from this repository, then choose Find.';
    return;
  }
  status.textContent = pullRequest ? 'Fetching the pull request…' : 'Reading base branches…';
  try {
    const info = await request('/api/project/ask-worktree', { method: 'POST', body: JSON.stringify({ project, ref, ...(pullRequest ? { pullRequest } : {}) }) });
    if (requestId !== worktreeOptionsRequest || !dialog.open || room()?.project?.path !== project?.path) return;
    worktreeOptions = info;
    select.replaceChildren(...info.branches.map(branch => new Option(branch.label, branch.ref)));
    select.value = info.ref;
    select.disabled = false;
    status.textContent = info.pullRequest
      ? `#${info.pullRequest.number} ${info.pullRequest.title} · ${info.pullRequest.headRef} at ${info.commit.slice(0, 8)}${info.pullRequest.crossRepository ? ' · from a fork' : ''}`
      : 'The new branch starts at ' + info.commit.slice(0, 8) + '.';
    $('askWorktreeScripts').hidden = !Object.keys(info.scripts).length;
    $('askWorktreeCommands').textContent = Object.entries(info.scripts).map(([phase, command]) => phase + '\n' + command).join('\n\n');
    scriptToggle.checked = Boolean(draftAskWorktree?.enableScripts && draftAskWorktree.fingerprint === info.fingerprint);
    $('chooseAskWorktree').disabled = false;
  } catch (error) {
    if (requestId !== worktreeOptionsRequest || !dialog.open) return;
    status.textContent = error.message;
    select.disabled = !select.options.length;
  }
}
// From the review queue: a new chat in the matching local repository, starting the worktree dialog at the PR.
function startPullRequestWorktree(project, url) {
  setRoom(DRAFT_ID);
  currentMode = 'ask';
  draftProject = { path: project.path, access: project.access };
  draftAskWorktree = null;
  render();
  openAskWorktreeDialog({ pullRequest: url });
}
// Opens New worktree for the current project; a pull request (number or URL) starts it from that PR.
function openAskWorktreeDialog({ pullRequest, source } = {}) {
  const selected = room();
  if (!selected?.project || roomBusy(selected.id)) return;
  if (!selected.draft) {
    setRoom(DRAFT_ID);
    draftProject = { path: selected.askWorkspace ? selected.askWorkspace.source : selected.project.path, access: selected.project.access };
    draftAskWorktree = null;
    render();
  }
  $('askWorktreeBase').replaceChildren();
  $('clearAskWorktree').hidden = !draftAskWorktree;
  const prDraft = pullRequest || draftAskWorktree?.pullRequest || '';
  setAskWorktreeSource(prDraft || source === 'pr' ? 'pr' : 'branch');
  $('askWorktreePullRequest').value = prDraft;
  $('askWorktreeDialog').showModal();
  void loadAskWorktreeOptions(draftAskWorktree?.ref, { pullRequest: prDraft || undefined });
}
$('askWorktreeButton').onclick = () => openAskWorktreeDialog();
$('askWorktreeFromBranch').onclick = () => { setAskWorktreeSource('branch'); void loadAskWorktreeOptions(); };
$('askWorktreeFromPullRequest').onclick = () => {
  setAskWorktreeSource('pr');
  $('askWorktreePullRequest').focus();
  const value = $('askWorktreePullRequest').value.trim();
  void loadAskWorktreeOptions(undefined, { pullRequest: value || undefined });
};
$('askWorktreeFindPullRequest').onclick = () => void loadAskWorktreeOptions(undefined, { pullRequest: $('askWorktreePullRequest').value.trim() || undefined });
$('askWorktreePullRequest').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  $('askWorktreeFindPullRequest').click();
});
$('askWorktreePullRequest').addEventListener('input', () => {
  worktreeOptionsRequest++;
  worktreeOptions = null;
  $('chooseAskWorktree').disabled = true;
});
$('closeAskWorktree').onclick = () => $('askWorktreeDialog').close();
$('clearAskWorktree').onclick = () => {
  draftAskWorktree = null;
  $('askWorktreeDialog').close();
  renderProject();
};
$('askWorktreeBase').onchange = event => void loadAskWorktreeOptions(event.target.value);
$('askWorktreeForm').onsubmit = event => {
  event.preventDefault();
  if (!worktreeOptions || !room()?.draft) return;
  const { ref, fingerprint, branches, pullRequest } = worktreeOptions;
  draftAskWorktree = pullRequest
    ? { pullRequest: pullRequest.url, fingerprint, enableScripts: $('askWorktreeEnableScripts').checked, label: 'PR #' + pullRequest.number }
    : { ref, fingerprint, enableScripts: $('askWorktreeEnableScripts').checked, label: branches.find(branch => branch.ref === ref).label };
  $('askWorktreeDialog').close();
  renderProject();
  $('draft').focus();
};
function renderAskWorktreeActions(panel, selected, busy) {
  const workspace = selected.askWorkspace;
  child(panel, 'p', 'project-empty', 'Base: ' + workspace.baseRef.replace(/^refs\/(heads|remotes)\//, '') + ' · ' + workspace.base.slice(0, 8));
  if (!workspace.enabledScripts) return;
  const controls = child(panel, 'div', 'review-actions');
  const enabled = !busy && !selected.archivedAt && projectMode(selected.project) !== 'read';
  const addAction = (action, label) => {
    const button = child(controls, 'button', 'secondary-button', label);
    button.type = 'button';
    button.disabled = !enabled;
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await request('/api/conversations/' + selected.id + '/workspace-actions', {
          method: 'POST', body: JSON.stringify({ action }),
        });
        if (result.terminal) await terminalDrawer.showTerminal(selected.id, result.terminal.id);
        else if (action === 'stop-dev') toast('Dev server stopped.');
        else if (result.action?.phase === action) toast(label + ' · ' + result.action.status);
        if (room()?.id === selected.id) { await refreshChatProgress(); renderProject(); }
      } catch (error) { toast(error.message, { tone: 'error' }); }
      finally { button.disabled = !enabled; }
    };
  };
  if (workspace.scripts.setup) addAction('setup', workspace.setupStatus === 'Passed' ? 'Run setup' : 'Retry setup');
  if (workspace.scripts.dev) { addAction('dev', 'Start dev server'); addAction('stop-dev', 'Stop dev server'); }
  if (workspace.scripts.test) addAction('test', 'Run tests');
  if (workspace.scripts.cleanup) addAction('cleanup', 'Run cleanup');
  addAction('disable', 'Disable actions');
  if (workspace.lastAction) {
    const output = child(panel, 'details', '');
    child(output, 'summary', '', workspace.lastAction.phase + ' · ' + workspace.lastAction.status);
    child(output, 'pre', 'workspace-action-log', workspace.lastAction.output || 'No command output.');
  }
}
// Child repositories of a multi-repo project folder, shown under the folder in the inspector.
const multiRepo = installMultiRepo({
  request, child, toast, confirmAction,
  canEdit: () => projectMode(room()?.project) !== 'read',
  createChat: project => { const selected = room(); if (selected) void createChatIn(selected.folderId, project); },
  openTerminal: terminalDrawer.openProjectTerminal,
});
async function saveProject(project) {
  const selected = room(); if (!selected || roomBusy(selected.id)) return false;
  // The draft has no server record yet; its folder is attached when the chat is created.
  if (selected.draft) {
    if (draftProject?.path !== project?.path || project?.access === 'read') draftAskWorktree = null;
    draftProject = project;
    if (!project) delete draftDiscussion.worktrees;
    render();
    return true;
  }
  try {
    await request(`/api/conversations/${selected.id}/project`, { method: 'PUT', body: JSON.stringify({ project }) });
    render();
    return true;
  } catch (error) { toast(error.message); return false; }
}
let projectSource = 'local';
let wslDistros = null;
// \\wsl.localhost\Ubuntu\home\me\repo → { distro, linuxPath } (mirrors src/wsl.js).
function parseWslFolder(value) {
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)((?:\\[^\\]*)*)$/i.exec(String(value || ''));
  return match ? { distro: match[1], linuxPath: match[2].replace(/\\/g, '/').replace(/\/+$/, '') || '/' } : null;
}
async function loadWslDistros() {
  const select = $('projectWslDistro');
  const current = parseWslFolder(room()?.project?.path)?.distro || select.value;
  if (!wslDistros) {
    select.replaceChildren(elem('option', '', 'Looking for distributions…'));
    try { wslDistros = await request('/api/wsl'); }
    catch (error) { wslDistros = { available: false, distros: [], reason: error.message }; }
  }
  if (projectSource !== 'wsl') return;
  const { distros = [], reason } = wslDistros;
  select.replaceChildren(...(distros.length ? distros.map(name => { const option = elem('option', '', name); option.value = name; return option; }) : [elem('option', '', reason || 'No WSL distributions found.')]));
  select.disabled = !distros.length;
  if (distros.includes(current)) select.value = current;
  $('saveProject').disabled = !distros.length;
  // A failed lookup is retried the next time the tab opens, for example after `wsl --install`.
  if (!distros.length) wslDistros = null;
}
function setProjectSource(source) {
  projectSource = ['git', 'remote', 'wsl'].includes(source) ? source : 'local';
  $('projectSourceLocal').setAttribute('aria-pressed', String(projectSource === 'local'));
  $('projectSourceGit').setAttribute('aria-pressed', String(projectSource === 'git'));
  $('projectSourceRemote').setAttribute('aria-pressed', String(projectSource === 'remote'));
  $('projectSourceWsl').setAttribute('aria-pressed', String(projectSource === 'wsl'));
  $('projectWslFields').hidden = projectSource !== 'wsl';
  $('projectWslPath').required = projectSource === 'wsl';
  $('projectLocalFields').hidden = projectSource !== 'local';
  $('projectGitFields').hidden = projectSource !== 'git';
  $('projectRemoteFields').hidden = projectSource !== 'remote';
  $('projectAccessLabel').hidden = $('projectPermissions').hidden = projectSource === 'remote';
  $('projectPath').required = projectSource === 'local';
  $('projectGitUrl').required = projectSource === 'git';
  $('projectRemotePath').required = projectSource === 'remote';
  if (projectSource === 'remote') {
    const machines = state?.machines || [];
    const select = $('projectMachine');
    const current = room()?.remote?.machineId || select.value;
    select.replaceChildren(...machines.map(machine => { const option = elem('option', '', machine.name); option.value = machine.id; return option; }));
    if (machines.some(machine => machine.id === current)) select.value = current;
    $('projectRemoteEmpty').hidden = machines.length > 0;
    $('projectRemoteChoice').hidden = !machines.length;
    $('saveProject').textContent = 'Connect';
    $('saveProject').disabled = !machines.length;
    return;
  }
  $('saveProject').disabled = false;
  const project = room()?.project;
  $('saveProject').textContent = projectSource === 'git' ? 'Clone & use' : project ? 'Save' : 'Use folder';
  if (projectSource === 'wsl') loadWslDistros();
}
function openProjectDialog() {
  const project = room()?.project; if (roomBusy() || !room()) return;
  const remote = room()?.remote;
  $('projectPath').value = project?.path || '';
  $('projectRemotePath').value = remote?.path || '';
  $('projectGitUrl').value = '';
  $('projectGitBranch').value = '';
  const wslFolder = parseWslFolder(project?.path);
  $('projectWslPath').value = wslFolder?.linuxPath || '';
  $('projectSourceWsl').hidden = !state.capabilities?.wsl;
  const choices = $('projectPermissions');
  choices.replaceChildren();
  if (projectMode(project) === 'read') child(choices, 'small', '', 'Currently read-only. Choose a mode to enable changes.');
  for (const [mode, name, help] of projectPermissions) {
    const label = child(choices, 'label');
    const input = child(label, 'input');
    input.type = 'radio'; input.name = 'projectAccess'; input.value = mode;
    input.checked = mode === projectMode(project);
    const description = child(label, 'span');
    child(description, 'strong', '', name); child(description, 'small', '', help);
  }
  $('browseProject').hidden = !globalThis.convokeFiles && !state.capabilities.folderPicker;
  $('detachProject').hidden = !project && !remote;
  setProjectSource(remote ? 'remote' : wslFolder && state.capabilities?.wsl ? 'wsl' : 'local');
  $('projectDialog').showModal();
  (remote ? $('projectRemotePath') : projectSource === 'wsl' ? $('projectWslPath') : $('projectPath')).focus();
}
$('projectChip').onclick = () => room()?.askWorkspace ? openWorkspacePanel('workspace') : openProjectDialog();
$('useWorktrees').onchange = () => {
  const worktrees = $('useWorktrees').checked;
  if (currentMode === 'discuss') return saveDiscussionSettings({ worktrees });
  compareWorktrees = worktrees;
  render();
};
$('closeProject').onclick = $('cancelProject').onclick = () => $('projectDialog').close();
$('projectSourceLocal').onclick = () => { setProjectSource('local'); $('projectPath').focus(); };
$('projectSourceGit').onclick = () => { setProjectSource('git'); $('projectGitUrl').focus(); };
$('projectRemoteEmpty').querySelector('a').onclick = () => $('projectDialog').close();
$('projectSourceWsl').onclick = () => { setProjectSource('wsl'); $('projectWslPath').focus(); };
$('projectSourceRemote').onclick = () => { setProjectSource('remote'); (state?.machines?.length ? $('projectRemotePath') : $('projectSourceRemote')).focus(); };
// Attaches a folder on a remote machine. On the new-chat screen this first creates the conversation.
async function saveRemote(remote) {
  let selected = room(); if (!selected || roomBusy(selected.id)) return false;
  try {
    if (selected.draft) {
      const machine = state.machines.find(item => item.id === remote.machineId);
      const folder = remote.path.replace(/\/+$/, '').split('/').pop() || remote.path;
      const { room: created } = await request('/api/conversations', { method: 'POST', body: JSON.stringify({ title: `${folder} on ${machine?.name || remote.machineId}` }) });
      try { await request(`/api/conversations/${created.id}/remote`, { method: 'PUT', body: JSON.stringify({ remote }) }); }
      catch (error) { await request(`/api/conversations/${created.id}`, { method: 'DELETE' }).catch(() => {}); throw error; }
      draftProject = null;
      setRoom(created.id);
    } else {
      await request(`/api/conversations/${selected.id}/remote`, { method: 'PUT', body: JSON.stringify({ remote }) });
    }
    render();
    return true;
  } catch (error) { toast(error.message, { tone: 'error' }); render(); return false; }
}
$('browseProject').onclick = async () => {
  $('browseProject').disabled = true;
  try {
    const folder = globalThis.convokeFiles ? await globalThis.convokeFiles.pickFolder() : (await request('/api/project/pick', { method: 'POST', body: '{}' })).path;
    if (folder) $('projectPath').value = folder;
  }
  catch (error) { toast(error.message); }
  finally { $('browseProject').disabled = false; }
};
$('detachProject').onclick = async () => { if (await (room()?.remote ? saveRemote(null) : saveProject(null))) $('projectDialog').close(); };
$('projectForm').addEventListener('submit', async event => {
  event.preventDefault();
  const access = document.querySelector('[name="projectAccess"]:checked')?.value || 'read';
  if (projectSource === 'remote') {
    const path = $('projectRemotePath').value.trim();
    if (!path) { $('projectRemotePath').reportValidity(); return; }
    $('saveProject').disabled = true;
    $('saveProject').textContent = 'Connecting…';
    try { if (await saveRemote({ machineId: $('projectMachine').value, path })) $('projectDialog').close(); }
    finally { $('saveProject').disabled = false; $('saveProject').textContent = 'Connect'; }
    return;
  }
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
  if (projectSource === 'wsl') {
    const distro = $('projectWslDistro').value;
    const linuxPath = $('projectWslPath').value.trim().replace(/\/+$/, '');
    if (!linuxPath.startsWith('/') || linuxPath.split('/').includes('..')) { toast('Enter an absolute Linux path, such as /home/me/project.'); $('projectWslPath').focus(); return; }
    if (!wslDistros?.distros?.includes(distro)) { toast('Choose an installed WSL distribution.'); return; }
    if (await saveProject({ path: `\\\\wsl.localhost\\${distro}${linuxPath.replace(/\//g, '\\')}`, access })) $('projectDialog').close();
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
  renderApprovals(); syncOperationState();
  renderNavigation(); renderPage(); renderTokenUsage(state, currentRoomId);
  renderParentBanner(selected); sideChats.render();
  pluginPanels.update();
  $('roomActionsButton').hidden = !selected || selected.draft;
  $('roomActionsButton').disabled = conversationMutation;
  if (!selected || selected.draft || conversationMutation) $('roomActionsMenu').hidePopover();
  $('moveRoom').disabled = $('renameRoom').disabled = conversationMutation;
  $('regenerateTitle').disabled = !titleRegenerable(selected);
  document.querySelector('.compose-area').hidden = !selected || Boolean(selected.archivedAt);
  $('pinRoom').textContent = selected?.pinnedAt ? 'Unpin' : 'Pin';
  $('pinRoom').disabled = conversationMutation;
  $('snoozeRoom').textContent = snoozeActive(selected) ? 'Unsnooze' : 'Snooze…';
  $('snoozeRoom').disabled = conversationMutation || Boolean(selected?.archivedAt);
  $('moveRoomMachine').hidden = !selected?.project?.path || Boolean(selected?.askWorkspace) || Boolean(selected?.remote);
  $('moveRoomMachine').disabled = conversationMutation || !canMoveToMachine(selected);
  $('archiveRoom').textContent = selected?.archivedAt ? 'Restore' : 'Archive';
  const running = roomBusy(selected?.id);
  const substantiveCount = selected && !selected.draft ? threadMessages(selected.id).filter(m => !['info', 'error'].includes(m.kind)).length : 0;
  if ($('compactRoom')) $('compactRoom').disabled = conversationMutation || running || Boolean(selected?.archivedAt) || substantiveCount < 4;
  if ($('copyConversation')) $('copyConversation').disabled = !selected || selected.draft;
  $('archiveRoom').disabled = $('deleteRoom').disabled = conversationMutation || running;
  syncConversationContextMenu();
  if (!selected) {
    renderHero(false);
    $('roomTitle').textContent = 'No conversation selected';
    $('roomSubtitle').textContent = 'Create a conversation or open an archived one';
    $('roomSubtitle').hidden = false;
    $('messages').replaceChildren();
    const empty = child($('messages'), 'div', 'empty empty-state is-plain');
    child(empty, 'p', 'empty-state-text', 'Start a new chat, use + to create a conversation, or restore one from Archived.');
    $('participants').replaceChildren();
    $('linkedTaskBanner').hidden = true;
    renderResearchViews();
    renderQueueTray();
    renderReplyBanner();
    syncThreadFindVisibility();
    terminalDrawer.setAgents(state?.terminalAgents); terminalDrawer.sync();
    return;
  }
  renderModes(); renderInspector(); renderMessages(); renderLinkedTaskBanner(); renderResearchViews();
  terminalDrawer.setAgents(state?.terminalAgents); terminalDrawer.sync();
  renderQueueTray();
  renderReplyBanner();
  syncSendButton();
  if (selected.archivedAt) {
    $('roomSubtitle').textContent = 'Archived conversation · Restore to continue chatting';
    $('roomSubtitle').hidden = false;
  }
}
function positionRoomActionsMenu() {
  syncMenuDividers($('roomActionsMenu'));
  positionAnchoredPopover($('roomActionsMenu'), $('roomActionsButton'), { prefer: 'below', align: 'right', gap: 6 });
}
$('roomActionsMenu').addEventListener('toggle', event => {
  const open = event.newState === 'open';
  $('roomActionsButton').setAttribute('aria-expanded', String(open));
  if (open) {
    positionRoomActionsMenu();
    $('roomActionsMenu').querySelector('button:not(:disabled):not([hidden])')?.focus();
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
  const options = [...menu.querySelectorAll('button:not(:disabled):not([hidden])')];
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
  return conversationMutation || roomBusy(conversation.id);
}
function syncConversationContextMenu() {
  const menu = $('conversationContextMenu');
  if (!menu.matches(':popover-open')) return;
  const selected = contextConversation();
  if (!selected || conversationMutation) { menu.hidePopover(); return; }
  $('contextRenameRoom').disabled = conversationMutation;
  $('contextRegenerateTitle').disabled = !titleRegenerable(selected);
  $('contextTeamRoom').hidden = !teamSharing;
  $('contextTeamRoom').disabled = conversationMutation || Boolean(selected.archivedAt);
  $('contextPinRoom').textContent = selected.pinnedAt ? 'Unpin' : 'Pin';
  $('contextPinRoom').disabled = conversationMutation;
  $('contextSnoozeRoom').textContent = snoozeActive(selected) ? 'Unsnooze' : 'Snooze…';
  $('contextSnoozeRoom').disabled = conversationMutation || Boolean(selected.archivedAt);
  $('contextArchiveRoom').textContent = selected.archivedAt ? 'Restore' : 'Archive';
  $('contextArchiveRoom').disabled = Boolean(conversationArchiveBlocked(selected));
  syncMenuDividers(menu);
}
document.addEventListener('contextmenu', event => {
  const source = event.target.closest('#roomList .nav-item[data-room-id], #snoozedList .nav-item[data-room-id], #archiveList .nav-item[data-room-id], #roomTitle');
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
  growFrom(menu, x, y);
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
$('contextRegenerateTitle').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  regenerateTitle(selected);
};
$('contextPinRoom').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  pinConversation(selected);
};
$('contextSnoozeRoom').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  snoozeConversation(selected);
};
$('contextTeamRoom').onclick = () => {
  const selected = contextConversation();
  closeConversationContextMenu();
  if (selected && !selected.draft) teamSharing?.editRoom(selected);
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
// Snooze hides a chat until a time; choosing it again on a snoozed chat brings it back now.
let snoozeTarget = null;
async function setConversationSnooze(selected, until) {
  if (!selected || selected.draft || conversationMutation) return false;
  conversationMutation = true; render();
  try {
    await request('/api/conversations/' + selected.id, { method: 'PATCH', body: JSON.stringify({ snoozedUntil: until ? until.toISOString() : null }) });
    toast(until ? `Snoozed until ${until.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Conversation is back');
    return true;
  } catch (error) { toast(error.message, { tone: 'error' }); return false; }
  finally { conversationMutation = false; render(); }
}
function snoozeConversation(selected) {
  if (!selected || selected.draft || selected.archivedAt || conversationMutation) return;
  if (snoozeActive(selected)) { void setConversationSnooze(selected, null); return; }
  snoozeTarget = selected;
  const presets = $('snoozePresets');
  presets.replaceChildren();
  for (const preset of snoozePresets()) {
    const button = child(presets, 'button', 'secondary-button snooze-preset');
    button.type = 'button';
    button.dataset.snooze = preset.id;
    child(button, 'span', '', preset.label);
    child(button, 'span', 'snooze-preset-time', snoozeLabel(preset.until));
    button.onclick = async () => { if (await setConversationSnooze(snoozeTarget, preset.until)) $('snoozeDialog').close(); };
  }
  const later = new Date(Date.now() + 3 * 3600_000);
  const local = new Date(later.getTime() - later.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('snoozeCustom').value = local;
  $('snoozeCustom').min = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('snoozeTitle').textContent = 'Snooze “' + selected.title.slice(0, 48) + '”';
  $('snoozeDialog').showModal();
  presets.querySelector('button')?.focus();
}
$('closeSnooze').onclick = () => $('snoozeDialog').close();
$('snoozeForm').onsubmit = async event => {
  event.preventDefault();
  const until = new Date($('snoozeCustom').value);
  if (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now()) { toast('Choose a time in the future.'); return; }
  if (await setConversationSnooze(snoozeTarget, until)) $('snoozeDialog').close();
};
$('snoozeRoom').onclick = () => snoozeConversation(room());
// Moving a chat's Git work to a remote machine. Only idle chats with a local project folder qualify.
const canMoveToMachine = selected => Boolean(selected && !selected.draft && !selected.archivedAt && selected.project?.path && !selected.askWorkspace && !selected.remote && !roomBusy(selected.id));
let moveTarget = null;
function moveToMachine(selected) {
  if (!canMoveToMachine(selected)) { toast(selected?.askWorkspace ? 'Worktree chats cannot be moved.' : 'Attach a local Git project folder to an idle chat to move it.'); return; }
  const machines = state.machines || [];
  if (!machines.length) { toast('Add a machine in Settings → Remote machines first.'); location.hash = '#settings/machines'; return; }
  moveTarget = selected;
  const select = $('moveMachineSelect');
  select.replaceChildren(...machines.map(machine => new Option(machine.name + ' (' + machine.host + ')', machine.id)));
  const name = String(selected.project.path).split(/[\\/]/).filter(Boolean).at(-1) || 'project';
  $('moveMachinePath').value = '~/' + name;
  $('moveMachineStatus').textContent = '';
  $('saveMoveMachine').disabled = false;
  $('moveMachineTitle').textContent = 'Move “' + selected.title.slice(0, 48) + '” to a machine';
  $('moveMachineDialog').showModal();
  select.focus();
}
$('closeMoveMachine').onclick = () => $('moveMachineDialog').close();
$('moveMachineForm').onsubmit = async event => {
  event.preventDefault();
  const target = moveTarget;
  if (!target) return;
  $('saveMoveMachine').disabled = true;
  $('moveMachineStatus').textContent = 'Moving… This can take a minute while the machine clones the repository.';
  try {
    const result = await request(`/api/conversations/${encodeURIComponent(target.id)}/move`, { method: 'POST', body: JSON.stringify({ machineId: $('moveMachineSelect').value, path: $('moveMachinePath').value }) });
    state = result.state;
    $('moveMachineDialog').close();
    render();
    toast('Moved. Terminals in this chat now open on the machine.');
  } catch (error) {
    $('moveMachineStatus').textContent = error.message;
    $('saveMoveMachine').disabled = false;
  }
};
$('moveRoomMachine').onclick = () => moveToMachine(room());
const regeneratingTitles = new Set();
function titleRegenerable(selected) {
  return Boolean(selected && !selected.draft && !conversationMutation && !regeneratingTitles.has(selected.id)
    && (state?.messages || []).some(m => m.conversationId === selected.id && m.senderId === 'you' && m.kind === 'message'));
}
async function regenerateTitle(selected) {
  if (!titleRegenerable(selected)) return;
  const free = autoRouteSelections[selected.id] === 'free';
  const route = free && routeAuto(selected.id, 'Generate a short title', { freeOnly: true });
  if (free && !route) { toast('No free OpenRouter model is available to generate a title.'); return; }
  regeneratingTitles.add(selected.id); render();
  const runtimeId = selected.id === currentRoomId ? resolvedRuntime()?.id || 'auto' : 'auto';
  try {
    const { title } = await request(`/api/conversations/${encodeURIComponent(selected.id)}/title`, { method: 'POST', body: JSON.stringify(route ? { runtimeId: route.runtimeId, freeModel: route.model } : { runtimeId }) });
    toast(title ? `Title updated: ${title}` : 'Title kept — the conversation was renamed meanwhile');
  } catch (error) { toast(error.message, { tone: 'error' }); }
  finally { regeneratingTitles.delete(selected.id); render(); }
}
$('regenerateTitle').onclick = () => regenerateTitle(room());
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
      toast('Conversation archived', {
        actionLabel: 'Undo',
        onAction: async () => {
          const restored = state?.conversations?.find(c => c.id === selected.id);
          if (!restored?.archivedAt) return;
          await archiveConversation(restored);
          setRoom(restored.id);
        },
      });
    } else {
      toast('Conversation restored');
    }
  } catch (error) { toast(error.message, { tone: 'error' }); }
  finally { conversationMutation = false; render(); }
}
$('archiveRoom').onclick = () => archiveConversation(room());
$('deleteRoom').onclick = () => {
  const selected = room(); if (!selected || selected.draft || roomBusy(selected.id) || conversationMutation) return;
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
function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(seconds / 60);
  return `${mins}:${String(seconds % 60).padStart(2, '0')}`;
}
let elapsedTimer = null;
function syncElapsedTicker() {
  if (anyRunning() && !elapsedTimer) {
    elapsedTimer = setInterval(() => {
      const current = room();
      const run = current && activeRuns.get(current.id);
      if (run && !$('operationState').hidden) {
        $('operationElapsed').textContent = formatElapsed(Date.now() - run.startedAt);
        $('operationElapsed').hidden = false;
      }
      if (!anyRunning()) { clearInterval(elapsedTimer); elapsedTimer = null; }
    }, 1000);
  } else if (!anyRunning() && elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}
function formatOperationStatus(operation, fallbackLabel) {
  if (operation?.agents?.length) {
    return operation.agents.map(agent => {
      const name = agentWorkName(agent);
      if (agent.approvals?.length) return `${name} is waiting for your approval`;
      return `${name} is ${agent.project ? `working in ${projectName(agent.project)}` : agentDoing(agent)}`;
    }).join(' · ');
  }
  if (operation?.mode === 'discuss') return 'Waiting for the next agent…';
  return fallbackLabel || 'Preparing response…';
}
function syncOperationState() {
  const selected = room();
  if (inspectorTab === 'prs' && inspectorOpen()) pullRequests.sync(selected);
  const id = selected?.id;
  const run = id ? activeRuns.get(id) : null;
  const operation = roomOperation(id);
  const running = Boolean(id && id !== DRAFT_ID && (run || operation));
  $('operationState').hidden = !running;
  if (!running) {
    $('operationText').textContent = '';
    $('operationElapsed').hidden = true;
    $('operationElapsed').textContent = '';
    $('stopRun').disabled = false;
    syncElapsedTicker();
    return;
  }
  $('operationText').textContent = run?.stopping ? 'Stopping…' : formatOperationStatus(operation, run?.label);
  $('stopRun').disabled = Boolean(run?.stopping);
  if (run?.startedAt) {
    $('operationElapsed').textContent = formatElapsed(Date.now() - run.startedAt);
    $('operationElapsed').hidden = false;
  } else {
    $('operationElapsed').hidden = true;
  }
  syncElapsedTicker();
}
const SEND_ICON = '<span class="send-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg></span>';
function syncSendButton() {
  const command = syncDraftCommand();
  const selected = room();
  const input = $('draft');
  const improve = $('improvePrompt');
  improve.disabled = improvingPrompt || !selected || Boolean(selected.archivedAt) ||
    !((command ? command.body : input.value).trim()) || Boolean(command?.warning);
  improve.setAttribute('aria-busy', String(improvingPrompt));
  improve.title = improvingPrompt ? 'Improving prompt…' : 'Improve prompt: answer a few questions about your draft';
  const running = roomBusy(selected?.id);
  const interject = canInterject(selected?.id);
  const comparing = multiAgent();
  const ids = comparing ? compareAgentIds() : [];
  const missing = comparing && ids.some(id => !chatRuntimes.find(r => r.id === id)?.enabled);
  const saving = currentMode === 'discuss' && discussionSaves.has(selected?.id);
  const blocked = saving || Boolean((comparing && (ids.length < 2 || missing)) || projectBlocked());
  const button = $('sendButton');
  if (running && !interject) {
    if (hasComposerContent() && !blocked) {
      button.disabled = false;
      button.innerHTML = `Queue ${SEND_ICON}`;
      button.classList.add('is-queue');
      button.title = 'Queue this message to send when the current reply finishes';
    } else {
      button.disabled = true;
      button.innerHTML = `Send ${SEND_ICON}`;
      button.classList.remove('is-queue');
      button.title = '';
    }
    return;
  }
  button.disabled = blocked;
  button.innerHTML = `Send ${SEND_ICON}`;
  button.classList.remove('is-queue');
  button.title = '';
}
function syncRoomControls(conversationId) {
  if (room()?.id !== conversationId) return;
  if (roomBusy(conversationId)) renderHero(false);
  renderCompareAgents();
  renderProject();
  syncOperationState();
  syncSendButton();
  renderQueueTray();
  renderResearchViews();
  renderMessages({ preserveScroll: true });
}
$('modeSwitch').addEventListener('click', event => {
  const button = event.target.closest('[data-mode]'); if (!button) return;
  if (room()?.askWorkspace && button.dataset.mode !== 'ask') return;
  currentMode = button.dataset.mode; renderModes(); renderInspector();
});
let chatPollTask;
let eventSource = null;
let sseConnected = false;
let sseRenderQueued = 0;
let sseNeedFullRender = false;
let sseDiscussionChanged = false;
let fallbackPollTimer = null;
let lastChatUpdateAt = 0;
let chatEventRevision = 0;
const CHAT_UPDATE_IDLE_MS = 5000;
function refreshChatProgress() {
  lastChatUpdateAt = Date.now();
  return chatPollTask ||= pollChatProgress().finally(() => { chatPollTask = null; });
}
function scheduleSseFrame(fullState = false) {
  if (fullState) sseNeedFullRender = true;
  if (sseRenderQueued) return;
  sseRenderQueued = requestAnimationFrame(() => {
    sseRenderQueued = 0;
    const full = sseNeedFullRender;
    sseNeedFullRender = false;
    const discussionChanged = sseDiscussionChanged;
    sseDiscussionChanged = false;
    if (!state) return;
    syncAttention({ notify: true });
    pluginPanels.update();
    teamSharing?.update();
    renderApprovals();
    syncOperationState();
    syncSendButton();
    if (full) {
      renderNavigation();
      const tmRoute = parseTeammateHash();
      teammatesController.renderSidebar(tmRoute?.id || null);
      const spaceRoute = parseSpaceHash();
      spacesController.renderSidebar(spaceRoute?.id || null);
      briefController.updateBadge();
      if (isBriefHash()) briefController.render();
      else if (tmRoute) {
        if ((state.teammates || []).some(item => item.id === tmRoute.id)) teammatesController.renderPage(tmRoute.id, tmRoute.tab);
        else location.hash = '#brief';
      } else if (spaceRoute) {
        if ((state.spaces || []).some(item => item.id === spaceRoute.id)) spacesController.renderPage(spaceRoute.id);
        else location.hash = '#brief';
      }
      renderMessages({ preserveScroll: true });
      if (discussionChanged && currentMode === 'discuss') { renderModes(); renderInspector(); }
      else { renderProject(); renderRoomNotes(); renderLinkedTaskBanner(); renderTasksInspectorView(); }
      renderTokenUsage(state, currentRoomId);
      if (tasksFolderHash()) renderTasksPage();
      syncTaskAgentPolicyUI();
      syncDiff();
    } else {
      syncNavigationProgress();
      renderMessages({ preserveScroll: true });
      renderLinkedTaskBanner();
      if (tasksFolderHash()) renderTasksPage();
      if (inspectorTab === 'tasks' && inspectorOpen()) renderTasksInspectorView();
    }
  });
}
function syncFallbackPoll() {
  const running = anyRunning();
  if (running && !fallbackPollTimer) {
    lastChatUpdateAt = Date.now();
    // An open event stream can outlive its last progress update.
    fallbackPollTimer = setInterval(() => {
      if (!sseConnected || Date.now() - lastChatUpdateAt >= CHAT_UPDATE_IDLE_MS) void refreshChatProgress();
    }, 600);
  } else if (!running && fallbackPollTimer) {
    clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}
function connectEvents() {
  if (typeof EventSource !== 'function' || eventSource) return;
  eventSource = new EventSource('/api/events');
  eventSource.addEventListener('open', () => {
    sseConnected = true;
    syncFallbackPoll();
  });
  eventSource.addEventListener('error', () => {
    sseConnected = false;
    syncFallbackPoll();
  });
  eventSource.addEventListener('operations', event => {
    if (!state) return;
    try {
      const data = JSON.parse(event.data);
      if (Array.isArray(data?.operations)) {
        state.operations = data.operations;
        chatEventRevision++;
        lastChatUpdateAt = Date.now();
        scheduleSseFrame(false);
        syncFallbackPoll();
      }
    } catch {}
  });
  // An agent in a chat is using the live preview this window shows.
  eventSource.addEventListener('preview-command', event => {
    try {
      const command = JSON.parse(event.data);
      projectPreview.runCommand(command, chatRuntimeNames[command.runtimeId] || command.runtimeId);
    } catch {}
  });
  eventSource.addEventListener('terminal-agents', event => {
    if (!state) return;
    try {
      const data = JSON.parse(event.data);
      if (Array.isArray(data?.terminalAgents)) {
        state.terminalAgents = data.terminalAgents;
        terminalDrawer.setAgents(state.terminalAgents);
        syncAttention({ notify: true });
      }
    } catch {}
  });
  eventSource.addEventListener('state', event => {
    try {
      const next = JSON.parse(event.data);
      if (next && Array.isArray(next.conversations)) {
        const before = room().discussion;
        state = next;
        chatEventRevision++;
        lastChatUpdateAt = Date.now();
        const after = room().discussion;
        sseDiscussionChanged ||= ['runtimeIds', 'models', 'efforts', 'worktrees', 'webSearch'].some(key => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]));
        scheduleSseFrame(true);
        syncFallbackPoll();
      }
    } catch {}
  });
  for (const tmEvent of ['teammate:state', 'teammate:run', 'teammate:lineage', 'teammate:browser', 'teammate:trigger', 'decision:created', 'decision:resolved', 'brief:updated']) {
    eventSource.addEventListener(tmEvent, event => {
      try {
        const payload = JSON.parse(event.data);
        if (tmEvent === 'teammate:lineage') {
          teammatesController.pushLineageStep(payload);
        } else if (payload?.teammateId || payload?.teammate?.id) {
          teammatesController.invalidateDetail(payload.teammateId || payload.teammate?.id);
        }
        briefController.updateBadge();
        if (isBriefHash()) briefController.render();
      } catch {}
    });
  }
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

// ─── Attention Inbox & Desktop Notifications ───
function currentAttentionInbox() {
  return normalizeAttentionInbox({
    dismissed: [...dismissedAttention],
    finished: [...finishedRooms.values()],
  });
}

function writeLocalAttention(inbox) {
  try {
    localStorage.setItem('convoke-attention-dismissed', JSON.stringify(inbox.dismissed));
    localStorage.setItem('convoke-attention-finished', JSON.stringify(inbox.finished));
  } catch {}
}

function applyAttentionInbox(inbox) {
  dismissedAttention.clear();
  for (const key of inbox.dismissed) dismissedAttention.add(key);
  finishedRooms.clear();
  for (const entry of inbox.finished) finishedRooms.set(entry.conversationId, entry);
}

// Workspace copy wins across desktop launches. This browser's copy fills in a clear that has not been uploaded yet.
function installAttentionFromServer(saved) {
  const merged = mergeAttentionInbox(saved, currentAttentionInbox());
  applyAttentionInbox(merged);
  attentionSavedStamp = JSON.stringify(normalizeAttentionInbox(saved));
  persistAttentionInbox();
}

function flushAttentionInbox(inbox, stamp, attempt) {
  attentionSavedStamp = stamp;
  void request('/api/attention-inbox', { method: 'PUT', body: JSON.stringify(inbox) }).catch(() => {
    if (attentionSavedStamp !== stamp) return;
    attentionSavedStamp = '';
    if (attempt >= 1) return;
    attentionSaveTimer = setTimeout(() => {
      attentionSaveTimer = 0;
      persistAttentionInbox({ immediate: true, attempt: attempt + 1 });
    }, 1500);
  });
}

function persistAttentionInbox({ immediate = false, attempt = 0 } = {}) {
  const inbox = currentAttentionInbox();
  writeLocalAttention(inbox);
  const stamp = JSON.stringify(inbox);
  if (stamp === attentionSavedStamp) return;
  clearTimeout(attentionSaveTimer);
  attentionSaveTimer = 0;
  if (immediate) {
    flushAttentionInbox(inbox, stamp, attempt);
    return;
  }
  attentionSaveTimer = setTimeout(() => {
    attentionSaveTimer = 0;
    const latest = currentAttentionInbox();
    const latestStamp = JSON.stringify(latest);
    if (latestStamp === attentionSavedStamp) return;
    flushAttentionInbox(latest, latestStamp, 0);
  }, 200);
}

function saveDismissedAttention() {
  persistAttentionInbox({ immediate: true });
}

// Opening or focusing a chat marks that finished run read and keeps the key.
function noteFinishedRead(conversationId) {
  const entry = finishedRooms.get(conversationId);
  if (!entry) return false;
  finishedRooms.delete(conversationId);
  const key = finishedAttentionKey(conversationId, entry);
  if (key) dismissedAttention.add(key);
  return true;
}

function saveNotificationPrefs() {
  try { localStorage.setItem('convoke-notification-prefs', JSON.stringify(notificationPrefs)); } catch {}
}

function webNotificationPermission() {
  if (isDesktopApp) return 'granted';
  if (typeof globalThis.Notification !== 'function') return 'unsupported';
  return globalThis.Notification.permission || 'default';
}

function syncNotificationSettingsUI() {
  const perm = webNotificationPermission();
  const effectiveEnabled = notificationPrefs.enabled && (isDesktopApp || perm === 'granted');
  if ($('notificationsEnabled')) $('notificationsEnabled').checked = effectiveEnabled;
  if ($('notificationsEnabledState')) $('notificationsEnabledState').textContent = effectiveEnabled ? 'On' : 'Off';
  if ($('notificationOptions')) $('notificationOptions').hidden = !effectiveEnabled;
  const fields = [
    ['notifyApprovals', 'approvals'],
    ['notifyFinished', 'finished'],
    ['notifyErrors', 'errors'],
    ['notifyPaused', 'paused'],
    ['notifyOnlyUnfocused', 'onlyWhenUnfocused'],
  ];
  for (const [id, key] of fields) {
    const input = $(id);
    if (!input) continue;
    input.checked = Boolean(notificationPrefs[key]);
    input.disabled = !effectiveEnabled;
  }
  const note = $('notificationPermissionNote');
  if (note) {
    if (!isDesktopApp && perm === 'unsupported') {
      note.textContent = 'This browser does not support desktop notifications.';
      note.hidden = false;
    } else if (!isDesktopApp && perm === 'denied') {
      note.textContent = 'Notifications are blocked in your browser settings. Allow notifications for this site to turn them on.';
      note.hidden = false;
    } else {
      note.hidden = true;
    }
  }
  const quickToggle = $('inboxNotifyToggle');
  if (quickToggle) {
    quickToggle.setAttribute('aria-pressed', String(effectiveEnabled));
    quickToggle.classList.toggle('is-active', effectiveEnabled);
    quickToggle.title = effectiveEnabled ? 'Desktop notifications are on (click to mute)' : 'Desktop notifications are off (click to enable)';
  }
}

async function setNotificationsEnabled(wantEnabled) {
  if (wantEnabled && !isDesktopApp) {
    const perm = webNotificationPermission();
    if (perm === 'unsupported') {
      toast('Desktop notifications are not supported in this browser.', { tone: 'error' });
      syncNotificationSettingsUI();
      return;
    }
    if (perm === 'default') {
      try {
        const result = await globalThis.Notification.requestPermission();
        if (result !== 'granted') {
          notificationPrefs = { ...notificationPrefs, enabled: false };
          saveNotificationPrefs();
          syncNotificationSettingsUI();
          toast('Allow browser notifications to receive desktop alerts.');
          return;
        }
      } catch {
        syncNotificationSettingsUI();
        return;
      }
    } else if (perm === 'denied') {
      notificationPrefs = { ...notificationPrefs, enabled: false };
      saveNotificationPrefs();
      syncNotificationSettingsUI();
      toast('Browser notifications are blocked in site settings.', { tone: 'error' });
      return;
    }
  }
  notificationPrefs = { ...notificationPrefs, enabled: Boolean(wantEnabled) };
  saveNotificationPrefs();
  syncNotificationSettingsUI();
}

function sendDesktopNotification(item) {
  const payload = formatDesktopNotification(item);
  if (globalThis.convokeNotifications?.notify) {
    void globalThis.convokeNotifications.notify(payload).catch(() => {});
    return;
  }
  if (typeof globalThis.Notification === 'function' && globalThis.Notification.permission === 'granted') {
    try {
      const note = new globalThis.Notification(payload.title, {
        body: payload.body,
        tag: payload.tag,
        icon: '/icons/convoke.png',
      });
      note.onclick = () => {
        window.focus();
        if (payload.conversationId && state?.conversations?.some(c => c.id === payload.conversationId)) {
          setRoom(payload.conversationId);
        }
        note.close();
      };
    } catch { /* ignore notification host errors */ }
  }
}

function dismissAttentionKey(key) {
  if (!key) return;
  dismissedAttention.add(key);
  saveDismissedAttention();
  syncAttention({ notify: false });
}

function dismissAllAttention() {
  for (const key of attentionClearKeys(latestAttention.items, finishedRooms)) dismissedAttention.add(key);
  finishedRooms.clear();
  saveDismissedAttention();
  syncAttention({ notify: false });
}

function openConversationFromInbox(item, { openDiff = false, continueDiscuss = false } = {}) {
  try { $('attentionInbox')?.hidePopover(); } catch {}
  // Feature runs open where the owner can act on them: the feature, or the roadmap's execution card.
  if (item?.folderId && ['feature_question', 'feature_blocked', 'feature_paused'].includes(item.kind)) {
    if (!state?.folders?.some(folder => folder.id === item.folderId)) return;
    openWorkbench(item.folderId, item.featureId ? 'feature' : 'roadmap', item.featureId || null);
    return;
  }
  if (!item?.conversationId || !state?.conversations?.some(c => c.id === item.conversationId)) return;
  setRoom(item.conversationId);
  if (item.kind === 'team_message') dismissAttentionKey(item.key);
  if (item.terminalId) {
    void terminalDrawer.showTerminal(item.conversationId, item.terminalId).then(shown => {
      if (!shown) toast('That terminal has closed.', { tone: 'error' });
      else if (item.kind === 'terminal_done') dismissAttentionKey(item.key);
    });
  } else if (openDiff) {
    if (rightCollapsed()) document.getElementById('toggleInfo')?.click();
    setInspectorTab('diff');
  } else if (continueDiscuss) {
    void continueDiscussion();
  }
}

function renderAttentionInboxList() {
  const list = $('attentionInboxList');
  if (!list) return;
  const counts = latestAttention.counts;
  const countPill = $('attentionInboxCount');
  if (countPill) {
    countPill.textContent = String(counts.total);
    countPill.hidden = counts.total === 0;
  }
  const dismissAll = $('inboxDismissAll');
  if (dismissAll) {
    dismissAll.hidden = !latestAttention.items.some(item => item.dismissible);
  }
  const filterTabs = $('attentionInboxFilters');
  if (filterTabs) {
    const labelMap = {
      all: counts.total ? `All (${counts.total})` : 'All',
      approval: counts.approval ? `Approvals (${counts.approval})` : 'Approvals',
      issue: counts.issue ? `Issues (${counts.issue})` : 'Issues',
      finished: counts.finished ? `Finished (${counts.finished})` : 'Finished',
    };
    for (const tab of filterTabs.querySelectorAll('[data-inbox-filter]')) {
      const key = tab.dataset.inboxFilter;
      tab.textContent = labelMap[key] || key;
      tab.setAttribute('aria-selected', String(key === inboxFilter));
    }
  }
  const visible = inboxFilter === 'all'
    ? latestAttention.items
    : latestAttention.items.filter(item => item.group === inboxFilter);

  list.replaceChildren();
  if (!visible.length) {
    const empty = child(list, 'div', 'attention-empty empty-state');
    child(empty, 'p', 'attention-empty-title empty-state-title', inboxFilter === 'all' ? 'All caught up' : 'Nothing in this view');
    child(empty, 'p', 'attention-empty-sub empty-state-text', inboxFilter === 'all'
      ? 'Approvals, finished background runs, paused discussions, and errors will appear here.'
      : 'Switch to All to see other items waiting on you.');
  } else {
    for (const item of visible) {
      const card = child(list, 'article', `attention-item urgency-${item.urgency}`);
      card.dataset.attentionKey = item.key;

      const top = child(card, 'div', 'attention-item-head');
      const titleBtn = child(top, 'button', 'attention-item-room', item.roomTitle);
      titleBtn.type = 'button';
      titleBtn.title = `Open ${item.roomTitle}`;
      titleBtn.onclick = () => openConversationFromInbox(item, { openDiff: Boolean(item.openDiff) });
      child(top, 'span', `attention-item-badge urgency-${item.urgency}`, item.label);
      if (item.timestamp) child(top, 'span', 'attention-item-time', timeAgo(item.timestamp));

      child(card, 'div', 'attention-item-summary', item.summary);
      if (item.detail) child(card, 'div', 'attention-item-detail', item.detail);

      const actions = child(card, 'div', 'attention-item-actions');
      if (item.kind === 'approval') {
        const answer = async optionId => {
          for (const btn of actions.querySelectorAll('button')) btn.disabled = true;
          try {
            await request(`/api/conversations/${encodeURIComponent(item.conversationId)}/approvals/${encodeURIComponent(item.approvalId)}`, {
              method: 'POST',
              body: JSON.stringify({ optionId }),
            });
          } catch (error) { toast(error.message, { tone: 'error' }); }
          approvalsKey = '';
          await refreshChatProgress();
        };
        for (const option of item.options) {
          const cls = option.kind.startsWith('allow') ? 'approval-allow' : 'approval-deny';
          const btn = child(actions, 'button', cls, option.name || APPROVAL_OPTION_LABELS[option.kind] || option.kind);
          btn.type = 'button';
          btn.onclick = () => answer(option.optionId);
        }
        const openBtn = child(actions, 'button', 'secondary-button attention-open-btn', 'Open');
        openBtn.type = 'button';
        openBtn.onclick = () => openConversationFromInbox(item);
      } else {
        if (item.canContinue) {
          const contBtn = child(actions, 'button', 'approval-allow', 'Continue');
          contBtn.type = 'button';
          contBtn.onclick = () => openConversationFromInbox(item, { continueDiscuss: true });
        }
        if (item.terminalId) {
          const terminalBtn = child(actions, 'button', item.kind === 'terminal_blocked' ? 'approval-allow' : 'secondary-button', item.kind === 'terminal_blocked' ? 'Answer in terminal' : 'Open terminal');
          terminalBtn.type = 'button';
          terminalBtn.onclick = () => openConversationFromInbox(item);
        }
        if (item.openDiff) {
          const diffBtn = child(actions, 'button', 'approval-allow', 'Review diff');
          diffBtn.type = 'button';
          diffBtn.onclick = () => openConversationFromInbox(item, { openDiff: true });
        }
        if (!item.terminalId) {
          const openLabel = item.kind === 'feature_question' ? 'Answer' : item.kind === 'feature_blocked' ? 'Open feature' : item.kind === 'feature_paused' ? 'Open roadmap' : 'Open';
          const openBtn = child(actions, 'button', item.kind === 'feature_question' ? 'approval-allow attention-open-btn' : 'secondary-button attention-open-btn', openLabel);
          openBtn.type = 'button';
          openBtn.onclick = () => openConversationFromInbox(item);
        }
        if (item.dismissible) {
          const dismissBtn = setCloseIcon(child(actions, 'button', 'icon-button attention-dismiss-btn'), 13);
          dismissBtn.type = 'button';
          dismissBtn.title = 'Dismiss';
          dismissBtn.setAttribute('aria-label', `Dismiss ${item.roomTitle}`);
          dismissBtn.onclick = () => {
            if (item.kind === 'finished') finishedRooms.delete(item.conversationId);
            dismissAttentionKey(item.key);
          };
        }
      }
    }
  }

  const runningSummary = $('attentionRunningSummary');
  if (runningSummary) {
    const n = latestAttention.runningCount;
    const working = latestAttention.terminalWorking || 0;
    const parts = [];
    if (n > 0) parts.push(`${n} chat${n === 1 ? '' : 's'} running in the background`);
    if (working > 0) parts.push(`${working} terminal agent${working === 1 ? '' : 's'} working`);
    runningSummary.textContent = parts.join(' · ') || 'No active background runs';
  }
}

function syncAttention({ notify = true } = {}) {
  if (!state) return;
  const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  const activeRoom = auxiliaryHash() ? null : room()?.id || null;

  // Detect any operations that finished since the last snapshot.
  let attentionChanged = false;
  const completed = detectCompletedRuns(prevOperationsSnapshot, state);
  for (const done of completed) pluginPanels.emit('run-finished', { conversationId: done.conversationId, mode: done.mode, agentName: done.agentName, runtimeId: done.runtimeId, failed: done.failed, snippet: done.snippet, finishedAt: done.finishedAt });
  for (const done of completed) {
    if (done.failed || done.discussPaused) continue;
    const key = finishedAttentionKey(done.conversationId, done);
    const alreadyRead = key && dismissedAttention.has(key);
    const looking = focused && activeRoom === done.conversationId;
    if (looking && key && !alreadyRead) {
      dismissedAttention.add(key);
      attentionChanged = true;
    }
    if (looking || alreadyRead) {
      if (finishedRooms.delete(done.conversationId)) attentionChanged = true;
      continue;
    }
    const previous = finishedRooms.get(done.conversationId);
    finishedRooms.set(done.conversationId, done);
    if (!previous || previous.messageId !== done.messageId) attentionChanged = true;
  }
  prevOperationsSnapshot = (state.operations || []).map(op => ({
    conversationId: op.conversationId,
    mode: op.mode,
    replyToId: op.replyToId,
    agents: (op.agents || []).map(a => ({ runtimeId: a.runtimeId, runtimeName: a.runtimeName, subagent: a.subagent })),
  }));

  // Drop finished markers for rooms that are gone or running again. Viewing the room marks that run read.
  const activeRoomIds = new Set((state.conversations || []).filter(c => !c.archivedAt).map(c => c.id));
  const runningIds = new Set((state.operations || []).map(op => op.conversationId));
  for (const id of [...finishedRooms.keys()]) {
    if (!activeRoomIds.has(id) || runningIds.has(id)) {
      finishedRooms.delete(id);
      attentionChanged = true;
    } else if (focused && activeRoom === id && noteFinishedRead(id)) {
      attentionChanged = true;
    }
  }
  if (attentionChanged) persistAttentionInbox();

  latestAttention = deriveAttentionItems({ state, dismissedKeys: dismissedAttention, finishedRooms });
  // A finished terminal agent you are looking at is already read.
  const shownTerminal = focused && activeRoom ? terminalDrawer.visibleTerminal() : null;
  const seenTerminal = shownTerminal && latestAttention.items.find(item => item.kind === 'terminal_done' && item.terminalId === shownTerminal.terminalId && item.conversationId === shownTerminal.roomId);
  if (seenTerminal) {
    dismissedAttention.add(seenTerminal.key);
    saveDismissedAttention();
    latestAttention = deriveAttentionItems({ state, dismissedKeys: dismissedAttention, finishedRooms });
  }

  if (!attentionSeeded) {
    for (const item of latestAttention.items) notifiedAttentionKeys.add(item.key);
    attentionSeeded = true;
  } else if (notify) {
    const effectivePrefs = {
      ...notificationPrefs,
      enabled: notificationPrefs.enabled && (isDesktopApp || webNotificationPermission() === 'granted'),
    };
    for (const item of latestAttention.items) {
      if (shouldSendDesktopNotification(item, effectivePrefs, { windowFocused: focused, activeRoomId: activeRoom, notifiedKeys: notifiedAttentionKeys })) {
        notifiedAttentionKeys.add(item.key);
        sendDesktopNotification(item);
      } else if (!notifiedAttentionKeys.has(item.key) && focused && activeRoom === item.conversationId && item.kind !== 'approval') {
        // User is already looking directly at this conversation, so don't retroactively notify later.
        notifiedAttentionKeys.add(item.key);
      }
    }
  }

  const total = latestAttention.counts.total;
  const hasUrgent = latestAttention.counts.approval > 0 || latestAttention.items.some(i => i.urgency === 'error');
  const badge = $('inboxBadge');
  if (badge) {
    badge.textContent = total > 99 ? '99+' : String(total);
    badge.hidden = total === 0;
    badge.classList.toggle('is-urgent', hasUrgent);
  }
  const btn = $('inboxButton');
  if (btn) {
    btn.classList.toggle('has-attention', total > 0);
    btn.classList.toggle('has-urgent', hasUrgent);
    const label = total > 0 ? `Attention inbox (${total} waiting)` : 'Attention inbox';
    btn.setAttribute('aria-label', label);
    btn.title = `${label} (Alt+I)`;
  }
  const sideBtn = $('sidebarInboxButton');
  const sideCount = $('sidebarInboxCount');
  if (sideBtn && sideCount) {
    sideBtn.hidden = total === 0;
    sideBtn.classList.toggle('is-urgent', hasUrgent);
    sideCount.textContent = total > 99 ? '99+' : String(total);
  }
  if ($('attentionInbox')?.matches(':popover-open')) renderAttentionInboxList();
  // Patch sidebar conversation dots in place without full rebuild.
  for (const c of state.conversations || []) {
    if (c.archivedAt) continue;
    const node = conversationNavNode(c);
    if (!node) continue;
    const time = node.querySelector('.nav-time');
    if (time) {
      const running = state.operations?.some(op => op.conversationId === c.id);
      syncNavTime(time, c, running, conversationActivityTimes());
    }
  }
}

let lastAttentionTrigger = null;
function positionAttentionInbox() {
  const trigger = lastAttentionTrigger?.isConnected && !lastAttentionTrigger.hidden ? lastAttentionTrigger : $('inboxButton');
  const fromSidebar = trigger?.id === 'sidebarInboxButton';
  positionAnchoredPopover($('attentionInbox'), trigger, { prefer: 'below', align: fromSidebar ? 'left' : 'right', gap: 8 });
}
$('inboxButton')?.addEventListener('pointerdown', () => { lastAttentionTrigger = $('inboxButton'); });
$('inboxButton')?.addEventListener('click', () => { lastAttentionTrigger = $('inboxButton'); });
$('sidebarInboxButton')?.addEventListener('pointerdown', () => { lastAttentionTrigger = $('sidebarInboxButton'); });
$('sidebarInboxButton')?.addEventListener('click', () => { lastAttentionTrigger = $('sidebarInboxButton'); });
$('attentionInbox')?.addEventListener('beforetoggle', event => {
  const open = event.newState === 'open';
  $('inboxButton')?.setAttribute('aria-expanded', String(open));
  $('sidebarInboxButton')?.setAttribute('aria-expanded', String(open));
  if (open) {
    syncNotificationSettingsUI();
    renderAttentionInboxList();
  }
});
$('attentionInbox')?.addEventListener('toggle', event => {
  if (event.newState === 'open') positionAttentionInbox();
});
window.addEventListener('resize', positionAttentionInbox);
$('attentionInboxFilters')?.addEventListener('click', event => {
  const tab = event.target.closest('[data-inbox-filter]');
  if (!tab) return;
  inboxFilter = tab.dataset.inboxFilter || 'all';
  renderAttentionInboxList();
});
$('inboxDismissAll')?.addEventListener('click', dismissAllAttention);
$('inboxNotifyToggle')?.addEventListener('click', () => {
  const currentlyOn = notificationPrefs.enabled && (isDesktopApp || webNotificationPermission() === 'granted');
  void setNotificationsEnabled(!currentlyOn);
});
$('inboxNotificationSettingsLink')?.addEventListener('click', () => {
  try { $('attentionInbox')?.hidePopover(); } catch {}
});
$('notificationsEnabled')?.addEventListener('change', event => {
  void setNotificationsEnabled(event.target.checked);
});
for (const [id, key] of [
  ['notifyApprovals', 'approvals'],
  ['notifyFinished', 'finished'],
  ['notifyErrors', 'errors'],
  ['notifyPaused', 'paused'],
  ['notifyOnlyUnfocused', 'onlyWhenUnfocused'],
]) {
  $(id)?.addEventListener('change', event => {
    notificationPrefs = { ...notificationPrefs, [key]: event.target.checked };
    saveNotificationPrefs();
    syncNotificationSettingsUI();
  });
}
window.addEventListener('focus', () => {
  const activeId = auxiliaryHash() ? null : room()?.id;
  if (activeId && noteFinishedRead(activeId)) {
    persistAttentionInbox({ immediate: true });
    syncAttention({ notify: false });
  }
});
window.addEventListener('pagehide', () => {
  const inbox = currentAttentionInbox();
  const stamp = JSON.stringify(inbox);
  if (stamp === attentionSavedStamp) return;
  attentionSavedStamp = stamp;
  void fetch('/api/attention-inbox', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: stamp,
    keepalive: true,
  }).catch(() => {});
});
syncNotificationSettingsUI();
async function pollChatProgress() {
  const revision = chatEventRevision;
  try {
    const snapshot = await request('/api/state');
    if (revision !== chatEventRevision) return;
    state = snapshot;
    syncFallbackPoll();
    syncAttention({ notify: true });
    renderApprovals();
    syncOperationState();
    syncSendButton();
    syncNavigationProgress();
    renderMessages({ preserveScroll: true });
    renderRoomNotes();
  } catch { /* The submit request reports connection errors. */ }
}
// Stopping aborts the client request and signals the server to end that conversation's run.
$('stopRun').onclick = () => {
  const id = room()?.id;
  if (!id || id === DRAFT_ID) return;
  const run = activeRuns.get(id);
  if (run) { run.stopping = true; run.abortController.abort(); }
  $('stopRun').disabled = true;
  $('operationText').textContent = 'Stopping…';
  void fetch(`/api/conversations/${encodeURIComponent(id)}/stop`, { method: 'POST' }).catch(() => {});
};
// Files waiting in the composer. Each uploads as soon as it is added; the message sends their ids.
let composerFiles = [];
const composerFilesByRoom = new Map();
let composerFileKey = 0;
function renderAttachmentTray() {
  const tray = $('attachmentTray');
  tray.replaceChildren();
  tray.hidden = !composerFiles.length;
  for (const item of composerFiles) {
    const canPreview = item.status === 'ready' && item.attachment?.kind !== 'image';
    const chip = child(tray, 'div', `attachment-chip ${item.status}${canPreview ? ' is-clickable' : ''}`);
    chip.setAttribute('role', 'listitem');
    if (item.attachment?.kind === 'image') {
      const image = child(chip, 'img');
      image.src = attachmentUrl(item.attachment.id); image.alt = '';
    } else child(chip, 'span', 'attachment-icon', item.status === 'uploading' ? '…' : '📄').setAttribute('aria-hidden', 'true');
    const meta = child(chip, 'span', 'attachment-meta');
    child(meta, 'span', 'attachment-name', item.name).title = canPreview ? `${item.name} — click to preview` : item.name;
    child(meta, 'span', 'attachment-size', item.status === 'uploading' ? 'Uploading…' : formatBytes(item.size));
    if (canPreview) {
      meta.onclick = async () => {
        try {
          const response = await fetch(attachmentUrl(item.attachment.id));
          if (!response.ok) throw new Error('Could not open attachment preview.');
          openArtifact({ kind: 'text', code: await response.text(), title: item.name, filename: item.name });
        } catch (error) { toast(error.message, { tone: 'error' }); }
      };
    }
    const remove = setCloseIcon(child(chip, 'button', 'attachment-remove'), 13);
    remove.type = 'button'; remove.title = 'Remove'; remove.setAttribute('aria-label', `Remove ${item.name}`);
    remove.onclick = () => { composerFiles = composerFiles.filter(file => file !== item); renderAttachmentTray(); $('draft').focus(); };
  }
  if (freeOnlyEnabled()) renderSinglePicker();
}
function setComposerFiles(items) { composerFiles = items; renderAttachmentTray(); syncSendButton(); renderUsageForecast(); }
// Quoted excerpts wait above the textarea and become Markdown blockquotes only when the message is sent.
let composerQuotes = [];
const quoteText = quote => typeof quote === 'string' ? quote : quote.text;
function addWorkspaceComment(roomId, candidateId, location, excerpt) {
  const selected = room();
  if (!selected || selected.id !== roomId || selected.archivedAt) return;
  const candidate = candidateId || '';
  if (composerQuotes.some(quote => typeof quote !== 'string' && quote.candidate !== candidate)) {
    toast('Send or remove the other worktree’s review comments first.');
    return;
  }
  const code = excerpt.slice(0, 2400);
  confirmAction('Add review comment', location + '\n' + code, true, message => {
    if (room()?.id !== roomId) return;
    const text = 'Review comment at ' + location + '\n' + code + '\n\n' + message.slice(0, 4000);
    if (currentMode !== 'ask') { currentMode = 'ask'; renderModes(); }
    setComposerQuotes([...composerQuotes, { text, candidate }]);
    toast('Review comment added to the draft.');
  }, { confirmLabel: 'Add to draft' });
}
function renderQuoteTray() {
  const tray = $('quoteTray');
  tray.replaceChildren();
  tray.hidden = !composerQuotes.length;
  composerQuotes.forEach((quote, index) => {
    const text = quoteText(quote);
    const card = child(tray, 'div', 'quote-card');
    card.setAttribute('role', 'listitem');
    child(card, 'span', 'quote-text', text).title = text;
    const remove = setCloseIcon(child(card, 'button', 'attachment-remove'), 13);
    const label = typeof quote === 'string' ? 'Remove quote' : 'Remove review comment';
    remove.type = 'button'; remove.title = label; remove.setAttribute('aria-label', label);
    remove.onclick = () => { setComposerQuotes(composerQuotes.filter((_, i) => i !== index)); $('draft').focus(); };
  });
}
function setComposerQuotes(items) { composerQuotes = items; renderQuoteTray(); saveDraft(); syncSendButton(); }
// Decodes a PNG data URL without fetch, which the app's CSP limits to its own origin.
function dataUrlFile(dataUrl, name) {
  const match = String(dataUrl || '').match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
  return new File([bytes], name, { type: match[1] });
}
function appendToDraft(text) {
  const draft = $('draft');
  if (draft.disabled || !text) return;
  draft.value = draft.value.trim() ? draft.value.replace(/\s+$/, '') + '\n\n' + text : text;
  draft.dispatchEvent(new Event('input', { bubbles: true }));
  draft.focus();
}
// Context gathered outside the composer (preview comments, repros, window captures) joins the draft.
function addDraftContext({ text, image = null, name = 'screenshot.png', files = [] }) {
  const selected = room();
  if (!selected || selected.archivedAt) { toast('Open a conversation to add this to a message.'); return; }
  if (currentMode !== 'ask' && currentMode !== 'discuss') { currentMode = 'ask'; renderModes(); }
  if (text) setComposerQuotes([...composerQuotes, text]);
  const attached = [image && dataUrlFile(image, name), ...files].filter(Boolean);
  if (attached.length) addComposerFiles(attached);
  toast('Added to your message. Review it, then send.');
  $('draft').focus();
}
function renderReplyBanner() {
  const target = composerReplyTo.get(room()?.id);
  const banner = $('replyBanner');
  banner.hidden = !target;
  if (target) $('replyBannerText').textContent = `Replying to ${target.senderName}: ${target.excerpt}`;
}
function setReplyTarget(msg) {
  const id = room()?.id;
  if (!id || id === DRAFT_ID || room()?.archivedAt) return;
  const clean = String(msg.body || '').replace(/\s+/g, ' ').trim();
  const excerpt = clean.length > 90 ? `${clean.slice(0, 89).trimEnd()}…` : clean || 'Attachment';
  composerReplyTo.set(id, { id: msg.id, senderName: senderName(msg), excerpt });
  if (currentMode !== 'discuss') { currentMode = 'discuss'; renderModes(); renderInspector(); }
  renderReplyBanner();
  $('draft').focus();
}
function clearReplyTarget(id = room()?.id) {
  if (id) composerReplyTo.delete(id);
  if (id === room()?.id) renderReplyBanner();
}
$('clearReplyTo').onclick = () => { clearReplyTarget(); $('draft').focus(); };
function renderQueueTray() {
  const id = room()?.id;
  const queue = (id && messageQueues.get(id)) || [];
  const tray = $('queueTray');
  tray.replaceChildren();
  tray.hidden = !queue.length;
  if (!queue.length) return;
  queue.forEach((item, index) => {
    const row = child(tray, 'div', 'queue-item');
    row.setAttribute('role', 'listitem');
    const modeLabel = { ask: 'Ask', compare: 'Compare', fusion: 'Synthesize', discuss: 'Discuss' }[item.payload.mode] || 'Ask';
    child(row, 'span', 'queue-mode', modeLabel);
    const preview = child(row, 'span', 'queue-preview', item.preview);
    preview.title = item.preview;
    if (!roomBusy(id) && index === 0) {
      const sendNow = child(row, 'button', 'queue-action', 'Send now');
      sendNow.type = 'button';
      sendNow.onclick = () => {
        const list = messageQueues.get(id) || [];
        const [next] = list.splice(index, 1);
        if (!list.length) messageQueues.delete(id);
        renderQueueTray();
        if (next) void dispatchQueuedItem(id, next);
      };
    }
    const edit = child(row, 'button', 'queue-action', 'Edit');
    edit.type = 'button';
    edit.onclick = () => {
      const list = messageQueues.get(id) || [];
      const [removed] = list.splice(index, 1);
      if (!list.length) messageQueues.delete(id);
      renderQueueTray();
      if (!removed) return;
      $('draft').value = [$('draft').value.trim(), removed.typed].filter(Boolean).join('\n\n');
      if (removed.sentQuotes?.length) setComposerQuotes([...composerQuotes, ...removed.sentQuotes]);
      if (removed.sentFiles?.length) setComposerFiles([...composerFiles, ...removed.sentFiles]);
      saveDraft(); growComposer(); syncSendButton(); $('draft').focus();
    };
    const remove = setCloseIcon(child(row, 'button', 'attachment-remove'), 13);
    remove.type = 'button'; remove.title = 'Remove queued message'; remove.setAttribute('aria-label', 'Remove queued message');
    remove.onclick = () => {
      const list = messageQueues.get(id) || [];
      const [removed] = list.splice(index, 1);
      if (!list.length) messageQueues.delete(id);
      renderQueueTray();
      if (removed) {
        toast('Removed queued message', {
          actionLabel: 'Undo',
          onAction: () => {
            const current = messageQueues.get(id) || [];
            current.splice(Math.min(index, current.length), 0, removed);
            messageQueues.set(id, current);
            renderQueueTray();
            syncSendButton();
          },
        });
      }
    };
  });
}
function withQuotes(text) {
  const quoted = composerQuotes.map(quote => quoteText(quote).split('\n').map(line => `> ${line}`).join('\n'));
  return [...quoted, text].filter(Boolean).join('\n\n');
}
async function uploadComposerFile(item, file, roomId) {
  try {
    const response = await fetch('/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Attachment-Name': encodeURIComponent(item.name) }, body: file });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.attachment) throw new Error(json.error || 'Could not attach the file.');
    Object.assign(item, { status: 'ready', attachment: json.attachment, size: json.attachment.size });
  } catch (error) {
    // A refused file leaves the composer; the toast says why.
    if (roomId === currentRoomId) composerFiles = composerFiles.filter(file => file !== item);
    else if (composerFilesByRoom.has(roomId)) composerFilesByRoom.set(roomId, composerFilesByRoom.get(roomId).filter(file => file !== item));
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
    uploadComposerFile(item, file, currentRoomId);
  }
  renderAttachmentTray();
}
$('attachButton').onclick = () => $('attachInput').click();
$('attachInput').addEventListener('change', () => { addComposerFiles([...$('attachInput').files]); $('attachInput').value = ''; $('draft').focus(); });
$('draft').addEventListener('paste', event => {
  const files = pastedFiles(event.clipboardData);
  if (files.length) {
    event.preventDefault();
    addComposerFiles(files);
    return;
  }
  const text = event.clipboardData?.getData('text/plain');
  if (!text || !shouldAttachPastedText(text) || !room() || room().archivedAt || composerFiles.length >= 8) return;
  event.preventDefault();
  const name = pastedTextFileName(new Date());
  const roomId = currentRoomId;
  const file = new File([text], name, { type: 'text/plain' });
  const beforeKeys = new Set(composerFiles.map(item => item.key));
  addComposerFiles([file]);
  const added = composerFiles.find(item => !beforeKeys.has(item.key));
  toast(`Attached large paste (${text.length.toLocaleString()} chars) as ${name}`, {
    actionLabel: 'Insert as text',
    onAction: () => {
      if (currentRoomId !== roomId) return;
      if (added) composerFiles = composerFiles.filter(item => item !== added);
      renderAttachmentTray();
      const draft = $('draft');
      const start = draft.selectionStart ?? draft.value.length;
      const end = draft.selectionEnd ?? start;
      draft.value = draft.value.slice(0, start) + text.slice(0, Math.max(0, draft.maxLength - draft.value.length + (end - start))) + draft.value.slice(end);
      saveDraft(); growComposer(); syncSendButton(); draft.focus();
    },
  });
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
      link.href = attachmentUrl(item.id); link.download = item.name; link.title = `Click to preview ${item.name} (Ctrl+click to download)`;
      child(link, 'span', '', `📄 ${item.name}`);
      child(link, 'small', '', formatBytes(item.size));
      link.onclick = async event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        try {
          const response = await fetch(attachmentUrl(item.id));
          if (!response.ok) throw new Error('Could not open attachment preview.');
          openArtifact({ kind: 'text', code: await response.text(), title: item.name, filename: item.name });
        } catch (error) { toast(error.message, { tone: 'error' }); }
      };
    }
  }
}
$('closeImageViewer').onclick = () => $('imageViewer').close();
$('imageViewer').addEventListener('click', event => { if (event.target === $('imageViewer')) $('imageViewer').close(); });
// Improve prompt: the agent asks a few questions about the draft, then rewrites it with the answers.
let improveSession = null;
const lastCheckedRadio = new WeakMap();
function setImprovePhase(phase) {
  improveSession.phase = phase;
  const apply = $('applyImprovePrompt');
  apply.disabled = phase !== 'ready';
  apply.setAttribute('aria-busy', String(phase !== 'ready'));
  apply.textContent = phase === 'writing' ? 'Writing prompt…' : 'Improve prompt';
  for (const group of $('improveQuestions').querySelectorAll('fieldset')) group.disabled = phase === 'writing';
}
function showImproveError(message) {
  $('improvePromptError').textContent = message;
  $('improvePromptError').hidden = false;
}
function renderImproveQuestions(questions) {
  const box = $('improveQuestions');
  box.replaceChildren();
  if (!questions.length) {
    child(box, 'p', 'improve-status', 'Your draft is already specific. Improve its wording as written, or cancel.');
    return;
  }
  for (const item of questions) {
    const group = child(box, 'fieldset', 'improve-question');
    group.dataset.questionId = item.id;
    const legend = child(group, 'legend', '', item.question);
    if (item.type === 'multiple') child(legend, 'span', 'improve-question-kind', 'Choose any');
    if (item.type === 'text') {
      const answer = child(group, 'textarea', 'improve-text');
      Object.assign(answer, { rows: 2, maxLength: 4000, placeholder: 'Your answer (optional)' });
      continue;
    }
    const options = child(group, 'div', 'improve-options');
    for (const option of item.options) {
      const label = child(options, 'label', 'improve-option');
      const input = child(label, 'input');
      Object.assign(input, { type: item.type === 'single' ? 'radio' : 'checkbox', name: `improve-${item.id}`, value: option });
      child(label, 'span', '', option);
    }
    const other = child(group, 'input', 'improve-other');
    Object.assign(other, { type: 'text', maxLength: 500, placeholder: 'Other (optional)' });
    other.setAttribute('aria-label', `Other answer: ${item.question}`);
  }
}
function improveAnswers(session) {
  return [...$('improveQuestions').querySelectorAll('fieldset.improve-question')].map(group => {
    const item = session.questions.find(question => question.id === group.dataset.questionId);
    if (item.type === 'text') return { question: item.question, answer: group.querySelector('textarea').value.trim() };
    const picked = [...group.querySelectorAll('input:checked')].map(input => input.value);
    const other = group.querySelector('.improve-other').value.trim();
    if (item.type === 'single') return { question: item.question, answer: other || picked[0] || '' };
    return { question: item.question, answer: other ? [...picked, other] : picked };
  }).filter(entry => entry.answer.length);
}
function applyImprovedPrompt(session, prompt) {
  const input = $('draft');
  const current = room();
  const unchanged = () => room()?.id === session.roomId && !room()?.archivedAt && currentMode === session.mode;
  if (current?.id !== session.roomId || current.archivedAt || currentMode !== session.mode || input.value !== session.original) {
    throw new Error('The conversation or draft changed while the prompt was being improved. Close this and try again.');
  }
  const improved = session.prefix + prompt;
  const improvedCommand = parseSlashCommand(improved);
  if (improved.length > input.maxLength ||
      (session.command ? improvedCommand?.prefixLength !== session.prefix.length || improvedCommand?.warning : improvedCommand)) {
    throw new Error('The rewrite could not be applied without changing the command or exceeding the draft limit.');
  }
  if (improved === session.original) { toast('The agent returned the same prompt.'); return; }
  const setDraft = value => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  setDraft(improved);
  toast('Prompt improved', {
    actionLabel: 'Undo',
    onAction: () => { if (unchanged() && input.value === improved) setDraft(session.original); },
  });
}
async function loadImproveQuestions(session) {
  try {
    const { questions } = await request('/api/improve-prompt/questions', { method: 'POST', body: JSON.stringify(session.body), signal: session.controller.signal });
    if (improveSession !== session) return;
    session.questions = questions;
    renderImproveQuestions(questions);
  } catch (error) {
    if (improveSession !== session) return;
    $('improveQuestions').replaceChildren();
    showImproveError(`${error.message.replace(/\.?$/, '.')} You can still improve the draft as written.`);
  }
  setImprovePhase('ready');
  ($('improveQuestions').querySelector('input, textarea') || $('applyImprovePrompt')).focus();
}
$('improvePrompt').addEventListener('click', () => {
  const input = $('draft');
  const selected = room();
  const original = input.value;
  const command = currentMode === 'ask' ? parseSlashCommand(original) : null;
  const draft = (command ? command.body : original).trim();
  if (freeOnlyEnabled() && !autoRoute()) { toast(unavailableRouteMessage()); return; }
  if (improvingPrompt || !selected || selected.archivedAt || !draft || command?.warning) return;
  improveSession = {
    roomId: selected.id,
    mode: currentMode,
    original,
    command,
    prefix: command ? original.slice(0, command.prefixLength).replace(/[ \t]*$/, ' ') : '',
    body: { draft, ...(freeOnlyEnabled() ? { freeModel: autoRoute().model } : {}), runtimeId: multiAgent() ? 'auto' : autoRoute()?.runtimeId ?? chatRuntimeId, conversationId: selected.draft ? undefined : selected.id },
    controller: new AbortController(),
    questions: [],
    phase: 'asking',
  };
  improvingPrompt = true;
  syncSendButton();
  mentionController?.close();
  $('improvePromptDraft').textContent = draft;
  $('improvePromptError').hidden = true;
  $('improveQuestions').replaceChildren();
  const status = child($('improveQuestions'), 'div', 'improve-status');
  child(status, 'span', 'improve-spinner').setAttribute('aria-hidden', 'true');
  child(status, 'span', '', 'Reading your draft…');
  setImprovePhase('asking');
  $('improvePromptDialog').showModal();
  loadImproveQuestions(improveSession);
});
$('closeImprovePrompt').onclick = $('cancelImprovePrompt').onclick = () => $('improvePromptDialog').close();
$('improvePromptDialog').addEventListener('close', () => {
  improveSession?.controller.abort();
  improveSession = null;
  improvingPrompt = false;
  syncSendButton();
  $('draft').focus();
});
// A single-choice answer can be cleared by clicking it again, and typing "Other" replaces it.
$('improveQuestions').addEventListener('click', event => {
  const radio = event.target;
  if (radio.type !== 'radio') return;
  const group = radio.closest('fieldset');
  if (lastCheckedRadio.get(group) === radio) { radio.checked = false; lastCheckedRadio.delete(group); }
});
$('improveQuestions').addEventListener('change', event => {
  const radio = event.target;
  if (radio.type !== 'radio' || !radio.checked) return;
  const group = radio.closest('fieldset');
  lastCheckedRadio.set(group, radio);
  group.querySelector('.improve-other').value = '';
});
$('improveQuestions').addEventListener('input', event => {
  if (!event.target.classList.contains('improve-other') || !event.target.value.trim()) return;
  const group = event.target.closest('fieldset');
  for (const radio of group.querySelectorAll('input[type=radio]:checked')) radio.checked = false;
  lastCheckedRadio.delete(group);
});
// Enter in a field doesn't send the answers early; Ctrl/Cmd+Enter does from anywhere.
$('improvePromptForm').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  if (event.ctrlKey || event.metaKey) { event.preventDefault(); $('improvePromptForm').requestSubmit(); }
  else if (event.target.tagName === 'INPUT') event.preventDefault();
});
$('improvePromptForm').addEventListener('submit', async event => {
  event.preventDefault();
  const session = improveSession;
  if (!session || session.phase !== 'ready') return;
  const answers = improveAnswers(session);
  $('improvePromptError').hidden = true;
  setImprovePhase('writing');
  try {
    const { prompt } = await request('/api/improve-prompt', { method: 'POST', body: JSON.stringify({ ...session.body, answers }), signal: session.controller.signal });
    if (improveSession !== session) return;
    applyImprovedPrompt(session, prompt);
    $('improvePromptDialog').close();
  } catch (error) {
    if (improveSession !== session) return;
    showImproveError(error.message);
    setImprovePhase('ready');
  }
});
$('composerForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (composerFiles.some(item => item.status === 'uploading')) { toast('Wait for the files to finish attaching.'); return; }
  const typed = $('draft').value.trim();
  const sentQuotes = composerQuotes;
  const review = sentQuotes.find(quote => typeof quote !== 'string');
  if (review && currentMode !== 'ask') { toast('Choose Ask to send review comments.'); return; }
  const body = withQuotes(typed);
  const sentFiles = composerFiles.filter(item => item.status === 'ready');
  const attachments = sentFiles.length ? sentFiles.map(item => item.attachment.id) : undefined;
  const selected = room();
  if ((!body && !attachments) || !selected || selected.archivedAt || (currentMode === 'discuss' && discussionSaves.has(selected.id))) return;
  const replyToMessageId = currentMode === 'discuss' ? composerReplyTo.get(selected.id)?.id : undefined;
  // A bare /teammate (or /bot) opens the dialog for this chat's folder and repository; with a description it drafts one in chat.
  if (currentMode === 'ask' && !attachments && /^\/(?:teammate|bot)$/i.test(body)) {
    if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
    teammatesController.openCreateModal({ folderId: selected.draft ? null : selected.folderId || null, repoPath: selected.draft ? '' : selected.project?.path || '' });
    return;
  }
  if (currentMode === 'ask' && !selected.draft && !attachments && /^\/goal(?:\s+(?:pause|resume|clear))?$/i.test(body)) {
    if (freeOnlyEnabled() && /^\/goal\s+resume$/i.test(body) && selected.goal && !selected.goal.options?.freeOnly) {
      toast('This goal uses its original model settings. Choose Auto to resume it.');
      return;
    }
    try {
      await request(`/api/conversations/${selected.id}/messages`, { method: 'POST', body: JSON.stringify({ mode: 'ask', body }) });
      if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
      render();
    } catch (error) { toast(error.message); }
    return;
  }
  if (currentMode === 'ask' && !attachments && /^\/research(?:\s|$)/i.test(body)) {
    const arg = body.slice(9).trim();
    const lowerArg = arg.toLowerCase();
    if (freeOnlyEnabled() && lowerArg === 'resume') { toast('Project research requires a project-capable model.'); return; }
    if (lowerArg === 'dashboard') {
      if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
      if (!selected.research) {
        openResearchSetup('');
      } else {
        openResearchDashboard();
      }
      return;
    }
    if (lowerArg === 'setup' || (!arg && !selected.research)) {
      if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
      openResearchSetup('');
      return;
    }
    if (lowerArg === 'finalize') {
      if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
      openResearchFinalize();
      return;
    }
    if (/^(?:status|pause|resume|clear|finalize\s+\S+)?$/i.test(arg)) {
      if (selected.draft) { toast('Start a conversation and attach a Git repository first.', { tone: 'error' }); return; }
      try {
        await request(`/api/conversations/${selected.id}/messages`, { method: 'POST', body: JSON.stringify({ mode: 'ask', body }) });
        if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
        if (lowerArg === 'clear') { researchDiffSha = ''; researchDiffText = ''; }
        render();
        if (!arg && room()?.research) openResearchDashboard();
      } catch (error) { toast(error.message, { tone: 'error' }); }
      return;
    }
    if ($('draft').value.trim() === typed) { $('draft').value = ''; saveDraft(); growComposer(); }
    openResearchSetup(arg);
    return;
  }
  if (roomBusy(selected.id) && canInterject(selected.id)) {
    $('draft').value = ''; setComposerFiles([]); setComposerQuotes([]); clearReplyTarget(selected.id);
    try { await request(`/api/conversations/${selected.id}/messages`, { method: 'POST', body: JSON.stringify({ body, mode: 'discuss', attachments, ...(replyToMessageId ? { replyToMessageId } : {}) }) }); renderMessages(); }
    catch (error) { if (!$('draft').value) $('draft').value = typed; if (!composerQuotes.length) setComposerQuotes(sentQuotes); if (!composerFiles.length) setComposerFiles(sentFiles); toast(error.message); }
    return;
  }
  if (multiAgent()) {
    for (const input of document.querySelectorAll('.compare-custom-model:not([hidden])')) {
      if (!validModelId(input.value.trim())) { input.setCustomValidity('Enter a valid model ID.'); input.reportValidity(); return; }
    }
  }
  const mode = currentMode;
  // The draft is cleared below, so Auto's choice for this message is read here.
  const routed = autoRoute();
  const autoOptions = routed ? autoRouteOptions() : null;
  const runtimeId = routed?.runtimeId ?? chatRuntimeId;
  if (mode === 'ask' && autoRouteEnabled() && !routed) {
    toast(unavailableRouteMessage(), { tone: 'error' });
    return;
  }
  if (mode === 'ask' && !routed && !$('chatCustomModel').hidden) {
    const value = $('chatCustomModel').value.trim();
    if (!validModelId(value)) { $('chatCustomModel').setCustomValidity('Enter a valid model ID.'); $('chatCustomModel').reportValidity(); return; }
    saveChatModel(value);
  }
  const model = mode === 'ask' ? chatModel() : '';
  const effort = mode === 'ask' ? chatEffort(resolvedRuntime()?.id) : '';
  const webSearch = webSearchOn() && (mode === 'discuss' || webSearchTargets().supported.length > 0);
  const multi = mode === 'compare' || mode === 'discuss';
  const compareRuntimeIds = multi ? compareAgentIds() : undefined;
  const compareModels = mode === 'compare' ? Object.fromEntries(compareRuntimeIds.map(id => [id, compareModel(id)])) : undefined;
  const compareEfforts = mode === 'compare' ? Object.fromEntries(compareRuntimeIds.filter(id => THINKING_LEVELS[id]).map(id => [id, chatEffort(id)])) : undefined;
  if (multi && (compareRuntimeIds.length < 2 || compareRuntimeIds.some(id => !chatRuntimes.find(r => r.id === id)?.enabled))) { renderCompareAgents(); return; }
  const working = projectApplies();
  if (projectBlocked()) { renderCompareAgents(); return; }
  const worktrees = worktreeMode();
  const payload = { ...(autoOptions?.freeOnly ? { freeOnly: true } : {}), ...(worktrees || mode === 'discuss' ? { worktrees } : {}),
    body: review && !typed ? 'Address these workspace review comments.\n\n' + body : body,
    ...(review?.candidate ? { reviewTree: review.candidate } : {}),
    mode, runtimeId, model, effort, webSearch, compareRuntimeIds, compareModels, compareEfforts, attachments, ...(replyToMessageId ? { replyToMessageId } : {}) };
  // If Auto's pick fails, the prompt is retried on its next pick for the same text and settings.
  const autoFailover = mode === 'ask' && routed ? { text: typed, options: autoOptions, runtimeId, model, attempt: 0 } : undefined;
  if (roomBusy(selected.id)) {
    const queue = messageQueues.get(selected.id) || [];
    queue.push({ payload, working, label: runLabelFor(mode, working, selected, runtimeId), autoFailover, typed, sentFiles, sentQuotes, preview: typed || sentFiles.map(f => f.name).join(', ') || 'Quoted message' });
    messageQueues.set(selected.id, queue);
    $('draft').value = ''; setComposerFiles([]); setComposerQuotes([]); clearReplyTarget(selected.id);
    saveDraft(); growComposer(); renderQueueTray(); syncSendButton();
    return;
  }
  if (selected.draft) {
    try { await createFromDraft(typed || body || sentFiles[0].name); render(); }
    catch (error) { toast(error.message); return; }
  }
  const conversationId = room().id;
  if (autoFailover) rememberAutoRoute(conversationId, routed);
  $('draft').value = ''; setComposerFiles([]); setComposerQuotes([]); clearReplyTarget(conversationId);
  await runPromptRequest(conversationId, `/api/conversations/${conversationId}/messages`, payload, { working, label: runLabelFor(mode, working, room(), runtimeId, body), autoFailover });
});
function runLabelFor(mode, working, targetRoom, runtimeId, body = '') {
  if (mode === 'ask' && /^\/(?:teammate|bot)\s/i.test(String(body).trim())) return 'Drafting a teammate…';
  const activeRuntime = runtimeId === 'auto' ? resolvedRuntime()?.id : runtimeId;
  if (working) return `${chatRuntimeNames[activeRuntime] || 'A local agent'} is starting in ${projectName(targetRoom?.project)}…`;
  if (mode === 'fusion') return 'Comparing local agents and synthesizing…';
  if (mode === 'compare') return 'Comparing local agents…';
  if (mode === 'discuss') return 'Starting the discussion…';
  return `Waiting for ${chatRuntimeNames[activeRuntime] || 'a local agent'}…`;
}
async function runPromptApp({ body, mode, preset, roomId, templateSkills }) {
  const selected = room();
  if (selected?.id !== roomId || selected.archivedAt || roomBusy(roomId)) return toast('Choose an idle, unarchived conversation to run the template.');
  const working = mode === 'ask' && Boolean(selected.project?.path);
  const modelPreset = preset == null ? null : resolveModelPresets(chatRuntimes, chatModels, { project: working })[preset];
  if (preset != null && !modelPreset) return toast('The template’s model preset is unavailable for this conversation.', { tone: 'error' });
  const { runtimeId = 'auto', model = '', effort = '' } = modelPreset || {};
  const payload = { body, mode, runtimeId, model, effort, templateSkills };
  if (mode === 'fusion' && modelPreset) payload.pinSynthesis = true;
  if (mode === 'compare') {
    const enabled = chatRuntimes.filter(runtime => runtime.enabled).map(runtime => runtime.id);
    const preferred = compareAgentIds();
    const participants = preferred.length >= 2 ? preferred.filter(id => enabled.includes(id)) : enabled;
    payload.compareRuntimeIds = [...new Set([...participants, ...(modelPreset ? [runtimeId] : [])])];
    if (payload.compareRuntimeIds.length < 2) return toast('Enable at least two agents to run a Compare template.');
    if (modelPreset) {
      payload.compareModels = { [runtimeId]: model };
      payload.compareEfforts = { [runtimeId]: effort };
    }
  }
  try {
    if (selected.draft) { await createFromDraft(body); render(); }
    const id = room().id;
    await runPromptRequest(id, `/api/conversations/${encodeURIComponent(id)}/messages`, payload, { working, label: runLabelFor(mode, working, room(), runtimeId) });
  } catch (error) { toast(error.message, { tone: 'error' }); }
}
async function dispatchQueuedItem(conversationId, item) {
  const targetRoom = state?.conversations?.find(c => c.id === conversationId);
  if (!targetRoom || targetRoom.archivedAt) return;
  if (item.autoFailover) {
    const options = { ...item.autoFailover.options, project: Boolean(targetRoom.project), projectPath: targetRoom.project?.path };
    const next = routeAuto(conversationId, item.autoFailover.text, options);
    if (!next) {
      messageQueues.set(conversationId, [item, ...(messageQueues.get(conversationId) || [])]);
      renderQueueTray();
      toast(options.freeOnly ? 'Queued message is waiting for a compatible free OpenRouter model.' : 'No model is available for the queued message.');
      return;
    }
    const { runtimeId, model, effort } = next;
    Object.assign(item.payload, { runtimeId, model, effort });
    Object.assign(item.autoFailover, { runtimeId, model, options });
    rememberAutoRoute(conversationId, next);
  }
  await runPromptRequest(conversationId, `/api/conversations/${conversationId}/messages`, item.payload, { working: item.working, label: item.label, autoFailover: item.autoFailover });
}
// Auto failover: after its pick fails, skip that model for a while and retry the prompt on the next pick.
// Returns the retry to run, or null when Auto is off, the retry limit is reached, or nothing else can answer.
const AUTO_FAILOVER_LIMIT = 2;
function planAutoFailover(conversationId, failover, knownIds) {
  if (!failover || !knownIds) return null;
  // Only a failed agent run saves an error reply from that agent. A rejected request or a command error
  // (saved by the system) says nothing about the model, so it is not retried.
  const messages = roomMessages(conversationId);
  const failed = messages.findLast(message => message.kind === 'error' && message.replyToId && !knownIds.has(message.id) && message.senderId === `local:${failover.runtimeId}`);
  if (!failed) return null;
  autoBlocks = recordAutoFailure(autoBlocks, failover.runtimeId, failover.model);
  if (failover.attempt >= AUTO_FAILOVER_LIMIT || autoRouteSelections[conversationId] !== (failover.options?.freeOnly ? 'free' : true)) return null;
  // Another agent should not continue in a folder the failed one already changed.
  if (failed.activity?.changedFiles?.length) return null;
  // Every attempt retries the original prompt, so the first answer that works becomes the visible one.
  const promptId = failover.promptId || failed.replyToId;
  if (!messages.some(message => message.id === promptId && message.senderId === 'you')) return null;
  const next = routeAuto(conversationId, failover.text, failover.options);
  if (!next) return null;
  rememberAutoRoute(conversationId, next);
  const effort = THINKING_LEVELS[next.runtimeId]?.includes(next.effort) ? next.effort : '';
  return {
    url: `/api/conversations/${conversationId}/messages/${promptId}/retry`,
    payload: { runtimeId: next.runtimeId, model: next.model || '', effort },
    failover: { ...failover, runtimeId: next.runtimeId, model: next.model || '', promptId, attempt: failover.attempt + 1 },
  };
}
function autoModelName(runtimeId, model) {
  return [chatRuntimeNames[runtimeId] || runtimeId, model ? modelName(runtimeId, model) : ''].filter(Boolean).join(' · ');
}
async function runPromptRequest(conversationId, url, payload, options = {}) {
  const { working = false, label = '', onSuccess, autoFailover } = typeof options === 'boolean' ? { working: options } : options;
  const knownIds = autoFailover ? new Set(roomMessages(conversationId).map(message => message.id)) : null;
  let retry = null;
  const beforePlanUsage = Array.isArray(planUsage) ? structuredClone(planUsage) : [];
  const forecastSnapshot = currentUsageForecast ? {
    agents: currentUsageForecast.items.map(item => ({ runtimeId: item.runtimeId, model: item.model, units: item.units })),
  } : null;
  const abortController = new AbortController();
  activeRuns.set(conversationId, { abortController, label, working, startedAt: Date.now(), stopping: false });
  syncRoomControls(conversationId);
  syncFallbackPoll();
  let stopped = false;
  let failed = false;
  let responseData = null;
  try {
    responseData = await request(url, { method: 'POST', signal: abortController.signal, body: JSON.stringify(payload) });
  } catch (error) {
    failed = true;
    stopped = error.name === 'AbortError';
    retry = stopped ? null : planAutoFailover(conversationId, autoFailover, knownIds);
    if (retry) toast(`${autoModelName(autoFailover.runtimeId, autoFailover.model)} could not respond (${error.message}). Auto is retrying with ${autoModelName(retry.payload.runtimeId, retry.payload.model)}.`, { tone: 'error' });
    else toast(stopped ? working ? 'Stopped. Changes already made in the folder are kept.' : 'Stopped.' : error.message, { tone: stopped ? 'default' : 'error' });
  } finally {
    // A failover keeps the chat busy until its retry starts, so nothing else is sent in between and Stop cancels it.
    const retryLabel = retry ? runLabelFor('ask', working, state?.conversations?.find(c => c.id === conversationId), retry.payload.runtimeId) : '';
    if (retry) activeRuns.set(conversationId, { abortController: new AbortController(), label: retryLabel, working, startedAt: Date.now(), stopping: false });
    else activeRuns.delete(conversationId);
    await refreshChatProgress();
    // After a stop, the server needs a moment to end the agent process and record the outcome.
    for (let attempt = 0; stopped && attempt < 25 && state.operations?.some(operation => operation.conversationId === conversationId); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 120)); await refreshChatProgress();
    }
    syncFallbackPoll();
    if (room()?.id === conversationId) render();
    else {
      renderNavigation();
      if (!stopped && !failed) {
        const finished = state?.conversations?.find(c => c.id === conversationId);
        toast(`${finished?.title || 'Background chat'} finished replying`, {
          actionLabel: 'Open',
          onAction: () => setRoom(conversationId),
        });
      }
    }
    if (!failed && onSuccess) onSuccess(responseData);
    void loadPlanUsage(true).then(() => {
      if (!failed && !stopped && forecastSnapshot?.agents?.length && beforePlanUsage.length) {
        quotaCalibration = recordQuotaObservation(quotaCalibration, beforePlanUsage, planUsage, forecastSnapshot);
        saveQuotaCalibration();
        renderUsageForecast();
      }
    });
    // The retry runs before queued messages; it sends the next one when it finishes.
    if (retry && activeRuns.get(conversationId)?.abortController.signal.aborted) {
      activeRuns.delete(conversationId);
      syncRoomControls(conversationId);
      syncFallbackPoll();
      if (room()?.id === conversationId) render();
    } else if (retry) {
      void runPromptRequest(conversationId, retry.url, retry.payload, { working, label: retryLabel, autoFailover: retry.failover });
    } else if (!stopped) {
      const queue = messageQueues.get(conversationId);
      if (queue?.length) {
        const next = queue.shift();
        if (!queue.length) messageQueues.delete(conversationId);
        renderQueueTray();
        if (next) void dispatchQueuedItem(conversationId, next);
      }
    }
  }
}
async function deleteMessage(msg) {
  const source = room();
  if (!source || source.draft || roomBusy(source.id) || conversationMutation || source.archivedAt) return;
  conversationMutation = true;
  render();
  try {
    const res = await request(`/api/conversations/${encodeURIComponent(source.id)}/messages/${encodeURIComponent(msg.id)}`, { method: 'DELETE' });
    const count = res?.deletedIds?.length || 1;
    toast(count > 1 ? `Deleted turn (${count} messages)` : 'Deleted message', {
      actionLabel: 'Undo',
      onAction: async () => {
        if (roomBusy(source.id)) return;
        try {
          await request(`/api/conversations/${encodeURIComponent(source.id)}/undo-delete`, { method: 'POST', body: JSON.stringify({ undoToken: res.undoToken }) });
          render();
          toast('Message restored');
        } catch (err) { toast(err.message, { tone: 'error' }); }
      },
    });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    conversationMutation = false;
    render();
  }
}
async function compactConversation(selected = room()) {
  if (!selected || selected.draft || roomBusy(selected.id) || conversationMutation || selected.archivedAt) return;
  if (freeOnlyEnabled() && !autoRoute()) { toast(unavailableRouteMessage()); return; }
  const substantive = threadMessages(selected.id).filter(m => !['info', 'error'].includes(m.kind));
  if (substantive.length < 4) { toast('Send at least a couple of exchanges before compacting this conversation.'); return; }
  await runPromptRequest(selected.id, `/api/conversations/${encodeURIComponent(selected.id)}/compact`, {
    runtimeId: resolvedRuntime()?.id || 'auto',
    model: chatModel(),
  }, {
    label: 'Summarizing and compacting conversation…',
    onSuccess: res => {
      if (res?.backupRoomId) {
        toast(`Compacted ${res.compactedCount || 'earlier'} messages`, {
          actionLabel: 'Open backup',
          onAction: () => setRoom(res.backupRoomId),
        });
      }
    },
  });
}
$('compactRoom')?.addEventListener('click', () => compactConversation(room()));
async function synthesizeComparePrompt(promptId) {
  const source = room();
  if (!source || source.draft || roomBusy(source.id) || conversationMutation || source.archivedAt) return;
  await runPromptRequest(source.id, `/api/conversations/${source.id}/messages/${promptId}/synthesize-compare`, {}, { label: 'Synthesizing completed comparison answers…' });
}
function continueWithAgent(msg) {
  const source = room();
  if (!msg.runtimeId || !source || roomBusy(source.id)) return;
  const runtime = chatRuntimes.find(r => r.id === msg.runtimeId);
  if (!runtime?.enabled) { toast(`${chatRuntimeNames[msg.runtimeId] || msg.runtimeId} is currently unavailable.`); return; }
  setAutoRoute(false);
  currentMode = 'ask';
  saveChatRuntime(msg.runtimeId);
  const targetModel = msg.model || msg.requestedModel || '';
  if (targetModel && validModelId(targetModel) && source.id) {
    chatModelSelections[source.id] = { ...chatModelSelections[source.id], [msg.runtimeId]: targetModel };
    localStorage.setItem('convoke-chat-models-by-chat', JSON.stringify(chatModelSelections));
  }
  renderModes(); renderSinglePicker(); renderInspector();
  $('draft').focus();
  toast(`Continuing with ${chatRuntimeNames[msg.runtimeId] || msg.runtimeId} in Ask`);
}
async function continueDiscussion() {
  const source = room();
  if (!source || source.draft || roomBusy(source.id) || source.archivedAt || discussionSaves.has(source.id)) return;
  currentMode = 'discuss';
  renderModes(); renderInspector();
  const ids = compareAgentIds();
  if (ids.length < 2 || ids.some(id => !chatRuntimes.find(r => r.id === id)?.enabled)) {
    toast('Select at least two enabled agents to continue the discussion.');
    return;
  }
  await runPromptRequest(source.id, `/api/conversations/${source.id}/messages`, { body: 'Continue the discussion.', mode: 'discuss' }, { label: 'Continuing the discussion…' });
}
async function toggleReaction(messageId, emoji) {
  const msg = state?.messages?.find(item => item.id === messageId);
  if (!msg) return;
  const prev = msg.reactions ? structuredClone(msg.reactions) : undefined;
  const nextReactions = { ...(msg.reactions || {}) };
  const users = Array.isArray(nextReactions[emoji]) ? [...nextReactions[emoji]] : [];
  if (users.includes('you')) {
    const filtered = users.filter(who => who !== 'you');
    if (filtered.length) nextReactions[emoji] = filtered;
    else delete nextReactions[emoji];
  } else {
    nextReactions[emoji] = [...users, 'you'];
  }
  if (Object.keys(nextReactions).length) msg.reactions = nextReactions;
  else delete msg.reactions;
  const wrap = [...$('messages').querySelectorAll('[data-message-id]')].find(node => node.dataset.messageId === messageId);
  if (wrap) renderReactionBar(wrap, msg, { onReact: toggleReaction });
  try {
    await request(`/api/conversations/${encodeURIComponent(msg.conversationId)}/messages/${encodeURIComponent(messageId)}`, { method: 'PATCH', body: JSON.stringify({ reaction: { emoji } }) });
    renderMessages({ preserveScroll: true });
  } catch (error) {
    const current = state?.messages?.find(item => item.id === messageId);
    if (current) { if (prev) current.reactions = prev; else delete current.reactions; }
    toast(error.message);
    renderMessages({ preserveScroll: true });
  }
}
async function switchResponseVersion(prompt, versionId, direction) {
  const { conversationId } = prompt;
  if (roomBusy(conversationId) || conversationMutation) return;
  conversationMutation = true;
  renderMessages();
  try {
    await request(`/api/conversations/${conversationId}/messages/${prompt.id}/response-version`, { method: 'POST', body: JSON.stringify({ versionId }) });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    conversationMutation = false;
    render();
    if (room()?.id === conversationId) {
      const controls = $('messages').querySelector(`[data-response-version-root="${prompt.id}"]`);
      const nextFocus = controls?.querySelector(`[data-version-direction="${direction}"]:enabled`) || controls?.querySelector('button:enabled');
      nextFocus?.focus({ preventScroll: true });
    }
  }
}
async function promptAction(prompt, action) {
  const source = room();
  if (roomBusy(source.id) || conversationMutation || source.archivedAt) return;
  if (action === 'edit') {
    // Attached files stay with the prompt, so a prompt that has them may be left without text.
    const hasFiles = Boolean(prompt.attachments?.length);
    editingPrompt = { conversationId: source.id, id: prompt.id, hasFiles };
    $('editPromptBody').value = prompt.body;
    $('editPromptBody').required = !hasFiles;
    $('editPromptRestoreOption').hidden = !source.askWorkspace || source.project?.access === 'read' ||
      prompt.workspaceChanges?.folder !== source.askWorkspace.path || !prompt.workspaceChanges?.before?.indexTree;
    $('editPromptRestoreFiles').checked = false;
    $('editPromptDialog').showModal();
    $('editPromptBody').focus();
    return;
  }
  const url = `/api/conversations/${source.id}/messages/${prompt.id}/${action}`;
  if (action === 'retry') {
    await runPromptRequest(source.id, url, {}, { working: Boolean(source.project), label: 'Retrying prompt...' });
    return;
  }
  conversationMutation = true;
  render();
  try {
    const { room: branch } = await request(url, { method: 'POST', body: '{}' });
    for (const [selections, key] of [[chatRuntimeSelections, 'convoke-chat-runtimes-by-chat'], [compareSelections, 'teammates-compare-agents'], [compareModelSelections, 'convoke-compare-models'], [chatModelSelections, 'convoke-chat-models-by-chat'], [chatEffortSelections, 'convoke-chat-efforts'], [autoRouteSelections, 'convoke-auto-route'], [autoLastRoutes, 'convoke-auto-last'], [webSearchSelections, 'convoke-web-search']]) {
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
  finally { conversationMutation = false; saveDraft(); growComposer(); render(); $('draft').focus(); }
}
let editingPrompt = null;
$('closeEditPrompt').onclick = $('cancelEditPrompt').onclick = () => $('editPromptDialog').close();
$('editPromptDialog').addEventListener('close', () => { editingPrompt = null; });
$('editPromptForm').addEventListener('submit', async event => {
  event.preventDefault();
  const target = editingPrompt;
  const body = $('editPromptBody').value.trim();
  if (!target || (!body && !target.hasFiles) || roomBusy(target.conversationId) || conversationMutation) return;
  const source = state.conversations.find(item => item.id === target.conversationId);
  if (!source || source.archivedAt) return;
  const restoreFiles = !$('editPromptRestoreOption').hidden && $('editPromptRestoreFiles').checked;
  $('editPromptDialog').close();
  await runPromptRequest(source.id, `/api/conversations/${source.id}/messages/${target.id}/edit`, { body, restoreFiles }, { working: Boolean(source.project), label: 'Resending edited prompt...' });
});
mentionController = installMentionAutocomplete({
  textarea: $('draft'),
  menu: $('mentionMenu'),
  commandsEnabled: () => currentMode === 'ask',
  getReviewerCandidates: () => {
    const activeId = resolvedRuntime()?.id;
    return chatRuntimes
      .filter(r => r.enabled && r.id !== activeId)
      .map(r => ({
        alias: MENTION_ALIASES[r.id] || r.id,
        label: chatRuntimeNames[r.id] || r.id,
        company: agentCompany(r.id),
        icon: `/icons/${agentCompany(r.id)}.svg`,
        hint: `Review with ${chatRuntimeNames[r.id] || r.id}`,
      }));
  },
  getCandidates: () => {
    if (currentMode !== 'discuss') return [];
    const ids = compareAgentIds().filter(id => chatRuntimes.find(r => r.id === id)?.enabled);
    const list = ids.map(id => ({
      alias: MENTION_ALIASES[id] || id,
      label: chatRuntimeNames[id] || id,
      company: agentCompany(id),
      icon: `/icons/${agentCompany(id)}.svg`,
      hint: 'Requires a reply',
    }));
    if (list.length) list.push({ alias: 'all', label: 'Everyone', hint: 'Require all agents to reply' });
    return list;
  },
});
$('draft').addEventListener('keydown', event => {
  if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !$('draft').value && !mentionController?.isOpen() && acceptPromptSuggestion()) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    if (mentionController?.isOpen()) return;
    event.preventDefault();
    $('composerForm').requestSubmit();
    return;
  }
  if (event.key === 'ArrowUp' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !$('draft').value && !mentionController?.isOpen()) {
    const selected = room();
    if (!selected || selected.draft || selected.archivedAt || roomBusy(selected.id) || conversationMutation) return;
    const lastPrompt = state?.messages.findLast(item => item.conversationId === selected.id && item.senderId === 'you');
    if (!lastPrompt) return;
    event.preventDefault();
    promptAction(lastPrompt, 'edit');
  }
});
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
    const open = event.newState === 'open';
    $('conversationSortButton')?.setAttribute('aria-expanded', String(open));
    if (open) {
      positionConversationSortMenu();
      const active = menu.querySelector('.conversation-sort-option[aria-checked="true"]') || menu.querySelector('.conversation-sort-option');
      active?.focus();
    }
  });
  $('conversationSortMenu').addEventListener('keydown', event => navigateActionMenu(event, menu));
  $('conversationSortButton').addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    menu.showPopover();
  });
  window.addEventListener('resize', positionConversationSortMenu);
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
$('newChat').onclick = () => setRoom(DRAFT_ID);
$('newProjectChat').onclick = () => {
  const selected = room();
  if (selected?.project?.path && !selected.draft) void createChatIn(selected.folderId, { path: selected.askWorkspace?.source || selected.project.path, access: 'auto' });
};
let creatingScopedChat = false;
async function createChatIn(folderId, project, trigger = document.activeElement) {
  if (creatingScopedChat) return;
  creatingScopedChat = true;
  const fromRoom = currentRoomId;
  const fromPage = location.hash;
  try {
    const { room: created } = await request('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ title: 'New chat', autoTitle: true, folderId, project }),
    });
    if (created.folderId) {
      folderOpenState[created.folderId] = true;
      localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
      navStructureKey = '';
    }
    if (currentRoomId !== fromRoom || location.hash !== fromPage) { renderNavigation(); return; }
    if (conversationSearch) {
      $('conversationSearch').value = '';
      updateConversationSearch();
    }
    setRoom(created.id);
    $('draft').focus();
  } catch (error) {
    toast(error.message, { tone: 'error' });
    if (trigger?.isConnected && currentRoomId === fromRoom && location.hash === fromPage) trigger.focus();
  } finally {
    creatingScopedChat = false;
  }
}
// New chats in a folder work in the folder's project (from its newest project chat) with Auto access.
function openFolderChat(folder) {
  if (creatingScopedChat) return;
  const latest = state.conversations
    .filter(chat => chat.folderId === folder.id && chat.project?.path)
    .reduce((best, chat) => !best || String(chat.createdAt || '') > String(best.createdAt || '') ? chat : best, null);
  void createChatIn(folder.id, latest ? { ...latest.project, access: 'auto' } : undefined);
}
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
  const openCount = folderTaskSummary(state, folder.id).total;
  const taskNote = openCount ? ` Its ${openCount} project task${openCount === 1 ? '' : 's'} will be removed.` : '';
  $('deleteFolderDescription').textContent = `Delete “${folder.name}”? Conversations inside it stay in the sidebar.${taskNote}`;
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
let agentNetworkShown = false;
function renderPage() {
  const settings = isSettingsHash();
  const enteredOrChangedSettings = settings && (!wasOnSettings || location.hash !== lastSettingsHash);
  if (settings) {
    const { tab, target } = parseSettingsHash();
    setSettingsTab(tab, { scrollTarget: enteredOrChangedSettings ? target : null, resetScroll: enteredOrChangedSettings && !target });
    void workspaceTools.loadCatalog(); void schedulePanel.load(); void memoryPanel.load(); void promptApps.load(); void channelsSettings.refresh();
  }
  wasOnSettings = settings;
  lastSettingsHash = settings ? location.hash : '';
  const status = location.hash === '#status';
  const usage = location.hash === '#usage';
  const reviews = location.hash === '#reviews';
  const brief = isBriefHash();
  const teammateRoute = parseTeammateHash();
  const activeTeammate = teammateRoute ? (state?.teammates || []).find(item => item.id === teammateRoute.id) : null;
  if (teammateRoute && state && !activeTeammate) {
    $('teammatePage').hidden = true;
    location.hash = '#brief';
    return;
  }
  const spaceRoute = parseSpaceHash();
  const activeSpace = spaceRoute ? (state?.spaces || []).find(item => item.id === spaceRoute.id) : null;
  if (spaceRoute && state && !activeSpace) {
    $('spacePage').hidden = true;
    location.hash = '#brief';
    return;
  }
  const tasksFolderId = tasksFolderHash();
  const tasksFolder = tasksFolderId ? (state?.folders || []).find(f => f.id === tasksFolderId) : null;
  if (tasksFolderId && !tasksFolder) {
    $('tasksPage').hidden = true;
    location.hash = '#chat';
    return;
  }
  const networkRoute = parseAgentNetworkHash();
  const networkPage = Boolean(networkRoute);
  $('briefPage').hidden = !brief;
  $('teammatePage').hidden = !activeTeammate;
  $('spacePage').hidden = !activeSpace;
  $('agentNetworkPage').hidden = !networkPage;
  $('usagePage').hidden = !usage;
  const enteredReviews = reviews && $('reviewsPage').hidden;
  $('reviewsPage').hidden = !reviews;
  $('tasksPage').hidden = !tasksFolder;
  const auxiliary = settings || status || usage || reviews || brief || networkPage || Boolean(activeTeammate) || Boolean(activeSpace) || Boolean(tasksFolder);
  $('settingsPage').hidden = !settings;
  $('statusPage').hidden = !status;
  $('chatPage').hidden = auxiliary;
  $('inspector').classList.toggle('hidden', auxiliary);
  document.querySelector('.shell').classList.toggle('show-settings', auxiliary);
  $('openBrief')?.classList.toggle('active', brief);
  $('openReviews').classList.toggle('active', reviews);
  if (reviews) $('openReviews').setAttribute('aria-current', 'page');
  else $('openReviews').removeAttribute('aria-current');
  $('openAgentNetwork')?.classList.toggle('active', networkPage);
  if (networkPage) $('openAgentNetwork')?.setAttribute('aria-current', 'page');
  else $('openAgentNetwork')?.removeAttribute('aria-current');
  if (enteredReviews) pullRequestQueue.show();
  if (brief) $('openBrief')?.setAttribute('aria-current', 'page');
  else $('openBrief')?.removeAttribute('aria-current');
  $('openSettings').classList.toggle('active', settings);
  $('openStatus').classList.toggle('active', status);
  $('openUsage').classList.toggle('active', usage);
  for (const [id, active] of [['openSettings', settings], ['openStatus', status], ['openUsage', usage]]) {
    if (active) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  if (auxiliary) document.querySelectorAll('#agentList .active, #roomList .active').forEach(node => node.classList.remove('active'));
  for (const node of document.querySelectorAll('#roomList .nav-folder-tasks')) {
    const activeTaskNav = Boolean(tasksFolder && node.dataset.folderTasksId === tasksFolder.id);
    node.classList.toggle('active', activeTaskNav);
    if (activeTaskNav) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  teammatesController.renderSidebar(activeTeammate?.id || null);
  spacesController.renderSidebar(activeSpace?.id || null);
  briefController.updateBadge();
  if (brief) briefController.render();
  if (activeTeammate) {
    if ($('teammatePageTitle')) $('teammatePageTitle').textContent = activeTeammate.name;
    teammatesController.renderPage(activeTeammate.id, teammateRoute.tab);
  }
  if (activeSpace) spacesController.renderPage(activeSpace.id);
  if (tasksFolder) renderTasksPage(tasksFolder);
  if (networkPage) {
    agentNetworkController.render(networkRoute.section, { force: !agentNetworkShown });
    agentNetworkShown = true;
  } else if (agentNetworkShown) {
    agentNetworkController.hide();
    agentNetworkShown = false;
  }
  renderPanels();
}
let statusLoading = false;
function updateChatRuntimes(result) {
  chatRuntimes = result.runtimes.filter(r => Object.hasOwn(chatRuntimeNames, r.id));
  WEB_SEARCH_AGENTS = chatRuntimes.filter(runtime => runtime.capabilities?.webSearch ?? ['codex', 'claude'].includes(runtime.id)).map(runtime => runtime.id);
  PROJECT_AGENTS = chatRuntimes.filter(runtime => runtime.capabilities?.projectRead ?? ['codex', 'claude'].includes(runtime.id)).map(runtime => runtime.id);
  const picker = $('chatRuntime'); picker.replaceChildren();
  const available = Object.keys(chatRuntimeNames).map(id => chatRuntimes.find(r => r.id === id)).filter(r => r?.enabled);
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
    const priority = ['codex', 'claude', 'cursor', 'cursor-agent', 'antigravity', 'gemini', ...OPENCODE_AGENTS, 'antigravity-desktop'];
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
      child(card, 'a', 'status-configure', 'Configure →').href = '#settings/agents';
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
let runtimeModelDrafts = {};
const isCursorGrokOrComposer = model => /(?:^|[^a-z])(?:grok|composer)(?:[^a-z]|$)/i.test(`${model?.id || ''} ${model?.label || ''}`);
function initRuntimeModelDrafts(runtimes) {
  const next = {};
  for (const runtime of runtimes || []) {
    if (!Object.hasOwn(chatRuntimeNames, runtime.id)) continue;
    const previous = runtimeModelDrafts[runtime.id];
    next[runtime.id] = {
      mode: Array.isArray(runtime.allowedModels) ? 'selected' : 'all',
      selected: new Set(runtime.allowedModels || []),
      filter: previous?.filter || '',
      open: Boolean(previous?.open),
    };
  }
  runtimeModelDrafts = next;
}
function markRuntimeSettingsDirty() {
  $('runtimeSaveBar')?.classList.add('is-dirty');
  $('settingsStatus').textContent = 'You have unsaved changes. Save to apply paths and availability. Rescan reloads saved preferences.';
}
function pruneDisallowedModelSelections(runtimes) {
  let chatChanged = false, legacyChanged = false, compareChanged = false;
  for (const runtime of runtimes || []) {
    if (!Array.isArray(runtime.allowedModels)) continue;
    const allowed = new Set(runtime.allowedModels);
    for (const map of Object.values(chatModelSelections)) {
      if (map && typeof map[runtime.id] === 'string' && map[runtime.id] && !allowed.has(map[runtime.id])) {
        delete map[runtime.id]; chatChanged = true;
      }
    }
    if (typeof legacyChatModels[runtime.id] === 'string' && legacyChatModels[runtime.id] && !allowed.has(legacyChatModels[runtime.id])) {
      delete legacyChatModels[runtime.id]; legacyChanged = true;
    }
    for (const map of Object.values(compareModelSelections)) {
      if (map && typeof map[runtime.id] === 'string' && map[runtime.id] && !allowed.has(map[runtime.id])) {
        delete map[runtime.id]; compareChanged = true;
      }
    }
    for (const conversation of state?.conversations || []) {
      const model = conversation.compareSettings?.models?.[runtime.id];
      if (typeof model === 'string' && model && !allowed.has(model)) delete conversation.compareSettings.models[runtime.id];
    }
  }
  if (chatChanged) localStorage.setItem('convoke-chat-models-by-chat', JSON.stringify(chatModelSelections));
  if (legacyChanged) localStorage.setItem('convoke-chat-models', JSON.stringify(legacyChatModels));
  if (compareChanged) localStorage.setItem('convoke-compare-models', JSON.stringify(compareModelSelections));
}
function runtimeModelsSummaryText(draft, discovered) {
  if (draft.mode === 'all') {
    return discovered.length ? `Available models · All discovered (${discovered.length})` : 'Available models · All discovered';
  }
  const discoveredIds = new Set(discovered.map(model => model.id));
  const enabledDiscovered = [...draft.selected].filter(id => discoveredIds.has(id)).length;
  const customCount = [...draft.selected].filter(id => !discoveredIds.has(id)).length;
  if (!discovered.length) return `Available models · ${draft.selected.size} selected`;
  return `Available models · ${enabledDiscovered} of ${discovered.length} enabled${customCount ? ` + ${customCount} custom` : ''}`;
}
function fillRuntimeModelsSection(details, runtime) {
  const draft = runtimeModelDrafts[runtime.id] ||= {
    mode: Array.isArray(runtime.allowedModels) ? 'selected' : 'all',
    selected: new Set(runtime.allowedModels || []),
    filter: '',
    open: false,
  };
  const discovered = Array.isArray(discoveredChatModels[runtime.id]) ? discoveredChatModels[runtime.id] : [];
  const discoveredIds = new Set(discovered.map(model => model.id));
  const customIds = draft.mode === 'selected' ? [...draft.selected].filter(id => !discoveredIds.has(id)) : [];
  const grokComposerIds = runtime.id === 'cursor-agent' ? discovered.filter(isCursorGrokOrComposer).map(model => model.id) : [];

  const summary = details.querySelector('summary');
  const toolbar = details.querySelector('.runtime-models-toolbar');
  const filterWrap = details.querySelector('.runtime-models-filter-wrap');
  const filterInput = details.querySelector('.runtime-models-filter');
  const list = details.querySelector('.runtime-models-list');
  const warning = details.querySelector('.runtime-models-warning');

  const updateMeta = () => {
    summary.textContent = runtimeModelsSummaryText(draft, discovered);
    const allBtn = toolbar.querySelector('[data-preset="all"]');
    const noneBtn = toolbar.querySelector('[data-preset="none"]');
    const grokBtn = toolbar.querySelector('[data-preset="grok-composer"]');
    allBtn?.setAttribute('aria-pressed', String(draft.mode === 'all'));
    noneBtn?.setAttribute('aria-pressed', String(draft.mode === 'selected' && draft.selected.size === 0));
    if (grokBtn) {
      grokBtn.disabled = !grokComposerIds.length;
      const matchesGrok = draft.mode === 'selected' && grokComposerIds.length > 0 && draft.selected.size === grokComposerIds.length && grokComposerIds.every(id => draft.selected.has(id));
      grokBtn.setAttribute('aria-pressed', String(matchesGrok));
    }
    warning.hidden = !(draft.mode === 'selected' && draft.selected.size === 0);
  };

  const renderList = () => {
    list.replaceChildren();
    const currentCustom = draft.mode === 'selected' ? [...draft.selected].filter(id => !discoveredIds.has(id)) : [];
    const items = [
      ...discovered.map(model => ({ id: model.id, label: model.label || model.id, group: model.group || '', custom: false })),
      ...currentCustom.map(id => ({ id, label: id, group: '', custom: true })),
    ];
    const query = draft.filter.trim().toLowerCase();
    const visible = query ? items.filter(item => `${item.id} ${item.label} ${item.group}`.toLowerCase().includes(query)) : items;
    if (!items.length) {
      child(list, 'p', 'runtime-models-empty', 'No discovered models yet. Add a model ID below, or refresh models after signing in.');
      return;
    }
    if (!visible.length) {
      child(list, 'p', 'runtime-models-empty', 'No models match your filter.');
      return;
    }
    let lastGroup = '';
    for (const item of visible) {
      if (item.group && item.group !== lastGroup) {
        child(list, 'div', 'runtime-models-group', item.group);
        lastGroup = item.group;
      } else if (!item.group && item.custom && lastGroup !== '__custom__') {
        if (visible.some(entry => entry.group)) child(list, 'div', 'runtime-models-group', 'Custom');
        lastGroup = '__custom__';
      }
      const row = child(list, 'label', 'runtime-model-option');
      const checkbox = child(row, 'input');
      checkbox.type = 'checkbox';
      checkbox.dataset.modelId = item.id;
      checkbox.checked = draft.mode === 'all' || draft.selected.has(item.id);
      checkbox.onchange = () => {
        if (draft.mode === 'all') {
          draft.mode = 'selected';
          draft.selected = new Set(discovered.map(model => model.id));
        }
        if (checkbox.checked) draft.selected.add(item.id);
        else draft.selected.delete(item.id);
        markRuntimeSettingsDirty();
        updateMeta();
        if (item.custom && !checkbox.checked) renderList();
      };
      if (item.label && item.label !== item.id) {
        child(row, 'span', 'runtime-model-label', item.label);
        child(row, 'code', 'runtime-model-id', item.id);
      } else {
        child(row, 'code', 'runtime-model-id', item.id);
      }
      if (item.custom) child(row, 'span', 'runtime-model-badge', 'Custom');
    }
  };

  toolbar.replaceChildren();
  const makePresetButton = (key, label, title, onClick) => {
    const button = child(toolbar, 'button', 'secondary-button', label);
    button.type = 'button';
    button.dataset.preset = key;
    button.title = title;
    button.onclick = onClick;
    return button;
  };
  makePresetButton('all', 'All discovered', 'Allow every model discovered for this agent', () => {
    draft.mode = 'all';
    draft.selected.clear();
    markRuntimeSettingsDirty();
    fillRuntimeModelsSection(details, runtime);
  });
  if (runtime.id === 'cursor-agent') {
    makePresetButton('grok-composer', 'Grok & Composer', 'Keep only Grok and Composer models for Cursor', () => {
      draft.mode = 'selected';
      draft.selected = new Set(grokComposerIds);
      markRuntimeSettingsDirty();
      fillRuntimeModelsSection(details, runtime);
    });
  }
  makePresetButton('none', 'None', 'Disable all models for this agent', () => {
    draft.mode = 'selected';
    draft.selected.clear();
    markRuntimeSettingsDirty();
    fillRuntimeModelsSection(details, runtime);
  });

  const totalItems = discovered.length + customIds.length;
  filterWrap.hidden = totalItems <= 6 && !draft.filter;
  if (filterInput.value !== draft.filter) filterInput.value = draft.filter;
  filterInput.oninput = event => {
    event.stopPropagation();
    draft.filter = filterInput.value;
    renderList();
  };
  filterInput.onkeydown = event => {
    if (event.key === 'Enter') event.preventDefault();
  };

  const addInput = details.querySelector('.runtime-models-add-input');
  const addButton = details.querySelector('.runtime-models-add-button');
  const addCustom = () => {
    const value = addInput.value.trim();
    if (!value || !validModelId(value)) {
      addInput.setCustomValidity('Enter a valid model ID.');
      addInput.reportValidity();
      return;
    }
    addInput.setCustomValidity('');
    if (draft.mode === 'all') {
      draft.mode = 'selected';
      draft.selected = new Set(discovered.map(model => model.id));
    }
    draft.selected.add(value);
    addInput.value = '';
    markRuntimeSettingsDirty();
    fillRuntimeModelsSection(details, runtime);
  };
  addInput.oninput = event => { event.stopPropagation(); addInput.setCustomValidity(''); };
  addInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); addCustom(); } };
  addButton.onclick = addCustom;

  updateMeta();
  renderList();
}
function renderRuntimeModelsSection(card, runtime) {
  const draft = runtimeModelDrafts[runtime.id] ||= {
    mode: Array.isArray(runtime.allowedModels) ? 'selected' : 'all',
    selected: new Set(runtime.allowedModels || []),
    filter: '',
    open: false,
  };
  const details = child(card, 'details', 'runtime-details runtime-models');
  details.dataset.runtimeModels = runtime.id;
  details.open = draft.open;
  details.addEventListener('toggle', () => { draft.open = details.open; });
  child(details, 'summary', '', 'Available models');
  const body = child(details, 'div', 'runtime-models-body');
  child(body, 'p', 'runtime-models-help', 'Choose which models Convoke can use for Auto routing, model pickers, Synthesize, and subagents.');
  child(body, 'div', 'runtime-models-toolbar');
  const filterWrap = child(body, 'div', 'runtime-models-filter-wrap');
  const filterInput = child(filterWrap, 'input', 'runtime-models-filter');
  filterInput.type = 'search';
  filterInput.placeholder = 'Filter models…';
  filterInput.setAttribute('aria-label', `Filter available models for ${runtime.name}`);
  filterInput.autocomplete = 'off';
  filterInput.spellcheck = false;
  child(body, 'div', 'runtime-models-list');
  const warning = child(body, 'p', 'runtime-models-warning', 'No models are enabled for this agent, so Auto and Synthesize will skip it.');
  warning.hidden = true;
  const addRow = child(body, 'div', 'runtime-models-add');
  const addInput = child(addRow, 'input', 'runtime-models-add-input');
  addInput.type = 'text';
  addInput.maxLength = 150;
  addInput.autocomplete = 'off';
  addInput.spellcheck = false;
  addInput.placeholder = 'Add model ID (e.g. grok-4.7)';
  addInput.setAttribute('aria-label', `Add available model ID for ${runtime.name}`);
  const addButton = child(addRow, 'button', 'secondary-button runtime-models-add-button', 'Add');
  addButton.type = 'button';
  fillRuntimeModelsSection(details, runtime);
}
function refreshRuntimeModelsSections() {
  if (!runtimeState) return;
  for (const details of $('runtimeCards').querySelectorAll('details[data-runtime-models]')) {
    const runtime = runtimeState.runtimes.find(item => item.id === details.dataset.runtimeModels);
    if (runtime) fillRuntimeModelsSection(details, runtime);
  }
}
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
    if (['codex', 'claude', 'cursor-agent', ...OPENCODE_AGENTS].includes(runtime.id)) {
      const field = child(card, 'label', 'settings-field'); child(field, 'span', '', 'Connection');
      const select = child(field, 'select'); select.name = 'transport';
      for (const [id, label] of [['native', 'Native integration'], ['cli', 'CLI compatibility (fresh sessions)']]) { const option = child(select, 'option', '', label); option.value = id; }
      select.value = runtime.transport || 'native';
      child(field, 'small', '', 'Native Ask sessions remember earlier turns. Compare always starts independently. Save changes to apply a different connection.');
    }
    if (runtime.transport !== 'cli' && ['codex', 'cursor-agent'].includes(runtime.id)) renderProviderAccount(card, request, { provider: runtime.id === 'cursor-agent' ? 'cursor' : 'codex', onChanged: () => { loadChatModels(); refreshAccountUsage(runtime.id); } });
    if (runtime.id === 'cursor-agent') {
      const quota = child(card, 'label', 'avatar-toggle');
      const input = child(quota, 'input'); input.type = 'checkbox'; input.name = 'planQuota'; input.checked = runtime.planQuota;
      child(quota, 'span', '', 'Show plan quota in Usage');
      child(card, 'p', 'runtime-caption', 'Sends your Cursor SDK key to an unofficial Cursor endpoint that may stop working without notice. CLI compatibility needs CURSOR_API_KEY.');
    }
    if (runtime.id === 'antigravity') renderAntigravitySettings(card, request, { installed: runtime.installed, onChanged: () => { scanRuntimes(); loadChatModels(); } });
    const openCodeCaption = {
      'opencode-go': 'Runs OpenCode Go models through OpenCode, using your OpenCode sign-in.',
      'opencode-zen': 'Runs OpenCode Zen models through OpenCode, billed to your OpenCode balance.',
      openrouter: 'Runs OpenRouter models through OpenCode, using the OpenRouter key you connected there with /connect.',
    }[runtime.id];
    if (openCodeCaption) child(card, 'p', 'runtime-caption', `${openCodeCaption} ${runtime.transport === 'cli' ? 'CLI compatibility starts a fresh chat-only session for each reply.' : 'Native integration manages a local OpenCode server with project folder access and interactive approvals.'}`);
    if (Object.hasOwn(chatRuntimeNames, runtime.id)) {
      renderRuntimeModelsSection(card, runtime);
      const modelField = child(card, 'label', 'settings-field runtime-model');
      child(modelField, 'span', '', 'Chat model');
      const modelInput = child(modelField, 'input'); modelInput.name = 'model'; modelInput.value = runtime.model || ''; modelInput.maxLength = 150;
      const openCode = OPENCODE_AGENTS.includes(runtime.id);
      modelInput.placeholder = openCode ? 'Provider default' : 'CLI default';
      child(modelField, 'small', '', openCode ? 'Optional model ID from this provider. Leave blank to use the default shown in the model picker.' : 'Optional model ID passed to this agent. Leave blank to use its default.');
      const effortField = child(card, 'label', 'settings-field runtime-model');
      child(effortField, 'span', '', 'Thinking level');
      const effortSelect = child(effortField, 'select'); effortSelect.name = 'effort';
      const levels = THINKING_LEVELS[runtime.id] || [];
      const fallback = child(effortSelect, 'option', '', 'CLI default'); fallback.value = '';
      for (const level of levels) { const option = child(effortSelect, 'option', '', THINKING_LABELS[level]); option.value = level; }
      effortSelect.value = runtime.effort || '';
      effortSelect.disabled = !levels.length;
      child(effortField, 'small', '', OPENCODE_AGENTS.includes(runtime.id)
        ? 'OpenCode uses the selected model’s default thinking settings.'
        : runtime.id === 'antigravity'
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
    runtimeState = await request('/api/settings/runtimes');
    initRuntimeModelDrafts(runtimeState.runtimes);
    renderRuntimeSettings(); updateChatRuntimes(runtimeState);
    if (!Object.keys(discoveredChatModels).length) loadChatModels();
    $('runtimeSaveBar')?.classList.remove('is-dirty');
    $('settingsStatus').textContent = 'Runtime preferences are saved on this computer.';
  } catch (error) { $('scanStatus').textContent = 'Scan failed: ' + error.message; }
  finally { runtimeLoading = false; $('scanRuntimes').disabled = false; $('saveRuntimeSettings').disabled = !runtimeState; }
}
$('scanRuntimes').onclick = scanRuntimes;
$('runtimeSettingsForm').addEventListener('input', () => { markRuntimeSettingsDirty(); });
$('runtimeSettingsForm').addEventListener('submit', async event => {
  event.preventDefault(); if (runtimeLoading || !runtimeState) return;
  const runtimes = [...document.querySelectorAll('[data-runtime]')].map(card => {
    const id = card.dataset.runtime;
    const draft = runtimeModelDrafts[id];
    return {
      id,
      enabled: card.elements.namedItem('enabled').checked,
      executablePath: card.elements.namedItem('executablePath').value.trim(),
      model: card.elements.namedItem('model')?.value.trim() || '',
      effort: card.elements.namedItem('effort')?.value || '',
      ...(card.elements.namedItem('transport') ? { transport: card.elements.namedItem('transport').value } : {}),
      ...(card.elements.namedItem('planQuota') ? { planQuota: card.elements.namedItem('planQuota').checked } : {}),
      ...(draft ? { allowedModels: draft.mode === 'selected' ? [...draft.selected] : null } : {}),
    };
  });
  runtimeLoading = true; $('saveRuntimeSettings').disabled = true; $('scanRuntimes').disabled = true;
  try {
    runtimeState = await request('/api/settings/runtimes', { method: 'PUT', body: JSON.stringify({ runtimes }) });
    initRuntimeModelDrafts(runtimeState.runtimes);
    pruneDisallowedModelSelections(runtimeState.runtimes);
    renderRuntimeSettings(); updateChatRuntimes(runtimeState); loadChatModels(); planUsage = []; usageGeneration++; renderPlanUsage(); loadPlanUsage(true); $('runtimeSaveBar')?.classList.remove('is-dirty'); $('settingsStatus').textContent = 'Runtime preferences saved.';
  } catch (error) { $('settingsStatus').textContent = error.message; }
  finally { runtimeLoading = false; $('saveRuntimeSettings').disabled = false; $('scanRuntimes').disabled = false; }
});
installTooltips();
installTokenUsage(request, setRoom);
// Auto routing scores: the key stays on the server; this page only learns where it came from and how fresh the scores are.
function showBenchmarkSettings(info) {
  if (!info) return;
  const fromEnv = info.keySource === 'environment';
  $('benchmarkKey').disabled = fromEnv; $('saveBenchmarkKey').disabled = fromEnv;
  $('removeBenchmarkKey').hidden = info.keySource !== 'settings';
  $('benchmarkKey').placeholder = fromEnv ? 'Set by ARTIFICIAL_ANALYSIS_API_KEY' : info.keySource ? 'Saved · enter a new key to replace it' : 'Paste your API key';
  const fetched = info.fetchedAt ? new Date(info.fetchedAt).toLocaleString() : null;
  $('benchmarkStatus').textContent = !info.keySource ? 'No key yet. Auto picks by preset level until scores are loaded.'
    : info.status === 'current' ? `Scores for ${info.models} models, updated ${fetched}. Refreshed daily.`
    : info.status === 'stale' ? `Using scores from ${fetched}. Latest refresh failed: ${info.error}`
    : info.status === 'error' ? `Could not load scores: ${info.error}` : 'Loading scores…';
}
async function saveBenchmarkKey(apiKey) {
  $('saveBenchmarkKey').disabled = true; $('benchmarkStatus').textContent = apiKey ? 'Checking key and loading scores…' : 'Removing key…';
  try { showBenchmarkSettings(await request('/api/settings/benchmarks', { method: 'PUT', body: JSON.stringify({ apiKey }) })); $('benchmarkKey').value = ''; loadChatModels(); }
  catch (error) { $('benchmarkStatus').textContent = error.message; }
  finally { $('saveBenchmarkKey').disabled = false; }
}
$('benchmarkForm').addEventListener('submit', event => { event.preventDefault(); const key = $('benchmarkKey').value.trim(); if (key) saveBenchmarkKey(key); });
$('removeBenchmarkKey').addEventListener('click', () => saveBenchmarkKey(null));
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
window.addEventListener('hashchange', () => { render(); if (isSettingsHash()) { void pluginPanels.refresh(); void remoteMachines.refresh(); loadAvatarSettings(); syncNotificationSettingsUI(); request('/api/settings/benchmarks').then(showBenchmarkSettings).catch(() => {}); } if (isSettingsHash() && !runtimeState) scanRuntimes(); if (location.hash === '#status') refreshAgentStatus(); });

// Project Tasks state (must initialize before the top-level await & initial render below)
let selectedProjectTaskId = null;
let editingProjectBrief = false;
let lastTasksFolderId = null;
let tasksViewMode = 'list';
try { tasksViewMode = localStorage.getItem('convoke-tasks-view') === 'board' ? 'board' : 'list'; } catch {}
let tasksPageKey = '';
let tasksInspectorKey = '';
// Feature lifecycle views. The open form's values survive re-renders caused by state pushes while the owner types.
let featureInboxFilter = 'proposed';
let composingFeatureFolderId = null;
let editingFeatureId = null;
let featureDraft = null;
// Discovery settings form: which folder has it open, and its unsaved values.
let discoverySettingsFolderId = null;
let discoveryDraft = null;
// Execution settings form on the Roadmap: which folder has it open, and its unsaved values.
let executionSettingsFolderId = null;
let executionDraft = null;
// Lazy-loaded full worktree diff shown inside Feature Detail.
let featureDiffState = null;

function syncTasksViewToggle() {
  $('tasksPage')?.classList.toggle('is-board', tasksViewMode === 'board');
  $('tasksViewList')?.setAttribute('aria-pressed', String(tasksViewMode === 'list'));
  $('tasksViewBoard')?.setAttribute('aria-pressed', String(tasksViewMode === 'board'));
}

$('tasksViewToggle')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-tasks-view]');
  if (!btn) return;
  const next = btn.dataset.tasksView === 'board' ? 'board' : 'list';
  if (next === tasksViewMode) return;
  tasksViewMode = next;
  try { localStorage.setItem('convoke-tasks-view', next); } catch {}
  syncTasksViewToggle();
  tasksPageKey = '';
  renderTasksPage();
});
syncTasksViewToggle();

function syncTaskAgentPolicyUI() {
  const select = $('taskAgentPolicySelector');
  if (select && state?.taskAgentPolicy) select.value = state.taskAgentPolicy;
}
$('taskAgentPolicySelector')?.addEventListener('change', async event => {
  const policy = event.target.value;
  try {
    await request('/api/settings/task-agent-policy', { method: 'PUT', body: JSON.stringify({ policy }) });
    syncTaskAgentPolicyUI();
  } catch (error) {
    toast(error.message, { tone: 'error' });
    syncTaskAgentPolicyUI();
  }
});

async function createTeammateFromDraft(message, button) {
  if (button) button.disabled = true;
  try {
    const created = await request(`/api/conversations/${encodeURIComponent(message.conversationId)}/messages/${encodeURIComponent(message.id)}/teammate-draft`, {
      method: 'POST',
      body: JSON.stringify({ action: 'create' }),
    });
    render();
    const teammate = created.teammate;
    toast(`Created teammate ${teammate.name}.`, { actionLabel: 'Open', onAction: () => openTeammateView(teammate.id) });
  } catch (error) {
    if (button) button.disabled = false;
    toast(error.message, { tone: 'error' });
  }
}

async function settleTeammateDraft(message, action) {
  try {
    await request(`/api/conversations/${encodeURIComponent(message.conversationId)}/messages/${encodeURIComponent(message.id)}/teammate-draft`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    render();
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

async function decideMessageTodoUpdate(message, updateId, decision) {
  try {
    await request(`/api/conversations/${encodeURIComponent(message.conversationId)}/messages/${encodeURIComponent(message.id)}/todo-updates`, {
      method: 'POST',
      body: JSON.stringify({ updateId, decision }),
    });
    tasksPageKey = '';
    tasksInspectorKey = '';
    render();
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

try {
  state = await request('/api/state');
  syncTaskAgentPolicyUI();
  layoutPrefs = { ...layoutPrefs, ...state.uiSettings };
  currentRoomId = DRAFT_ID;
  currentMode = defaultMode();
  connectEvents();
  installAttentionFromServer(state.attentionInbox);
  installPromptLinks();
  void pluginPanels.refresh();
  void remoteMachines.refresh();
  syncAttention({ notify: false });
  render();
  migrateLocalStars();
  loadChatRuntimes();
  loadChatModels();
  loadPlanUsage();
  if (isSettingsHash()) { scanRuntimes(); loadAvatarSettings(); request('/api/settings/benchmarks').then(showBenchmarkSettings).catch(() => {}); }
  if (location.hash === '#status') refreshAgentStatus();
} catch (err) { toast(`Cannot connect to local workspace: ${err.message}`); }

// Composer context: window capture, dictation and prompt links.
const windowCapture = installWindowCapture({ button: $('captureWindowButton'), dialog: $('captureDialog'), grid: $('captureSources'), status: $('captureStatus'), closeButton: $('closeCapture'), child, toast, addToDraft: context => addDraftContext(context) });
function insertAtCursor(text) {
  const draft = $('draft');
  if (draft.disabled || !text) return;
  const start = draft.selectionStart ?? draft.value.length;
  const end = draft.selectionEnd ?? start;
  const before = draft.value.slice(0, start);
  const joined = before + (before && !/\s$/.test(before) ? ' ' : '') + text;
  draft.value = joined + draft.value.slice(end);
  draft.setSelectionRange(joined.length, joined.length);
  draft.dispatchEvent(new Event('input', { bubbles: true }));
  draft.focus();
}
const dictation = installDictation({ button: $('dictateButton'), request, toast, insert: insertAtCursor, desktop: Boolean(globalThis.convokeNavigation) });
// A prompt link fills a new chat's draft for review. It never sends, and a project folder in the link
// is attached only when this Convoke already uses it (with at most approve-each-change access).
function applyPromptLink(link) {
  const parsed = parsePromptLink(link);
  if (!parsed) { toast('That prompt link is empty or not valid.'); return; }
  const norm = value => String(value || '').replace(/[\\/]+$/, '').toLowerCase();
  const known = parsed.project && (state?.conversations || []).map(item => item.project).find(project => project?.path && norm(project.path) === norm(parsed.project));
  setRoom(DRAFT_ID);
  if (known) draftProject = { path: known.path, access: known.access === 'read' ? 'read' : 'ask' };
  if (parsed.mode !== currentMode) switchMode(parsed.mode);
  $('draft').value = parsed.text;
  $('draft').dispatchEvent(new Event('input', { bubbles: true }));
  render();
  $('draft').focus();
  toast(parsed.project && !known ? 'Prompt loaded. Its project folder is not one you use here, so none was attached. Review it, then send.' : 'Prompt loaded. Review it, then send.');
}
function takeHashPromptLink() {
  if (!location.hash.startsWith('#prompt?')) return false;
  const link = location.href;
  history.replaceState(null, '', location.pathname + location.search);
  applyPromptLink(link);
  return true;
}
function installPromptLinks() {
  takeHashPromptLink();
  window.addEventListener('hashchange', takeHashPromptLink);
  const desktop = globalThis.convokeNavigation;
  desktop?.onPromptLink?.(applyPromptLink);
  desktop?.takePromptLink?.().then(link => { if (link) applyPromptLink(link); }).catch(() => {});
}
async function copyPromptLink() {
  const text = $('draft').value.trim();
  if (!text) { toast('Write a prompt in the message box first.'); return; }
  const options = { text, project: room()?.project?.path || '', mode: currentMode };
  const link = globalThis.convokeNavigation ? desktopPromptLink(options) : webPromptLink(location.origin, options);
  toast(await copyText(link) ? 'Copied a prompt link. Opening it fills a new chat’s message box; nothing is sent.' : 'Could not copy the link.');
}

// Composer drafts are local to each conversation and survive reloads.
function saveDraft() {
  try {
    localStorage.setItem(`convoke-draft:${currentRoomId}`, $('draft').value);
    if (composerQuotes.length) localStorage.setItem(`convoke-quotes:${currentRoomId}`, JSON.stringify(composerQuotes));
    else localStorage.removeItem(`convoke-quotes:${currentRoomId}`);
  } catch { /* storage may be full */ }
}
function syncDraftCommand() {
  const input = $('draft');
  const bar = $('commandDraftBar');
  if (!input || !bar) return;
  const composer = document.querySelector('.composer');
  const parsed = currentMode === 'ask' ? parseSlashCommand(input.value) : null;
  bar.hidden = !parsed;
  composer?.classList.toggle('has-command', Boolean(parsed));
  if (!parsed) {
    bar.dataset.tokensSig = '';
    return;
  }
  const sig = JSON.stringify(parsed.tokens);
  if (sig !== bar.dataset.tokensSig) {
    bar.dataset.tokensSig = sig;
    renderCommandTokens($('commandDraftTokens'), parsed, { showIcons: true });
  }
  const hint = $('commandDraftHint');
  hint.textContent = parsed.warning || parsed.summary || '';
  hint.classList.toggle('is-warning', Boolean(parsed.warning));
  const runBtn = $('commandDraftRun');
  const selected = room();
  const canRunNow = Boolean(parsed.instant && parsed.readyToRun && !parsed.warning && selected && !selected.archivedAt && (parsed.command === '/goal' || parsed.command === '/research' || !roomBusy(selected.id)));
  runBtn.hidden = !canRunNow;
  return parsed;
}
$('commandDraftRun')?.addEventListener('click', () => {
  mentionController?.close();
  $('composerForm').requestSubmit();
});
$('commandDraftClear')?.addEventListener('click', () => {
  const input = $('draft');
  const parsed = parseSlashCommand(input.value);
  input.value = parsed?.body ? parsed.body : '';
  mentionController?.close();
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
});
function growComposer() {
  syncDraftCommand();
  const input = $('draft'); input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 320)}px`;
}
function restoreDraft() {
  $('draft').value = localStorage.getItem(`convoke-draft:${currentRoomId}`) || ''; growComposer();
  let quotes = [];
  try { quotes = JSON.parse(localStorage.getItem(`convoke-quotes:${currentRoomId}`) || '[]'); } catch { /* ignore a corrupt entry */ }
  composerQuotes = Array.isArray(quotes) ? quotes.filter(quote => typeof quote === 'string' ||
    (quote && typeof quote.text === 'string' && typeof quote.candidate === 'string')) : [];
  renderQuoteTray();
  syncSendButton();
  syncPromptSuggestion();
}
$('draft').addEventListener('input', () => { saveDraft(); growComposer(); syncSendButton(); syncPromptSuggestion(); if (currentMode !== 'ask') renderUsageForecast(); });
$('composerForm').addEventListener('submit', () => setTimeout(() => { saveDraft(); growComposer(); syncSendButton(); }, 0));
restoreDraft();
window.addEventListener('beforeunload', () => { saveDraft(); eventSource?.close(); });
function updateJumpButton() {
  const thread = $('messages');
  const hidden = threadAtBottom(thread);
  $('jumpLatest').hidden = hidden;
  thread.classList.toggle('has-more-below', !hidden);
  if (!hidden) {
    const composeArea = document.querySelector('.compose-area');
    if (composeArea) $('jumpLatest').style.bottom = `${Math.max(96, composeArea.offsetHeight + 14)}px`;
  }
}
if (typeof ResizeObserver !== 'undefined') {
  const composeArea = document.querySelector('.compose-area');
  if (composeArea) new ResizeObserver(() => { if (!$('jumpLatest').hidden) updateJumpButton(); }).observe(composeArea);
}
$('messages').addEventListener('scroll', updateJumpButton, { passive: true });
$('jumpLatest').onclick = () => $('messages').scrollTo({ top: $('messages').scrollHeight, behavior: 'smooth' });
function jumpToMessage(id) {
  const message = [...$('messages').querySelectorAll('[data-message-id]')].find(node => node.dataset.messageId === id || node.querySelector('[data-response-version-root]')?.dataset.responseVersionRoot === id);
  if (!message) return;
  message.scrollIntoView({ behavior: 'smooth', block: 'center' });
  message.classList.remove('message-flash');
  void message.offsetWidth;
  message.classList.add('message-flash');
}
function syncThreadFindVisibility() {
  const selected = state && room();
  const hasMessages = Boolean(selected && !selected.draft && state.messages.some(m => m.conversationId === selected.id));
  const toggle = $('threadFindToggle');
  toggle.hidden = !hasMessages || auxiliaryHash();
  $('toggleWideView').hidden = toggle.hidden;
  toggle.setAttribute('aria-expanded', String(threadFindOpen));
  if (toggle.hidden && threadFindOpen) closeThreadFind({ restoreFocus: false });
}
function applyThreadFindHighlights({ scroll = true } = {}) {
  const container = $('messages');
  const term = threadFindQuery.trim();
  if (!threadFindOpen || !term) {
    clearThreadHighlights(container);
    threadFindMarks = [];
    threadFindIndex = -1;
    $('threadFindCount').textContent = '';
    $('threadFindPrev').disabled = $('threadFindNext').disabled = true;
    return;
  }
  threadFindMarks = highlightThreadMatches(container, term);
  if (!threadFindMarks.length) {
    threadFindIndex = -1;
    $('threadFindCount').textContent = '0 matches';
    $('threadFindPrev').disabled = $('threadFindNext').disabled = true;
    return;
  }
  if (threadFindIndex < 0 || threadFindIndex >= threadFindMarks.length) threadFindIndex = 0;
  $('threadFindCount').textContent = `${threadFindIndex + 1} of ${threadFindMarks.length}`;
  $('threadFindPrev').disabled = $('threadFindNext').disabled = false;
  setActiveMatch(threadFindMarks, threadFindIndex, { scroll });
}
function openThreadFind() {
  const selected = state && room();
  if (!selected || selected.draft || auxiliaryHash()) return;
  threadFindOpen = true;
  $('threadFindBar').hidden = false;
  $('threadFindToggle').setAttribute('aria-expanded', 'true');
  $('threadFindInput').value = threadFindQuery;
  applyThreadFindHighlights({ scroll: true });
  $('threadFindInput').focus();
  $('threadFindInput').select();
}
function closeThreadFind({ restoreFocus = true } = {}) {
  threadFindOpen = false;
  $('threadFindBar').hidden = true;
  $('threadFindToggle').setAttribute('aria-expanded', 'false');
  clearThreadHighlights($('messages'));
  threadFindMarks = [];
  threadFindIndex = -1;
  if (restoreFocus) $('threadFindToggle').focus();
}
function stepThreadFind(delta) {
  if (!threadFindMarks.length) return;
  threadFindIndex = (threadFindIndex + delta + threadFindMarks.length) % threadFindMarks.length;
  $('threadFindCount').textContent = `${threadFindIndex + 1} of ${threadFindMarks.length}`;
  setActiveMatch(threadFindMarks, threadFindIndex, { scroll: true });
}
$('threadFindToggle').onclick = () => (threadFindOpen ? closeThreadFind() : openThreadFind());
$('threadFindClose').onclick = () => closeThreadFind();
$('threadFindPrev').onclick = () => stepThreadFind(-1);
$('threadFindNext').onclick = () => stepThreadFind(1);
$('threadFindInput').addEventListener('input', () => {
  threadFindQuery = $('threadFindInput').value;
  threadFindIndex = 0;
  applyThreadFindHighlights({ scroll: true });
});
$('threadFindInput').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    stepThreadFind(event.shiftKey ? -1 : 1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeThreadFind();
  }
});
// Shortcut hints name the modifier the keydown handler below actually accepts on this platform.
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl';
const ALT_KEY = IS_MAC ? '⌥' : 'Alt';
if (IS_MAC) for (const node of document.querySelectorAll('[data-mod-key]')) node.textContent = '⌘';
function switchMode(mode) {
  currentMode = mode; renderModes(); renderInspector(); syncSendButton();
}
function focusConversationSearch() {
  if (leftCollapsed()) document.querySelector('[data-toggle-sidebar]').click();
  $('conversationSearch').focus();
  $('conversationSearch').select();
}
// Visible sidebar chats in order (Working first, then folders and the rest); collapsed folders are skipped.
function sidebarConversationIds() {
  return [...document.querySelectorAll('#roomList .nav-item[data-room-id], #snoozedRooms[open] .nav-item[data-room-id]')]
    .filter(node => node.getClientRects().length).map(node => node.dataset.roomId);
}
function stepConversation(delta) {
  const ids = [...new Set(sidebarConversationIds())];
  if (!ids.length) return false;
  const index = ids.indexOf(currentRoomId);
  const next = ids[index < 0 ? (delta > 0 ? 0 : ids.length - 1) : (index + delta + ids.length) % ids.length];
  if (!next || (next === currentRoomId && !auxiliaryHash())) return false;
  setRoom(next);
  document.querySelector(`#roomList .nav-item[data-room-id="${CSS.escape(next)}"], #snoozedList .nav-item[data-room-id="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
  return true;
}
function paletteChats() {
  const times = conversationActivityTimes();
  const running = new Set((state?.operations || []).map(operation => operation.conversationId));
  const folders = new Map((state?.folders || []).map(folder => [folder.id, folder.name]));
  const conversations = (state?.conversations || []).filter(c => !(c.id === currentRoomId && !auxiliaryHash()));
  const ordered = [...sortConversations(conversations.filter(c => !c.archivedAt), 'recent', times), ...sortConversations(conversations.filter(c => c.archivedAt), 'recent', times)];
  return ordered.map(c => ({
    id: 'chat:' + c.id, conversationId: c.id, group: 'Chats', label: c.title,
    detail: [running.has(c.id) ? 'Working' : '', snoozeActive(c) ? 'Snoozed' : '', c.archivedAt ? 'Archived' : '', folders.get(c.folderId) || '', c.askWorkspace?.branch || (c.project ? projectName(c.project) : ''), timeAgo(times.get(c.id) || Date.parse(c.createdAt))].filter(Boolean).join(' · '),
    run: () => setRoom(c.id),
  }));
}
function paletteCommands() {
  const selected = state ? room() : null;
  const real = Boolean(selected && !selected.draft);
  const inChat = real && !auxiliaryHash();
  const link = real ? selected.pullRequests?.at(-1) : null;
  const worktreeReady = Boolean(selected?.project && !$('askWorktreeButton').hidden && !$('askWorktreeButton').disabled && !auxiliaryHash());
  const attention = latestAttention?.items?.find(item => item.conversationId && item.conversationId !== currentRoomId);
  const go = hash => () => { location.hash = hash; };
  const latestSideChat = real ? (state.conversations || []).findLast(item => item.parentId === selected.id && item.sideChat) : null;
  const command = (id, label, run, extra = {}) => ({ id, group: 'Commands', label, run, ...extra });
  return [
    command('new-chat', 'New chat', () => $('newChat').click(), { shortcut: MOD_KEY + ' N' }),
    command('new-worktree', 'New worktree chat', () => openAskWorktreeDialog(), { keywords: 'branch git isolated', disabled: !worktreeReady }),
    command('pr-worktree', 'Start a worktree from a pull request…', () => openAskWorktreeDialog({ source: 'pr' }), { keywords: 'checkout review pr', disabled: !worktreeReady }),
    command('attention-next', 'Go to the next chat that needs you', () => setRoom(attention.conversationId), { detail: attention ? attention.roomTitle + ' · ' + attention.label : '', disabled: !attention, keywords: 'inbox approval waiting' }),
    command('next-chat', 'Next chat', () => stepConversation(1), { shortcut: ALT_KEY + ' ↓' }),
    command('previous-chat', 'Previous chat', () => stepConversation(-1), { shortcut: ALT_KEY + ' ↑' }),
    command('search-chats', 'Search chats in the sidebar', focusConversationSearch, { shortcut: MOD_KEY + ' ⇧ F' }),
    command('find', 'Find in this chat', () => openThreadFind(), { shortcut: MOD_KEY + ' F', disabled: !inChat }),
    command('inbox', 'Open the attention inbox', () => $('attentionInbox').togglePopover(), { shortcut: ALT_KEY + ' I' }),
    command('reviews', 'Open pull requests', go('#reviews'), { keywords: 'review queue pr github' }),
    command('brief', 'Open Today’s Brief', go('#brief')),
    command('mode-ask', 'Switch to Ask', () => switchMode('ask'), { shortcut: ALT_KEY + ' 1', disabled: auxiliaryHash() }),
    command('mode-compare', 'Switch to Compare', () => switchMode('compare'), { shortcut: ALT_KEY + ' 2', disabled: auxiliaryHash() }),
    command('mode-fusion', 'Switch to Synthesize', () => switchMode('fusion'), { shortcut: ALT_KEY + ' 3', disabled: auxiliaryHash() }),
    command('mode-discuss', 'Switch to Discuss', () => switchMode('discuss'), { shortcut: ALT_KEY + ' 4', disabled: auxiliaryHash() }),
    command('model', 'Choose model', () => $('singleAgentPicker').togglePopover(), { shortcut: MOD_KEY + ' ⇧ M', disabled: auxiliaryHash() || currentMode !== 'ask' || $('modelPill').disabled }),
    command('terminal', 'Toggle terminal', () => terminalDrawer.toggle(), { shortcut: MOD_KEY + ' J', disabled: auxiliaryHash() }),
    command('sidebar', 'Toggle sidebar', () => document.querySelector('[data-toggle-sidebar]')?.click(), { shortcut: MOD_KEY + ' \\' }),
    command('panel-diff', 'Show Git diff', () => openWorkspacePanel('diff'), { disabled: !inChat || $('inspectorTabDiff').hidden }),
    command('panel-files', 'Show workspace files', () => openWorkspacePanel('files'), { disabled: !inChat || $('inspectorTabFiles').hidden }),
    command('panel-prs', 'Show this chat’s pull requests', () => openWorkspacePanel('prs'), { disabled: !inChat || !link }),
    command('watch-pr', link?.watch?.enabled ? 'Stop watching this pull request' : 'Watch this pull request', () => togglePullRequestWatch(selected, link), { keywords: 'pr ci checks review wake', disabled: !inChat || !link || (!link.watch?.enabled && !pullRequestWatchAgent(selected, link)) }),
    command('pin', selected?.pinnedAt ? 'Unpin this chat' : 'Pin this chat', () => pinConversation(selected), { disabled: !inChat || conversationMutation }),
    command('snooze', snoozeActive(selected) ? 'Unsnooze this chat' : 'Snooze this chat…', () => snoozeConversation(selected), { keywords: 'later remind hide', disabled: !inChat || conversationMutation || Boolean(selected?.archivedAt) }),
    command('rename', 'Rename this chat…', () => openRenameConversation(selected), { disabled: !inChat || conversationMutation }),
    command('archive', selected?.archivedAt ? 'Restore this chat' : 'Archive this chat', () => archiveConversation(selected), { disabled: !inChat || Boolean(conversationArchiveBlocked(selected)) }),
    command('settings', 'Open settings', go('#settings')),
    command('status', 'Open agent status', go('#status')),
    command('usage', 'Open token usage', go('#usage')),
    command('dictate', dictation.active ? 'Stop dictating' : 'Dictate into the message box', () => dictation.toggle(), { keywords: 'voice speech microphone', disabled: $('dictateButton').hidden || $('draft').disabled }),
    command('capture-window', 'Capture a window…', () => windowCapture.open(), { keywords: 'screenshot screen app accessibility', disabled: $('captureWindowButton').hidden || !inChat }),
    command('copy-prompt-link', 'Copy a prompt link for this draft', () => copyPromptLink(), { keywords: 'share url deeplink', disabled: !$('draft').value.trim() }),
    command('move-machine', 'Move this chat to a machine…', () => moveToMachine(selected), { keywords: 'ssh remote handoff dev box', disabled: !inChat || !canMoveToMachine(selected) }),
    command('side-chat', 'Open this chat’s latest side chat', () => sideChats.open(latestSideChat.id), { disabled: !inChat || !latestSideChat }),
    command('shortcuts', 'Show keyboard shortcuts', () => commandPalette.open('>'), { shortcut: MOD_KEY + ' /', keywords: 'keys help' }),
  ];
}
async function togglePullRequestWatch(selected, link) {
  if (!selected || !link) return;
  const enabled = !link.watch?.enabled;
  const runtimeId = enabled ? pullRequestWatchAgent(selected, link) : null;
  try {
    await request(`/api/conversations/${encodeURIComponent(selected.id)}/pull-requests/${encodeURIComponent(link.id)}/watch`, { method: 'POST', body: JSON.stringify(enabled ? { enabled, runtimeId } : { enabled: false }) });
    toast(enabled ? `Watching. ${chatRuntimeNames[runtimeId] || runtimeId} responds here when checks fail or reviewers comment.` : 'Stopped watching this pull request.');
  } catch (error) { toast(error.message, { tone: 'error' }); }
}
const commandPalette = installCommandPalette({
  dialog: $('commandPalette'), input: $('commandPaletteInput'), list: $('commandPaletteList'), child,
  getCommands: paletteCommands, getChats: paletteChats,
  searchMessages: query => new Set(filterConversations(state?.conversations || [], state?.messages || [], query).map(c => c.id)),
});
document.addEventListener('keydown', event => {
  if (event.isComposing || event.repeat) return;
  const openDialog = document.querySelector('dialog[open]');
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && ['k', 'n', 'f', '\\'].includes(event.key.toLowerCase())) {
    if (openDialog) return;
    const key = event.key.toLowerCase();
    if (key === 'f' && !auxiliaryHash() && room() && !room().draft) {
      event.preventDefault();
      openThreadFind();
      return;
    }
    if (key === '\\') {
      event.preventDefault();
      document.querySelector('[data-toggle-sidebar]')?.click();
      return;
    }
    if (key === 'k' || key === 'n') {
      event.preventDefault();
      if (key === 'n') $('newChat').click();
      else commandPalette.open();
      return;
    }
  }
  // Command palette: commands only (Ctrl+Shift+P, Ctrl+/); sidebar search keeps Ctrl+Shift+F.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && ((event.shiftKey && ['p', 'f'].includes(event.key.toLowerCase())) || (!event.shiftKey && event.key === '/'))) {
    if (openDialog && openDialog !== $('commandPalette')) return;
    event.preventDefault();
    if (event.key.toLowerCase() === 'f') { commandPalette.close(); focusConversationSearch(); }
    else commandPalette.open('>');
    return;
  }
  // Alt+Up/Down move through the sidebar's chats. On a Mac, Option+arrows keep moving the caret in text fields.
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
    if (openDialog || (IS_MAC && event.target.closest?.('input, textarea, [contenteditable="true"]'))) return;
    if (stepConversation(event.key === 'ArrowDown' ? 1 : -1)) event.preventDefault();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'j') {
    if (!openDialog && !auxiliaryHash() && terminalDrawer.toggle()) event.preventDefault();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'm') {
    if (!openDialog && !auxiliaryHash() && currentMode === 'ask' && !$('modelPill').disabled) {
      event.preventDefault();
      $('singleAgentPicker').togglePopover();
    }
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'i') {
    if (!openDialog && $('attentionInbox')) {
      event.preventDefault();
      $('attentionInbox').togglePopover();
    }
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['1', '2', '3', '4'].includes(event.key)) {
    if (!openDialog && !auxiliaryHash()) {
      const targetMode = ['ask', 'compare', 'fusion', 'discuss'][Number(event.key) - 1];
      if (targetMode) {
        event.preventDefault();
        switchMode(targetMode);
      }
    }
    return;
  }
  if (event.key === 'Escape' && !openDialog) {
    if (threadFindOpen) { closeThreadFind(); return; }
    if (!$('stopRun').hidden && roomBusy()) $('stopRun').click();
  }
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
$('copyConversation')?.addEventListener('click', async () => {
  const selected = room();
  if (!selected || selected.draft) return;
  const msgs = threadMessages(selected.id);
  const content = exportConversationMarkdown(selected, msgs, { senderName, attachmentUrl });
  $('roomActionsMenu').hidePopover();
  toast(await copyText(content) ? 'Conversation copied as Markdown' : 'Could not copy conversation');
});
$('exportMarkdown').onclick = () => {
  const selected = room();
  if (!selected || selected.draft) return;
  const msgs = threadMessages(selected.id);
  const content = exportConversationMarkdown(selected, msgs, { senderName, attachmentUrl });
  downloadText(`${slugifyFilename(selected.title)}.md`, content, 'text/markdown');
  $('roomActionsMenu').hidePopover();
};
$('exportPdf').onclick = () => { $('roomActionsMenu').hidePopover(); window.print(); };

let visualZoom = 1;
let visualSvgMarkup = '';
let visualTitleText = 'Visual';
function applyVisualZoom() {
  const svg = $('visualLightboxStage')?.querySelector('svg');
  if (svg) svg.style.transform = `scale(${visualZoom})`;
  if ($('visualZoomReset')) $('visualZoomReset').textContent = `${Math.round(visualZoom * 100)}%`;
}
document.addEventListener('convoke-open-visual', event => {
  const { svg, title } = event.detail || {};
  if (!svg || !$('visualLightbox')) return;
  visualSvgMarkup = String(svg);
  visualTitleText = title || 'Visual';
  visualZoom = 1;
  $('visualLightboxTitle').textContent = visualTitleText;
  mountSvgMarkup($('visualLightboxStage'), visualSvgMarkup);
  applyVisualZoom();
  $('visualLightbox').showModal();
});
$('visualZoomOut')?.addEventListener('click', () => { visualZoom = Math.max(0.5, Number((visualZoom - 0.25).toFixed(2))); applyVisualZoom(); });
$('visualZoomIn')?.addEventListener('click', () => { visualZoom = Math.min(3, Number((visualZoom + 0.25).toFixed(2))); applyVisualZoom(); });
$('visualZoomReset')?.addEventListener('click', () => { visualZoom = 1; applyVisualZoom(); });
$('closeVisualLightbox')?.addEventListener('click', () => $('visualLightbox').close());
$('visualLightbox')?.addEventListener('click', event => { if (event.target === $('visualLightbox')) $('visualLightbox').close(); });
$('saveVisualLightbox')?.addEventListener('click', () => {
  if (!visualSvgMarkup) return;
  downloadText(`${slugifyFilename(visualTitleText, 'visual')}.svg`, visualSvgMarkup, 'image/svg+xml');
});
$('copyVisualLightbox')?.addEventListener('click', async () => {
  const svg = $('visualLightboxStage')?.querySelector('svg');
  if (!svg) return;
  try {
    const blob = new Blob([visualSvgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.decoding = 'async';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    const rect = svg.getBoundingClientRect();
    const width = Math.max(200, Math.round((svg.viewBox?.baseVal?.width || rect.width || 640) * 2));
    const height = Math.max(150, Math.round((svg.viewBox?.baseVal?.height || rect.height || 360) * 2));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, width, height);
    URL.revokeObjectURL(url);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast('Copied diagram image');
  } catch {
    if (await copyText(visualSvgMarkup)) toast('Copied SVG markup (PNG copy unavailable)');
    else toast('Unable to copy visual.', { tone: 'error' });
  }
});

$('imageLightbox').addEventListener('click', event => { if (event.target === $('imageLightbox')) $('imageLightbox').close(); });
$('lightboxImage').onclick = () => $('lightboxImage').classList.toggle('actual-size');

function quoteToComposer(text) {
  const input = $('draft');
  if (withQuotes(input.value).length + text.length + 4 > input.maxLength) return toast('The quote exceeds the composer limit');
  if (!composerQuotes.includes(text)) setComposerQuotes([...composerQuotes, text]);
  input.focus();
}
function teammateName(member) {
  return state?.team?.members?.find(item => item.id === member.id)?.name || member.name || 'Teammate';
}
function senderName(msg) {
  const runtimeName = chatRuntimeNames[msg.runtimeId] || msg.runtimeName;
  if (msg.senderId === 'you' && msg.member) return teammateName(msg.member);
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
  const history = roomMessages(room()?.id);
  const versions = responseVersions(history);
  const items = activeMessages(history, { versions }).map(message => versions.get(message.responseVersionOf)?.[0] || message);
  renderStarred(items, { senderName, renderMarkdown, jump: jumpToMessage });
}

// ─── Project Tasks (Workbench A+D, Inspector B, Selection Capture) ───
function currentTasksFolder() {
  const selected = room();
  if (!selected || selected.draft || !selected.folderId) return null;
  return (state?.folders || []).find(folder => folder.id === selected.folderId) || null;
}

function currentTasksAvailable() {
  return Boolean(currentTasksFolder());
}

function openFolderTasks(folderId) {
  if (!folderId) return;
  if (lastTasksFolderId !== folderId) {
    selectedProjectTaskId = null;
    editingProjectBrief = false;
    tasksPageKey = '';
    lastTasksFolderId = folderId;
  }
  folderOpenState[folderId] = true;
  localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
  const targetHash = `#tasks/${encodeURIComponent(folderId)}`;
  if (location.hash === targetHash) render();
  else location.hash = targetHash;
}

function openLinkedTaskChat(conversationId, { openDiff = false } = {}) {
  if (openDiff) {
    preferredInspectorTab = 'diff';
    localStorage.setItem('convoke-inspector-tab', 'diff');
    if (layoutPrefs.rightCollapsed) {
      layoutPrefs.rightCollapsed = false;
      rightOverlayOpen = true;
      saveLayout();
    } else {
      rightOverlayOpen = true;
    }
  }
  setRoom(conversationId);
  if (openDiff) {
    syncDiff();
    setInspectorTab('diff');
  }
}

function taskCallbacks(folderId) {
  return {
    toggleEditBrief: editing => {
      editingProjectBrief = Boolean(editing);
      tasksPageKey = '';
      renderTasksPage();
    },
    saveBrief: brief => saveFolderBrief(folderId, brief),
    createTask: payload => createTaskInFolder(folderId, payload),
    selectTask: id => {
      selectedProjectTaskId = id || null;
      tasksPageKey = '';
      renderTasksPage();
    },
    toggleDone: (task, status) => toggleTaskDone(task, status),
    updateTask: (taskId, patch) => updateTaskItem(taskId, patch, { closeEditor: true }),
    saveAndDispatch: async (taskId, patch) => {
      const updated = await updateTaskItem(taskId, patch, { closeEditor: true });
      if (updated) await dispatchProjectTask(updated);
    },
    deleteTask: taskId => deleteTaskItem(taskId),
    dispatchTask: task => dispatchProjectTask(task),
    openChat: (conversationId, opts) => openLinkedTaskChat(conversationId, opts),
    openWorkbench: targetFolderId => openFolderTasks(targetFolderId),
    openFeature: featureId => openWorkbench(folderId, 'feature', featureId),
    insertToComposer: task => insertTaskToComposer(task),
  };
}

// ─── Feature lifecycle views (Proposal Inbox, Roadmap, Feature Detail) ───
function openWorkbench(folderId, view = 'tasks', featureId = null) {
  if (!folderId) return;
  if (view !== 'feature' || featureId !== editingFeatureId) {
    editingFeatureId = null;
    if (featureDraft?.key?.startsWith('edit:')) featureDraft = null;
  }
  folderOpenState[folderId] = true;
  localStorage.setItem('convoke-folder-open', JSON.stringify(folderOpenState));
  const targetHash = workbenchHash(folderId, view, featureId);
  tasksPageKey = '';
  if (location.hash === targetHash) render();
  else location.hash = targetHash;
}

function syncWorkbenchTabs(folder, view) {
  const counts = featureCounts(state, folder.id);
  const tabs = [['workbenchTabTasks', 'tasks'], ['workbenchTabProposals', 'proposals'], ['workbenchTabRoadmap', 'roadmap']];
  for (const [id, tabView] of tabs) {
    const tab = $(id);
    tab.href = workbenchHash(folder.id, tabView);
    const active = tabView === view || (view === 'feature' && tabView === 'proposals' && !isAcceptedFeatureRoute()) || (view === 'feature' && tabView === 'roadmap' && isAcceptedFeatureRoute());
    tab.classList.toggle('active', active);
    if (tabView === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  const proposalCount = $('workbenchProposalCount');
  proposalCount.hidden = !counts.proposed;
  proposalCount.textContent = String(counts.proposed);
  proposalCount.title = `${counts.proposed} waiting for review`;
  const roadmapCount = $('workbenchRoadmapCount');
  roadmapCount.hidden = !counts.accepted;
  roadmapCount.textContent = String(counts.accepted);
  roadmapCount.classList.toggle('is-warn', counts.needsApproval > 0);
  roadmapCount.title = counts.needsApproval ? `${counts.needsApproval} need${counts.needsApproval === 1 ? 's' : ''} approval` : `${counts.accepted} accepted`;
}

function isAcceptedFeatureRoute() {
  const route = parseWorkbenchHash(location.hash);
  if (route?.view !== 'feature') return false;
  return (state?.features || []).find(feature => feature.id === route.featureId)?.decision === 'accepted';
}

function workbenchFolderChats(folderId) {
  return (state?.conversations || [])
    .filter(chat => chat.folderId === folderId && !chat.archivedAt)
    .map(chat => ({ id: chat.id, title: chat.title }));
}

function reloadAfterConflict(message) {
  toast(message, {
    tone: 'error',
    actionLabel: 'Reload',
    onAction: async () => {
      editingFeatureId = null;
      featureDraft = null;
      try { await request('/api/state'); } catch (error) { toast(error.message, { tone: 'error' }); }
      tasksPageKey = '';
      render();
    },
  });
}

function featureCallbacks(folderId) {
  const refresh = () => { tasksPageKey = ''; render(); };
  return {
    setFilter: filter => { featureInboxFilter = filter; refresh(); },
    toggleCompose: open => {
      composingFeatureFolderId = open ? folderId : null;
      featureDraft = open ? { key: `new:${folderId}`, values: featureFormValues() } : null;
      refresh();
    },
    draftChanged: values => { if (featureDraft) featureDraft.values = values; },
    startEdit: feature => {
      editingFeatureId = feature.id;
      featureDraft = { key: `edit:${feature.id}`, values: featureFormValues(feature), baseRevision: feature.revision };
      refresh();
    },
    cancelEdit: () => { editingFeatureId = null; featureDraft = null; refresh(); },
    openFeature: featureId => openWorkbench(folderId, 'feature', featureId),
    openView: view => openWorkbench(folderId, view),
    openChat: conversationId => setRoom(conversationId),
    openTask: taskId => {
      selectedProjectTaskId = taskId;
      openWorkbench(folderId, 'tasks');
    },
    createFeature: async payload => {
      try {
        const { feature } = await request(`/api/folders/${encodeURIComponent(folderId)}/features`, { method: 'POST', body: JSON.stringify(payload) });
        composingFeatureFolderId = null;
        featureDraft = null;
        featureInboxFilter = 'proposed';
        toast(`Added “${feature.title}” to the Proposal Inbox`, { actionLabel: 'Open', onAction: () => openWorkbench(folderId, 'feature', feature.id) });
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    editFeature: async (feature, payload) => {
      try {
        await request(`/api/features/${encodeURIComponent(feature.id)}`, { method: 'PATCH', body: JSON.stringify({ ...payload, revision: featureDraft?.baseRevision ?? feature.revision }) });
        editingFeatureId = null;
        featureDraft = null;
        toast('Feature saved');
        refresh();
      } catch (error) {
        if (error.stale) reloadAfterConflict('This feature changed in another window. Reload to see the latest version; your unsaved edits will be discarded.');
        else toast(error.message, { tone: 'error' });
      }
    },
    decide: (feature, action) => {
      const send = async note => {
        try {
          const { feature: updated, state: next } = await request(`/api/features/${encodeURIComponent(feature.id)}/decision`, {
            method: 'POST',
            body: JSON.stringify({ action, revision: feature.revision, ...(note ? { note } : {}) }),
          });
          const rank = (next?.featureRoadmaps?.[folderId]?.order || []).indexOf(updated.id) + 1;
          const message = {
            accept: feature.decision === 'accepted' ? `Approved revision ${updated.scopeRevision}` : `Accepted “${updated.title}” as #${rank} on the roadmap`,
            defer: `Deferred “${updated.title}”`,
            decline: `Declined “${updated.title}”`,
            reopen: `Reopened “${updated.title}” for review`,
          }[action];
          toast(message, action === 'accept' && feature.decision !== 'accepted' ? { actionLabel: 'Roadmap', onAction: () => openWorkbench(folderId, 'roadmap') } : {});
          refresh();
        } catch (error) {
          if (error.stale) reloadAfterConflict('This feature changed in another window. Reload to see the latest version, then decide again.');
          else toast(error.message, { tone: 'error' });
          refresh();
        }
      };
      if (action === 'defer' || action === 'decline') {
        confirmAction(`${action === 'defer' ? 'Defer' : 'Decline'} “${feature.title}”?`,
          action === 'defer'
            ? 'It leaves the roadmap and waits under Deferred until you accept or reopen it.'
            : 'It leaves the roadmap and moves to Declined. You can reopen it later.',
          true, note => void send(note), { optional: true, inputLabel: 'Reason', confirmLabel: action === 'defer' ? 'Defer' : 'Decline' });
        return;
      }
      void send('');
    },
    reorder: async (order, featureId) => {
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/roadmap`, { method: 'PUT', body: JSON.stringify({ order, featureId, revision: roadmapRevision(state, folderId) }) });
        refresh();
      } catch (error) {
        if (error.stale) reloadAfterConflict('The roadmap changed in another window. Reload to see the latest order, then move it again.');
        else toast(error.message, { tone: 'error' });
      }
    },
    addTask: async (feature, title) => {
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/tasks`, { method: 'POST', body: JSON.stringify({ title, recipe: { mode: 'ask' }, featureId: feature.id }) });
        toast('Task added');
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    resolveDuplicate: (feature, action, target) => {
      const send = async () => {
        try {
          await request(`/api/features/${encodeURIComponent(feature.id)}/duplicate`, { method: 'POST', body: JSON.stringify({ action, revision: feature.revision }) });
          toast(action === 'merge' ? `Merged into “${target.title}”` : 'Kept as a separate proposal',
            action === 'merge' ? { actionLabel: 'Open', onAction: () => openWorkbench(folderId, 'feature', target.id) } : {});
          refresh();
        } catch (error) {
          if (error.stale) reloadAfterConflict('This proposal changed in another window. Reload to see the latest version.');
          else toast(error.message, { tone: 'error' });
        }
      };
      if (action !== 'merge') return void send();
      confirmAction(`Merge “${feature.title}” into “${target.title}”?`,
        `Its evidence is added to “${target.title}”, and this proposal moves to Declined as merged. Reopen it later to make it independent again.`,
        false, () => void send(), { confirmLabel: 'Merge' });
    },
    toggleDiscoverySettings: open => {
      const settings = discoveryFor(state, folderId);
      discoverySettingsFolderId = open ? folderId : null;
      discoveryDraft = open ? { folderId, values: discoveryFormValues(settings, folderRepositoryPaths(state, folderId)), baseRevision: settings.revision } : null;
      refresh();
    },
    discoveryDraftChanged: values => { if (discoveryDraft) discoveryDraft.values = values; },
    saveDiscovery: async values => {
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/discovery`, { method: 'PUT', body: JSON.stringify(discoveryPayload(values, discoveryDraft?.baseRevision ?? discoveryFor(state, folderId).revision)) });
        discoverySettingsFolderId = null;
        discoveryDraft = null;
        toast('Discovery settings saved');
        refresh();
      } catch (error) {
        if (error.stale) {
          discoverySettingsFolderId = null;
          discoveryDraft = null;
          reloadAfterConflict('Discovery settings changed in another window. Reload to see them, then change them again.');
        } else toast(error.message, { tone: 'error' });
      }
    },
    runDiscovery: async () => {
      const settings = discoveryFor(state, folderId);
      if (!settings.sources?.chats && !settings.sources?.file) {
        toast('Choose what agents may read first.');
        if (discoverySettingsFolderId !== folderId) featureCallbacks(folderId).toggleDiscoverySettings(true);
        return;
      }
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/discovery/runs`, { method: 'POST', body: '{}' });
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    cancelDiscovery: async () => {
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/discovery/cancel`, { method: 'POST', body: '{}' });
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    toggleExecutionSettings: open => {
      const settings = executionFor(state, folderId);
      executionSettingsFolderId = open ? folderId : null;
      executionDraft = open ? { folderId, values: executionFormValues(settings, folderRepositoryPaths(state, folderId), workbenchExecutionRuntimes()), baseRevision: settings.revision } : null;
      refresh();
    },
    executionDraftChanged: values => { if (executionDraft) executionDraft.values = values; },
    saveExecution: async values => {
      const settings = executionFor(state, folderId);
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/execution`, { method: 'PUT', body: JSON.stringify(executionPayload(values, executionDraft?.baseRevision ?? settings.revision)) });
        executionSettingsFolderId = null;
        executionDraft = null;
        toast(settings.enabled ? 'Execution settings saved' : 'Automatic execution is on');
        refresh();
      } catch (error) {
        if (error.stale) {
          executionSettingsFolderId = null;
          executionDraft = null;
          reloadAfterConflict('Execution settings changed in another window. Reload to see them, then change them again.');
        } else toast(error.message, { tone: 'error' });
      }
    },
    setExecutionEnabled: enabled => {
      const send = async () => {
        try {
          await request(`/api/folders/${encodeURIComponent(folderId)}/execution`, { method: 'PUT', body: JSON.stringify({ revision: executionFor(state, folderId).revision, enabled }) });
          executionSettingsFolderId = null;
          executionDraft = null;
          toast(enabled ? 'Automatic execution is on' : 'Automatic execution is off');
          refresh();
        } catch (error) {
          if (error.stale) reloadAfterConflict('Execution settings changed in another window. Reload to see them.');
          else toast(error.message, { tone: 'error' });
        }
      };
      if (enabled) return void send();
      confirmAction('Turn off automatic execution?', 'No new steps start. A step already running finishes, and the active feature keeps its progress until you turn execution back on.', false, () => void send(), { confirmLabel: 'Turn off' });
    },
    setExecutionPaused: async paused => {
      try {
        await request(`/api/folders/${encodeURIComponent(folderId)}/execution`, { method: 'PUT', body: JSON.stringify({ revision: executionFor(state, folderId).revision, paused }) });
        toast(paused ? 'Paused. A step already running will finish.' : 'Resumed');
        refresh();
      } catch (error) {
        if (error.stale) reloadAfterConflict('Execution settings changed in another window. Reload to see them.');
        else toast(error.message, { tone: 'error' });
      }
    },
    runExecution: async () => {
      try {
        const { result } = await request(`/api/folders/${encodeURIComponent(folderId)}/execution/run`, { method: 'POST', body: '{}' });
        const message = { idle: 'No approved feature is waiting.', paused: 'Execution is paused.', off: 'Automatic execution is off.', running: 'Started the next step.', failed: `That step failed: ${result.error || 'see the feature for details'}` }[result.status];
        if (message) toast(message, result.status === 'failed' ? { tone: 'error' } : {});
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    answerQuestion: async (feature, question, answer) => {
      try {
        await request(`/api/features/${encodeURIComponent(feature.id)}/execution/answer`, { method: 'POST', body: JSON.stringify({ runId: feature.execution.runId, questionId: question.id, answer }) });
        toast(question.from === 'tester' ? 'Answer sent to the tester' : 'Answer sent to the planner');
        refresh();
      } catch (error) {
        if (error.stale) reloadAfterConflict(error.message);
        else toast(error.message, { tone: 'error' });
      }
    },
    retryExecution: async feature => {
      try {
        await request(`/api/features/${encodeURIComponent(feature.id)}/execution/retry`, { method: 'POST', body: JSON.stringify({ runId: feature.execution.runId }) });
        toast('Retrying');
        refresh();
      } catch (error) {
        if (error.stale) reloadAfterConflict(error.message);
        else toast(error.message, { tone: 'error' });
      }
    },
    restartExecution: feature => {
      confirmAction(`Start “${feature.title}” over?`, 'The current run stops. Its worktree, branch, and tasks stay for reference, and the feature is planned again from its approved scope when it is next on the roadmap.', false, async () => {
        try {
          await request(`/api/features/${encodeURIComponent(feature.id)}/execution/restart`, { method: 'POST', body: JSON.stringify({ runId: feature.execution.runId }) });
          toast('Starting over');
          refresh();
        } catch (error) {
          if (error.stale) reloadAfterConflict(error.message);
          else toast(error.message, { tone: 'error' });
        }
      }, { confirmLabel: 'Start over' });
    },
    toggleDiff: async feature => {
      const commit = feature.execution?.candidateCommit || null;
      if (featureDiffState && featureDiffState.featureId === feature.id && featureDiffState.commit === commit) {
        featureDiffState = { ...featureDiffState, open: !featureDiffState.open };
        refresh();
        return;
      }
      featureDiffState = { featureId: feature.id, commit, open: true, loading: true, data: null, error: null };
      refresh();
      try {
        const { diff } = await request(`/api/features/${encodeURIComponent(feature.id)}/execution/diff`);
        if (featureDiffState?.featureId === feature.id && featureDiffState.commit === commit) {
          featureDiffState = { featureId: feature.id, commit, open: true, loading: false, data: diff, error: null };
          refresh();
        }
      } catch (error) {
        if (featureDiffState?.featureId === feature.id && featureDiffState.commit === commit) {
          featureDiffState = { featureId: feature.id, commit, open: true, loading: false, data: null, error: error.message };
          refresh();
        }
      }
    },
    openFeaturePr: async feature => {
      try {
        const { pullRequest } = await request(`/api/features/${encodeURIComponent(feature.id)}/delivery/pr`, { method: 'POST', body: JSON.stringify({ action: 'open' }) });
        toast(`Opened PR #${pullRequest.number}`);
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    linkFeaturePr: async (feature, url) => {
      try {
        const { pullRequest } = await request(`/api/features/${encodeURIComponent(feature.id)}/delivery/pr`, { method: 'POST', body: JSON.stringify({ action: 'link', url }) });
        toast(`Linked PR #${pullRequest.number}`);
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    refreshFeaturePr: async feature => {
      try {
        const result = await request(`/api/features/${encodeURIComponent(feature.id)}/delivery/pr/status?refresh=1`);
        toast(result.reverified ? 'New review commit detected — re-running verification' : 'Pull request status updated');
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    reverifyFeature: async feature => {
      try {
        const result = await request(`/api/features/${encodeURIComponent(feature.id)}/delivery/reverify`, { method: 'POST', body: '{}' });
        toast(result.started ? 'Re-verification started' : 'Current commit is already verified');
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    recordRelease: async (feature, payload) => {
      try {
        const result = await request(`/api/features/${encodeURIComponent(feature.id)}/delivery/release`, { method: 'POST', body: JSON.stringify(payload) });
        toast(result.duplicate ? 'That release was already recorded' : `Recorded release ${result.release.artifact} (${result.release.environment})`);
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
    recordOutcome: async (feature, payload) => {
      try {
        await request(`/api/features/${encodeURIComponent(feature.id)}/delivery/outcomes`, { method: 'POST', body: JSON.stringify(payload) });
        toast('Outcome recorded. Future discovery scans can read it.');
        refresh();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      }
    },
  };
}

function workbenchExecutionRuntimes() {
  return executionRuntimes(chatRuntimes, state?.capabilities?.projectRuntimeIds || [], chatRuntimeNames);
}

function renderFeatureWorkbench(folder, view, featureId) {
  const counts = featureCounts(state, folder.id);
  const feature = view === 'feature' ? (state.features || []).find(item => item.id === featureId) || null : null;
  const viewTitle = { proposals: 'Proposals', roadmap: 'Roadmap', feature: 'Feature' }[view];
  $('tasksPageTitle').textContent = `${folder.name} — ${viewTitle}`;
  $('tasksPageSubtitle').textContent = view === 'proposals'
    ? `${counts.proposed} waiting for review${counts.deferred ? ` · ${counts.deferred} deferred` : ''}`
    : view === 'roadmap'
      ? `${counts.accepted} accepted${counts.needsApproval ? ` · ${counts.needsApproval} need approval` : ''}`
      : feature?.title || '';
  $('tasksNewChat').onclick = () => openFolderChat(folder);

  const composing = composingFeatureFolderId === folder.id;
  const editing = Boolean(feature && editingFeatureId === feature.id);
  const draftKey = composing && view === 'proposals' ? `new:${folder.id}` : editing ? `edit:${feature.id}` : null;
  const draft = draftKey && featureDraft?.key === draftKey ? featureDraft.values : null;
  const folderChats = workbenchFolderChats(folder.id);
  const discoveryOpen = view === 'proposals' && discoverySettingsFolderId === folder.id;
  const discoveryState = discoveryFor(state, folder.id);
  const executionOpen = view === 'roadmap' && executionSettingsFolderId === folder.id;
  const executionRunners = view === 'roadmap' ? workbenchExecutionRuntimes() : [];
  const key = JSON.stringify({
    view,
    featureId,
    folderId: folder.id,
    filter: featureInboxFilter,
    composing,
    editing,
    discoveryOpen,
    discovery: view === 'proposals' ? [discoveryState.revision, discoveryState.schedule, discoveryState.runs?.[0] || null, folder.brief || '', chatRuntimes.filter(runtime => runtime.enabled).map(runtime => runtime.id)] : null,
    executionOpen,
    execution: view === 'roadmap' ? [executionFor(state, folder.id), executionRunners.map(runtime => runtime.id)] : null,
    diff: view === 'feature' && featureDiffState?.featureId === featureId ? [featureDiffState.commit, featureDiffState.open, featureDiffState.loading, Boolean(featureDiffState.data), featureDiffState.error] : null,
    roadmap: state.featureRoadmaps?.[folder.id] || null,
    features: folderFeatures(state, folder.id).map(item => [item.id, item.revision, item.stage, item.execution?.status, item.execution?.updatedAt, Boolean(item.execution?.turn), item.execution?.candidateCommit, (item.execution?.bugs || []).length, (item.execution?.criterionResults || []).length, (item.execution?.checkResults || []).length, item.delivery?.updatedAt, item.delivery?.pullRequest?.status?.prState, item.delivery?.pullRequest?.needsReverify, (item.delivery?.releases || []).length, (item.delivery?.outcomes || []).length]),
    tasks: (state.projectTasks || []).filter(task => task.folderId === folder.id && task.featureId).map(task => [task.id, task.status, task.title, task.featureId, task.commit]),
    chats: folderChats.map(chat => [chat.id, chat.title]),
  });
  const body = $('tasksPageBody');
  if (key === tasksPageKey && body.childElementCount > 0) return;
  tasksPageKey = key;

  const callbacks = featureCallbacks(folder.id);
  const repositories = folderRepositoryPaths(state, folder.id);
  const discovery = {
    open: discoveryOpen,
    draft: discoveryOpen && discoveryDraft?.folderId === folder.id ? discoveryDraft.values : null,
    runtimes: chatRuntimes.filter(runtime => runtime.enabled).map(runtime => ({ id: runtime.id, name: chatRuntimeNames[runtime.id] || runtime.name || runtime.id })),
  };
  if (view === 'proposals') renderProposalInbox(body, { state, folder, filter: featureInboxFilter, composing, draft, folderChats, repositories, discovery, callbacks });
  else if (view === 'roadmap') {
    renderRoadmap(body, { state, folder, callbacks, execution: {
      open: executionOpen,
      draft: executionOpen && executionDraft?.folderId === folder.id ? executionDraft.values : null,
      repositories,
      runtimes: executionRunners,
    } });
  }
  else renderFeatureDetail(body, { state, folder, feature, editing, draft, diffState: featureDiffState, folderChats, repositories, callbacks });
}

function renderTasksPage(explicitFolder = null) {
  const folderId = explicitFolder?.id || tasksFolderHash();
  const folder = explicitFolder || (folderId ? (state?.folders || []).find(f => f.id === folderId) : null);
  if (!folder || !state) return;

  if (lastTasksFolderId !== folder.id) {
    selectedProjectTaskId = null;
    editingProjectBrief = false;
    lastTasksFolderId = folder.id;
    tasksPageKey = '';
  }

  syncTasksViewToggle();

  const badge = $('tasksFolderBadge');
  badge.textContent = folderAbbreviation(folder.name);
  badge.style.setProperty('--folder-hue', folderBadgeHue(folder.name));
  const route = parseWorkbenchHash(location.hash);
  const view = route?.folderId === folder.id ? route.view : 'tasks';
  syncWorkbenchTabs(folder, view);
  $('tasksViewToggle').hidden = view !== 'tasks';
  $('tasksPage').classList.toggle('is-board', view === 'tasks' && tasksViewMode === 'board');
  if (view !== 'tasks') {
    renderFeatureWorkbench(folder, view, route.featureId);
    return;
  }
  $('tasksPageTitle').textContent = `${folder.name} — Tasks`;

  const list = folderTasks(state, folder.id);
  const summary = folderTaskSummary(state, folder.id);
  const latestProject = (state.conversations || [])
    .filter(chat => chat.folderId === folder.id && chat.project?.path)
    .reduce((best, chat) => (!best || String(chat.createdAt || '') > String(best.createdAt || '') ? chat : best), null);
  const subtitleParts = [];
  if (latestProject?.project?.path) subtitleParts.push(latestProject.project.path);
  subtitleParts.push(`${summary.open} open`);
  if (summary.running) subtitleParts.push(`${summary.running} running`);
  if (summary.needsYou) subtitleParts.push(`${summary.needsYou} needs you`);
  $('tasksPageSubtitle').textContent = subtitleParts.join(' · ');
  $('tasksNewChat').onclick = () => openFolderChat(folder);

  const key = JSON.stringify({
    view: 'tasks',
    folderId: folder.id,
    brief: folder.brief || '',
    features: folderFeatures(state, folder.id).map(feature => [feature.id, feature.title]),
    selectedProjectTaskId,
    editingProjectBrief,
    tasksViewMode,
    tasks: list.map(t => {
      const att = taskAttention(state, t);
      return [t.id, att.status, att.kind, att.label, t.title, t.notes, JSON.stringify(t.recipe), t.blockedBy || [], t.conversationId || '', t.updatedAt];
    }),
    rooms: (state.conversations || []).filter(c => c.folderId === folder.id).map(c => [c.id, c.title]),
  });
  const body = $('tasksPageBody');
  if (key === tasksPageKey && body.childElementCount > 0) return;
  tasksPageKey = key;

  const availableAgents = chatRuntimes.filter(r => r.enabled).map(r => r.id);
  renderTasksWorkbench(body, {
    state,
    folder,
    selectedTaskId: selectedProjectTaskId,
    editingBrief: editingProjectBrief,
    viewMode: tasksViewMode,
    availableAgents,
    callbacks: taskCallbacks(folder.id),
  });
}

function renderTasksInspectorView() {
  const folder = currentTasksFolder();
  const tab = $('inspectorTabTasks');
  const container = $('inspectorTasks');
  if (!tab || !container) return;

  if (!folder) {
    tab.textContent = 'Tasks';
    tasksInspectorKey = '';
    container.replaceChildren();
    return;
  }

  const summary = folderTaskSummary(state, folder.id);
  tab.textContent = summary.open ? `Tasks (${summary.open})` : 'Tasks';

  const selected = room();
  const list = folderTasks(state, folder.id);
  const key = JSON.stringify({
    folderId: folder.id,
    roomId: selected?.id || null,
    tasks: list.map(t => {
      const att = taskAttention(state, t);
      return [t.id, att.status, att.kind, att.label, t.title, JSON.stringify(t.recipe), t.blockedBy || [], t.conversationId || '', t.updatedAt];
    }),
    rooms: (state.conversations || []).filter(c => c.folderId === folder.id).map(c => [c.id, c.title]),
  });
  if (key === tasksInspectorKey && container.childElementCount > 0) return;
  tasksInspectorKey = key;

  renderTasksInspector(container, {
    state,
    room: selected,
    folder,
    callbacks: taskCallbacks(folder.id),
  });
}

function renderLinkedTaskBanner() {
  const banner = $('linkedTaskBanner');
  if (!banner) return;
  const selected = room();
  const linked = selected && !selected.draft && state
    ? (state.projectTasks || []).find(task => task.conversationId === selected.id)
    : null;
  if (!linked) {
    banner.hidden = true;
    return;
  }
  const attention = taskAttention(state, linked);
  const status = attention.status;
  const statusLabels = { queued: 'Queued', running: 'Running', needs_you: 'Needs you', done: 'Done' };
  banner.hidden = false;
  $('linkedTaskTitle').textContent = linked.title;
  const pill = $('linkedTaskStatus');
  pill.textContent = status === 'needs_you' || status === 'running' ? attention.label : (statusLabels[status] || 'Queued');
  pill.className = `task-pill${status === 'needs_you' ? ' is-warn' : status === 'running' ? ' is-info' : status === 'done' ? ' is-ok' : ''}`;
  const toggleBtn = $('linkedTaskToggleDone');
  toggleBtn.textContent = status === 'done' ? 'Reopen' : 'Mark done';
  toggleBtn.onclick = () => toggleTaskDone(linked, status);
  $('linkedTaskOpenWorkbench').onclick = () => openFolderTasks(linked.folderId);
}

async function saveFolderBrief(folderId, brief) {
  try {
    await request(`/api/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ brief }),
    });
    editingProjectBrief = false;
    tasksPageKey = '';
    toast(brief.trim() ? 'Project brief saved' : 'Project brief cleared');
    render();
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

async function createTaskInFolder(folderId, { title, notes = '', recipe = { mode: 'ask' }, sourceMessageId = null }) {
  try {
    const result = await request(`/api/folders/${encodeURIComponent(folderId)}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ title, notes, recipe, sourceMessageId }),
    });
    tasksPageKey = '';
    tasksInspectorKey = '';
    render();
    return result.task;
  } catch (error) {
    toast(error.message, { tone: 'error' });
    return null;
  }
}

async function updateTaskItem(taskId, patch, { closeEditor = false } = {}) {
  try {
    const result = await request(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    if (closeEditor && selectedProjectTaskId === taskId) selectedProjectTaskId = null;
    tasksPageKey = '';
    tasksInspectorKey = '';
    render();
    return result.task;
  } catch (error) {
    toast(error.message, { tone: 'error' });
    return null;
  }
}

async function toggleTaskDone(task, currentStatus) {
  const nextStatus = currentStatus === 'done' ? 'queued' : 'done';
  await updateTaskItem(task.id, { status: nextStatus });
}

async function deleteTaskItem(taskId) {
  try {
    await request(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
    if (selectedProjectTaskId === taskId) selectedProjectTaskId = null;
    tasksPageKey = '';
    tasksInspectorKey = '';
    toast('Task deleted');
    render();
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

function insertTaskToComposer(task) {
  const input = $('draft');
  if (!input || input.disabled) return;
  const snippet = task.notes ? `${task.title}\n\n${task.notes}` : task.title;
  const current = input.value.trim();
  const next = current ? `${current}\n\n${snippet}` : snippet;
  if (next.length > input.maxLength) {
    toast('The task exceeds the composer limit');
    return;
  }
  input.value = next;
  saveDraft();
  growComposer();
  syncSendButton();
  input.focus();
}

async function addSelectionToTodo(text, messageId) {
  const folder = currentTasksFolder();
  if (!folder) {
    toast('Move this conversation into a folder to save project TODOs.');
    return;
  }
  const clean = String(text || '').trim();
  if (!clean) return;
  const lines = clean.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const firstLine = lines[0] || clean;
  const clippedTitle = firstLine.length > 180 ? `${firstLine.slice(0, 177).trimEnd()}…` : firstLine;
  const notes = lines.length > 1 || firstLine.length > 180 ? clean : '';
  const created = await createTaskInFolder(folder.id, {
    title: clippedTitle,
    notes,
    recipe: { mode: 'ask' },
    sourceMessageId: messageId || null,
  });
  if (!created) return;
  toast(`Added to ${folder.name} TODOs`, {
    actionLabel: 'View',
    onAction: () => {
      if (layoutPrefs.rightCollapsed) {
        layoutPrefs.rightCollapsed = false;
        rightOverlayOpen = true;
        saveLayout();
      } else {
        rightOverlayOpen = true;
        renderPanels();
      }
      setInspectorTab('tasks');
    },
  });
}

// Auto for a queued TODO: route on the task's complexity and each plan's quota pace. Waits briefly for
// plan usage when none is loaded yet; routing still works on benchmarks or presets without it.
async function routeQueuedTask(task, project) {
  if (!planUsage.length) await Promise.race([loadPlanUsage(), new Promise(resolve => setTimeout(resolve, 2500))]).catch(() => {});
  return routeTask({ runtimes: chatRuntimes, catalogs: chatModels, benchmarks: chatBenchmarks, title: task.title, notes: task.notes, project: Boolean(project), planUsage });
}
// Follow-ups in the task's chat keep the agent, model, and thinking level Auto chose.
function rememberRoutedAgent(roomId, routed) {
  chatRuntimeSelections[roomId] = routed.runtimeId;
  localStorage.setItem('convoke-chat-runtimes-by-chat', JSON.stringify(chatRuntimeSelections));
  if (room()?.id === roomId) { chatRuntimeId = routed.runtimeId; $('chatRuntime').value = routed.runtimeId; }
  chatModelSelections[roomId] = { ...chatModelSelections[roomId], [routed.runtimeId]: routed.model || '' };
  localStorage.setItem('convoke-chat-models-by-chat', JSON.stringify(chatModelSelections));
  if (routed.effort && THINKING_LEVELS[routed.runtimeId]?.includes(routed.effort)) {
    chatEffortSelections[roomId] = { ...chatEffortSelections[roomId], [routed.runtimeId]: routed.effort };
    localStorage.setItem('convoke-chat-efforts', JSON.stringify(chatEffortSelections));
  }
}

async function dispatchProjectTask(task) {
  try {
    const result = await request(`/api/tasks/${encodeURIComponent(task.id)}/dispatch`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    tasksPageKey = '';
    tasksInspectorKey = '';
    setRoom(result.room.id);

    const { mode, body, worktrees, agents = [] } = result.dispatch;
    let { runtimeId = 'auto' } = result.dispatch;
    let agentSettings = {};
    if (runtimeId === 'auto' && mode === 'ask') {
      const routed = await routeQueuedTask(task, result.room.project);
      if (routed) {
        runtimeId = routed.runtimeId;
        agentSettings = { model: routed.model || '', effort: THINKING_LEVELS[routed.runtimeId]?.includes(routed.effort) ? routed.effort : '' };
        rememberRoutedAgent(result.room.id, routed);
        const level = MODEL_PRESETS[routed.tier]?.label;
        toast(`Auto picked ${[chatRuntimeNames[runtimeId], agentSettings.model ? modelName(runtimeId, agentSettings.model) : '', [routed.category ? routed.label : '', level].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}${routed.pacing?.difference != null ? ` (${Math.round(Math.abs(routed.pacing.difference))}% ${routed.pacing.difference > 0 ? 'above' : 'below'} quota pace)` : ''}`);
      }
    }
    currentMode = mode;
    renderModes();
    renderInspector();

    if (task.recipe?.mode === 'goal') {
      try {
        await request(`/api/conversations/${encodeURIComponent(result.room.id)}/messages`, {
          method: 'POST',
          body: JSON.stringify({ mode: 'ask', body, runtimeId, ...agentSettings }),
        });
        render();
      } catch (error) {
        await updateTaskItem(task.id, { status: 'queued' });
        toast(error.message, { tone: 'error' });
      }
      return;
    }

    const settleStuckDispatch = async () => {
      const latestRoom = (state?.conversations || []).find(item => item.id === result.room.id);
      const currentTask = (state?.projectTasks || []).find(item => item.id === task.id);
      if (currentTask?.status === 'running' && !roomBusy(result.room.id) && latestRoom?.goal?.status !== 'active') {
        const hasMessages = (state?.messages || []).some(item => item.conversationId === result.room.id);
        await updateTaskItem(task.id, { status: hasMessages ? 'needs_you' : 'queued' });
      }
    };

    if (mode === 'compare' || mode === 'discuss') {
      const eligible = chatRuntimes
        .filter(r => r.enabled && (!worktrees || PROJECT_AGENTS.includes(r.id)))
        .map(r => r.id);
      const chosen = agents.length >= 2 && agents.every(id => eligible.includes(id)) ? agents : eligible;
      if (chosen.length < 2) {
        await updateTaskItem(task.id, { status: 'queued' });
        $('draft').value = body;
        saveDraft();
        growComposer();
        syncSendButton();
        toast(
          worktrees
            ? 'Enable two agents with project-folder access in Settings to run with worktrees.'
            : 'Enable at least two agents in Settings to run this task.',
          { tone: 'error' }
        );
        return;
      }
      const compareModels = mode === 'compare'
        ? Object.fromEntries(chosen.map(id => [id, chatRuntimes.find(r => r.id === id)?.model ?? '']))
        : undefined;
      const compareEfforts = mode === 'compare'
        ? Object.fromEntries(chosen.filter(id => THINKING_LEVELS[id]).map(id => [id, chatEffort(id, result.room.id)]))
        : undefined;
      const payload = {
        ...(worktrees || mode === 'discuss' ? { worktrees } : {}),
        body,
        mode,
        runtimeId: 'auto',
        compareRuntimeIds: chosen,
        compareModels,
        compareEfforts,
      };
      const working = Boolean(worktrees && result.room.project);
      await runPromptRequest(result.room.id, `/api/conversations/${result.room.id}/messages`, payload, {
        working,
        label: runLabelFor(mode, working, result.room, 'auto'),
      });
      await settleStuckDispatch();
      return;
    }

    const working = mode === 'ask' && Boolean(result.room.project);
    const payload = { ...(worktrees ? { worktrees } : {}), body, mode, runtimeId, ...agentSettings };
    await runPromptRequest(result.room.id, `/api/conversations/${result.room.id}/messages`, payload, {
      working,
      label: runLabelFor(mode, working, result.room, runtimeId),
    });
    await settleStuckDispatch();
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

// ─── Autoresearch (/research) UI & Dialog Controllers ───
function setResearchDirection(dir) {
  researchDirection = dir === 'higher' ? 'higher' : 'lower';
  $('researchDirLower')?.setAttribute('aria-pressed', String(researchDirection === 'lower'));
  $('researchDirHigher')?.setAttribute('aria-pressed', String(researchDirection === 'higher'));
}
function setResearchFinalizeMode(mode) {
  researchFinalizeMode = mode === 'commits' ? 'commits' : 'squash';
  $('researchModeSquash')?.setAttribute('aria-pressed', String(researchFinalizeMode === 'squash'));
  $('researchModeCommits')?.setAttribute('aria-pressed', String(researchFinalizeMode === 'commits'));
}
function openResearchDashboard() {
  if (!room()?.research) return;
  if (layoutPrefs.rightCollapsed) {
    layoutPrefs.rightCollapsed = false;
    rightOverlayOpen = true;
    saveLayout();
  } else {
    rightOverlayOpen = true;
  }
  renderPanels();
  syncDiff();
  setInspectorTab('research');
}
function syncResearchDialogPrereqs() {
  const selected = room();
  const hasProject = Boolean(selected?.project?.path);
  const editable = hasProject && ['ask', 'auto', 'approve-all', 'edit'].includes(selected.project.access);
  const warning = $('researchPrereqWarning');
  const warningText = $('researchPrereqText');
  const submit = $('startResearchSubmit');
  if (!warning || !submit) return;
  if (!hasProject) {
    warning.hidden = false;
    warningText.textContent = 'Attach a Git repository folder before starting /research.';
    submit.disabled = true;
  } else if (!editable) {
    warning.hidden = false;
    warningText.textContent = 'Enable edit permissions on the attached project folder to run /research.';
    submit.disabled = true;
  } else {
    warning.hidden = true;
    submit.disabled = false;
  }
}
function openResearchSetup(prefillObjective = '') {
  const dialog = $('researchDialog');
  if (!dialog) return;
  const selected = room();
  if (!selected || selected.archivedAt) return;
  if (prefillObjective) $('researchObjective').value = prefillObjective;
  else if (!$('researchObjective').value && selected.research?.objective) $('researchObjective').value = selected.research.objective;
  setResearchDirection(researchDirection);
  // Hook approval covers one session, so it never carries over to the next.
  $('researchRunHooks').checked = false;
  syncResearchDialogPrereqs();
  dialog.showModal();
  ($('researchObjective').value ? $('researchBenchmark') : $('researchObjective')).focus();
}
function openResearchFinalize() {
  const selected = room();
  if (!selected?.research) { toast('No research session in this conversation.', { tone: 'error' }); return; }
  if (!selected.research.keptCount) { toast('No kept improvements to finalize yet.', { tone: 'error' }); return; }
  $('researchBranchName').value = '';
  setResearchFinalizeMode('squash');
  $('researchFinalizeDialog').showModal();
  $('researchBranchName').focus();
}
async function controlResearch(action) {
  const selected = room();
  if (!selected || selected.draft) return;
  try {
    await request(`/api/conversations/${selected.id}/research/control`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    if (action === 'clear') {
      researchDiffSha = '';
      researchDiffText = '';
    }
    render();
    toast(action === 'pause' ? 'Research paused.' : action === 'resume' ? 'Research resumed.' : 'Research session cleared.');
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}
async function inspectResearchCommit(sha) {
  const selected = room();
  if (!selected?.research || !sha) return;
  if (researchDiffSha === sha) {
    researchDiffSha = '';
    researchDiffText = '';
    renderResearchViews();
    return;
  }
  researchDiffSha = sha;
  researchDiffText = '';
  researchDiffLoading = true;
  renderResearchViews();
  try {
    const res = await request(`/api/conversations/${selected.id}/research/commit?sha=${encodeURIComponent(sha)}`);
    if (researchDiffSha === sha) {
      researchDiffText = res.diff || '';
      researchDiffLoading = false;
      renderResearchViews();
    }
  } catch (error) {
    researchDiffLoading = false;
    researchDiffText = `Could not load diff: ${error.message}`;
    renderResearchViews();
  }
}
function renderResearchViews() {
  const selected = room();
  const research = selected && !selected.draft ? (selected.research || null) : null;
  const running = Boolean(selected && roomBusy(selected.id));
  const tab = $('inspectorTabResearch');
  if (tab) {
    tab.hidden = !research;
    tab.textContent = research?.runCount ? `Experiments (${research.runCount})` : 'Experiments';
  }
  if (!research && inspectorTab === 'research') {
    syncDiff();
  }
  if (!research || (researchDiffSha && !research.runs?.some(r => r.commit === researchDiffSha))) {
    researchDiffSha = '';
    researchDiffText = '';
    researchDiffLoading = false;
  }
  const strip = $('researchStrip');
  if (strip) {
    renderResearchStrip(strip, research, {
      running,
      onPause: () => controlResearch('pause'),
      onResume: () => controlResearch('resume'),
      onFinalize: openResearchFinalize,
      onOpenDashboard: openResearchDashboard,
    });
  }
  const panel = $('inspectorResearch');
  if (panel) {
    renderResearchInspector(panel, research, {
      running,
      activeDiffSha: researchDiffSha,
      diffText: researchDiffText,
      diffLoading: researchDiffLoading,
      onPause: () => controlResearch('pause'),
      onResume: () => controlResearch('resume'),
      onFinalize: openResearchFinalize,
      onClear: () => controlResearch('clear'),
      onOpenSetup: () => openResearchSetup(''),
      onInspectCommit: inspectResearchCommit,
      onCloseDiff: () => { researchDiffSha = ''; researchDiffText = ''; renderResearchViews(); },
    });
  }
}
$('closeResearchDialog')?.addEventListener('click', () => $('researchDialog').close());
$('cancelResearchDialog')?.addEventListener('click', () => $('researchDialog').close());
$('researchDirLower')?.addEventListener('click', () => setResearchDirection('lower'));
$('researchDirHigher')?.addEventListener('click', () => setResearchDirection('higher'));
$('researchAttachProject')?.addEventListener('click', () => {
  $('researchDialog').close();
  openProjectDialog();
});
$('researchForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  let selected = room();
  if (!selected || selected.archivedAt) return;
  if (freeOnlyEnabled()) { toast('Project research requires a project-capable model.'); return; }
  const submit = $('startResearchSubmit');
  const prevLabel = submit.textContent;
  submit.disabled = true;
  submit.textContent = 'Running baseline…';
  try {
    if (selected.draft) {
      await createFromDraft($('researchObjective').value.trim() || 'Autoresearch');
      selected = room();
    }
    const routed = autoRoute();
    const runtimeId = routed?.runtimeId ?? chatRuntimeId;
    const model = chatModel();
    const effort = chatEffort(resolvedRuntime()?.id);
    const webSearch = webSearchOn() && webSearchTargets().supported.length > 0;
    const payload = {
      objective: $('researchObjective').value.trim(),
      benchmarkCommand: $('researchBenchmark').value.trim(),
      metricName: $('researchMetricName').value.trim() || 'metric',
      metricUnit: $('researchMetricUnit').value.trim(),
      direction: researchDirection,
      checksCommand: $('researchChecks').value.trim(),
      metricPattern: $('researchPattern').value.trim(),
      targetFiles: $('researchTargetFiles').value.trim(),
      maxRuns: $('researchMaxRuns').value ? Number($('researchMaxRuns').value) : 25,
      tokenBudget: $('researchTokenBudget').value ? Number($('researchTokenBudget').value) : null,
      timeoutSec: $('researchTimeout').value ? Number($('researchTimeout').value) : 120,
      runHooks: $('researchRunHooks').checked,
      runtimeId,
      model,
      effort,
      webSearch,
    };
    await request(`/api/conversations/${selected.id}/research`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    $('researchDialog').close();
    render();
    openResearchDashboard();
    toast('Baseline recorded. Autoresearch loop started.');
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    submit.disabled = false;
    submit.textContent = prevLabel;
  }
});
$('closeResearchFinalize')?.addEventListener('click', () => $('researchFinalizeDialog').close());
$('cancelResearchFinalize')?.addEventListener('click', () => $('researchFinalizeDialog').close());
$('researchModeSquash')?.addEventListener('click', () => setResearchFinalizeMode('squash'));
$('researchModeCommits')?.addEventListener('click', () => setResearchFinalizeMode('commits'));
$('researchFinalizeForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const selected = room();
  if (!selected?.research) return;
  const btn = $('confirmResearchFinalize');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Creating branch…';
  try {
    const res = await request(`/api/conversations/${selected.id}/research/finalize`, {
      method: 'POST',
      body: JSON.stringify({
        branchName: $('researchBranchName').value.trim(),
        mode: researchFinalizeMode,
      }),
    });
    $('researchFinalizeDialog').close();
    render();
    toast(`Finalized onto branch ${res.finalized.branch}`);
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});
