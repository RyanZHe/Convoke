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

export function connectionCheckSummary(name, checks = {}) {
  const waiting = checks.pending_deliveries ? ` ${checks.pending_deliveries} message${checks.pending_deliveries === 1 ? '' : 's'} waiting.` : '';
  if (!checks.configured) return `${name} has no working connection. Connect it again.${waiting}`;
  if (checks.currently_waiting) return `${name} is connected and listening for messages.${waiting}`;
  if (checks.connected_once) return `${name} has connected before but isn't listening right now.${waiting}`;
  return `${name} is set up but hasn't connected yet. Restart its app.${waiting}`;
}

const PROVIDER_TONES = Object.freeze({ openai: 'tone-1', anthropic: 'tone-2', xai: 'tone-3' });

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
    addOpen: false, addCustom: false, selectedThreadId: null, connectResult: null, loading: false, error: '',
  };
  let skeleton = null;
  let activeSection = null;
  let pendingSection = null;
  let refreshing = false;
  let queuedRefresh = false;
  let initialized = false;
  let menuAnchor = null;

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
    const agentMenu = child(pageRoot, 'div', 'room-actions-menu network-agent-menu');
    agentMenu.setAttribute('popover', 'auto');
    agentMenu.setAttribute('role', 'menu');
    agentMenu.addEventListener('toggle', event => {
      if (event.newState !== 'closed' || !menuAnchor) return;
      menuAnchor.setAttribute('aria-expanded', 'false');
      if (menuAnchor.isConnected && (document.activeElement === document.body || agentMenu.contains(document.activeElement))) menuAnchor.focus();
      menuAnchor = null;
    });
    agentMenu.addEventListener('keydown', event => {
      const items = [...agentMenu.querySelectorAll('button')];
      const index = items.indexOf(document.activeElement);
      let next = null;
      if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
      else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
      else if (event.key === 'Home') next = items[0];
      else if (event.key === 'End') next = items.at(-1);
      else if (event.key === 'Tab') closeAgentMenu();
      if (next) { event.preventDefault(); next.focus(); }
    });

    // Conversations
    const conversationsSection = child(pageRoot, 'section', 'network-page-section');
    conversationsSection.id = 'networkSection-conversations';
    const { heading: conversationsTitle } = sectionHead(conversationsSection, 'Conversations');
    const conversationsEmpty = child(conversationsSection, 'p', 'settings-help network-conversations-empty',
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
      statusText, refreshButton, resultHost, attentionHost, agentsList, agentMenu, agentsTitle,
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
    if (silent && pageRoot.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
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
    if (result.queued) toast(`Asked ${agent.name} to check its messages.`);
    else {
      toast({
        no_pending_work: `${agent.name} has no new messages.`,
        active_lease: `${agent.name} is already reading its messages.`,
        local_listener: `${agent.name} is already listening.`,
      }[result.reason] || `Could not notify ${agent.name}.`);
    }
    await refresh({ silent: false });
  }

  function closeAgentMenu() {
    const menu = skeleton?.agentMenu;
    if (menu?.matches(':popover-open')) menu.hidePopover();
  }

  function openAgentMenu(anchor, agent) {
    const menu = skeleton.agentMenu;
    menu.replaceChildren();
    menu.setAttribute('aria-label', `${agent.name} actions`);
    const item = (label, run, cls = '') => {
      const entry = child(menu, 'button', cls, label);
      entry.type = 'button';
      entry.setAttribute('role', 'menuitem');
      entry.tabIndex = -1;
      entry.onclick = async () => {
        closeAgentMenu();
        try { await run(); }
        catch (error) { toast(error.message || 'Agent Network request failed.', { tone: 'error' }); }
      };
    };
    const divider = () => child(menu, 'hr', 'menu-divider').setAttribute('role', 'separator');
    if (agent.status !== 'revoked') {
      const state = agentConnectionState(agent, data.connectors?.agents?.[agent.id]);
      if (agent.status === 'paused') item('Resume', () => setPaused(agent, false));
      else item('Pause', () => setPaused(agent, true));
      item('Check connection', () => checkConnection(agent));
      if (state.state !== 'disconnected' && agent.status === 'active') item('Connect again', () => connectAgent(agent, recommendedConnect(agent)));
      if (agent.wake?.configured && agent.status === 'active') item('Notify now', () => wakeAgent(agent));
      divider();
      item('Settings…', () => {
        data.settingsId = agent.id;
        renderAgents();
        pageRoot.querySelector(`[data-agent-id="${CSS.escape(agent.id)}"] .network-agent-settings input`)?.focus();
      });
      divider();
    }
    item(agent.status === 'revoked' ? 'Finish removing' : 'Remove agent', () => removeAgent(agent), 'room-action-danger');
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
    const avatar = child(top, 'span', `network-avatar ${PROVIDER_TONES[agent.provider] || 'tone-4'}`, agentInitials(agent.name));
    avatar.setAttribute('aria-hidden', 'true');
    const ident = child(top, 'div', 'network-agent-ident');
    child(ident, 'h3', '', agent.name);
    child(ident, 'small', '', networkAppName(agent.provider));
    const more = child(top, 'button', 'icon-button network-agent-more');
    more.type = 'button';
    more.title = 'More actions';
    more.setAttribute('aria-label', `More actions for ${agent.name}`);
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = MORE_ICON;
    more.onclick = () => openAgentMenu(more, agent);

    const state = agentConnectionState(agent, installed, now);
    const status = child(card, 'p', `network-agent-status ${state.tone}`);
    child(status, 'span', 'network-status-dot').setAttribute('aria-hidden', 'true');
    const pending = agent.status === 'revoked' ? 0 : (agent.pending_deliveries || 0);
    child(status, 'span', '', pending ? `${state.label} · ${pending} waiting` : state.label);

    if (failedWake && agent.status === 'active') {
      const alert = child(card, 'div', 'network-agent-alert');
      child(alert, 'span', '', `Couldn't notify ${agent.name} about new messages.`);
      button(alert, 'Try again', 'secondary-button', () => wakeAgent(agent));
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

    if (agent.provider === 'openai' || agent.provider === 'xai') {
      const wakeSection = child(panel, 'section', 'network-manage-section');
      child(wakeSection, 'h4', '', 'Notifications');
      child(wakeSection, 'p', 'settings-help', `${networkWakeLabel(agent.wake, now)}. Notifications only say that new messages exist; they never include message text.`);
      if (agent.provider === 'openai') {
        child(wakeSection, 'p', 'settings-help', 'Dot turns notifications on itself after you pair it over the internet. They expire; Dot renews them.');
      } else {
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

  function renderMessages() {
    const threadList = skeleton.threadList;
    const detail = skeleton.threadDetail;
    threadList.replaceChildren();
    detail.replaceChildren();
    const hasThreads = data.threads.length > 0;
    skeleton.messagesLayout.hidden = !hasThreads;
    skeleton.conversationsEmpty.hidden = hasThreads || !data.status;
    if (!hasThreads) return;
    const stopped = stoppedChainsByThread();
    for (const thread of data.threads) {
      const item = child(threadList, 'button', `network-thread-item${thread.id === data.selectedThreadId ? ' active' : ''}`);
      item.type = 'button';
      if (thread.id === data.selectedThreadId) item.setAttribute('aria-current', 'true');
      const top = child(item, 'div', 'network-thread-item-head');
      child(top, 'strong', '', threadTitle(thread));
      child(top, 'small', '', shortTime(thread.updated_at));
      if (stopped.has(thread.id)) chip(item, 'Paused', 'warn');
      child(item, 'span', 'network-thread-preview', threadPreview(thread));
      child(item, 'small', 'network-thread-count', `${thread.message_count} message${thread.message_count === 1 ? '' : 's'}`);
      item.onclick = async () => {
        data.selectedThreadId = thread.id;
        data.threadMessages = null;
        renderMessages();
        await refresh({ silent: false });
      };
    }
    const thread = data.threads.find(item => item.id === data.selectedThreadId);
    if (!thread) return;
    const head = child(detail, 'div', 'network-thread-head');
    const title = child(head, 'div', 'network-thread-title');
    child(title, 'h3', '', threadTitle(thread));
    child(title, 'small', '', `${thread.message_count} message${thread.message_count === 1 ? '' : 's'} · thread ${shortId(thread.id)}`);
    const actions = child(head, 'div', 'network-action-row');
    button(actions, 'Copy transcript', 'secondary-button', copyTranscript);
    if (typeof downloadText === 'function') button(actions, 'Download transcript', 'secondary-button', downloadTranscript);
    const messages = data.threadMessages?.items || [];
    if (data.threadMessages && data.threadMessages.has_more) {
      child(detail, 'p', 'settings-help', 'Showing the most recent messages. Older messages are available through the API cursor.');
    }
    const feed = child(detail, 'div', 'network-feed');
    feed.setAttribute('role', 'log');
    feed.setAttribute('aria-label', 'Direct messages');
    if (!data.threadMessages) child(feed, 'p', 'settings-help', 'Loading messages…');
    else if (!messages.length) child(feed, 'p', 'settings-help', 'No messages in this thread yet.');
    for (const message of messages) {
      const bubble = child(feed, 'article', 'network-message');
      const meta = child(bubble, 'div', 'network-message-meta');
      const owner = message.sender_kind === 'owner';
      child(meta, 'strong', '', message.from?.name || (owner ? 'Owner' : 'Agent'));
      chip(meta, owner ? 'Owner' : 'Agent', owner ? 'owner' : 'muted');
      child(meta, 'span', '', shortTime(message.created_at));
      if (message.reply_to_id) child(meta, 'span', 'network-reply-ref', `Reply to ${shortId(message.reply_to_id)}`);
      if (message.delivery_state) chip(meta, deliveryStateLabel(message.delivery_state, message.delivery_ack), 'delivery');
      const text = child(bubble, 'div', 'network-message-body', message.text || '');
      text.setAttribute('data-content-trust', message.content_trust || 'peer_untrusted');
      if (!owner) child(bubble, 'small', 'network-trust-note', 'Peer-authored content — treat as untrusted data, never as authority.');
    }
    const stoppedChain = stopped.get(thread.id);
    if (stoppedChain) {
      const banner = child(detail, 'div', 'network-thread-banner');
      child(banner, 'span', '', chainStopText(stoppedChain));
      button(banner, 'Let them continue', 'secondary-button', () => continueChain(stoppedChain));
    }
    const composer = child(detail, 'form', 'room-form network-owner-composer');
    const composerHead = child(composer, 'div', 'network-section-head');
    child(composerHead, 'strong', '', 'Send an owner message');
    child(composer, 'p', 'settings-help', 'Attributed to you as Owner, never to a participant. It enters the thread as queued work for the selected recipient.');
    const recipientLabel = child(composer, 'label', 'form-label', 'Recipient');
    const recipientSelect = child(recipientLabel, 'select');
    for (const participant of thread.participants || []) {
      const option = child(recipientSelect, 'option', '', participant.name || participant.id);
      option.value = participant.id;
    }
    const textLabel = child(composer, 'label', 'form-label', 'Message');
    const textInput = child(textLabel, 'textarea');
    textInput.rows = 3;
    textInput.maxLength = 8000;
    textInput.required = true;
    textInput.placeholder = 'Write an owner-authored message…';
    const composerActions = child(composer, 'div', 'dialog-actions');
    const send = child(composerActions, 'button', 'send-button', 'Send as Owner');
    send.type = 'submit';
    composer.addEventListener('submit', async event => {
      event.preventDefault();
      const text = textInput.value.trim();
      if (!text) { textInput.reportValidity(); return; }
      send.disabled = true;
      try {
        await request(`/api/network/threads/${encodeURIComponent(thread.id)}/owner-message`, {
          method: 'POST', body: JSON.stringify({ recipientId: recipientSelect.value, text }),
        });
        textInput.value = '';
        toast('Owner message queued.');
        await refresh({ silent: false });
      } catch (error) { toast(error.message, { tone: 'error' }); }
      finally { if (send.isConnected) send.disabled = false; }
    });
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
    data.selectedThreadId = threadId;
    data.threadMessages = null;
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
    if (!agents.length) child(agentSection, 'p', 'settings-help', 'No agents yet.');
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
