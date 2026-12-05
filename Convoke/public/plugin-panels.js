// Plugin panels: enabled local plugins add tabs to the right panel. Each panel runs in a sandboxed
// frame and reaches Convoke only through the message bridge below, within its granted permissions.
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-downloads';
const THEME_TOKENS = {
  '--convoke-bg': '--theme-surface',
  '--convoke-surface': '--theme-surface-card',
  '--convoke-surface-sunken': '--theme-surface-raised',
  '--convoke-text': '--theme-text',
  '--convoke-text-secondary': '--theme-text-secondary',
  '--convoke-text-muted': '--theme-text-muted',
  '--convoke-border': '--theme-border',
  '--convoke-accent': '--theme-accent-solid',
  '--convoke-accent-text': '--theme-accent-text',
  '--convoke-success': '--theme-success-text',
  '--convoke-warning': '--theme-warning-text',
  '--convoke-danger': '--theme-danger-text',
};
const tabName = (pluginId, panelId) => `plugin:${pluginId}:${panelId}`;
const domId = (prefix, pluginId, panelId) => `${prefix}-${pluginId}-${panelId}`;
const clip = (text, max) => { const value = String(text ?? ''); return value.length > max ? value.slice(0, max) : value; };

export function installPluginPanels({ request, child, toast, confirmAction, getRoom, getState, getAttention, isRunning, insertDraft, openConversation, registerTab, unregisterTab, activeMessages }) {
  const $ = id => document.getElementById(id);
  let plugins = [];
  let permissionLabels = {};
  let root = '';
  let examples = [];
  const panels = new Map(); // tab name -> { plugin, panel, view, frame, ready, sentContext }
  const approvedCommands = new Set(); // plugin id + project + command approved this session
  const lastToast = new Map();
  let lastAttentionKey = '';

  function themePayload() {
    const styles = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const [token, source] of Object.entries(THEME_TOKENS)) {
      const value = styles.getPropertyValue(source).trim();
      if (value) tokens[token] = value;
    }
    tokens['--convoke-font'] = getComputedStyle(document.body).fontFamily;
    return { scheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', tokens };
  }

  const can = (plugin, permission) => plugin.granted?.includes(permission) && plugin.permissions.includes(permission);

  function context(plugin) {
    if (!can(plugin, 'conversation')) return null;
    const room = getRoom();
    if (!room || room.draft) return { conversation: null };
    const project = room.project?.path ? {
      path: room.project.path,
      name: room.project.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || room.project.path,
      ...(room.project.machineId ? { machine: room.project.machineId } : {}),
      access: room.project.access || 'read',
    } : null;
    return { conversation: { id: room.id, title: room.title || 'Chat', mode: room.mode || 'ask', archived: Boolean(room.archivedAt), running: Boolean(isRunning(room.id)), project } };
  }

  function post(entry, payload) {
    // Panel frames have an opaque origin, so '*' is the only target that reaches them.
    entry.frame?.contentWindow?.postMessage({ convokePlugin: 1, ...payload }, '*');
  }

  function mount(entry) {
    if (entry.frame) return;
    const frame = document.createElement('iframe');
    frame.className = 'plugin-frame';
    frame.setAttribute('sandbox', SANDBOX);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = `${entry.plugin.name}: ${entry.panel.title}`;
    frame.src = `/plugins/${encodeURIComponent(entry.plugin.id)}/${entry.panel.entry.split('/').map(encodeURIComponent).join('/')}`;
    entry.frame = frame;
    entry.ready = false;
    entry.view.append(frame);
  }

  function sync() {
    const wanted = new Map();
    for (const plugin of plugins.filter(item => item.enabled)) {
      for (const panel of plugin.panels) wanted.set(tabName(plugin.id, panel.id), { plugin, panel });
    }
    for (const [name, entry] of panels) {
      const next = wanted.get(name);
      if (next && next.panel.entry === entry.panel.entry && JSON.stringify(next.plugin.granted) === JSON.stringify(entry.plugin.granted)) { entry.plugin = next.plugin; continue; }
      entry.tab.remove();
      entry.view.remove();
      panels.delete(name);
      unregisterTab(name);
    }
    for (const [name, { plugin, panel }] of wanted) {
      if (panels.has(name)) continue;
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.id = domId('inspectorTabPlugin', plugin.id, panel.id);
      tab.className = 'inspector-tab plugin-tab';
      tab.textContent = panel.title;
      tab.title = `${panel.title} — ${plugin.name} plugin`;
      tab.setAttribute('aria-selected', 'false');
      const view = document.createElement('div');
      view.className = 'inspector-view plugin-view';
      view.id = domId('inspectorPlugin', plugin.id, panel.id);
      view.setAttribute('role', 'tabpanel');
      view.setAttribute('aria-labelledby', tab.id);
      view.hidden = true;
      tab.setAttribute('aria-controls', view.id);
      document.querySelector('.inspector-tabs').append(tab);
      $('inspector').append(view);
      const entry = { plugin, panel, tab, view, frame: null, ready: false, sentContext: '' };
      panels.set(name, entry);
      registerTab(name, tab.id, view.id, () => mount(entry));
      // Background plugins load at once so they hear events while their tab is closed.
      if (plugin.background && panel === plugin.panels[0]) mount(entry);
    }
  }

  async function refresh() {
    try {
      const result = await request('/api/plugins');
      plugins = result.plugins || [];
      permissionLabels = result.permissions || {};
      root = result.root || '';
      examples = result.examples || [];
    } catch (error) {
      plugins = [];
      if ($('pluginList')) $('pluginList').textContent = 'Could not read plugins: ' + error.message;
      return;
    }
    sync();
    renderSettings();
    update();
  }

  function permissionList(parent, plugin) {
    const list = child(parent, 'ul', 'plugin-permissions');
    for (const permission of plugin.permissions || []) child(list, 'li', '', permissionLabels[permission] || permission);
    for (const origin of plugin.network || []) child(list, 'li', '', `Connect to ${origin}`);
    if (!list.childElementCount) child(list, 'li', '', 'No access to Convoke data');
    return list;
  }

  function renderSettings() {
    const list = $('pluginList');
    if (!list) return;
    $('pluginsRoot').textContent = root;
    list.replaceChildren();
    if (!plugins.length) child(list, 'p', 'settings-help', 'No plugins found. Add an example below or put a plugin folder in the plugins folder, then rescan.');
    for (const plugin of plugins) {
      const row = child(list, 'article', 'plugin-row');
      const head = child(row, 'div', 'plugin-row-head');
      const title = child(head, 'div', '');
      child(title, 'h3', '', plugin.name);
      child(title, 'span', 'plugin-meta', [plugin.version && `v${plugin.version}`, plugin.author, plugin.id].filter(Boolean).join(' · '));
      const toggle = child(head, 'button', plugin.enabled ? 'secondary-button' : 'send-button', plugin.enabled ? 'Turn off' : plugin.needsReview ? 'Review and turn on' : 'Turn on');
      toggle.type = 'button';
      toggle.disabled = Boolean(plugin.error);
      toggle.onclick = () => setEnabled(plugin, !plugin.enabled);
      if (plugin.description) child(row, 'p', 'plugin-description', plugin.description);
      if (plugin.error) { child(row, 'p', 'plugin-error', plugin.error); continue; }
      if (plugin.needsReview) child(row, 'p', 'plugin-error', 'This plugin now asks for more access. Review its permissions to turn it back on.');
      child(row, 'p', 'plugin-panels', `Adds ${plugin.panels.map(panel => `“${panel.title}”`).join(', ')} to the right panel${plugin.background ? ' and runs while Convoke is open' : ''}.`);
      permissionList(row, plugin);
    }
    const exampleBox = $('pluginExamples');
    exampleBox.replaceChildren();
    for (const name of examples) {
      if (plugins.some(plugin => plugin.id === name)) continue;
      const button = child(exampleBox, 'button', 'secondary-button', `Add example: ${name === 'kanban' ? 'Kanban board' : name === 'test-runner' ? 'Test runner' : name}`);
      button.type = 'button';
      button.onclick = async () => {
        button.disabled = true;
        try { await request('/api/plugins/examples', { method: 'POST', body: JSON.stringify({ name }) }); await refresh(); toast('Example plugin added. Turn it on to use it.'); }
        catch (error) { toast(error.message, { tone: 'error' }); button.disabled = false; }
      };
    }
  }

  async function setEnabled(plugin, enabled) {
    const apply = async () => {
      try { await request(`/api/plugins/${encodeURIComponent(plugin.id)}`, { method: 'PUT', body: JSON.stringify({ enabled }) }); await refresh(); }
      catch (error) { toast(error.message, { tone: 'error' }); }
    };
    if (!enabled) return apply();
    const access = [...(plugin.permissions || []).map(item => permissionLabels[item] || item), ...(plugin.network || []).map(origin => `Connect to ${origin}`)];
    confirmAction(`Turn on ${plugin.name}?`, `Its panels run in a sandbox. It will be able to:\n• ${access.length ? access.join('\n• ') : 'Show its panel, without access to Convoke data'}`, false, apply, { confirmLabel: 'Turn on' });
  }

  function messagesFor(limit) {
    const room = getRoom();
    if (!room || room.draft) return [];
    const count = Math.max(1, Math.min(100, Number(limit) || 30));
    return activeMessages((getState()?.messages || []).filter(message => message.conversationId === room.id)).slice(-count).map(message => ({
      id: message.id,
      sender: message.senderId === 'you' ? 'you' : message.senderId,
      runtimeId: message.runtimeId || null,
      kind: message.kind || 'message',
      body: clip(message.body, 8000),
      createdAt: message.createdAt,
    }));
  }

  function attentionFor() {
    const attention = getAttention();
    return {
      counts: attention?.counts || { total: 0 },
      items: (attention?.items || []).slice(0, 50).map(item => ({ key: item.key, kind: item.kind, label: item.label, summary: item.summary, detail: item.detail, conversationId: item.conversationId, roomTitle: item.roomTitle, timestamp: item.timestamp })),
    };
  }

  function confirmCommand(plugin, project, command) {
    const key = JSON.stringify([plugin.id, project, command]);
    if (approvedCommands.has(key)) return Promise.resolve(true);
    return new Promise(resolve => {
      let answered = false;
      const dialog = $('reviewDialog');
      const settle = value => { if (answered) return; answered = true; dialog.removeEventListener('close', onClose); resolve(value); };
      const onClose = () => setTimeout(() => settle(false), 0);
      confirmAction(`Let ${plugin.name} run a command?`, `${command}\n\nIn ${project}. Convoke remembers this approval until it restarts.`, false, () => { approvedCommands.add(key); settle(true); }, { confirmLabel: 'Run command' });
      dialog.addEventListener('close', onClose);
    });
  }

  async function handle(entry, method, params) {
    const { plugin } = entry;
    const need = permission => { if (!can(plugin, permission)) throw new Error(`${plugin.name} does not have the ${permission} permission.`); };
    switch (method) {
      case 'context': need('conversation'); return context(plugin);
      case 'messages': need('messages'); return messagesFor(params?.limit);
      case 'attention': need('attention'); return attentionFor();
      case 'composer.insert': {
        need('composer');
        const text = typeof params?.text === 'string' ? params.text.slice(0, 20000) : '';
        if (!text.trim()) throw new Error('Nothing to insert.');
        if (!insertDraft(text)) throw new Error('Open a conversation to use the message box.');
        return true;
      }
      case 'notify': {
        need('notify');
        const now = Date.now();
        if (now - (lastToast.get(plugin.id) || 0) < 1000) return false;
        lastToast.set(plugin.id, now);
        toast(`${plugin.name}: ${clip(params?.message, 300)}`, { tone: params?.tone === 'error' ? 'error' : undefined });
        return true;
      }
      case 'conversation.open': {
        need('conversation');
        return openConversation(String(params?.id || ''));
      }
      case 'command.run': {
        need('commands');
        const room = getRoom();
        const command = typeof params?.command === 'string' ? params.command.trim() : '';
        if (!room || room.draft || !room.project?.path) throw new Error('Attach a project folder to run commands.');
        if (!command) throw new Error('Enter a command.');
        const projectPath = room.project.path;
        if (!await confirmCommand(plugin, projectPath, command)) throw new Error('The command was not approved.');
        return request(`/api/plugins/${encodeURIComponent(plugin.id)}/run`, { method: 'POST', body: JSON.stringify({ conversationId: room.id, command, projectPath }) });
      }
      case 'storage.get': case 'storage.all': {
        need('storage');
        const { data } = await request(`/api/plugins/${encodeURIComponent(plugin.id)}/storage`);
        return method === 'storage.all' ? data : (data?.[String(params?.key)] ?? null);
      }
      case 'storage.set': {
        need('storage');
        await request(`/api/plugins/${encodeURIComponent(plugin.id)}/storage`, { method: 'PUT', body: JSON.stringify({ key: String(params?.key ?? ''), value: params?.value ?? null }) });
        return true;
      }
      default: throw new Error(`Unknown request: ${clip(method, 40)}`);
    }
  }

  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.convokePlugin !== 1) return;
    const entry = [...panels.values()].find(item => item.frame && event.source === item.frame.contentWindow);
    if (!entry) return;
    if (data.ready) {
      entry.ready = true;
      entry.sentContext = '';
      post(entry, { event: 'theme', data: themePayload() });
      update();
      return;
    }
    if (typeof data.id !== 'string' || data.id.length > 40 || typeof data.method !== 'string') return;
    handle(entry, data.method, data.params).then(
      result => post(entry, { replyTo: data.id, result: result === undefined ? null : result }),
      error => post(entry, { replyTo: data.id, error: clip(error?.message || 'Request failed', 500) }),
    );
  });

  // Sends the latest context to panels whose view of it changed.
  function update() {
    for (const entry of panels.values()) {
      if (!entry.ready || !can(entry.plugin, 'conversation')) continue;
      const next = context(entry.plugin);
      const key = JSON.stringify(next);
      if (key === entry.sentContext) continue;
      entry.sentContext = key;
      post(entry, { event: 'context', data: next });
    }
    const attention = getAttention();
    const attentionKey = JSON.stringify([attention?.counts, (attention?.items || []).map(item => item.key)]);
    if (attentionKey !== lastAttentionKey) {
      lastAttentionKey = attentionKey;
      emit('attention', attentionFor());
    }
  }

  // Events from Convoke, sent to ready panels that asked for them.
  function emit(event, data) {
    for (const entry of panels.values()) {
      if (!entry.ready || !entry.plugin.events?.includes(event) || !can(entry.plugin, 'attention')) continue;
      post(entry, { event, data });
    }
  }

  new MutationObserver(() => { for (const entry of panels.values()) if (entry.ready) post(entry, { event: 'theme', data: themePayload() }); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  $('pluginsRescan')?.addEventListener('click', () => refresh());

  return { refresh, update, emit, renderSettings };
}
