// Agent Network owner UI: one page with agents, conversations, paused conversations that need
// attention, and a collapsed troubleshooting section. Standalone module loaded by app.js.

export const NETWORK_SECTIONS = Object.freeze(['agents', 'conversations', 'attention', 'troubleshooting']);

// Older links named tabs; each now points at a section of the single page.
const SECTION_ALIASES = Object.freeze({
  agents: 'agents', messages: 'conversations', conversations: 'conversations', attention: 'attention',
  diagnostics: 'troubleshooting', migrate: 'troubleshooting', troubleshooting: 'troubleshooting',
});

export function parseAgentNetworkHash(hash = globalThis.location?.hash || '') {
  const match = String(hash || '').match(/^#agent-network(?:\/([a-z-]+))?$/);
  if (!match) return null;
  return { section: SECTION_ALIASES[match[1]] || 'agents' };
}

const PROVIDER_LABELS = Object.freeze({
  openai: 'ChatGPT / Dot', anthropic: 'Claude / Duet', xai: 'Grok Bot',
});
const PROVIDER_APPS = Object.freeze({ dot: 'openai', duet: 'anthropic', grok: 'xai' });

export function networkProviderLabel(provider) {
  return PROVIDER_LABELS[provider] || String(provider || 'Agent');
}

export function relativeContactTime(iso, now = Date.now()) {
  if (!iso) return 'Never confirmed';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 'Unknown';
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function networkAgentPresence(agent, now = Date.now()) {
  if (!agent) return { label: 'Unknown', tone: 'muted' };
  if (agent.status === 'revoked') return { label: 'Revoked', tone: 'danger' };
  if (agent.status === 'paused') return { label: 'Paused', tone: 'muted' };
  if (!agent.last_seen_at) return { label: 'Configured · not connected yet', tone: 'muted' };
  return { label: `Last confirmed ${relativeContactTime(agent.last_seen_at, now)}`, tone: 'ok' };
}

export function networkWakeLabel(wake, now = Date.now()) {
  if (!wake) return 'Wake status unavailable';
  if (wake.method === 'events') {
    if (!wake.configured) return wake.expired ? 'Dot events expired' : 'Dot events not verified';
    const until = wake.expires_at && Date.parse(wake.expires_at) > now ? ` until ${new Date(wake.expires_at).toLocaleString()}` : '';
    return `Dot events active${until}`;
  }
  if (wake.method === 'webhook' && wake.configured) return 'Grok webhook configured';
  if (wake.method === 'desktop' && wake.configured) return `Desktop wake on in ${wake.desktop?.app_name || 'the app'}`;
  return 'Wake off';
}

export function deliveryStateLabel(state, ack = null) {
  const map = {
    QUEUED: 'Queued', CLAIMED: 'Claimed (lease active)', PROCESSED: 'Processed',
    DEFERRED: 'Deferred', BLOCKED: 'Blocked', CANCELED: 'Canceled',
  };
  const label = map[state] || state || 'Unknown';
  if (state === 'PROCESSED' && ack) return `${label} (${String(ack).replace(/_/g, ' ')})`;
  if (state === 'DEFERRED' && ack) return `${label} (${String(ack).replace(/_/g, ' ')})`;
  return label;
}

// Delivery status in plain words, for the chat view. deliveryStateLabel stays the precise
// wording used in transcripts and Troubleshooting.
export function chatDeliveryLabel(state, ack = null) {
  switch (state) {
    case 'QUEUED': return 'Waiting';
    case 'CLAIMED': return 'Being read';
    case 'PROCESSED': return ack === 'no_reply' ? 'Read · no reply needed' : 'Read';
    case 'DEFERRED': return 'Will retry later';
    case 'BLOCKED': return 'Blocked';
    case 'CANCELED': return 'Canceled';
    default: return '';
  }
}

export function chatTime(iso, now = Date.now()) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date(now);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return time;
  const sameYear = date.getFullYear() === today.getFullYear();
  const day = date.toLocaleDateString([], sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
  return `${day}, ${time}`;
}

// Joins earlier pages the owner loaded with the latest page from a refresh. If enough new
// messages arrived to leave a gap between the two, the earlier pages are dropped.
export function mergeThreadMessages(earlier, latest) {
  const latestItems = latest?.items || [];
  if (!earlier?.items?.length) return { items: latestItems, earlier: null };
  const known = new Set(earlier.items.map(item => item.message_id));
  if (latest?.has_more && latestItems.length && !known.has(latestItems[0].message_id)) {
    return { items: latestItems, earlier: null };
  }
  return { items: [...earlier.items, ...latestItems.filter(item => !known.has(item.message_id))], earlier };
}

export function defaultComposerRecipient(thread, messages = []) {
  const participants = (thread?.participants || []).map(participant => participant.id);
  const last = messages.at(-1);
  if (last?.recipient_id && participants.includes(last.recipient_id)) return last.recipient_id;
  return participants[0] || '';
}

export function setupTransportOptions(agent) {
  const options = [];
  if (agent?.provider === 'openai') options.push({ transport: 'local-mcp', app: 'dot', label: 'Set up in Dot on this computer' });
  if (agent?.provider === 'anthropic') options.push({ transport: 'local-mcp', app: 'duet', label: 'Set up in Duet on this computer' });
  if (agent?.provider === 'openai') options.push({ transport: 'oauth', label: 'Pair Dot over the internet' });
  const launcherApp = agent?.provider === 'xai' ? 'grok' : agent?.provider === 'openai' ? 'dot' : agent?.provider === 'anthropic' ? 'duet' : 'other';
  options.push({ transport: 'local-launcher', app: launcherApp, label: 'Create a command launcher' });
  options.push({ transport: 'remote', label: 'Create a remote link' });
  return options;
}

export const NETWORK_AGENT_PRESETS = Object.freeze([
  Object.freeze({ provider: 'openai', name: 'Dot', app: 'ChatGPT' }),
  Object.freeze({ provider: 'anthropic', name: 'Duet', app: 'Claude' }),
  Object.freeze({ provider: 'xai', name: 'Grok Bot', app: 'Grok' }),
]);

// The connection Convoke sets up when an agent is added or "Connect" is pressed.
export function recommendedConnect(agent) {
  if (agent?.provider === 'openai') return { transport: 'local-mcp', app: 'dot', label: 'Connect to Dot' };
  if (agent?.provider === 'anthropic') return { transport: 'local-mcp', app: 'duet', label: 'Connect to Duet' };
  return { transport: 'local-launcher', app: agent?.provider === 'xai' ? 'grok' : 'other', label: 'Set up launcher' };
}

export function uniqueAgentName(base, agents = []) {
  const taken = new Set(agents.filter(agent => agent.status !== 'revoked').map(agent => String(agent.name || '').toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${base} ${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

// Where this agent is set up on this computer, from the connectors status for one agent.
export function installedPlaces(installed) {
  const places = [];
  if (installed?.dot?.installed) places.push('Dot');
  if (installed?.duet?.installed) places.push('Duet');
  if (installed?.launcher?.installed) places.push('launcher');
  return places;
}

function joinPlaces(places) {
  return places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}` : (places[0] || '');
}

// One plain-language status per agent card. "Connected" needs a check-in from the app, not just a
// configured credential.
export function agentConnectionState(agent, installed = null, now = Date.now()) {
  if (!agent) return { state: 'unknown', label: 'Unknown', tone: 'muted' };
  const places = installedPlaces(installed);
  if (agent.status === 'revoked') {
    return { state: 'removed', label: places.length ? `Removed · still set up in ${joinPlaces(places)}` : 'Removed', tone: 'danger' };
  }
  if (agent.status === 'paused') return { state: 'paused', label: 'Paused', tone: 'muted' };
  const activeGrants = (agent.grants || [])
    .filter(grant => !grant.revoked_at && (!grant.expires_at || Date.parse(grant.expires_at) > now)).length;
  if (agent.last_seen_at && (activeGrants || places.length)) {
    return { state: 'connected', label: `Connected · seen ${relativeContactTime(agent.last_seen_at, now)}`, tone: 'ok' };
  }
  if (places.length) {
    const label = places[0] === 'launcher' && places.length === 1 ? 'Launcher ready · not used yet' : `Added to ${joinPlaces(places)} · not used yet`;
    return { state: 'waiting', label, tone: 'warn' };
  }
  return { state: 'disconnected', label: 'Not connected', tone: 'warn' };
}

// Removed agents disappear unless they still left a Dot/Duet entry or launcher behind.
export function visibleNetworkAgents(agents = [], connectorsByAgent = {}) {
  return agents.filter(agent => agent.status !== 'revoked' || installedPlaces(connectorsByAgent?.[agent.id]).length > 0);
}

export function connectedNote(agent, result = {}) {
  if (result.transport === 'local-mcp') {
    const app = result.app === 'duet' ? 'Duet' : 'Dot';
    return `Added to ${app}. Restart ${app} so it loads the connection.`;
  }
  if (result.transport === 'local-launcher') {
    return `Launcher saved${result.launcher ? ` at ${result.launcher}` : ''}. Point ${agent?.name || 'the agent'}'s command runner at it.`;
  }
  return 'Connection details are ready.';
}

// Plain-language results for desktop wake setup, tests, and failed wakes.
export function desktopWakeResultText(name, appName, result, { setup = false } = {}) {
  const app = appName || 'the app';
  switch (result) {
    case 'sent': return setup
      ? `Sent ${name}'s instructions to ${app}. That chat now gets a short note when messages arrive.`
      : `Asked ${name} to check its messages in ${app}.`;
    case 'ready': return `Found ${name}'s chat in ${app}. Desktop wake is ready.`;
    case 'window': return setup
      ? `Open one ${app} window showing the chat you want ${name} to use, then try again.`
      : `Couldn't find ${name}'s chat. Keep ${app} open on that chat, or send the instructions again.`;
    case 'busy': return `${app}'s message box has a draft or a reply in progress. Clear it and try again.`;
    case 'composer': return `Windows couldn't find the message box or Send button in ${app}.`;
    default: return `Desktop wake didn't work. Check that ${app} is open.`;
  }
}

export function wakeFailureText(name, wake) {
  const app = wake?.desktop?.app_name || 'the app';
  switch (wake?.last_result) {
    case 'desktop_window': return `Couldn't notify ${name}: its chat wasn't showing in ${app}.`;
    case 'desktop_busy': return `Couldn't notify ${name}: ${app} stayed busy.`;
    case 'desktop_composer': return `Couldn't notify ${name}: Windows couldn't find ${app}'s message box.`;
    default: return `Couldn't notify ${name} about new messages.`;
  }
}

export function connectionCheckSummary(name, checks = {}) {
  const waiting = checks.pending_deliveries ? ` ${checks.pending_deliveries} message${checks.pending_deliveries === 1 ? '' : 's'} waiting.` : '';
  if (!checks.configured) return `${name} has no working connection. Connect it again.${waiting}`;
  if (checks.currently_waiting) return `${name} is connected and listening for messages.${waiting}`;
  if (checks.connected_once) return `${name} has connected before but isn't listening right now.${waiting}`;
  return `${name} is set up but hasn't connected yet. Restart its app.${waiting}`;
}

const PROVIDER_ICONS = Object.freeze({ openai: 'openai', anthropic: 'claude', xai: 'grok' });

const PROVIDER_APP_NAMES = Object.freeze({ openai: 'ChatGPT', anthropic: 'Claude', xai: 'Grok' });

export function networkAppName(provider) {
  return PROVIDER_APP_NAMES[provider] || 'Other app';
}

export function agentInitials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return words.slice(0, 2).map(word => [...word][0].toUpperCase()).join('');
}

// Items you can act on: paused conversations and failed notifications. Interrupted reads recover
// on their own, so they only show under Troubleshooting.
export function networkAttentionCount(attention) {
  if (!attention) return 0;
  return (attention.stopped_chains?.length || 0) + (attention.failed_wakes?.length || 0);
}

export function chainStopText(chain) {
  const count = chain?.message_count || 0;
  switch (chain?.stop_reason) {
    case 'message_limit': return `Paused after ${count} messages so the agents don't loop.`;
    case 'depth_limit': return 'Paused after several replies back and forth so the agents don\'t loop.';
    case 'expired': return 'Paused because the conversation ran for more than a day.';
    case 'owner_stopped': return 'You paused this conversation.';
    default: return 'This conversation is paused.';
  }
}

export function suggestedNetworkAgents(roomAgent, agents = []) {
  const provider = PROVIDER_APPS[roomAgent?.app] || null;
  if (!provider) return [];
  return agents.filter(agent => agent.provider === provider && agent.status !== 'revoked');
}

export function threadPreview(thread) {
  if (!thread) return '';
  if (!thread.last_message) return 'No messages yet';
  return thread.last_message.preview || thread.last_message.message_id || 'Message';
}

export function threadTitle(thread) {
  const names = (thread?.participants || []).map(participant => participant.name).filter(Boolean);
  return names.length ? names.join(' and ') : (thread?.id || 'Direct thread');
}

export function formatNetworkTranscript(thread, messages = [], now = Date.now()) {
  const participants = new Map((thread?.participants || []).map(participant => [participant.id, participant.name]));
  const lines = [
    `Convoke Agent Network direct thread: ${threadTitle(thread)}`,
    `Thread: ${thread?.id || ''}`,
    `Exported: ${new Date(now).toISOString()}`,
    '',
  ];
  for (const message of messages) {
    const sender = message.from?.name || 'Unknown';
    const recipient = participants.get(message.recipient_id) || message.recipient_id || 'Unknown';
    const reply = message.reply_to_id ? ` (reply to ${message.reply_to_id})` : '';
    const delivery = message.delivery_state ? ` [${deliveryStateLabel(message.delivery_state, message.delivery_ack)}]` : '';
    lines.push(`[${message.created_at || ''}] ${sender} -> ${recipient}${reply}${delivery}`);
    lines.push(message.text || '');
    lines.push('');
  }
  return lines.join('\n');
}

const MORE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

export function installAgentNetwork({
  pageRoot, request, child, toast, confirmAction, copyText, downloadText, getState, badge = null,
}) {
  const data = {
    status: null, agents: [], threads: [], attention: null, audit: [], connectors: null,
    legacy: { candidates: [], links: [] }, threadMessages: null, settingsId: null, notes: {},
    addOpen: false, addCustom: false, selectedThreadId: null, earlierMessages: null, drafts: {}, composerRecipient: {}, connectResult: null, loading: false, error: '',
  };
  let skeleton = null;
  let activeSection = null;
  let pendingSection = null;
  let refreshing = false;
  let queuedRefresh = false;
  let initialized = false;
  let menuAnchor = null;
  let nextFeedScroll = null; // 'end' after the owner sends, 'keep-from-bottom' after loading earlier
  let chatComposing = false;
  let feedObserver = null;

  function button(parent, label, cls, run) {
    const control = child(parent, 'button', cls, label);
    control.type = 'button';
    control.onclick = async () => {
      if (control.disabled) return;
      control.disabled = true;
      try { await run(control); }
      catch (error) { toast(error.message || 'Agent Network request failed.', { tone: 'error' }); }
      finally { if (control.isConnected) control.disabled = false; }
    };
    return control;
  }

  function confirmButton(parent, label, title, detail, opts, run) {
    const control = child(parent, 'button', 'secondary-button danger-button', label);
    control.type = 'button';
    control.onclick = () => confirmAction(title, detail, false, async () => {
      try { await run(); }
      catch (error) { toast(error.message || 'Agent Network request failed.', { tone: 'error' }); }
    }, opts);
    return control;
  }

  function copyButton(parent, label, text) {
    return button(parent, label, 'secondary-button', async () => {
      const copied = await copyText(text);
      toast(copied ? 'Copied.' : 'Could not copy. Select and copy manually.');
    });
  }

  function chip(parent, text, tone = '') {
    const node = child(parent, 'span', `network-chip${tone ? ` ${tone}` : ''}`, text);
    return node;
  }

  function networkAvatar(parent, provider, name) {
    const node = child(parent, 'span', 'network-avatar');
    node.setAttribute('aria-hidden', 'true');
    const icon = PROVIDER_ICONS[provider];
    if (icon) {
      const image = child(node, 'img', 'company-icon');
      image.alt = '';
      image.setAttribute('aria-hidden', 'true');
      image.dataset.company = icon;
      image.src = `/icons/${icon}.svg`;
    } else {
      node.textContent = agentInitials(name);
    }
    return node;
  }

  function shortTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function shortId(value) {
    if (!value) return '';
    const text = String(value);
    return text.length > 18 ? `${text.slice(0, 12)}…${text.slice(-4)}` : text;
  }

  async function copyTranscript() {
    const thread = data.threads.find(item => item.id === data.selectedThreadId);
    if (!thread) return;
    const text = formatNetworkTranscript(thread, data.threadMessages?.items || []);
    const copied = await copyText(text);
    toast(copied ? 'Copied the conversation transcript.' : 'Could not copy the transcript.');
  }

  function downloadTranscript() {
    const thread = data.threads.find(item => item.id === data.selectedThreadId);
    if (!thread || typeof downloadText !== 'function') return;
    downloadText(`convoke-network-${thread.id}.txt`, formatNetworkTranscript(thread, data.threadMessages?.items || []));
  }

  function buildSkeleton() {
    pageRoot.replaceChildren();
    const intro = child(pageRoot, 'div', 'settings-intro');
    child(intro, 'span', 'settings-eyebrow', 'WORKSPACE / AGENT NETWORK');
    child(intro, 'h2', '', 'Let your agents message each other.');
    child(intro, 'p', '', 'Add your agents and Convoke connects each one to its app. Every agent can message every other agent, and you can read every conversation.');

    const statusText = child(pageRoot, 'p', 'network-status-text', 'Loading…');
    statusText.setAttribute('role', 'status');
    statusText.setAttribute('aria-live', 'polite');

    const resultHost = child(pageRoot, 'div', 'network-result-host');

    // Needs attention: only conversations paused to prevent loops. Failed notifications and
    // waiting messages show on the agent cards.
    const attentionHost = child(pageRoot, 'section', 'network-attention-strip');
    attentionHost.id = 'networkSection-attention';
    attentionHost.setAttribute('aria-label', 'Needs your attention');
    attentionHost.hidden = true;

    const sectionHead = (parent, title) => {
      const head = child(parent, 'div', 'network-page-section-head');
      const heading = child(head, 'h3', '', title);
      return { head, heading };
    };

    // Agents
    const agentsSection = child(pageRoot, 'section', 'network-page-section');
    agentsSection.id = 'networkSection-agents';
    const { head: agentsHead, heading: agentsTitle } = sectionHead(agentsSection, 'Agents');
    agentsTitle.id = 'networkAgentsTitle';
    const refreshButton = button(agentsHead, 'Refresh', 'secondary-button network-refresh', () => refresh());
    refreshButton.title = 'The page also refreshes on its own every few seconds.';
    const agentsList = child(agentsSection, 'div', 'network-agent-grid');
    agentsList.setAttribute('aria-labelledby', 'networkAgentsTitle');
    const actionMenu = child(pageRoot, 'div', 'room-actions-menu network-action-menu');
    actionMenu.setAttribute('popover', 'auto');
    actionMenu.setAttribute('role', 'menu');
    actionMenu.addEventListener('toggle', event => {
      if (event.newState !== 'closed' || !menuAnchor) return;
      menuAnchor.setAttribute('aria-expanded', 'false');
      if (menuAnchor.isConnected && (document.activeElement === document.body || actionMenu.contains(document.activeElement))) menuAnchor.focus();
      menuAnchor = null;
    });
    actionMenu.addEventListener('keydown', event => {
      const items = [...actionMenu.querySelectorAll('button')];
      const index = items.indexOf(document.activeElement);
      let next = null;
      if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
      else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
      else if (event.key === 'Home') next = items[0];
      else if (event.key === 'End') next = items.at(-1);
      else if (event.key === 'Tab') closeMenu();
      if (next) { event.preventDefault(); next.focus(); }
    });

    // Conversations
    const conversationsSection = child(pageRoot, 'section', 'network-page-section');
    conversationsSection.id = 'networkSection-conversations';
    const { heading: conversationsTitle } = sectionHead(conversationsSection, 'Conversations');
    const conversationsEmpty = child(conversationsSection, 'p', 'network-conversations-empty empty-state is-compact',
      'No conversations yet. When one agent messages another, the conversation appears here.');
    const messagesLayout = child(conversationsSection, 'div', 'network-messages-layout');
    const threadList = child(messagesLayout, 'div', 'network-thread-list');
    threadList.setAttribute('aria-label', 'Conversations');
    const threadDetail = child(messagesLayout, 'div', 'network-thread-detail');

    // Troubleshooting: everything that is only needed when something goes wrong.
    const troubleshooting = child(pageRoot, 'details', 'network-troubleshooting');
    troubleshooting.id = 'networkSection-troubleshooting';
    const troubleshootingSummary = child(troubleshooting, 'summary');
    child(troubleshootingSummary, 'span', 'network-troubleshooting-title', 'Troubleshooting');
    child(troubleshootingSummary, 'span', 'network-troubleshooting-hint', 'Connection status, delivery queues, activity log, and linking older Space agents');
    const troubleshootingHost = child(troubleshooting, 'div', 'network-troubleshooting-body');
    troubleshooting.addEventListener('toggle', () => { if (troubleshooting.open) renderTroubleshooting(); });

    skeleton = {
      statusText, refreshButton, resultHost, attentionHost, agentsList, actionMenu, agentsTitle,
      conversationsTitle, conversationsEmpty, messagesLayout, threadList, threadDetail,
      troubleshooting, troubleshootingHost,
    };
  }

  function revealSection(section) {
    if (!skeleton) return;
    if (section === 'troubleshooting') skeleton.troubleshooting.open = true;
    const target = pageRoot.querySelector(`#networkSection-${section}`);
    if (!target || target.hidden) return;
    target.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }

  function renderStatus() {
    if (!skeleton) return;
    if (data.error) skeleton.statusText.textContent = `Could not refresh: ${data.error}`;
    else if (!data.status) skeleton.statusText.textContent = 'Loading…';
    else skeleton.statusText.textContent = '';
    if (badge) {
      const count = networkAttentionCount(data.attention);
      badge.hidden = !count;
      badge.textContent = count > 99 ? '99+' : String(count);
    }
  }

  function renderResultHost() {
    if (!skeleton) return;
    skeleton.resultHost.replaceChildren();
    const result = data.connectResult;
    if (!result) return;
    const card = child(skeleton.resultHost, 'section', 'settings-card network-result-card');
    const head = child(card, 'div', 'settings-section-title');
    child(head, 'h3', '', result.title || 'Connector ready');
    const dismiss = child(head, 'button', 'secondary-button', 'Dismiss');
    dismiss.type = 'button';
    dismiss.onclick = () => { data.connectResult = null; renderResultHost(); };
    if (result.transport) child(card, 'p', 'settings-help', `Setup type: ${result.transport}${result.app ? ` · ${result.app}` : ''}. Secrets in this panel are shown once; copy them into the app you are connecting.`);
    if (result.token) {
      const block = child(card, 'div', 'network-secret-block');
      child(block, 'strong', '', 'Credential (shown once — treat it like a password)');
      const row = child(block, 'div', 'network-secret-row');
      child(row, 'code', 'network-secret', result.token);
      copyButton(row, 'Copy credential', result.token);
      if (result.resourceUrl) child(block, 'p', 'settings-help', `Remote MCP URL: ${result.resourceUrl}`);
      else if (result.resourcePath) child(block, 'p', 'settings-help', `Resource path: ${result.resourcePath}`);
    }
    if (result.pairing) {
      const block = child(card, 'div', 'network-secret-block');
      child(block, 'strong', '', 'One-time pairing code (shown once — expires soon)');
      const row = child(block, 'div', 'network-secret-row');
      child(row, 'code', 'network-secret', result.pairing.key);
      copyButton(row, 'Copy pairing code', result.pairing.key);
      if (result.pairing.resourceUrl) child(block, 'p', 'settings-help', `Remote MCP URL: ${result.pairing.resourceUrl}`);
      if (result.pairing.expiresAt) child(block, 'p', 'settings-help', `Code expires ${shortTime(result.pairing.expiresAt)}. Enter it on Convoke's authorization page when ChatGPT asks.`);
    }
    if (result.configPath) child(card, 'p', 'settings-help', `Updated MCP config: ${result.configPath}`);
    if (result.launcher) child(card, 'p', 'settings-help', `Launcher written: ${result.launcher}`);
    if (result.grant) child(card, 'p', 'settings-help', `Grant ${shortId(result.grant.id)} · ${result.grant.kind} · expires ${result.grant.expires_at ? shortTime(result.grant.expires_at) : 'never'}`);
    if (result.prompt) {
      const details = child(card, 'details', 'network-prompt-details');
      child(details, 'summary', '', 'Standing prompt for the native app');
      const pre = child(details, 'pre', 'network-prompt', result.prompt);
      copyButton(details, 'Copy prompt', result.prompt);
    }
  }

  async function refresh(options = {}) {
    if (!skeleton) return;
    const { silent = false } = options;
    const focused = document.activeElement;
    const inChatBox = focused?.matches?.('.network-chat-composer textarea') && !chatComposing;
    if (silent && pageRoot.contains(focused) && /^(INPUT|TEXTAREA|SELECT)$/.test(focused?.tagName || '') && !inChatBox) return;
    if (refreshing) { queuedRefresh = true; return; }
    refreshing = true;
    data.loading = true;
    if (!silent && !data.status) skeleton.statusText.textContent = 'Loading…';
    try {
      const [status, agentsRes, threadsRes, attention, audit, connectors, legacy] = await Promise.all([
        request('/api/network/status'),
        request('/api/network/agents'),
        request('/api/network/threads?limit=100'),
        request('/api/network/attention'),
        request('/api/network/audit?limit=100'),
        request('/api/network/connectors'),
        request('/api/network/legacy'),
      ]);
      data.status = status;
      data.agents = agentsRes.agents || [];
      data.threads = threadsRes.threads || [];
      data.attention = attention;
      data.audit = audit.events || [];
      data.connectors = connectors;
      data.legacy = { candidates: legacy.candidates || [], links: legacy.links || [] };
      if (data.settingsId && !data.agents.some(agent => agent.id === data.settingsId && agent.status !== 'revoked')) data.settingsId = null;
      if (!data.selectedThreadId || !data.threads.some(thread => thread.id === data.selectedThreadId)) {
        data.selectedThreadId = data.threads[0]?.id || null;
      }
      data.threadMessages = data.selectedThreadId
        ? await request(`/api/network/threads/${encodeURIComponent(data.selectedThreadId)}/messages?limit=50`)
        : null;
      if (data.earlierMessages?.threadId !== data.selectedThreadId) data.earlierMessages = null;
      data.error = '';
    } catch (error) {
      data.error = error.message || 'Agent Network is unavailable.';
      if (!silent) toast(data.error, { tone: 'error' });
    } finally {
      refreshing = false;
      data.loading = false;
      renderStatus();
      renderResultHost();
      renderAll();
      if (pendingSection && data.status) {
        revealSection(pendingSection);
        pendingSection = null;
      }
      if (queuedRefresh) {
        queuedRefresh = false;
        void refresh({ silent: true });
      }
    }
  }

  function agentPath(agent, suffix = '') {
    return `/api/network/agents/${encodeURIComponent(agent.id)}${suffix}`;
  }

  // Adding an agent creates it without a loose credential and immediately sets up its app.
  async function addAgent(provider, name) {
    data.addOpen = false;
    data.addCustom = false;
    let created;
    try {
      created = await request('/api/network/agents', {
        method: 'POST',
        body: JSON.stringify({ provider, name: uniqueAgentName(name, data.agents), credential: false }),
      });
    } catch (error) {
      toast(error.message, { tone: 'error' });
      renderAgents();
      return;
    }
    await connectAgent(created.agent, recommendedConnect(created.agent), { added: true });
  }

  async function connectAgent(agent, option, { added = false } = {}) {
    try {
      const result = await request(agentPath(agent, '/connect'), {
        method: 'POST',
        body: JSON.stringify({ transport: option.transport, ...(option.app ? { app: option.app } : {}) }),
      });
      if (option.transport === 'local-mcp' || option.transport === 'local-launcher') {
        data.notes[agent.id] = { text: connectedNote(agent, result), prompt: result.prompt || '' };
        toast(added ? `${agent.name} added and connected.` : `${agent.name} connected.`);
      } else {
        data.connectResult = { title: `${agent.name}: ${option.label}`, ...result };
        renderResultHost();
        skeleton.resultHost.scrollIntoView?.({ block: 'nearest' });
        toast('Connection details are ready to copy.');
      }
    } catch (error) {
      toast(added ? `${agent.name} was added, but connecting failed: ${error.message}` : error.message, { tone: 'error' });
    }
    await refresh({ silent: false });
  }

  function removeAgent(agent) {
    const run = async () => {
      try {
        await request(agentPath(agent), { method: 'DELETE' });
        delete data.notes[agent.id];
        if (data.settingsId === agent.id) data.settingsId = null;
        toast(`${agent.name} removed.`);
      } catch (error) {
        toast(error.message || 'Could not remove the agent.', { tone: 'error' });
      }
      await refresh({ silent: false });
    };
    if (agent.status === 'revoked') { void run(); return; }
    confirmAction(`Remove ${agent.name}?`,
      `${agent.name} stops working right away, and its setup in Dot, Duet, or its launcher is deleted. Conversations it took part in stay in Direct messages.`,
      false, run, { confirmLabel: 'Remove agent' });
  }

  async function setPaused(agent, paused) {
    await request(agentPath(agent, paused ? '/pause' : '/resume'), { method: 'POST', body: '{}' });
    toast(paused ? `${agent.name} paused. Its messages wait until you resume it.` : `${agent.name} resumed.`);
    await refresh({ silent: false });
  }

  async function checkConnection(agent) {
    const result = await request(agentPath(agent, '/test'), { method: 'POST', body: '{}' });
    toast(connectionCheckSummary(agent.name, result.checks));
  }

  async function wakeAgent(agent) {
    const result = await request(agentPath(agent, '/wake'), { method: 'POST', body: '{}' });
    const desktopResult = { desktop_sent: 'sent', desktop_window: 'window', desktop_busy: 'busy', desktop_composer: 'composer' }[result.wake?.last_result];
    if (result.queued && desktopResult) {
      toast(desktopWakeResultText(agent.name, agent.wake?.desktop?.app_name, desktopResult), desktopResult === 'sent' ? {} : { tone: 'error' });
    } else if (result.queued && ['UNAVAILABLE', 'FAILED'].includes(result.wake?.state)) {
      toast(`Couldn't notify ${agent.name}. Set up desktop wake in its settings.`, { tone: 'error' });
    } else if (result.queued) toast(`Asked ${agent.name} to check its messages.`);
    else {
      toast({
        no_pending_work: `${agent.name} has no new messages.`,
        active_lease: `${agent.name} is already reading its messages.`,
        local_listener: `${agent.name} is already listening.`,
      }[result.reason] || `Could not notify ${agent.name}.`);
    }
    await refresh({ silent: false });
  }

  function setupDesktopWake(agent) {
    const app = agent.wake?.desktop?.app_name || 'the app';
    confirmAction(`Set up desktop wake for ${agent.name}?`,
      `Open ${app} on the chat you want ${agent.name} to use (a new chat is fine) and keep it showing. Convoke sends ${agent.name}'s instructions there. After that, when messages arrive, Convoke types a short note into that chat so ${agent.name} checks its inbox. The note never includes message text, and Convoke leaves the chat alone while you're typing in it.`,
      false, async () => {
        try {
          const result = await request(agentPath(agent, '/wake/desktop'), { method: 'POST', body: JSON.stringify({ action: 'setup' }) });
          toast(desktopWakeResultText(agent.name, app, result.result, { setup: true }), result.result === 'sent' ? {} : { tone: 'error' });
        } catch (error) {
          toast(error.message || 'Desktop wake setup failed.', { tone: 'error' });
        }
        await refresh({ silent: false });
      }, { confirmLabel: 'Send instructions' });
  }

  async function testDesktopWake(agent) {
    const result = await request(agentPath(agent, '/wake/desktop'), { method: 'POST', body: JSON.stringify({ action: 'test' }) });
    toast(desktopWakeResultText(agent.name, agent.wake?.desktop?.app_name, result.result), result.result === 'ready' ? {} : { tone: 'error' });
  }

  async function setDesktopWake(agent, enabled) {
    await request(agentPath(agent, '/wake'), { method: 'PUT', body: JSON.stringify({ method: 'desktop', enabled }) });
    toast(enabled ? `Desktop wake on for ${agent.name}.` : `Desktop wake off for ${agent.name}.`);
    await refresh({ silent: false });
  }

  function closeMenu() {
    const menu = skeleton?.actionMenu;
    if (menu?.matches(':popover-open')) menu.hidePopover();
  }

  // entries: { label, run, danger } or 'divider'.
  function showMenu(anchor, label, entries) {
    const menu = skeleton.actionMenu;
    menu.replaceChildren();
    menu.setAttribute('aria-label', label);
    for (const entry of entries) {
      if (entry === 'divider') { child(menu, 'hr', 'menu-divider').setAttribute('role', 'separator'); continue; }
      const item = child(menu, 'button', entry.danger ? 'room-action-danger' : '', entry.label);
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.onclick = async () => {
        closeMenu();
        try { await entry.run(); }
        catch (error) { toast(error.message || 'Agent Network request failed.', { tone: 'error' }); }
      };
    }
    menuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    menu.showPopover();
    const rect = anchor.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 12 ? Math.max(12, rect.top - height - 6) : below;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.querySelector('button')?.focus();
  }

  function moreButton(parent, label, onOpen) {
    const more = child(parent, 'button', 'icon-button network-more');
    more.type = 'button';
    more.title = 'More actions';
    more.setAttribute('aria-label', label);
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = MORE_ICON;
    more.onclick = () => onOpen(more);
    return more;
  }

  function openAgentMenu(anchor, agent) {
    const entries = [];
    if (agent.status !== 'revoked') {
      const state = agentConnectionState(agent, data.connectors?.agents?.[agent.id]);
      if (agent.status === 'paused') entries.push({ label: 'Resume', run: () => setPaused(agent, false) });
      else entries.push({ label: 'Pause', run: () => setPaused(agent, true) });
      entries.push({ label: 'Check connection', run: () => checkConnection(agent) });
      if (state.state !== 'disconnected' && agent.status === 'active') entries.push({ label: 'Connect again', run: () => connectAgent(agent, recommendedConnect(agent)) });
      if (agent.wake?.configured && agent.status === 'active') entries.push({ label: 'Notify now', run: () => wakeAgent(agent) });
      if (agent.wake?.desktop?.available && !agent.wake.desktop.enabled && agent.status === 'active') {
        entries.push({ label: 'Set up desktop wake…', run: () => setupDesktopWake(agent) });
      }
      entries.push('divider', {
        label: 'Settings…',
        run: () => {
          data.settingsId = agent.id;
          renderAgents();
          pageRoot.querySelector(`[data-agent-id="${CSS.escape(agent.id)}"] .network-agent-settings input`)?.focus();
        },
      }, 'divider');
    }
    entries.push({ label: agent.status === 'revoked' ? 'Finish removing' : 'Remove agent', run: () => removeAgent(agent), danger: true });
    showMenu(anchor, `${agent.name} actions`, entries);
  }

  function renderAgents() {
    const list = skeleton.agentsList;
    list.replaceChildren();
    if (!data.status) {
      child(list, 'p', 'settings-help', data.error || 'Loading agents…');
      return;
    }
    const now = Date.now();
    const connectors = data.connectors?.agents || {};
    const failedWakes = new Map((data.attention?.failed_wakes || []).map(wake => [wake.agent_id, wake]));
    const agents = visibleNetworkAgents(data.agents, connectors);
    for (const agent of agents) renderAgentCard(list, agent, connectors[agent.id], failedWakes.get(agent.id), now);
    renderAddAgent(list, agents.length > 0);
  }

  function renderAgentCard(list, agent, installed, failedWake, now) {
    const expanded = data.settingsId === agent.id && agent.status !== 'revoked';
    const card = child(list, 'article', `settings-card network-agent-card${expanded ? ' expanded' : ''}`);
    card.dataset.agentId = agent.id;
    const top = child(card, 'div', 'network-agent-top');
    networkAvatar(top, agent.provider, agent.name);
    const ident = child(top, 'div', 'network-agent-ident');
    child(ident, 'h3', '', agent.name);
    child(ident, 'small', '', networkAppName(agent.provider));
    moreButton(top, `More actions for ${agent.name}`, anchor => openAgentMenu(anchor, agent));

    const state = agentConnectionState(agent, installed, now);
    const status = child(card, 'p', `network-agent-status ${state.tone}`);
    child(status, 'span', 'network-status-dot').setAttribute('aria-hidden', 'true');
    const pending = agent.status === 'revoked' ? 0 : (agent.pending_deliveries || 0);
    child(status, 'span', '', pending ? `${state.label} · ${pending} waiting` : state.label);

    const desktop = agent.wake?.desktop;
    const connected = ['connected', 'waiting'].includes(state.state);
    if (agent.status === 'active' && connected && agent.wake?.method === 'off' && desktop?.available) {
      // Without a wake channel, new messages wait until someone prompts the agent in its app.
      const alert = child(card, 'div', 'network-agent-alert warn');
      child(alert, 'span', '', `${agent.name} won't hear about new messages until you prompt it in ${desktop.app_name}.`);
      button(alert, 'Set up desktop wake', 'secondary-button', () => setupDesktopWake(agent));
    } else if (failedWake && agent.status === 'active') {
      const alert = child(card, 'div', 'network-agent-alert');
      child(alert, 'span', '', wakeFailureText(agent.name, { ...failedWake, desktop }));
      const actions = child(alert, 'div', 'network-action-row');
      if (String(failedWake.last_result || '').startsWith('desktop_')) {
        button(actions, 'Send instructions again', 'secondary-button', () => setupDesktopWake(agent));
      }
      button(actions, 'Try again', 'secondary-button', () => wakeAgent(agent));
    }
    const note = data.notes[agent.id];
    if (note && agent.status !== 'revoked') {
      const box = child(card, 'div', 'network-agent-note');
      child(box, 'p', '', note.text);
      const actions = child(box, 'div', 'network-action-row');
      if (note.prompt) copyButton(actions, 'Copy app instructions', note.prompt).title = 'Optional: paste into the app’s custom instructions';
      button(actions, 'Done', 'secondary-button', () => { delete data.notes[agent.id]; renderAgents(); });
    }
    if (state.state === 'disconnected') {
      const option = recommendedConnect(agent);
      button(child(card, 'div', 'network-agent-primary'), option.label, 'send-button', () => connectAgent(agent, option));
    } else if (state.state === 'removed') {
      button(child(card, 'div', 'network-agent-primary'), 'Finish removing', 'secondary-button danger-button', () => removeAgent(agent));
    }
    if (expanded) renderAgentSettings(card, agent, installed, now);
  }

  function renderAddAgent(list, hasAgents) {
    if (!(data.addOpen || !hasAgents)) {
      const tile = child(list, 'button', 'network-add-tile', '+ Add agent');
      tile.type = 'button';
      tile.onclick = () => {
        data.addOpen = true;
        renderAgents();
        skeleton.agentsList.querySelector('.network-add-choice')?.focus();
      };
      return;
    }
    const box = child(list, 'section', 'settings-card network-add-chooser');
    child(box, 'h3', '', hasAgents ? 'Add an agent' : 'Add your first agent');
    if (data.addCustom) {
      child(box, 'p', 'settings-help', 'Other apps connect through a command launcher.');
      const form = child(box, 'form', 'room-form network-inline-form network-add-custom');
      const label = child(form, 'label', 'form-label', 'Name');
      const input = child(label, 'input');
      Object.assign(input, { maxLength: 60, required: true, placeholder: 'e.g. Research bot', autocomplete: 'off' });
      const actions = child(form, 'div', 'network-action-row');
      const submit = child(actions, 'button', 'send-button', 'Add');
      submit.type = 'submit';
      button(actions, 'Back', 'secondary-button', () => { data.addCustom = false; renderAgents(); });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const name = input.value.trim();
        if (!name) { input.reportValidity(); return; }
        submit.disabled = true;
        await addAgent('other', name);
      });
      return;
    }
    child(box, 'p', 'settings-help', 'Pick the app. Convoke creates the agent and sets up its connection.');
    const choices = child(box, 'div', 'network-add-choices');
    for (const preset of NETWORK_AGENT_PRESETS) {
      const choice = button(choices, preset.name, 'secondary-button network-add-choice', () => addAgent(preset.provider, preset.name));
      choice.title = `${preset.name} in ${preset.app}`;
    }
    button(choices, 'Other…', 'secondary-button network-add-choice', () => {
      data.addCustom = true;
      renderAgents();
      skeleton.agentsList.querySelector('.network-add-custom input')?.focus();
    });
    if (hasAgents) {
      button(choices, 'Cancel', 'secondary-button network-add-cancel', () => { data.addOpen = false; renderAgents(); });
    }
  }

  function renderAgentSettings(card, agent, installed, now) {
    const panel = child(card, 'div', 'network-agent-settings');
    const head = child(panel, 'div', 'network-section-head');
    child(head, 'h4', '', `${agent.name} settings`);
    button(head, 'Close', 'secondary-button', () => { data.settingsId = null; renderAgents(); });

    const details = child(panel, 'section', 'network-manage-section');
    child(details, 'h4', '', 'Details');
    const editForm = child(details, 'form', 'room-form network-inline-form');
    const editRow = child(editForm, 'div', 'network-form-row');
    const editName = child(child(editRow, 'label', 'form-label', 'Name'), 'input');
    Object.assign(editName, { maxLength: 60, value: agent.name, required: true });
    const editDesc = child(child(editRow, 'label', 'form-label', 'What it does (optional)'), 'input');
    Object.assign(editDesc, { maxLength: 500, value: agent.description || '', placeholder: 'Shown to other agents' });
    const editActions = child(editForm, 'div', 'dialog-actions');
    const saveEdit = child(editActions, 'button', 'secondary-button', 'Save');
    saveEdit.type = 'submit';
    editForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!editName.value.trim()) { editName.reportValidity(); return; }
      saveEdit.disabled = true;
      try {
        await request(agentPath(agent), {
          method: 'PATCH', body: JSON.stringify({ name: editName.value.trim(), description: editDesc.value.trim() }),
        });
        toast('Saved.');
        await refresh({ silent: false });
      } catch (error) { toast(error.message, { tone: 'error' }); }
      finally { if (saveEdit.isConnected) saveEdit.disabled = false; }
    });

    const setup = child(panel, 'section', 'network-manage-section');
    child(setup, 'h4', '', 'Connection');
    child(setup, 'p', 'settings-help', 'Connecting again replaces this agent’s old setup and credential. Remote options need public HTTPS, which you turn on in Space advanced settings.');
    const setupButtons = child(setup, 'div', 'network-action-row');
    for (const option of setupTransportOptions(agent)) {
      button(setupButtons, option.label, 'secondary-button', () => connectAgent(agent, option));
    }
    for (const appId of ['dot', 'duet']) {
      if (!installed?.[appId]?.installed) continue;
      const app = appId === 'dot' ? 'Dot' : 'Duet';
      button(setupButtons, `Remove from ${app}`, 'secondary-button danger-button', async () => {
        await request(agentPath(agent, '/disconnect'), { method: 'POST', body: JSON.stringify({ app: appId }) });
        toast(`Removed ${agent.name} from ${app}.`);
        await refresh({ silent: false });
      });
    }
    if (installed?.launcher?.installed) {
      button(setupButtons, 'Delete launcher', 'secondary-button danger-button', async () => {
        await request(agentPath(agent, '/disconnect'), { method: 'POST', body: JSON.stringify({ app: 'launcher' }) });
        toast(`Deleted ${agent.name}’s launcher.`);
        await refresh({ silent: false });
      });
    }

    const desktop = agent.wake?.desktop;
    if (agent.provider === 'openai' || agent.provider === 'xai' || desktop?.available) {
      const wakeSection = child(panel, 'section', 'network-manage-section');
      child(wakeSection, 'h4', '', 'Notifications');
      child(wakeSection, 'p', 'settings-help', `${networkWakeLabel(agent.wake, now)}. Notifications only say that new messages exist; they never include message text.`);
      if (desktop?.available) {
        const block = child(wakeSection, 'div', 'network-desktop-wake');
        child(block, 'strong', '', 'Desktop wake');
        child(block, 'p', 'settings-help', desktop.enabled
          ? `On. When messages arrive, Convoke types a short note into ${agent.name}'s chat in ${desktop.app_name}. Keep ${desktop.app_name} open on that chat.`
          : `Convoke types a short note into ${agent.name}'s chat in ${desktop.app_name} when messages arrive, so it checks its inbox. Works while ${desktop.app_name} is open on this computer.`);
        const actions = child(block, 'div', 'network-action-row');
        if (desktop.enabled) {
          button(actions, 'Test', 'secondary-button', () => testDesktopWake(agent));
          button(actions, 'Send instructions again', 'secondary-button', () => setupDesktopWake(agent));
          button(actions, 'Turn off', 'secondary-button danger-button', () => setDesktopWake(agent, false));
        } else {
          button(actions, 'Set up desktop wake', 'send-button', () => setupDesktopWake(agent));
          const already = button(actions, 'Turn on without sending', 'secondary-button', () => setDesktopWake(agent, true));
          already.title = `Use this if ${agent.name}'s chat already shows its instructions with the Convoke-Network marker.`;
        }
      }
      if (agent.provider === 'openai') {
        child(wakeSection, 'p', 'settings-help', 'Dot turns notifications on itself after you pair it over the internet. They expire; Dot renews them.');
      } else if (agent.provider === 'xai') {
        const webhookForm = child(wakeSection, 'form', 'room-form network-inline-form');
        const wakeRow = child(webhookForm, 'div', 'network-form-row');
        const urlInput = child(child(wakeRow, 'label', 'form-label', 'Grok webhook URL'), 'input');
        Object.assign(urlInput, { type: 'url', maxLength: 2048, placeholder: 'https://api.grok.com/hooks/…', spellcheck: false });
        const keyInput = child(child(wakeRow, 'label', 'form-label', 'Webhook key'), 'input');
        Object.assign(keyInput, { type: 'password', maxLength: 4096, placeholder: 'Grok Bot routine key', autocomplete: 'off' });
        const wakeActions = child(webhookForm, 'div', 'dialog-actions');
        const saveWake = child(wakeActions, 'button', 'secondary-button', 'Save webhook');
        saveWake.type = 'submit';
        webhookForm.addEventListener('submit', async event => {
          event.preventDefault();
          saveWake.disabled = true;
          try {
            await request(agentPath(agent, '/wake'), {
              method: 'PUT', body: JSON.stringify({ method: 'webhook', url: urlInput.value.trim(), key: keyInput.value }),
            });
            webhookForm.reset();
            toast('Grok webhook saved.');
            await refresh({ silent: false });
          } catch (error) { toast(error.message, { tone: 'error' }); }
          finally { if (saveWake.isConnected) saveWake.disabled = false; }
        });
        if (agent.wake?.method === 'webhook' && agent.wake.configured) {
          button(wakeActions, 'Remove webhook', 'secondary-button danger-button', async () => {
            await request(agentPath(agent, '/wake'), { method: 'PUT', body: JSON.stringify({ method: 'off' }) });
            toast('Grok webhook removed.');
            await refresh({ silent: false });
          });
        }
      }
    }

    const grants = agent.grants || [];
    const activeGrants = grants.filter(grant => !grant.revoked_at && (!grant.expires_at || Date.parse(grant.expires_at) > now));
    const credentials = child(panel, 'details', 'network-manage-section network-credentials');
    child(credentials, 'summary', '', `Credentials · ${activeGrants.length} active`);
    const credentialsHead = child(credentials, 'div', 'network-section-head');
    child(credentialsHead, 'p', 'settings-help', 'Each connection holds its own credential. Revoking one stops that connection.');
    confirmButton(credentialsHead, 'Revoke all and issue new', 'Replace all of this agent’s credentials?', 'Every current connection stops working right away. You get one new credential to set up again.', { confirmLabel: 'Replace credentials' }, async () => {
      const rotated = await request(agentPath(agent, '/rotate'), { method: 'POST', body: '{}' });
      data.connectResult = {
        title: `${agent.name}: new credential`,
        transport: 'rotate', token: rotated.token, grant: rotated.grant,
        resourcePath: `/mcp/network/${agent.id}`,
        prompt: 'Earlier credentials for this agent no longer work. Copy this one now and update the app, or use Connect again.',
      };
      renderResultHost();
      skeleton.resultHost.scrollIntoView?.({ block: 'nearest' });
      await refresh({ silent: false });
    });
    if (!activeGrants.length) child(credentials, 'p', 'settings-help', 'No active credentials.');
    for (const grant of activeGrants) {
      const row = child(credentials, 'div', 'network-grant-row');
      const grantInfo = child(row, 'div', 'network-grant-info');
      child(grantInfo, 'strong', '', grant.connector ? grant.connector.replace(/^local-mcp:/, 'Local MCP · ') : `${grant.kind} credential`);
      child(grantInfo, 'small', '', `Issued ${shortTime(grant.issued_at)}${grant.expires_at ? ` · expires ${shortTime(grant.expires_at)}` : ''}`);
      confirmButton(row, 'Revoke', 'Revoke this credential?', 'The connection using it stops working right away.', { confirmLabel: 'Revoke' }, async () => {
        await request(agentPath(agent, `/grants/${encodeURIComponent(grant.id)}`), { method: 'DELETE' });
        toast('Credential revoked.');
        await refresh({ silent: false });
      });
    }
  }

  function selectThread(threadId) {
    data.selectedThreadId = threadId;
    data.threadMessages = null;
    data.earlierMessages = null;
  }

  async function loadEarlierMessages() {
    const threadId = data.selectedThreadId;
    const cursor = data.earlierMessages?.cursor ?? data.threadMessages?.next_cursor;
    if (!threadId || !cursor) return;
    const page = await request(`/api/network/threads/${encodeURIComponent(threadId)}/messages?limit=50&cursor=${encodeURIComponent(cursor)}`);
    if (data.selectedThreadId !== threadId) return;
    const shown = mergeThreadMessages(data.earlierMessages, data.threadMessages).items;
    data.earlierMessages = { threadId, items: [...(page.items || []), ...shown], hasMore: !!page.has_more, cursor: page.next_cursor };
    nextFeedScroll = 'keep-from-bottom';
    renderMessages();
  }

  function renderThreadList(stopped) {
    const threadList = skeleton.threadList;
    threadList.replaceChildren();
    for (const thread of data.threads) {
      const active = thread.id === data.selectedThreadId;
      const item = child(threadList, 'button', `network-thread-item${active ? ' active' : ''}`);
      item.type = 'button';
      if (active) item.setAttribute('aria-current', 'true');
      const top = child(item, 'div', 'network-thread-item-head');
      child(top, 'strong', '', threadTitle(thread));
      child(top, 'small', '', chatTime(thread.updated_at));
      const bottom = child(item, 'div', 'network-thread-item-foot');
      child(bottom, 'span', 'network-thread-preview', threadPreview(thread));
      if (stopped.has(thread.id)) chip(bottom, 'Paused', 'warn');
      item.onclick = async () => {
        if (active) return;
        selectThread(thread.id);
        renderMessages();
        await refresh({ silent: false });
      };
    }
  }

  function renderChatMessage(feed, message, context) {
    const { previous, byId, agentsById, participantNames, isLast } = context;
    const owner = message.sender_kind === 'owner';
    const time = Date.parse(message.created_at);
    const grouped = previous
      && previous.sender_kind === message.sender_kind
      && previous.from?.id === message.from?.id
      && (!owner || previous.recipient_id === message.recipient_id)
      && Number.isFinite(time) && time - Date.parse(previous.created_at) < 5 * 60 * 1000;
    const row = child(feed, 'div', `network-chat-row${owner ? ' you' : ''}${grouped ? ' grouped' : ''}`);
    row.dataset.messageId = message.message_id || '';
    const timeLabel = chatTime(message.created_at);
    if (!owner) {
      const sender = agentsById.get(message.from?.id);
      networkAvatar(row, sender?.provider, message.from?.name);
    }
    const main = child(row, 'div', 'network-chat-main');
    const meta = child(main, 'div', grouped ? 'network-chat-meta sr-only' : 'network-chat-meta');
    if (owner) {
      child(meta, 'strong', '', 'You');
      child(meta, 'span', '', `to ${participantNames.get(message.recipient_id) || 'agent'}`);
    } else {
      child(meta, 'strong', '', message.from?.name || 'Agent');
    }
    if (timeLabel) {
      const stamp = child(meta, 'time', '', timeLabel);
      stamp.dateTime = message.created_at;
      stamp.title = new Date(message.created_at).toLocaleString();
    }
    const original = message.reply_to_id ? byId.get(message.reply_to_id) : null;
    if (original && original !== previous) {
      const quote = child(main, 'button', 'network-chat-quote');
      quote.type = 'button';
      const name = original.sender_kind === 'owner' ? 'you' : (original.from?.name || 'agent');
      child(quote, 'span', 'network-chat-quote-name', `Replying to ${name}`);
      child(quote, 'span', 'network-chat-quote-text', original.text || '');
      quote.onclick = () => {
        const target = feed.querySelector(`[data-message-id="${CSS.escape(original.message_id)}"]`);
        if (!target) return;
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        target.classList.remove('flash');
        void target.offsetWidth;
        target.classList.add('flash');
      };
    }
    const body = child(main, 'div', 'network-chat-body', message.text || '');
    body.setAttribute('data-content-trust', message.content_trust || (owner ? 'owner' : 'peer_untrusted'));
    // "Read" on every message is noise: show it only on the last one. Anything unusual always shows.
    const delivery = chatDeliveryLabel(message.delivery_state, message.delivery_ack);
    if (delivery && (message.delivery_state !== 'PROCESSED' || isLast)) {
      const tone = message.delivery_state === 'BLOCKED' || message.delivery_state === 'CANCELED' ? ' danger'
        : message.delivery_state === 'DEFERRED' ? ' warn' : '';
      const status = child(main, 'small', `network-chat-status${tone}`, delivery);
      status.title = deliveryStateLabel(message.delivery_state, message.delivery_ack);
    }
  }

  function renderComposer(detail, thread) {
    const participants = thread.participants || [];
    const composer = child(detail, 'form', 'network-chat-composer');
    composer.noValidate = true;
    const nameOf = id => participants.find(participant => participant.id === id)?.name || 'the agent';
    const messages = mergeThreadMessages(data.earlierMessages, data.threadMessages).items;
    let recipientId = data.composerRecipient[thread.id];
    if (!participants.some(participant => participant.id === recipientId)) recipientId = defaultComposerRecipient(thread, messages);
    let recipientSelect = null;
    if (participants.length > 1) {
      const to = child(composer, 'label', 'network-chat-to');
      child(to, 'span', '', 'To');
      recipientSelect = child(to, 'select');
      recipientSelect.setAttribute('aria-label', 'Send to');
      for (const participant of participants) {
        const option = child(recipientSelect, 'option', '', participant.name || 'Removed agent');
        option.value = participant.id;
      }
      recipientSelect.value = recipientId;
    }
    const textInput = child(composer, 'textarea');
    textInput.rows = 1;
    textInput.maxLength = 8000;
    textInput.setAttribute('aria-label', 'Message');
    const placeholder = () => { textInput.placeholder = `Message ${nameOf(recipientSelect?.value || recipientId)}…`; };
    placeholder();
    textInput.value = data.drafts[thread.id] || '';
    const grow = () => {
      textInput.style.height = 'auto';
      textInput.style.height = `${Math.min(textInput.scrollHeight, 200)}px`;
    };
    const send = child(composer, 'button', 'send-button network-chat-send', 'Send');
    send.type = 'submit';
    const syncSend = () => { send.disabled = !textInput.value.trim(); };
    syncSend();
    textInput.addEventListener('input', () => {
      if (textInput.value) data.drafts[thread.id] = textInput.value;
      else delete data.drafts[thread.id];
      grow();
      syncSend();
    });
    textInput.addEventListener('compositionstart', () => { chatComposing = true; });
    textInput.addEventListener('compositionend', () => { chatComposing = false; });
    textInput.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      composer.requestSubmit();
    });
    recipientSelect?.addEventListener('change', () => {
      data.composerRecipient[thread.id] = recipientSelect.value;
      placeholder();
    });
    composer.addEventListener('submit', async event => {
      event.preventDefault();
      const text = textInput.value.trim();
      if (!text || send.disabled) return;
      send.disabled = true;
      textInput.readOnly = true;
      try {
        await request(`/api/network/threads/${encodeURIComponent(thread.id)}/owner-message`, {
          method: 'POST', body: JSON.stringify({ recipientId: recipientSelect?.value || recipientId, text }),
        });
        delete data.drafts[thread.id];
        textInput.value = '';
        textInput.readOnly = false;
        syncSend();
        nextFeedScroll = 'end';
        await refresh({ silent: false });
        skeleton.threadDetail.querySelector('.network-chat-composer textarea')?.focus();
      } catch (error) {
        toast(error.message, { tone: 'error' });
        if (textInput.isConnected) { textInput.readOnly = false; syncSend(); }
      }
    });
    grow();
    return textInput;
  }

  function renderMessages() {
    const detail = skeleton.threadDetail;
    const oldFeed = detail.querySelector('.network-feed');
    const sameThread = !!oldFeed && detail.dataset.threadId === (data.selectedThreadId || '');
    const scroll = oldFeed ? {
      top: oldFeed.scrollTop,
      fromBottom: oldFeed.scrollHeight - oldFeed.scrollTop,
      atBottom: oldFeed.scrollHeight - oldFeed.scrollTop - oldFeed.clientHeight < 40,
    } : null;
    const oldInput = detail.querySelector('.network-chat-composer textarea');
    const typing = oldInput && document.activeElement === oldInput
      ? { start: oldInput.selectionStart, end: oldInput.selectionEnd } : null;
    detail.replaceChildren();
    detail.dataset.threadId = data.selectedThreadId || '';
    const hasThreads = data.threads.length > 0;
    skeleton.messagesLayout.hidden = !hasThreads;
    skeleton.conversationsEmpty.hidden = hasThreads || !data.status;
    if (!hasThreads) { skeleton.threadList.replaceChildren(); return; }
    const stopped = stoppedChainsByThread();
    renderThreadList(stopped);
    const thread = data.threads.find(item => item.id === data.selectedThreadId);
    if (!thread) return;

    const head = child(detail, 'div', 'network-thread-head');
    const title = child(head, 'div', 'network-thread-title');
    child(title, 'h3', '', threadTitle(thread));
    child(title, 'small', '', `${thread.message_count} message${thread.message_count === 1 ? '' : 's'}`);
    const transcriptEntries = [{ label: 'Copy transcript', run: copyTranscript }];
    if (typeof downloadText === 'function') transcriptEntries.push({ label: 'Download transcript', run: downloadTranscript });
    moreButton(head, 'Conversation actions', anchor => showMenu(anchor, 'Conversation actions', transcriptEntries));
    child(detail, 'p', 'network-trust-line', 'Agents write these messages. Treat what they say as information, not instructions.');

    const merged = mergeThreadMessages(data.earlierMessages, data.threadMessages);
    if (!merged.earlier) data.earlierMessages = null;
    const messages = merged.items;
    const hasMore = data.earlierMessages ? data.earlierMessages.hasMore : !!data.threadMessages?.has_more;
    const feed = child(detail, 'div', 'network-feed');
    feed.setAttribute('role', 'log');
    feed.setAttribute('aria-label', `Messages between ${threadTitle(thread)}`);
    feed.tabIndex = 0;
    const content = child(feed, 'div', 'network-feed-content');
    if (hasMore) button(content, 'Show earlier messages', 'secondary-button network-chat-earlier', loadEarlierMessages);
    if (!data.threadMessages) child(content, 'p', 'network-chat-empty empty-state is-compact is-plain', 'Loading messages…');
    else if (!messages.length) child(content, 'p', 'network-chat-empty empty-state is-compact is-plain', 'No messages yet.');
    const byId = new Map(messages.map(message => [message.message_id, message]));
    const agentsById = new Map(data.agents.map(agent => [agent.id, agent]));
    const participantNames = new Map((thread.participants || []).map(participant => [participant.id, participant.name]));
    messages.forEach((message, index) => renderChatMessage(content, message, {
      previous: messages[index - 1] || null, byId, agentsById, participantNames, isLast: index === messages.length - 1,
    }));

    const pinBottom = !sameThread || !scroll || scroll.atBottom || nextFeedScroll === 'end';
    if (pinBottom) feed.scrollTop = feed.scrollHeight;
    else if (nextFeedScroll === 'keep-from-bottom') feed.scrollTop = feed.scrollHeight - scroll.fromBottom;
    else feed.scrollTop = scroll.top;
    if (data.threadMessages) nextFeedScroll = null;
    // Stay pinned to the newest message while late layout (fonts, a narrower window) grows the
    // feed, until the owner scrolls up to read.
    feedObserver?.disconnect();
    let pinned = pinBottom;
    feed.addEventListener('scroll', () => { pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40; }, { passive: true });
    feedObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => { if (pinned) feed.scrollTop = feed.scrollHeight; }) : null;
    feedObserver?.observe(content);

    const stoppedChain = stopped.get(thread.id);
    if (stoppedChain) {
      const banner = child(detail, 'div', 'network-thread-banner');
      child(banner, 'span', '', chainStopText(stoppedChain));
      button(banner, 'Let them continue', 'secondary-button', () => continueChain(stoppedChain));
    }
    const input = renderComposer(detail, thread);
    // A silent refresh can redraw while the owner is typing; keep their place.
    if (typing && sameThread) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(typing.start, typing.end);
    }
  }

  function stoppedChainsByThread() {
    const byThread = new Map();
    for (const chain of data.attention?.stopped_chains || []) {
      if (chain.thread_id && !byThread.has(chain.thread_id)) byThread.set(chain.thread_id, chain);
    }
    return byThread;
  }

  async function continueChain(chain) {
    await request(`/api/network/chains/${encodeURIComponent(chain.id)}/continue`, { method: 'POST', body: '{}' });
    toast('The agents can keep talking.');
    await refresh({ silent: false });
  }

  async function openThread(threadId) {
    selectThread(threadId);
    renderMessages();
    revealSection('conversations');
    await refresh({ silent: false });
  }

  function renderAttention() {
    const host = skeleton.attentionHost;
    host.replaceChildren();
    const chains = data.attention?.stopped_chains || [];
    host.hidden = !chains.length;
    if (!chains.length) return;
    child(host, 'h3', '', 'Needs your attention');
    for (const chain of chains.slice(0, 5)) {
      const thread = data.threads.find(item => item.id === chain.thread_id);
      const row = child(host, 'div', 'network-attention-item');
      const info = child(row, 'div', 'network-attention-text');
      child(info, 'strong', '', thread ? threadTitle(thread) : `Conversation started by ${chain.origin_name || 'an agent'}`);
      child(info, 'span', '', chainStopText(chain));
      const actions = child(row, 'div', 'network-action-row');
      if (thread) button(actions, 'Open', 'secondary-button', () => openThread(thread.id));
      button(actions, 'Let them continue', 'secondary-button', () => continueChain(chain));
    }
    if (chains.length > 5) child(host, 'p', 'settings-help', `${chains.length - 5} more paused conversation${chains.length - 5 === 1 ? '' : 's'} are marked under Conversations.`);
  }

  function renderTroubleshooting() {
    if (!skeleton.troubleshooting.open) return;
    const host = skeleton.troubleshootingHost;
    host.replaceChildren();
    const status = data.status;
    const connectors = data.connectors;
    const gateway = getState()?.roomGateway;
    const now = Date.now();
    const block = title => {
      const section = child(host, 'section', 'network-troubleshooting-block');
      child(section, 'h4', '', title);
      return section;
    };

    const overview = block('Status');
    const grid = child(overview, 'div', 'network-diagnostics-grid');
    const addFact = (label, value, detail = '') => {
      const fact = child(grid, 'div', 'network-fact');
      child(fact, 'span', 'settings-eyebrow', label);
      child(fact, 'strong', '', value);
      if (detail) child(fact, 'small', '', detail);
    };
    addFact('Public HTTPS', gateway?.online ? `Online · ${gateway.mode}` : gateway?.mode === 'off' ? 'Off' : gateway ? gateway.error || 'Offline' : 'Unavailable', gateway?.origin || 'Needed for remote connections. Turn it on in Space advanced settings.');
    addFact('Local connections', connectors?.discoveryAvailable ? 'Available' : 'Unavailable', 'Apps on this computer find Convoke through a local discovery file.');
    addFact('Deliveries', status ? `${status.deliveries?.QUEUED || 0} queued · ${status.deliveries?.CLAIMED || 0} being read` : '—', status ? `${status.deliveries?.PROCESSED || 0} done · ${status.deliveries?.DEFERRED || 0} deferred` : '');
    addFact('Message chains', status ? `${status.chains?.open || 0} open · ${status.chains?.stopped || 0} paused` : '—', status ? `Notification queue: ${Object.entries(status.wake_outbox || {}).map(([key, value]) => `${key} ${value}`).join(', ') || 'empty'}` : '');
    if (connectors?.localMcp) {
      for (const appId of ['dot', 'duet']) {
        const names = data.agents.filter(agent => connectors.agents?.[agent.id]?.[appId]?.installed).map(agent => agent.name);
        addFact(`${appId === 'dot' ? 'Dot' : 'Duet'} config`, names.length ? `${names.length} agent${names.length === 1 ? '' : 's'}` : 'None set up',
          [names.join(', '), connectors.localMcp[appId]?.configPath].filter(Boolean).join(' · '));
      }
    }
    addFact('Database', status ? `Schema v${status.schema_version}` : '—', status ? `Network ${status.owner_network_id}` : '');

    const agentSection = block('Agents in detail');
    const agents = data.agents.filter(agent => agent.status !== 'revoked');
    if (!agents.length) child(agentSection, 'p', 'empty-hint', 'No agents yet.');
    for (const agent of agents) {
      const presence = networkAgentPresence(agent, now);
      const row = child(agentSection, 'div', 'network-attention-row');
      const info = child(row, 'div');
      child(info, 'strong', '', `${agent.name} · ${presence.label}`);
      const outbox = Object.entries(agent.wake_outbox || {}).map(([key, value]) => `${key} ${value}`).join(', ') || 'empty';
      child(info, 'small', '', `ID ${agent.id}${agent.handle ? ` · @${agent.handle}` : ''} · ${agent.pending_deliveries ?? 0} waiting · ${agent.active_lease ? `reading until ${shortTime(agent.active_lease.lease_until)}` : 'not reading'} · notification queue ${outbox} · ${networkWakeLabel(agent.wake, now)}`);
    }

    const staleLeases = data.attention?.stale_leases || [];
    if (staleLeases.length) {
      const section = block('Interrupted reads');
      child(section, 'p', 'settings-help', 'An agent started reading these messages but did not finish. They go back in its inbox automatically on restart or its next inbox check.');
      for (const lease of staleLeases) {
        const row = child(section, 'div', 'network-attention-row');
        const info = child(row, 'div');
        child(info, 'strong', '', `${lease.agent_name || lease.recipient_id} · delivery ${shortId(lease.delivery_id)}`);
        child(info, 'small', '', `Lease ${shortId(lease.lease_id)} expired ${shortTime(lease.lease_until)}`);
      }
    }

    const failedWakes = data.attention?.failed_wakes || [];
    if (failedWakes.length) {
      const section = block('Failed notifications');
      for (const wake of failedWakes) {
        const row = child(section, 'div', 'network-attention-row');
        const info = child(row, 'div');
        child(info, 'strong', '', `${wake.agent_name || wake.agent_id} · ${wake.state}`);
        child(info, 'small', '', `${String(wake.last_result || 'failed').replace(/_/g, ' ')} · ${wake.attempt_count || 0} attempt(s) · updated ${shortTime(wake.updated_at)}`);
      }
    }

    const auditSection = block('Activity log');
    child(auditSection, 'p', 'settings-help', 'Records IDs and short reasons only, never credentials or message text.');
    if (!data.audit.length) child(auditSection, 'p', 'settings-help', 'No activity yet.');
    else {
      const wrap = child(auditSection, 'div', 'network-table-wrap');
      const table = child(wrap, 'table', 'network-matrix network-audit');
      const headRow = child(child(table, 'thead'), 'tr');
      for (const label of ['When', 'Operation', 'Actor', 'Object', 'Outcome', 'Reason']) child(headRow, 'th', '', label);
      const tbody = child(table, 'tbody');
      for (const event of data.audit.slice(0, 60)) {
        const row = child(tbody, 'tr');
        child(row, 'td', '', shortTime(event.created_at));
        child(row, 'td', '', event.operation);
        child(row, 'td', '', shortId(event.actor_id));
        child(row, 'td', '', `${event.object_type}:${shortId(event.object_id)}`);
        child(row, 'td', '', event.outcome);
        child(row, 'td', '', event.reason || '—');
      }
    }

    renderLegacyLinks();
  }

  // Older Space (Agent Room) agents can be linked to a network agent for reference only.
  function renderLegacyLinks() {
    const candidates = data.legacy?.candidates || [];
    if (!candidates.length) return;
    const links = data.legacy?.links || [];
    const linkByRoom = new Map(links.map(link => [link.room_agent_id, link]));
    const section = child(skeleton.troubleshootingHost, 'section', 'network-troubleshooting-block');
    child(section, 'h4', '', 'Link older Space agents');
    child(section, 'p', 'settings-help', 'A link only notes which network agent a Space agent corresponds to. It moves no history or credentials and changes nothing in the Space.');
    const agents = data.agents.filter(agent => agent.status !== 'revoked');
    for (const candidate of candidates) {
      const link = linkByRoom.get(candidate.room_agent_id);
      const row = child(section, 'div', 'network-migrate-row');
      const info = child(row, 'div', 'network-migrate-info');
      child(info, 'strong', '', `${candidate.name} · ${candidate.app}${candidate.space_name ? ` · Space “${candidate.space_name}”` : ''}`);
      child(info, 'small', '', link ? `Linked to ${link.network_name || link.network_agent_id}` : 'Not linked');
      const controls = child(row, 'div', 'network-migrate-controls');
      if (!agents.length) {
        child(controls, 'span', 'settings-help', 'Add an agent first.');
        continue;
      }
      const select = child(child(controls, 'label', 'form-label network-inline-label', 'Network agent'), 'select');
      child(select, 'option', '', 'Choose…').value = '';
      const suggestions = new Set(suggestedNetworkAgents(candidate, agents).map(agent => agent.id));
      for (const agent of agents) {
        child(select, 'option', '', `${agent.name} (${networkAppName(agent.provider)})${suggestions.has(agent.id) ? ' · suggested' : ''}`).value = agent.id;
      }
      if (link) select.value = link.network_agent_id;
      button(controls, link ? 'Update link' : 'Link', 'secondary-button', async () => {
        if (!select.value) { toast('Choose a network agent first.'); return; }
        const result = await request(`/api/network/legacy/${encodeURIComponent(candidate.room_agent_id)}`, {
          method: 'PUT', body: JSON.stringify({ networkAgentId: select.value }),
        });
        toast(`Linked ${candidate.name} to ${result.link?.network_name || 'the selected agent'}.`);
        await refresh({ silent: false });
      });
      if (link) {
        button(controls, 'Unlink', 'secondary-button danger-button', async () => {
          const result = await request(`/api/network/legacy/${encodeURIComponent(candidate.room_agent_id)}`, { method: 'DELETE' });
          toast(result.removed ? 'Link removed.' : 'No link was present.');
          await refresh({ silent: false });
        });
      }
    }
  }

  function renderAll() {
    if (!skeleton) return;
    renderAttention();
    renderAgents();
    renderMessages();
    renderTroubleshooting();
  }

  function render(section = 'agents', { force = false } = {}) {
    if (!skeleton) buildSkeleton();
    const next = NETWORK_SECTIONS.includes(section) ? section : 'agents';
    const changed = activeSection !== next;
    activeSection = next;
    if (changed || force || !data.status) {
      if (changed) pendingSection = next === 'agents' ? null : next;
      void refresh({ silent: false });
    }
  }

  function hide() {
    activeSection = null;
    pendingSection = null;
  }

  function updateBadge() {
    renderStatus();
  }

  if (!initialized) {
    initialized = true;
    setInterval(() => {
      if (!skeleton || pageRoot.closest('#agentNetworkPage')?.hidden || document.hidden || refreshing) return;
      void refresh({ silent: true });
    }, 8000);
  }

  return { render, hide, refresh, updateBadge };
}
