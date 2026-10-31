const $ = id => document.getElementById(id);
let state = null;
let currentRoomId = localStorage.getItem('teammates-room') || 'product-room';
let currentMode = 'discuss';
let busy = false;
let timer;
function elem(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = String(text); return node; }
function child(parent, tag, cls, text) { const node = elem(tag, cls, text); parent.append(node); return node; }
function teammate(id) { return state?.teammates.find(t => t.id === id); }
function createAvatar(id) {
  const agent = teammate(id);
  const node = elem('div', `agent-avatar avatar-${agent ? agent.id : id === 'you' ? 'you' : id === 'fusion' ? 'fusion' : id.startsWith('model:') ? 'model' : 'system'}`);
  node.textContent = agent?.icon || (id === 'you' ? 'Y' : id === 'fusion' ? '✧' : id.startsWith('model:') ? '◈' : '●');
  return node;
}
function room() { return state.conversations.find(c => c.id === currentRoomId) || state.conversations[0]; }
function setRoom(id) {
  if (location.hash === '#settings') location.hash = '#chat';
  currentRoomId = id;
  localStorage.setItem('teammates-room', id);
  currentMode = room().type === 'group' ? 'discuss' : 'ask';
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
function renderNavigation() {
  const agents = $('agentList'); agents.replaceChildren();
  for (const a of state.teammates) {
    if (!a.enabled) continue;
    const button = elem('button', 'nav-item');
    const direct = state.conversations.find(c => c.type === 'direct' && c.participantIds[0] === a.id);
    if (direct?.id === currentRoomId) button.classList.add('active');
    button.append(createAvatar(a.id));
    const metadata = child(button, 'div', 'item-meta');
    child(metadata, 'span', 'item-name', a.name); child(metadata, 'span', 'item-sub', a.title);
    button.onclick = async () => {
      if (direct) return setRoom(direct.id);
      try { const result = await request('/api/conversations', { method: 'POST', body: JSON.stringify({ title: a.name, participantIds: [a.id] }) }); setRoom(result.room.id); }
      catch (error) { toast(error.message); }
    };
    agents.append(button);
  }
  const rooms = $('roomList'); rooms.replaceChildren();
  for (const c of state.conversations.filter(c => c.type === 'group')) {
    const button = elem('button', 'nav-item');
    if (c.id === currentRoomId) button.classList.add('active');
    child(button, 'div', 'nav-icon', '#');
    const metadata = child(button, 'div', 'item-meta');
    child(metadata, 'span', 'item-name', c.title);
    child(metadata, 'span', 'item-sub', `${c.participantIds.length} teammates`);
    button.onclick = () => setRoom(c.id);
    rooms.append(button);
  }
  const caps = $('connectionStatus'); caps.replaceChildren();
  child(caps, 'span', state.capabilities.openrouter ? 'connected' : '', `OpenRouter ${state.capabilities.openrouter ? '●' : '○'}`);
  child(caps, 'span', state.capabilities.paperclip ? 'connected' : '', `Paperclip ${state.capabilities.paperclip ? '●' : '○'}`);
}
function renderMessages() {
  const messages = $('messages'); messages.replaceChildren();
  const items = state.messages.filter(m => m.conversationId === room().id);
  if (!items.length) {
    const empty = child(messages, 'div', 'empty'); const content = child(empty, 'div', 'empty-inner');
    child(content, 'span', 'empty-glyph', '✧');
    child(content, 'strong', `Start a conversation in ${room().title}`);
    child(content, 'p', 'Ask a question, invite multiple teammates, or explore several AI perspectives. Use @Builder or @Researcher for a focused response.');
  }
  for (const msg of items) {
    const wrap = child(messages, 'article', `message ${msg.senderId === 'you' ? 'you' : ''} ${msg.kind || 'message'}`);
    wrap.append(createAvatar(msg.senderId));
    const inner = child(wrap, 'div', 'message-body');
    const heading = child(inner, 'div', 'message-top');
    const name = teammate(msg.senderId)?.name || (msg.senderId === 'you' ? 'You' : msg.senderId === 'fusion' ? 'Fusion' : msg.senderId.startsWith('model:') ? msg.senderId.replace('model:', '') : 'System');
    child(heading, 'span', 'message-name', name);
    child(heading, 'time', 'time', new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (['comparison', 'fusion', 'task'].includes(msg.kind)) child(heading, 'span', 'kind-pill', msg.kind);
    child(inner, 'div', 'bubble', msg.body);
  }
  messages.scrollTop = messages.scrollHeight;
}
function renderInspector() {
  const participants = $('participants'); participants.replaceChildren();
  for (const id of room().participantIds) {
    const a = teammate(id); if (!a) continue;
    const item = child(participants, 'div', 'inspector-person'); item.append(createAvatar(id));
    const info = child(item, 'div'); child(info, 'span', 'name', a.name); child(info, 'span', 'role', a.title);
  }
  const tasks = $('taskList'); tasks.replaceChildren();
  const linked = state.tasks.filter(t => t.conversationId === room().id);
  if (!linked.length) child(tasks, 'div', 'work-empty', 'No delegated work yet. Use the Delegate mode to create a Paperclip task.');
  for (const t of linked) {
    const box = child(tasks, 'div', 'task-card');
    child(box, 'div', 'task-id', t.identifier);
    child(box, 'div', 'task-title', t.title);
    child(box, 'div', 'task-status', `${t.status} · ${teammate(t.assigneeId)?.name || t.assigneeId}`);
    if (t.refreshError) child(box, 'div', 'task-status', `Refresh error: ${t.refreshError}`);
  }
}
function renderModes() {
  const selected = room();
  $('roomTitle').textContent = selected.title;
  $('roomSubtitle').textContent = selected.type === 'group' ? `${selected.participantIds.length} AI teammates · Group conversation` : `Direct conversation · ${teammate(selected.participantIds[0])?.title || 'Teammate'}`;
  $('roomSymbol').textContent = selected.type === 'group' ? '#' : teammate(selected.participantIds[0])?.icon || '✦';
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === currentMode));
  $('delegateTarget').hidden = currentMode !== 'delegate';
  const hints = { ask: 'One teammate · Auto-routed by @mention', discuss: 'Bounded round · Up to 3 agent replies', compare: 'Independent model outputs · 3 models', fusion: 'OpenRouter multi-model deliberation', delegate: 'Create an assigned Paperclip task' };
  $('modeHint').textContent = hints[currentMode];
  const assignee = $('assignee'); assignee.replaceChildren();
  for (const id of selected.participantIds.filter(id => teammate(id)?.enabled)) {
    const option = elem('option', '', teammate(id)?.name || id); option.value = id; assignee.append(option);
  }
  if (selected.participantIds.includes('builder') && teammate('builder')?.enabled) assignee.value = 'builder';
}
function render() { if (!state) return; renderNavigation(); renderModes(); renderInspector(); renderMessages(); renderPage(); }
function setBusy(value, message = '') {
  busy = value; $('sendButton').disabled = value; $('addRoom').disabled = value;
  $('operationState').hidden = !value;
  $('operationState').textContent = message;
}
$('modeSwitch').addEventListener('click', event => {
  const button = event.target.closest('[data-mode]'); if (!button) return;
  currentMode = button.dataset.mode; renderModes();
});
$('composerForm').addEventListener('submit', async event => {
  event.preventDefault();
  const body = $('draft').value.trim(); if (!body || busy) return;
  const conversationId = room().id;
  const mode = currentMode;
  const assignee = $('assignee').value;
  $('draft').value = '';
  setBusy(true, mode === 'delegate' ? 'Creating a Paperclip task…' : mode === 'fusion' ? 'Running multi-model deliberation…' : mode === 'compare' ? 'Comparing independent models…' : 'Getting teammate replies…');
  try { await request(`/api/conversations/${conversationId}/messages`, { method: 'POST', body: JSON.stringify({ body, mode, assignee }) }); }
  catch (error) { toast(error.message); }
  finally { setBusy(false); render(); }
});
$('draft').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('composerForm').requestSubmit(); } });
$('addRoom').onclick = () => {
  const options = $('roomParticipants'); options.replaceChildren();
  for (const a of state.teammates) {
    if (!a.enabled) continue;
    const label = child(options, 'label');
    const input = elem('input'); input.type = 'checkbox'; input.name = 'participant'; input.value = a.id; input.checked = true;
    label.append(input); child(label, 'span', '', a.name);
  }
  $('newRoomName').value = ''; $('newRoomDialog').showModal();
};
$('closeRoom').onclick = $('cancelRoom').onclick = () => $('newRoomDialog').close();
$('roomForm').addEventListener('submit', async event => {
  event.preventDefault();
  const title = $('newRoomName').value.trim();
  const participantIds = [...document.querySelectorAll('#roomParticipants input:checked')].map(x => x.value);
  try {
    const response = await request('/api/conversations', { method: 'POST', body: JSON.stringify({ title, participantIds }) });
    $('newRoomDialog').close(); setRoom(response.room.id);
  } catch (err) { toast(err.message); }
});
$('refreshTasks').onclick = async () => { try { await request('/api/tasks/refresh', { method: 'POST' }); render(); toast('Task statuses refreshed'); } catch (error) { toast(error.message); } };
$('toggleInfo').onclick = () => $('inspector').classList.toggle('visible');
function renderPage() {
  const settings = location.hash === '#settings';
  $('settingsPage').hidden = !settings;
  $('chatPage').hidden = settings;
  $('inspector').classList.toggle('hidden', settings);
  document.querySelector('.shell').classList.toggle('show-settings', settings);
  $('openSettings').classList.toggle('active', settings);
  if (settings) document.querySelectorAll('#agentList .active, #roomList .active').forEach(node => node.classList.remove('active'));
}
let runtimeState = null;
let runtimeLoading = false;
function renderRuntimeSettings() {
  const cards = $('runtimeCards'); cards.replaceChildren();
  for (const runtime of runtimeState.runtimes) {
    const card = child(cards, 'fieldset', 'agent-settings-card runtime-card'); card.dataset.runtime = runtime.id;
    child(card, 'legend', 'sr-only', runtime.name);
    const heading = child(card, 'div', 'agent-settings-heading');
    child(heading, 'div', 'agent-avatar avatar-model', runtime.icon);
    const identity = child(heading, 'div', 'agent-settings-identity');
    child(identity, 'strong', '', runtime.name);
    child(identity, 'span', '', runtime.vendor + ' · ' + (runtime.kind === 'cli' ? 'Agent CLI' : 'Desktop app'));
    const badge = child(heading, 'span', 'runtime-status ' + (runtime.installed ? 'installed' : ''), runtime.installed ? 'Detected' : 'Not found');
    const toggle = child(heading, 'label', 'availability-toggle');
    const enabled = child(toggle, 'input'); enabled.type = 'checkbox'; enabled.name = 'enabled'; enabled.checked = runtime.selected;
    child(toggle, 'span', '', 'Enable');
    if (runtime.executablePath) child(card, 'p', 'runtime-path', runtime.executablePath);
    else child(card, 'p', 'runtime-missing', 'No executable found in the scanned locations.');
    if (runtime.error) child(card, 'p', 'runtime-error', runtime.error);
    const details = child(card, 'details', 'runtime-details'); child(details, 'summary', '', 'Custom executable path');
    const label = child(details, 'label', 'settings-field'); child(label, 'span', '', runtime.name + ' executable path');
    const input = child(label, 'input'); input.name = 'executablePath'; input.value = runtime.configuredPath; input.maxLength = 2048;
    input.placeholder = runtime.executablePath || (runtimeState.platform === 'win32' ? 'C:\\path\\to\\agent.exe' : '/absolute/path/to/agent');
    child(label, 'small', '', 'Optional. Leave blank for automatic discovery. Enter a file path, without command arguments.');
    if (runtime.kind === 'desktop') child(card, 'p', 'runtime-caption', 'Desktop installation detected separately from an agent CLI. An execution adapter is still required.');
  }
  $('runtimeCount').textContent = runtimeState.runtimes.filter(r => r.installed).length + ' detected';
  $('scanStatus').textContent = 'Last scanned ' + new Date(runtimeState.scannedAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) + ' · PATH and common install locations on this computer. WSL installations are not scanned.';
}
async function scanRuntimes() {
  if (runtimeLoading) return;
  runtimeLoading = true; $('scanRuntimes').disabled = true; $('saveRuntimeSettings').disabled = true;
  $('scanStatus').textContent = 'Scanning installed runtimes…';
  try {
    runtimeState = await request('/api/settings/runtimes'); renderRuntimeSettings();
    $('settingsStatus').textContent = 'Runtime preferences are saved on this computer.';
  } catch (error) { $('scanStatus').textContent = 'Scan failed: ' + error.message; }
  finally { runtimeLoading = false; $('scanRuntimes').disabled = false; $('saveRuntimeSettings').disabled = !runtimeState; }
}
$('scanRuntimes').onclick = scanRuntimes;
$('runtimeSettingsForm').addEventListener('input', () => { $('settingsStatus').textContent = 'You have unsaved changes. Save to apply paths and availability. Rescan reloads saved preferences.'; });
$('runtimeSettingsForm').addEventListener('submit', async event => {
  event.preventDefault(); if (runtimeLoading || !runtimeState) return;
  const runtimes = [...document.querySelectorAll('[data-runtime]')].map(card => ({ id: card.dataset.runtime, enabled: card.elements.namedItem('enabled').checked, executablePath: card.elements.namedItem('executablePath').value.trim() }));
  runtimeLoading = true; $('saveRuntimeSettings').disabled = true; $('scanRuntimes').disabled = true;
  try {
    runtimeState = await request('/api/settings/runtimes', { method: 'PUT', body: JSON.stringify({ runtimes }) });
    renderRuntimeSettings(); $('settingsStatus').textContent = 'Runtime preferences saved.';
  } catch (error) { $('settingsStatus').textContent = error.message; }
  finally { runtimeLoading = false; $('saveRuntimeSettings').disabled = false; $('scanRuntimes').disabled = false; }
});
window.addEventListener('hashchange', () => { renderPage(); if (location.hash === '#settings' && !runtimeState) scanRuntimes(); });
try {
  state = await request('/api/state');
  if (!state.conversations.some(c => c.id === currentRoomId)) currentRoomId = state.conversations[0].id;
  currentMode = room().type === 'group' ? 'discuss' : 'ask';
  render();
  if (location.hash === '#settings') scanRuntimes();
} catch (err) { toast(`Cannot connect to local workspace: ${err.message}`); }
