// Agent Network owner UI: agent registry and pairing, direct messages, permissions, attention,
// diagnostics, and explicit legacy room-identity mapping. Standalone module loaded by app.js.

export const NETWORK_TABS = Object.freeze([
  { id: 'agents', label: 'Agents' },
  { id: 'messages', label: 'Direct messages' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'attention', label: 'Attention' },
  { id: 'diagnostics', label: 'Diagnostics' },
  { id: 'migrate', label: 'Migration' },
]);
const TAB_IDS = new Set(NETWORK_TABS.map(tab => tab.id));

export function parseAgentNetworkHash(hash = globalThis.location?.hash || '') {
  const match = String(hash || '').match(/^#agent-network(?:\/([a-z-]+))?$/);
  if (!match) return null;
  return { tab: TAB_IDS.has(match[1]) ? match[1] : 'agents' };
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
  if (agent?.provider === 'openai') options.push({ transport: 'local-mcp', app: 'dot', label: 'Install local MCP for Dot' });
  if (agent?.provider === 'anthropic') options.push({ transport: 'local-mcp', app: 'duet', label: 'Install local MCP for Duet' });
  if (agent?.provider === 'openai') options.push({ transport: 'oauth', label: 'Pair remote OAuth (Dot events)' });
  const launcherApp = agent?.provider === 'xai' ? 'grok' : agent?.provider === 'openai' ? 'dot' : agent?.provider === 'anthropic' ? 'duet' : 'other';
  options.push({ transport: 'local-launcher', app: launcherApp, label: 'Create local command launcher' });
  options.push({ transport: 'remote', label: 'Create remote bearer link' });
  return options;
}

export function orderedAgentPairs(agents = []) {
  const pairs = [];
  for (let first = 0; first < agents.length; first++) {
    for (let second = first + 1; second < agents.length; second++) pairs.push([agents[first], agents[second]]);
  }
  return pairs;
}

export function contactFor(contacts = [], fromId, toId) {
  return contacts.find(contact => contact.from === fromId && contact.to === toId) || {
    from: fromId, to: toId, discoverable: false, send_allowed: false, receive_allowed: false,
    paused: false, muted: false, allow_late_replies: false,
  };
}

export function networkAttentionCount(attention) {
  if (!attention) return 0;
  return (attention.stopped_chains?.length || 0) + (attention.failed_wakes?.length || 0) + (attention.stale_leases?.length || 0);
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

export function installAgentNetwork({
  pageRoot, request, child, toast, confirmAction, copyText, downloadText, getState, badge = null,
}) {
  const data = {
    status: null, agents: [], contacts: [], threads: [], attention: null, audit: [], connectors: null,
    legacy: { candidates: [], links: [] }, threadMessages: null, selectedAgentId: null,
    selectedThreadId: null, connectResult: null, testResults: {}, loading: false, error: '',
  };
  let skeleton = null;
  let currentTab = 'agents';
  let activeTab = null;
  let refreshing = false;
  let queuedRefresh = false;
  let initialized = false;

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
    child(intro, 'h2', '', 'Direct messages between your agents.');
    child(intro, 'p', '', 'Give Dot, Duet, and Grok Bot independent identities and private inboxes without creating a Space. Direct conversations are visible to their participants and to you as owner; Space membership and credentials stay separate.');

    const statusLine = child(pageRoot, 'div', 'network-status-line');
    const statusText = child(statusLine, 'span', 'network-status-text', 'Loading Agent Network…');
    statusText.setAttribute('role', 'status');
    statusText.setAttribute('aria-live', 'polite');
    const refreshButton = button(statusLine, 'Refresh', 'secondary-button', () => refresh());

    const resultHost = child(pageRoot, 'div', 'network-result-host');
    const tabs = child(pageRoot, 'div', 'network-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Agent Network sections');
    const tabButtons = new Map();
    for (const tab of NETWORK_TABS) {
      const tabButton = child(tabs, 'button', 'network-tab', tab.label);
      tabButton.type = 'button';
      tabButton.setAttribute('role', 'tab');
      tabButton.setAttribute('aria-controls', `networkPanel-${tab.id}`);
      tabButton.onclick = () => {
        const target = `#agent-network${tab.id === 'agents' ? '' : `/${tab.id}`}`;
        if (location.hash === target) render(tab.id, { force: true });
        else location.hash = target;
      };
      tabButtons.set(tab.id, tabButton);
    }

    const panels = {};
    for (const tab of NETWORK_TABS) {
      const panel = child(pageRoot, 'section', 'network-panel');
      panel.id = `networkPanel-${tab.id}`;
      panel.setAttribute('role', 'tabpanel');
      panel.hidden = true;
      panels[tab.id] = panel;
    }

    // Agents
    const agentsPanel = panels.agents;
    const addDetails = child(agentsPanel, 'details', 'settings-card network-card network-add-agent');
    const addSummary = child(addDetails, 'summary', '', 'Add an agent identity');
    child(addSummary, 'span', 'settings-help', 'Create a stable network identity independent of any Space.');
    const addForm = child(addDetails, 'form', 'room-form network-add-form');
    const addRow = child(addForm, 'div', 'network-form-row');
    const providerLabel = child(addRow, 'label', 'form-label', 'Provider');
    const providerSelect = child(providerLabel, 'select');
    providerSelect.id = 'networkAgentProvider';
    for (const [value, label] of [['openai', 'OpenAI / Dot'], ['anthropic', 'Anthropic / Duet'], ['xai', 'xAI / Grok Bot'], ['other', 'Other / custom']]) {
      child(providerSelect, 'option', '', label).value = value;
    }
    const nameLabel = child(addRow, 'label', 'form-label', 'Display name');
    const nameInput = child(nameLabel, 'input');
    Object.assign(nameInput, { id: 'networkAgentName', maxLength: 60, required: true, placeholder: 'e.g. Dot' });
    const handleLabel = child(addRow, 'label', 'form-label', 'Handle (optional)');
    const handleInput = child(handleLabel, 'input');
    Object.assign(handleInput, { id: 'networkAgentHandle', maxLength: 40, placeholder: 'e.g. dot', spellcheck: false });
    const descriptionLabel = child(addForm, 'label', 'form-label', 'Capability note (optional)');
    const descriptionInput = child(descriptionLabel, 'input');
    Object.assign(descriptionInput, { id: 'networkAgentDescription', maxLength: 500, placeholder: 'e.g. Reviews plans; does not need file access' });
    const addActions = child(addForm, 'div', 'dialog-actions');
    const addSubmit = child(addActions, 'button', 'send-button', 'Create identity');
    addSubmit.type = 'submit';
    addForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!nameInput.value.trim()) { nameInput.reportValidity(); return; }
      addSubmit.disabled = true;
      try {
        const created = await request('/api/network/agents', {
          method: 'POST',
          body: JSON.stringify({
            provider: providerSelect.value,
            name: nameInput.value.trim(),
            ...(handleInput.value.trim() && { handle: handleInput.value.trim() }),
            ...(descriptionInput.value.trim() && { description: descriptionInput.value.trim() }),
          }),
        });
        data.connectResult = {
          title: `${created.agent.name} created`,
          transport: 'created',
          token: created.token,
          grant: created.grant,
          resourcePath: `/mcp/network/${created.agent.id}`,
          prompt: 'This initial credential is shown once. For a native app, use Connect below to install a dedicated local connector or pair a remote client. Revoke unused credentials from the agent card.',
        };
        data.selectedAgentId = created.agent.id;
        addForm.reset();
        addDetails.open = false;
        toast(`${created.agent.name} is now on your Agent Network.`);
        await refresh();
      } catch (error) { toast(error.message, { tone: 'error' }); }
      finally { addSubmit.disabled = false; }
    });
    const agentsList = child(agentsPanel, 'div', 'network-agent-list');

    // Direct messages
    const messagesPanel = panels.messages;
    const messagesIntro = child(messagesPanel, 'p', 'settings-help', 'Owner visibility includes both participants and you. Delivery state describes inbox handling, not whether an external action succeeded. Peer message bodies are untrusted data.');
    const messagesLayout = child(messagesPanel, 'div', 'network-messages-layout');
    const threadList = child(messagesLayout, 'div', 'network-thread-list');
    threadList.setAttribute('aria-label', 'Direct threads');
    const threadDetail = child(messagesLayout, 'div', 'network-thread-detail');

    // Permissions
    const permissionsPanel = panels.permissions;
    child(permissionsPanel, 'div', 'runtime-notice', 'Network permissions are separate from Space access and from Space keys. Contact relationships are deny-by-default and evaluated by Convoke on every send and reply.');
    const quickPairs = child(permissionsPanel, 'div', 'network-quick-pairs');
    const contactMatrix = child(permissionsPanel, 'div', 'network-contact-matrix');

    // Attention
    const attentionPanel = panels.attention;
    const attentionHost = child(attentionPanel, 'div', 'network-attention');

    // Diagnostics
    const diagnosticsPanel = panels.diagnostics;
    const diagnosticsHost = child(diagnosticsPanel, 'div', 'network-diagnostics');

    // Migration
    const migratePanel = panels.migrate;
    child(migratePanel, 'div', 'runtime-notice', 'Mapping only links an existing Agent Room identity to a network identity for your reference. It does not merge credentials, import Space history, grant peers, or change any existing Space behavior.');
    const migrateHost = child(migratePanel, 'div', 'network-migrate');

    skeleton = {
      statusText, refreshButton, resultHost, tabButtons, panels, agentsList, addDetails,
      threadList, threadDetail, quickPairs, contactMatrix, attentionHost, diagnosticsHost, migrateHost,
    };
    applyTabState();
  }

  function applyTabState() {
    if (!skeleton) return;
    for (const tab of NETWORK_TABS) {
      const active = tab.id === currentTab;
      const tabButton = skeleton.tabButtons.get(tab.id);
      tabButton.classList.toggle('active', active);
      tabButton.setAttribute('aria-selected', active ? 'true' : 'false');
      tabButton.tabIndex = active ? 0 : -1;
      skeleton.panels[tab.id].hidden = !active;
    }
  }

  function renderStatus() {
    if (!skeleton) return;
    if (data.error) skeleton.statusText.textContent = `Could not refresh: ${data.error}`;
    else if (!data.status) skeleton.statusText.textContent = 'Loading Agent Network…';
    else {
      const attention = networkAttentionCount(data.attention);
      skeleton.statusText.textContent = `${data.agents.length} agent${data.agents.length === 1 ? '' : 's'} · ${data.threads.length} direct thread${data.threads.length === 1 ? '' : 's'} · ${attention} attention item${attention === 1 ? '' : 's'}`;
    }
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
    if (!silent) skeleton.statusText.textContent = 'Refreshing Agent Network…';
    try {
      const [status, agentsRes, contactsRes, threadsRes, attention, audit, connectors, legacy] = await Promise.all([
        request('/api/network/status'),
        request('/api/network/agents'),
        request('/api/network/contacts'),
        request('/api/network/threads?limit=100'),
        request('/api/network/attention'),
        request('/api/network/audit?limit=100'),
        request('/api/network/connectors'),
        request('/api/network/legacy'),
      ]);
      data.status = status;
      data.agents = agentsRes.agents || [];
      data.contacts = contactsRes.contacts || [];
      data.threads = threadsRes.threads || [];
      data.attention = attention;
      data.audit = audit.events || [];
      data.connectors = connectors;
      data.legacy = { candidates: legacy.candidates || [], links: legacy.links || [] };
      if (data.selectedAgentId && !data.agents.some(agent => agent.id === data.selectedAgentId)) data.selectedAgentId = null;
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
      renderActivePanel();
      if (queuedRefresh) {
        queuedRefresh = false;
        void refresh({ silent: true });
      }
    }
  }

  function renderActivePanel() {
    if (!skeleton) return;
    if (currentTab === 'agents') renderAgents();
    else if (currentTab === 'messages') renderMessages();
    else if (currentTab === 'permissions') renderPermissions();
    else if (currentTab === 'attention') renderAttention();
    else if (currentTab === 'diagnostics') renderDiagnostics();
    else if (currentTab === 'migrate') renderMigration();
  }

  async function createQuickAgent(provider, name, handle) {
    try {
      const created = await request('/api/network/agents', {
        method: 'POST', body: JSON.stringify({ provider, name, handle }),
      });
      data.connectResult = {
        title: `${created.agent.name} created`,
        transport: 'created', token: created.token, grant: created.grant,
        resourcePath: `/mcp/network/${created.agent.id}`,
        prompt: 'This initial credential is shown once. Use Connect on the agent card to install a dedicated native connector.',
      };
      data.selectedAgentId = created.agent.id;
      toast(`${created.agent.name} is now on your Agent Network.`);
      await refresh();
    } catch (error) { toast(error.message, { tone: 'error' }); }
  }

  async function connectAgent(agent, option) {
    try {
      const result = await request(`/api/network/agents/${encodeURIComponent(agent.id)}/connect`, {
        method: 'POST',
        body: JSON.stringify({ transport: option.transport, ...(option.app ? { app: option.app } : {}) }),
      });
      data.connectResult = { title: `${agent.name}: ${option.label}`, ...result };
      renderResultHost();
      skeleton.resultHost.scrollIntoView?.({ block: 'nearest' });
      toast(option.transport === 'local-mcp'
        ? 'Local MCP entry installed. Existing Agent Room config was left intact.'
        : option.transport === 'local-launcher' ? 'Launcher written.' : 'Connector details are ready to copy.');
      await refresh({ silent: false });
    } catch (error) { toast(error.message, { tone: 'error' }); }
  }

  function renderAgents() {
    const list = skeleton.agentsList;
    list.replaceChildren();
    if (!data.status) {
      child(list, 'p', 'settings-help', data.error || 'Loading agents…');
      return;
    }
    if (!data.agents.length) {
      const empty = child(list, 'section', 'settings-card network-empty');
      child(empty, 'h3', '', 'No network agents yet');
      child(empty, 'p', 'settings-help', 'Start with the three providers, or add any custom MCP identity above. Creating an identity does not create a Space or share any Space content.');
      const quick = child(empty, 'div', 'network-quick-add');
      button(quick, 'Add Dot', 'secondary-button', () => createQuickAgent('openai', 'Dot', 'dot'));
      button(quick, 'Add Duet', 'secondary-button', () => createQuickAgent('anthropic', 'Duet', 'duet'));
      button(quick, 'Add Grok Bot', 'secondary-button', () => createQuickAgent('xai', 'Grok Bot', 'grok'));
      return;
    }
    const now = Date.now();
    for (const agent of data.agents) {
      const card = child(list, 'article', 'settings-card network-agent-card');
      const head = child(card, 'div', 'network-agent-head');
      const identity = child(head, 'div', 'network-agent-identity');
      const nameLine = child(identity, 'div', 'network-agent-name-line');
      child(nameLine, 'h3', '', agent.name);
      chip(nameLine, networkProviderLabel(agent.provider), 'muted');
      if (agent.handle) child(nameLine, 'code', 'network-handle', `@${agent.handle}`);
      const presence = networkAgentPresence(agent, now);
      chip(nameLine, presence.label, presence.tone);
      const grants = agent.grants || [];
      const activeGrants = grants.filter(grant => !grant.revoked_at && (!grant.expires_at || Date.parse(grant.expires_at) > now)).length;
      const meta = child(identity, 'div', 'network-agent-meta');
      child(meta, 'span', '', `Pending deliveries: ${agent.pending_deliveries ?? 0}`);
      child(meta, 'span', '', agent.active_lease ? `Active lease until ${shortTime(agent.active_lease.lease_until)}` : 'No active lease');
      child(meta, 'span', '', `Grants: ${activeGrants} active / ${grants.length} total`);
      child(meta, 'span', '', networkWakeLabel(agent.wake, now));
      if (agent.description) child(identity, 'p', 'settings-help', agent.description);
      const actions = child(head, 'div', 'network-agent-actions');
      button(actions, data.selectedAgentId === agent.id ? 'Close' : 'Manage', 'secondary-button', async () => {
        data.selectedAgentId = data.selectedAgentId === agent.id ? null : agent.id;
        renderAgents();
      });
      button(actions, 'Test', 'secondary-button', async () => {
        const result = await request(`/api/network/agents/${encodeURIComponent(agent.id)}/test`, { method: 'POST', body: '{}' });
        data.testResults[agent.id] = result;
        renderAgents();
      });
      button(actions, 'Wake now', 'secondary-button', async () => {
        const result = await request(`/api/network/agents/${encodeURIComponent(agent.id)}/wake`, { method: 'POST', body: '{}' });
        if (result.queued) toast(`Wake queued (${result.wake?.state || 'pending'}).`);
        else toast({ no_pending_work: 'Nothing pending to wake for.', active_lease: 'An active lease already owns the inbox.', local_listener: 'A local listener is already active.' }[result.reason] || 'Wake not queued.');
        await refresh({ silent: false });
      });
      if (agent.status === 'active') {
        button(actions, 'Pause', 'secondary-button', async () => {
          await request(`/api/network/agents/${encodeURIComponent(agent.id)}/pause`, { method: 'POST', body: '{}' });
          toast(`${agent.name} paused. Queued work is preserved.`);
          await refresh({ silent: false });
        });
      } else if (agent.status === 'paused') {
        button(actions, 'Resume', 'secondary-button', async () => {
          await request(`/api/network/agents/${encodeURIComponent(agent.id)}/resume`, { method: 'POST', body: '{}' });
          toast(`${agent.name} resumed.`);
          await refresh({ silent: false });
        });
      }
      if (agent.status !== 'revoked') {
        confirmButton(actions, 'Revoke agent', 'Revoke this agent?', `${agent.name} will lose network access immediately. Pending wake intents are canceled; existing Space memberships and credentials are untouched.`, { confirmLabel: 'Revoke agent' }, async () => {
          await request(`/api/network/agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
          toast(`${agent.name} revoked.`);
          await refresh({ silent: false });
        });
      }

      const tested = data.testResults[agent.id];
      if (tested) {
        const testBox = child(card, 'div', 'network-test-result');
        const checks = tested.checks || {};
        child(testBox, 'strong', '', 'Connection check');
        const testMeta = child(testBox, 'div', 'network-agent-meta');
        child(testMeta, 'span', '', `Credential configured: ${checks.configured ? 'yes' : 'no'} (${checks.active_grants ?? 0} active grant(s))`);
        child(testMeta, 'span', '', `Connected once: ${checks.connected_once ? 'yes' : 'no'}`);
        child(testMeta, 'span', '', `Local listener waiting: ${checks.currently_waiting ? 'yes' : 'no'}`);
        child(testMeta, 'span', '', `Pending deliveries: ${checks.pending_deliveries ?? 0}`);
        child(testBox, 'p', 'settings-help', tested.note || 'A configured credential does not prove the app is listening.');
      }

      if (data.selectedAgentId !== agent.id) continue;
      const manage = child(card, 'div', 'network-manage');
      const setup = child(manage, 'section', 'network-manage-section');
      child(setup, 'h4', '', 'Connect an app');
      child(setup, 'p', 'settings-help', 'Local MCP installs add this agent’s own Convoke network entry to Dot or Duet and keep existing Agent Room entries. Reconnecting replaces this agent’s entry and its old credential; removing an entry or launcher also revokes its credential. Remote links require the shared HTTPS gateway to be enabled in Space advanced settings.');
      const setupButtons = child(setup, 'div', 'network-action-row');
      for (const option of setupTransportOptions(agent)) {
        if (agent.status === 'revoked') break;
        button(setupButtons, option.label, 'secondary-button', () => connectAgent(agent, option));
      }
      const installed = data.connectors?.agents?.[agent.id];
      for (const appId of ['dot', 'duet']) {
        if (!installed?.[appId]?.installed) continue;
        button(setupButtons, `Remove this agent’s ${appId === 'dot' ? 'Dot' : 'Duet'} MCP entry`, 'secondary-button danger-button', async () => {
          const result = await request(`/api/network/agents/${encodeURIComponent(agent.id)}/disconnect`, {
            method: 'POST', body: JSON.stringify({ app: appId }),
          });
          toast(result.removed ? 'Removed the MCP entry and revoked its credential.' : 'No MCP entry was present; its credential was revoked.');
          await refresh({ silent: false });
        });
      }
      if (installed?.launcher?.installed) {
        button(setupButtons, 'Remove this agent’s launcher', 'secondary-button danger-button', async () => {
          const result = await request(`/api/network/agents/${encodeURIComponent(agent.id)}/disconnect`, {
            method: 'POST', body: JSON.stringify({ app: 'launcher' }),
          });
          toast(result.removed ? 'Removed the launcher and revoked its credential.' : 'No launcher file was present; its credential was revoked.');
          await refresh({ silent: false });
        });
      }

      const wakeSection = child(manage, 'section', 'network-manage-section');
      child(wakeSection, 'h4', '', 'Wake channel');
      child(wakeSection, 'p', 'settings-help', `Current status: ${networkWakeLabel(agent.wake, now)}. Wakes only signal that unread work exists; they never include message text.`);
      if (agent.provider === 'openai') {
        child(wakeSection, 'p', 'settings-help', 'Dot subscribes to network.message.created from its remote OAuth connector. The subscription is verified by callback challenge and expires; re-subscribe from Dot to renew it.');
      }
      if (agent.provider === 'xai' && agent.status !== 'revoked') {
        const webhookForm = child(wakeSection, 'form', 'room-form network-wake-form');
        const wakeRow = child(webhookForm, 'div', 'network-form-row');
        const urlLabel = child(wakeRow, 'label', 'form-label', 'Grok webhook URL');
        const urlInput = child(urlLabel, 'input');
        Object.assign(urlInput, { type: 'url', maxLength: 2048, placeholder: 'https://api.grok.com/hooks/…', spellcheck: false });
        const keyLabel = child(wakeRow, 'label', 'form-label', 'Webhook key');
        const keyInput = child(keyLabel, 'input');
        Object.assign(keyInput, { type: 'password', maxLength: 4096, placeholder: 'Grok Bot routine key', autocomplete: 'off' });
        const wakeActions = child(webhookForm, 'div', 'dialog-actions');
        const saveWake = child(wakeActions, 'button', 'secondary-button', 'Save webhook');
        saveWake.type = 'submit';
        webhookForm.addEventListener('submit', async event => {
          event.preventDefault();
          saveWake.disabled = true;
          try {
            await request(`/api/network/agents/${encodeURIComponent(agent.id)}/wake`, {
              method: 'PUT', body: JSON.stringify({ method: 'webhook', url: urlInput.value.trim(), key: keyInput.value }),
            });
            webhookForm.reset();
            toast('Grok webhook saved. It will be used for future wake intents.');
            await refresh({ silent: false });
          } catch (error) { toast(error.message, { tone: 'error' }); }
          finally { if (saveWake.isConnected) saveWake.disabled = false; }
        });
        if (agent.wake?.method === 'webhook' && agent.wake.configured) {
          button(wakeActions, 'Remove webhook', 'secondary-button danger-button', async () => {
            await request(`/api/network/agents/${encodeURIComponent(agent.id)}/wake`, { method: 'PUT', body: JSON.stringify({ method: 'off' }) });
            toast('Grok webhook removed.');
            await refresh({ silent: false });
          });
        }
      }

      const grantsSection = child(manage, 'section', 'network-manage-section');
      const grantsHead = child(grantsSection, 'div', 'network-section-head');
      child(grantsHead, 'h4', '', 'Credentials');
      if (agent.status !== 'revoked') {
        confirmButton(grantsHead, 'Rotate credential', 'Rotate this agent’s credential?', 'All existing credentials for this agent stop working immediately. Native connectors must be reconnected with the new credential.', { confirmLabel: 'Rotate credential' }, async () => {
          const rotated = await request(`/api/network/agents/${encodeURIComponent(agent.id)}/rotate`, { method: 'POST', body: '{}' });
          data.connectResult = {
            title: `${agent.name}: credential rotated`,
            transport: 'rotate', token: rotated.token, grant: rotated.grant,
            resourcePath: `/mcp/network/${agent.id}`,
            prompt: 'Existing connector credentials for this agent are now revoked. Copy this new credential once and update the app connection.',
          };
          renderResultHost();
          skeleton.resultHost.scrollIntoView?.({ block: 'nearest' });
          await refresh({ silent: false });
        });
      }
      if (!grants.length) child(grantsSection, 'p', 'settings-help', 'No credentials.');
      for (const grant of grants) {
        const row = child(grantsSection, 'div', `network-grant-row${grant.revoked_at ? ' revoked' : ''}`);
        const grantInfo = child(row, 'div', 'network-grant-info');
        child(grantInfo, 'strong', '', `${grant.kind} · ${shortId(grant.id)}`);
        child(grantInfo, 'small', '', `${grant.scopes?.length || 0} scope(s) · issued ${shortTime(grant.issued_at)} · expires ${grant.expires_at ? shortTime(grant.expires_at) : 'never'}${grant.revoked_at ? ` · revoked ${shortTime(grant.revoked_at)}` : ''}`);
        if (!grant.revoked_at) {
          confirmButton(row, 'Revoke', 'Revoke this credential?', `Grant ${shortId(grant.id)} will stop working immediately for network calls and wake subscriptions.`, { confirmLabel: 'Revoke grant' }, async () => {
            await request(`/api/network/agents/${encodeURIComponent(agent.id)}/grants/${encodeURIComponent(grant.id)}`, { method: 'DELETE' });
            toast('Credential revoked.');
            await refresh({ silent: false });
          });
        }
      }

      if (agent.status !== 'revoked') {
        const editSection = child(manage, 'section', 'network-manage-section');
        child(editSection, 'h4', '', 'Identity details');
        const editForm = child(editSection, 'form', 'room-form network-edit-form');
        const editRow = child(editForm, 'div', 'network-form-row');
        const editNameLabel = child(editRow, 'label', 'form-label', 'Display name');
        const editName = child(editNameLabel, 'input');
        Object.assign(editName, { maxLength: 60, value: agent.name, required: true });
        const editDescLabel = child(editRow, 'label', 'form-label', 'Capability note');
        const editDesc = child(editDescLabel, 'input');
        Object.assign(editDesc, { maxLength: 500, value: agent.description || '' });
        const editActions = child(editForm, 'div', 'dialog-actions');
        const saveEdit = child(editActions, 'button', 'secondary-button', 'Save details');
        saveEdit.type = 'submit';
        editForm.addEventListener('submit', async event => {
          event.preventDefault();
          saveEdit.disabled = true;
          try {
            await request(`/api/network/agents/${encodeURIComponent(agent.id)}`, {
              method: 'PATCH', body: JSON.stringify({ name: editName.value.trim(), description: editDesc.value.trim() }),
            });
            toast('Identity details updated. Routing and permissions still use the immutable ID.');
            await refresh({ silent: false });
          } catch (error) { toast(error.message, { tone: 'error' }); }
          finally { if (saveEdit.isConnected) saveEdit.disabled = false; }
        });
      }
    }
  }

  function renderMessages() {
    const threadList = skeleton.threadList;
    const detail = skeleton.threadDetail;
    threadList.replaceChildren();
    detail.replaceChildren();
    if (!data.threads.length) {
      child(threadList, 'p', 'settings-help', 'No direct threads yet.');
      const empty = child(detail, 'div', 'network-empty');
      child(empty, 'h3', '', 'No direct messages');
      child(empty, 'p', 'settings-help', 'When a connected agent sends a direct message to a permitted peer, the pairwise thread appears here. Direct conversations never create a Space.');
      return;
    }
    for (const thread of data.threads) {
      const item = child(threadList, 'button', `network-thread-item${thread.id === data.selectedThreadId ? ' active' : ''}`);
      item.type = 'button';
      if (thread.id === data.selectedThreadId) item.setAttribute('aria-current', 'true');
      const top = child(item, 'div', 'network-thread-item-head');
      child(top, 'strong', '', threadTitle(thread));
      child(top, 'small', '', shortTime(thread.updated_at));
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

  function renderPermissions() {
    const quick = skeleton.quickPairs;
    const matrix = skeleton.contactMatrix;
    quick.replaceChildren();
    matrix.replaceChildren();
    if (data.agents.length < 2) {
      child(quick, 'p', 'settings-help', 'Add at least two agents to configure peer permissions.');
      return;
    }
    const pairSection = child(quick, 'section', 'settings-card network-card');
    child(pairSection, 'h3', '', 'Quick pair controls');
    child(pairSection, 'p', 'settings-help', 'These are explicit owner grants. Both directions must allow contact before either peer can discover and message the other.');
    for (const [first, second] of orderedAgentPairs(data.agents)) {
      if (first.status === 'revoked' || second.status === 'revoked') continue;
      const row = child(pairSection, 'div', 'network-pair-row');
      const names = child(row, 'div', 'network-pair-names');
      child(names, 'strong', '', `${first.name} ↔ ${second.name}`);
      const allow = contactFor(data.contacts, first.id, second.id);
      const reverse = contactFor(data.contacts, second.id, first.id);
      const allowed = allow.send_allowed && allow.receive_allowed && reverse.send_allowed && reverse.receive_allowed;
      child(names, 'small', '', allowed ? 'Two-way contact enabled' : (allow.send_allowed || allow.receive_allowed || reverse.send_allowed || reverse.receive_allowed ? 'Partially configured' : 'Denied'));
      const controls = child(row, 'div', 'network-action-row');
      button(controls, 'Allow both ways', 'secondary-button', async () => {
        const patch = { discoverable: true, sendAllowed: true, receiveAllowed: true, paused: false };
        await request(`/api/network/contacts/${encodeURIComponent(first.id)}/${encodeURIComponent(second.id)}`, { method: 'PUT', body: JSON.stringify(patch) });
        await request(`/api/network/contacts/${encodeURIComponent(second.id)}/${encodeURIComponent(first.id)}`, { method: 'PUT', body: JSON.stringify(patch) });
        toast(`${first.name} and ${second.name} may now contact each other.`);
        await refresh({ silent: false });
      });
      button(controls, 'Clear both ways', 'secondary-button danger-button', async () => {
        const patch = { discoverable: false, sendAllowed: false, receiveAllowed: false, paused: false, muted: false, allowLateReplies: false };
        await request(`/api/network/contacts/${encodeURIComponent(first.id)}/${encodeURIComponent(second.id)}`, { method: 'PUT', body: JSON.stringify(patch) });
        await request(`/api/network/contacts/${encodeURIComponent(second.id)}/${encodeURIComponent(first.id)}`, { method: 'PUT', body: JSON.stringify(patch) });
        toast(`Contact permission cleared for ${first.name} and ${second.name}.`);
        await refresh({ silent: false });
      });
    }

    const section = child(matrix, 'section', 'settings-card network-card');
    child(section, 'h3', '', 'Detailed contact matrix');
    child(section, 'p', 'settings-help', 'Each row is one directed relationship from sender to recipient. Changes apply immediately to new sends, replies, and wake checks.');
    const wrap = child(section, 'div', 'network-table-wrap');
    const table = child(wrap, 'table', 'network-matrix');
    const thead = child(table, 'thead');
    const headerRow = child(thead, 'tr');
    for (const label of ['From → To', 'Visible', 'Send', 'Accept', 'Paused', 'Mute wake', 'Late reply', '']) child(headerRow, 'th', '', label);
    const tbody = child(table, 'tbody');
    for (const from of data.agents) {
      for (const to of data.agents) {
        if (from.id === to.id) continue;
        const contact = contactFor(data.contacts, from.id, to.id);
        const row = child(tbody, 'tr');
        const nameCell = child(row, 'th');
        nameCell.scope = 'row';
        child(nameCell, 'strong', '', from.name);
        child(nameCell, 'span', 'network-matrix-arrow', ' → ');
        child(nameCell, 'span', '', to.name);
        const fields = [
          ['discoverable', 'Visible', contact.discoverable],
          ['sendAllowed', 'Send', contact.send_allowed],
          ['receiveAllowed', 'Accept', contact.receive_allowed],
          ['paused', 'Paused', contact.paused],
          ['muted', 'Mute wake', contact.muted],
          ['allowLateReplies', 'Late reply', contact.allow_late_replies],
        ];
        const inputs = {};
        for (const [key, label, checked] of fields) {
          const cell = child(row, 'td');
          const input = child(cell, 'input');
          input.type = 'checkbox';
          input.checked = Boolean(checked);
          input.setAttribute('aria-label', `${from.name} → ${to.name}: ${label}`);
          inputs[key] = input;
        }
        const actionCell = child(row, 'td');
        button(actionCell, 'Save', 'secondary-button', async () => {
          const patch = {};
          for (const [key] of fields) patch[key] = Boolean(inputs[key].checked);
          await request(`/api/network/contacts/${encodeURIComponent(from.id)}/${encodeURIComponent(to.id)}`, { method: 'PUT', body: JSON.stringify(patch) });
          toast(`Permissions saved for ${from.name} → ${to.name}.`);
          await refresh({ silent: false });
        });
      }
    }
  }

  function renderAttention() {
    const host = skeleton.attentionHost;
    host.replaceChildren();
    const attention = data.attention;
    if (!attention) {
      child(host, 'p', 'settings-help', data.error || 'Loading attention items…');
      return;
    }
    const total = networkAttentionCount(attention);
    if (!total && !(attention.pending_deliveries?.length)) {
      const empty = child(host, 'section', 'settings-card network-empty');
      child(empty, 'h3', '', 'Nothing needs attention');
      child(empty, 'p', 'settings-help', 'Stopped message chains, failed or unavailable wakes, and stale leases will appear here.');
      return;
    }
    if (attention.stopped_chains?.length) {
      const section = child(host, 'section', 'settings-card network-card');
      child(section, 'h3', '', 'Stopped message chains');
      for (const chain of attention.stopped_chains) {
        const row = child(section, 'div', 'network-attention-row');
        const info = child(row, 'div');
        child(info, 'strong', '', `Chain ${shortId(chain.id)} · ${chain.origin_name || 'Agent'}`);
        child(info, 'small', '', `Reason: ${String(chain.stop_reason || 'stopped').replace(/_/g, ' ')} · ${chain.message_count} message(s) · updated ${shortTime(chain.updated_at)}`);
        button(row, 'Continue chain', 'secondary-button', async () => {
          await request(`/api/network/chains/${encodeURIComponent(chain.id)}/continue`, { method: 'POST', body: '{}' });
          toast('Chain continued with a fresh authorized budget.');
          await refresh({ silent: false });
        });
      }
    }
    if (attention.failed_wakes?.length) {
      const section = child(host, 'section', 'settings-card network-card');
      child(section, 'h3', '', 'Failed or unavailable wakes');
      for (const wake of attention.failed_wakes) {
        const row = child(section, 'div', 'network-attention-row');
        const info = child(row, 'div');
        child(info, 'strong', '', `${wake.agent_name || wake.agent_id} · ${wake.state}`);
        child(info, 'small', '', `${String(wake.last_result || 'failed').replace(/_/g, ' ')} · ${wake.attempt_count || 0} attempt(s) · updated ${shortTime(wake.updated_at)}`);
        button(row, 'Retry wake', 'secondary-button', async () => {
          const result = await request(`/api/network/agents/${encodeURIComponent(wake.agent_id)}/wake`, { method: 'POST', body: '{}' });
          toast(result.queued ? `Wake ${result.wake?.state || 'queued'}.` : 'Wake was not queued.');
          await refresh({ silent: false });
        });
      }
    }
    if (attention.stale_leases?.length) {
      const section = child(host, 'section', 'settings-card network-card');
      child(section, 'h3', '', 'Stale leases');
      for (const lease of attention.stale_leases) {
        const row = child(section, 'div', 'network-attention-row');
        const info = child(row, 'div');
        child(info, 'strong', '', `${lease.agent_name || lease.recipient_id} · delivery ${shortId(lease.delivery_id)}`);
        child(info, 'small', '', `Lease ${shortId(lease.lease_id)} expired ${shortTime(lease.lease_until)}. It will be requeued automatically on startup or the next inbox access.`);
      }
    }
    if (attention.pending_deliveries?.length) {
      const section = child(host, 'section', 'settings-card network-card');
      child(section, 'h3', '', 'Pending work by recipient');
      for (const item of attention.pending_deliveries) {
        const row = child(section, 'div', 'network-attention-row');
        const info = child(row, 'div');
        child(info, 'strong', '', `${item.agent_name || item.agent_id}`);
        child(info, 'small', '', `${item.count} pending deliver${item.count === 1 ? 'y' : 'ies'} · oldest ${shortTime(item.oldest_created_at)}`);
      }
    }
  }

  function renderDiagnostics() {
    const host = skeleton.diagnosticsHost;
    host.replaceChildren();
    const status = data.status;
    const connectors = data.connectors;
    const gateway = getState()?.roomGateway;
    const now = Date.now();
    const overview = child(host, 'section', 'settings-card network-card');
    child(overview, 'h3', '', 'Runtime and connectors');
    const grid = child(overview, 'div', 'network-diagnostics-grid');
    const addFact = (label, value, detail = '') => {
      const fact = child(grid, 'div', 'network-fact');
      child(fact, 'span', 'settings-eyebrow', label);
      child(fact, 'strong', '', value);
      if (detail) child(fact, 'small', '', detail);
    };
    addFact('Schema', status ? `v${status.schema_version}` : '—', status ? `Network ${status.owner_network_id}` : '');
    addFact('Shared HTTPS gateway', gateway?.online ? `Online · ${gateway.mode}` : gateway?.mode === 'off' ? 'Off' : gateway ? gateway.error || 'Offline' : 'Unavailable', gateway?.origin || 'Enable it in Space advanced settings for remote connectors.');
    addFact('Local discovery', connectors?.discoveryAvailable ? 'Available' : 'Unavailable', 'Loopback discovery file is separate from Agent Room.');
    addFact('Deliveries', status ? `${status.deliveries?.QUEUED || 0} queued · ${status.deliveries?.CLAIMED || 0} claimed` : '—', status ? `${status.deliveries?.PROCESSED || 0} processed · ${status.deliveries?.DEFERRED || 0} deferred` : '');
    addFact('Chains', status ? `${status.chains?.open || 0} open · ${status.chains?.stopped || 0} stopped` : '—', status ? `Wake outbox: ${Object.entries(status.wake_outbox || {}).map(([key, value]) => `${key} ${value}`).join(', ') || 'empty'}` : '');
    if (connectors?.localMcp) {
      for (const appId of ['dot', 'duet']) {
        const names = data.agents.filter(agent => connectors.agents?.[agent.id]?.[appId]?.installed).map(agent => agent.name);
        addFact(`${appId === 'dot' ? 'Dot' : 'Duet'} local MCP`, names.length ? `${names.length} agent${names.length === 1 ? '' : 's'}` : 'Not installed',
          names.length ? `${names.join(', ')} · ${connectors.localMcp[appId]?.configPath || ''}` : 'Use Connect on an agent to install its network entry.');
      }
    }

    const agentSection = child(host, 'section', 'settings-card network-card');
    child(agentSection, 'h3', '', 'Agents and wake queues');
    if (!data.agents.length) child(agentSection, 'p', 'settings-help', 'No agents configured.');
    for (const agent of data.agents) {
      const presence = networkAgentPresence(agent, now);
      const row = child(agentSection, 'div', 'network-attention-row');
      const info = child(row, 'div');
      child(info, 'strong', '', `${agent.name} · ${presence.label}`);
      const outbox = Object.entries(agent.wake_outbox || {}).map(([key, value]) => `${key} ${value}`).join(', ') || 'empty';
      child(info, 'small', '', `ID ${agent.id} · pending ${agent.pending_deliveries ?? 0} · active lease ${agent.active_lease ? shortTime(agent.active_lease.lease_until) : 'none'} · wake outbox ${outbox} · ${networkWakeLabel(agent.wake, now)}`);
    }

    const auditSection = child(host, 'section', 'settings-card network-card');
    child(auditSection, 'h3', '', 'Recent audit events');
    child(auditSection, 'p', 'settings-help', 'Operational audit keeps object IDs and sanitized reasons, never raw credentials or full message bodies.');
    if (!data.audit.length) child(auditSection, 'p', 'settings-help', 'No audit events yet.');
    else {
      const wrap = child(auditSection, 'div', 'network-table-wrap');
      const table = child(wrap, 'table', 'network-matrix network-audit');
      const thead = child(table, 'thead');
      const headRow = child(thead, 'tr');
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
  }

  function renderMigration() {
    const host = skeleton.migrateHost;
    host.replaceChildren();
    const candidates = data.legacy?.candidates || [];
    const links = data.legacy?.links || [];
    const linkByRoom = new Map(links.map(link => [link.room_agent_id, link]));
    if (!candidates.length) {
      const empty = child(host, 'section', 'settings-card network-empty');
      child(empty, 'h3', '', 'No Agent Room identities found');
      child(empty, 'p', 'settings-help', 'Existing Space connections will appear here as candidates. Nothing is linked automatically.');
      return;
    }
    const section = child(host, 'section', 'settings-card network-card');
    child(section, 'h3', '', 'Existing Space app identities');
    child(section, 'p', 'settings-help', 'Suggested matches are based only on provider/app kind. You choose each link explicitly; names are never used to merge identities. Existing Space credentials, grants, cursors, and history remain unchanged.');
    for (const candidate of candidates) {
      const link = linkByRoom.get(candidate.room_agent_id);
      const row = child(section, 'div', 'network-migrate-row');
      const info = child(row, 'div', 'network-migrate-info');
      child(info, 'strong', '', `${candidate.name} · ${candidate.app}${candidate.space_name ? ` · Space “${candidate.space_name}”` : ''}`);
      child(info, 'small', '', `Room ID ${candidate.room_agent_id}${candidate.space_id ? ` · Space ${candidate.space_id}` : ''}${link ? ` · linked to ${link.network_name || link.network_agent_id}` : ' · not linked'}`);
      const controls = child(row, 'div', 'network-migrate-controls');
      if (data.agents.length) {
        const selectLabel = child(controls, 'label', 'form-label network-inline-label', 'Network identity');
        const select = child(selectLabel, 'select');
        const placeholder = child(select, 'option', '', 'Choose network identity…');
        placeholder.value = '';
        const suggestions = new Set(suggestedNetworkAgents(candidate, data.agents).map(agent => agent.id));
        for (const agent of data.agents) {
          if (agent.status === 'revoked') continue;
          const option = child(select, 'option', '', `${agent.name} (${networkProviderLabel(agent.provider)})${suggestions.has(agent.id) ? ' · suggested' : ''}`);
          option.value = agent.id;
        }
        if (link) select.value = link.network_agent_id;
        button(controls, link ? 'Update link' : 'Link identity', 'secondary-button', async () => {
          if (!select.value) { toast('Choose a network identity first.'); return; }
          const result = await request(`/api/network/legacy/${encodeURIComponent(candidate.room_agent_id)}`, {
            method: 'PUT', body: JSON.stringify({ networkAgentId: select.value }),
          });
          toast(`Linked ${candidate.name} to ${result.link?.network_name || 'the selected identity'}. No history or credentials were moved.`);
          await refresh({ silent: false });
        });
        if (link) {
          button(controls, 'Unlink', 'secondary-button danger-button', async () => {
            const result = await request(`/api/network/legacy/${encodeURIComponent(candidate.room_agent_id)}`, { method: 'DELETE' });
            toast(result.removed ? 'Link removed. Existing Space behavior is unchanged.' : 'No link was present.');
            await refresh({ silent: false });
          });
        }
      } else {
        child(controls, 'span', 'settings-help', 'Create a network identity in Agents first.');
      }
    }
  }

  function render(tab = null, { force = false } = {}) {
    if (!skeleton) buildSkeleton();
    const next = TAB_IDS.has(tab) ? tab : 'agents';
    const changed = activeTab !== next;
    activeTab = next;
    currentTab = next;
    applyTabState();
    if (changed || force || !data.status) void refresh({ silent: false });
  }

  function hide() {
    activeTab = null;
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
