import { renderMarkdown } from './markdown.js';

const $ = id => document.getElementById(id);
let state = null;
let currentRoomId = localStorage.getItem('teammates-room') || 'product-room';
let currentMode = 'discuss';
let busy = false;
let conversationMutation = false;
let pendingDeleteId;
let timer;
let chatRuntimeId = localStorage.getItem('teammates-chat-runtime') || 'auto';
let chatRuntimes = [];
let layoutPrefs = { leftCollapsed: false, rightCollapsed: false };
let rightOverlayOpen = false;
const wideLayout = matchMedia('(min-width:1151px)');
let layoutSave = Promise.resolve();
function renderPanels() {
  const auxiliary = ['#settings', '#status'].includes(location.hash);
  const rightVisible = !auxiliary && !layoutPrefs.rightCollapsed && (wideLayout.matches || rightOverlayOpen);
  const shell = document.querySelector('.shell');
  shell.classList.toggle('left-collapsed', layoutPrefs.leftCollapsed);
  shell.classList.toggle('right-collapsed', !rightVisible);
  $('inspector').classList.toggle('visible', rightVisible && !wideLayout.matches);
  for (const button of document.querySelectorAll('[data-toggle-sidebar]')) {
    button.setAttribute('aria-expanded', String(!layoutPrefs.leftCollapsed));
    button.setAttribute('aria-label', layoutPrefs.leftCollapsed ? 'Show left panel' : 'Hide left panel');
    button.title = button.getAttribute('aria-label');
  }
  $('toggleInfo').setAttribute('aria-expanded', String(rightVisible));
  $('toggleInfo').setAttribute('aria-label', rightVisible ? 'Hide right panel' : 'Show right panel');
  $('toggleInfo').title = $('toggleInfo').getAttribute('aria-label');
}
function saveLayout() {
  const settings = { ...layoutPrefs }; if (state) state.uiSettings = settings;
  layoutSave = layoutSave.then(() => request('/api/settings/layout', { method: 'PUT', body: JSON.stringify(settings) })).catch(error => toast('Could not save panel layout: ' + error.message));
  renderPanels();
}
for (const button of document.querySelectorAll('[data-toggle-sidebar]')) button.onclick = () => { layoutPrefs.leftCollapsed = !layoutPrefs.leftCollapsed; saveLayout(); };
wideLayout.addEventListener('change', () => { rightOverlayOpen = false; renderPanels(); });
let planUsage = [];
let usageTask;
function renderPlanUsage() {
  const cards = $('planUsageCards'); cards.replaceChildren();
  for (const agent of planUsage) {
    const card = child(cards, 'section', 'usage-card'); card.dataset.usageAgent = agent.runtimeId;
    const heading = child(card, 'div', 'usage-card-heading');
    child(heading, 'strong', '', chatRuntimeNames[agent.runtimeId]);
    if (agent.plan) child(heading, 'span', 'usage-plan', agent.plan);
    if (!agent.windows.length) child(card, 'p', 'usage-unavailable', agent.reason || 'Usage unavailable.');
    for (const window of agent.windows) {
      const row = child(card, 'div', 'usage-window');
      const label = child(row, 'div', 'usage-window-label');
      child(label, 'span', '', `${window.bucket} · ${window.label}`);
      child(label, 'strong', '', window.usedPercent === null ? window.limitStatus === 'rejected' ? 'Limit reached' : 'Percentage unavailable' : `${Math.round(window.usedPercent)}% used`);
      if (window.usedPercent !== null) {
        const bar = child(row, 'progress', window.usedPercent >= 90 ? 'usage-high' : ''); bar.max = 100; bar.value = window.usedPercent;
        bar.setAttribute('aria-label', `${chatRuntimeNames[agent.runtimeId]} ${window.label} usage`);
      }
      if (window.resetsAt) {
        const reset = new Date(window.resetsAt);
        child(row, 'small', 'usage-reset', `${reset.getTime() <= Date.now() ? 'Window ended' : 'Resets'} ${reset.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
      }
    }
    if (agent.stale) child(card, 'p', 'usage-stale', agent.reason);
    if (agent.updatedAt) child(card, 'small', 'usage-source', `${agent.source || 'Agent report'} · ${new Date(agent.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
  }
  const selectedIds = currentMode === 'compare' && state ? compareAgentIds() : [chatRuntimeId === 'auto' ? chatRuntimes.find(r => r.enabled)?.id || 'codex' : chatRuntimeId];
  const relevant = planUsage.filter(agent => selectedIds.includes(agent.runtimeId));
  const reached = relevant.find(agent => agent.windows.some(window => window.limitStatus === 'rejected'));
  const known = relevant.flatMap(agent => agent.windows.filter(window => window.usedPercent !== null).map(window => ({ ...window, runtimeId: agent.runtimeId, stale: agent.stale || window.resetsAt && Date.parse(window.resetsAt) <= Date.now() })));
  const mostUsed = known.sort((a, b) => b.usedPercent - a.usedPercent)[0];
  $('usageSummary').textContent = reached ? `${chatRuntimeNames[reached.runtimeId]} · Limit reached` : mostUsed ? `${chatRuntimeNames[mostUsed.runtimeId]} ${Math.round(mostUsed.usedPercent)}%${mostUsed.stale ? ' · stale' : ''}` : planUsage.length ? 'Unavailable' : 'Checking…';
}
function loadPlanUsage(refresh = false) {
  if (usageTask) return usageTask;
  $('refreshPlanUsage').disabled = true;
  usageTask = (async () => {
    try {
      const result = await request(`/api/usage${refresh ? '?refresh=1' : ''}`);
      planUsage = result.agents; renderPlanUsage();
      $('planUsageUpdated').textContent = `Checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    } catch { $('planUsageUpdated').textContent = 'Could not check plan usage. Try Refresh.'; $('usageSummary').textContent = 'Unavailable'; }
    finally { $('refreshPlanUsage').disabled = false; usageTask = null; }
  })();
  return usageTask;
}
$('refreshPlanUsage').onclick = () => loadPlanUsage(true);
$('planUsage').addEventListener('toggle', event => { if (event.newState === 'open') loadPlanUsage(); });
setInterval(() => { if (!document.hidden) loadPlanUsage(); }, 60000);
const chatRuntimeNames = { codex: 'Codex', claude: 'Claude Code', 'cursor-agent': 'Cursor Agent' };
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
  const conversation = room();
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
  const configured = chatModelDefaults[id];
  if (id === 'cursor-agent') return configured ? `Default (${configured.label || modelName(id, configured.id)})${configured.premium ? '' : ' · billing varies'}` : 'CLI default (billing varies)';
  return configured ? `Default (${modelName(id, configured.id)})` : 'CLI default model';
}
function defaultModelTitle(id) {
  const configured = chatModelDefaults[id];
  if (id === 'cursor-agent') {
    if (!configured) return 'No model found in your Cursor CLI config; Cursor picks one, and billing varies.';
    return `From your Cursor CLI config, ~/.cursor/cli-config.json (${configured.id}). ${configured.premium ? 'Covered by the Premium quota.' : 'Not in the Premium list, so billing varies.'}`;
  }
  if (!configured) return id === 'claude' ? 'No model set in Claude settings; Claude Code picks one for your plan.' : '';
  return configured.source === 'env' ? `From ANTHROPIC_MODEL (${configured.id}).` : `From "model" in your Claude Code settings.json (${configured.id}).`;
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
let chatModelSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-chat-models')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) chatModelSelections = saved; } catch {}
let askTeammateSelections = {};
try { const saved = JSON.parse(localStorage.getItem('convoke-ask-teammates')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) askTeammateSelections = saved; } catch {}
function resolvedRuntime() {
  if (chatRuntimeId !== 'auto') return chatRuntimes.find(r => r.id === chatRuntimeId);
  return Object.keys(chatRuntimeNames).map(id => chatRuntimes.find(r => r.id === id)).find(r => r?.enabled);
}
// Model chosen in the composer for a runtime; falls back to that runtime's saved default.
function chatModel(id = resolvedRuntime()?.id) {
  if (!id) return '';
  return chatModelSelections[id] ?? chatRuntimes.find(runtime => runtime.id === id)?.model ?? '';
}
function askTeammates() {
  const selected = room();
  return selected ? selected.participantIds.filter(id => teammate(id)?.enabled) : [];
}
function askTeammate() {
  const ids = askTeammates();
  const saved = askTeammateSelections[room()?.id];
  return ids.includes(saved) ? saved : ids[0];
}
function renderSinglePicker() {
  const runtime = resolvedRuntime();
  const id = runtime?.id;
  // Teammate: only meaningful in Ask, and only when there is more than one to choose from.
  const teammates = askTeammates();
  const teammateField = $('askTeammateField');
  teammateField.hidden = currentMode !== 'ask' || teammates.length < 2;
  const teammateSelect = $('askTeammate');
  teammateSelect.replaceChildren();
  for (const tid of teammates) { const option = child(teammateSelect, 'option', '', `${teammate(tid)?.icon || ''} ${teammate(tid)?.name || tid}`.trim()); option.value = tid; }
  teammateSelect.value = askTeammate() || '';
  teammateSelect.disabled = busy;
  // Model: catalog for the resolved agent, plus CLI default and a custom ID.
  const select = $('chatModel'); const custom = $('chatCustomModel');
  const model = chatModel(id);
  select.replaceChildren();
  const defaults = child(select, 'option', '', defaultModelLabel(id)); defaults.value = ''; defaults.title = defaultModelTitle(id);
  const choices = [...(id ? chatModels[id] || [] : [])];
  if (model && !choices.some(choice => choice.id === model)) choices.unshift({ id: model, label: id === 'cursor-agent' ? `${model} (outside Premium list; billing varies)` : model });
  appendModelChoices(select, choices);
  if (id) { const other = child(select, 'option', '', 'Custom model…'); other.value = '__custom__'; }
  select.value = model;
  select.disabled = busy || !runtime?.enabled;
  if (select.value !== '__custom__') custom.hidden = true;
  custom.disabled = busy;
  $('chatRuntimeHint').textContent = runtime?.enabled
    ? `${chatRuntimeId === 'auto' ? 'Auto → ' : ''}${chatRuntimeNames[id]} · ${model ? modelName(id, model) : defaultModelLabel(id)}`
    : 'Agent unavailable · check Status / Settings';
}
function saveChatModel(model) {
  const id = resolvedRuntime()?.id; if (!id) return;
  chatModelSelections[id] = model;
  localStorage.setItem('convoke-chat-models', JSON.stringify(chatModelSelections));
  renderSinglePicker(); renderInspector();
}
$('chatModel').onchange = () => {
  const custom = $('chatCustomModel');
  if ($('chatModel').value === '__custom__') { custom.hidden = false; custom.value = chatModel(); custom.focus(); return; }
  saveChatModel($('chatModel').value);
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
$('askTeammate').onchange = () => {
  askTeammateSelections[room().id] = $('askTeammate').value;
  localStorage.setItem('convoke-ask-teammates', JSON.stringify(askTeammateSelections));
  renderInspector();
};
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
function renderCompareAgents() {
  if (!room()) return;
  const comparing = currentMode === 'compare';
  $('singleAgentPicker').hidden = comparing || currentMode === 'delegate';
  renderSinglePicker();
  $('compareAgentPicker').hidden = !comparing;
  const ids = compareAgentIds();
  const list = $('compareAgentList'); list.replaceChildren();
  for (const id of ids) {
    const runtime = chatRuntimes.find(r => r.id === id);
    const chip = child(list, 'div', `compare-agent-chip${runtime?.enabled ? '' : ' unavailable'}`);
    const identity = child(chip, 'div');
    child(identity, 'strong', '', chatRuntimeNames[id]);
    const model = compareModel(id);
    const modelLabel = child(identity, 'label', 'compare-model-field');
    child(modelLabel, 'span', 'sr-only', `${chatRuntimeNames[id]} model`);
    const modelSelect = child(modelLabel, 'select', 'compare-model-select');
    modelSelect.dataset.agent = id; modelSelect.setAttribute('aria-label', `${chatRuntimeNames[id]} model`);
    modelSelect.title = { codex: 'Options from the local Codex model catalog, saved settings, and custom model IDs.', claude: 'Claude model aliases, saved settings, and custom model IDs. Availability depends on your account.', 'cursor-agent': 'Premium quota: Grok 4.7, Grok 4.6, Grok 4.5, and Composer 2.5. Available variants are discovered from Cursor CLI. Other models require prepaid credit.' }[id];
    modelSelect.disabled = busy || !runtime?.enabled;
    const defaults = child(modelSelect, 'option', '', defaultModelLabel(id)); defaults.value = ''; defaults.title = defaultModelTitle(id);
    const choices = [...(chatModels[id] || [])];
    if (model && !choices.some(choice => choice.id === model)) choices.unshift({ id: model, label: id === 'cursor-agent' ? `${model} (outside Premium list; billing varies)` : model });
    appendModelChoices(modelSelect, choices);
    const custom = child(modelSelect, 'option', '', id === 'cursor-agent' ? 'Custom model (billing varies)…' : 'Custom model…'); custom.value = '__custom__';
    modelSelect.value = model;
    const customInput = child(modelLabel, 'input', 'compare-custom-model');
    customInput.hidden = true; customInput.value = model; customInput.placeholder = 'Enter model ID'; customInput.maxLength = 150;
    customInput.setAttribute('aria-label', `Custom model for ${chatRuntimeNames[id]}`);
    modelSelect.onchange = () => {
      if (modelSelect.value === '__custom__') { customInput.hidden = false; customInput.focus(); }
      else saveCompareModel(id, modelSelect.value);
    };
    const applyCustom = () => {
      const value = customInput.value.trim();
      if (!validModelId(value)) { customInput.setCustomValidity('Enter a valid model ID.'); customInput.reportValidity(); return; }
      customInput.setCustomValidity(''); saveCompareModel(id, value);
    };
    customInput.oninput = () => customInput.setCustomValidity('');
    customInput.onchange = applyCustom;
    customInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); applyCustom(); } };
    if (id === 'cursor-agent') child(identity, 'small', '', 'Premium quota · Grok 4.5–4.7 & Composer 2.5');
    if (!runtime?.enabled) child(identity, 'small', '', 'Unavailable · check Settings');
    const remove = child(chip, 'button', 'compare-agent-remove', '×'); remove.type = 'button'; remove.disabled = busy;
    remove.setAttribute('aria-label', `Remove ${chatRuntimeNames[id]} from comparison`);
    remove.onclick = () => changeCompareAgents(ids.filter(selected => selected !== id));
  }
  const available = chatRuntimes.filter(r => r.enabled && !ids.includes(r.id));
  const picker = $('compareAddAgent'); picker.replaceChildren();
  const placeholder = child(picker, 'option', '', available.length ? '+ Add agent…' : 'All available agents added'); placeholder.value = '';
  for (const runtime of available) { const option = child(picker, 'option', '', chatRuntimeNames[runtime.id]); option.value = runtime.id; }
  picker.disabled = busy || !available.length;
  const missing = ids.some(id => !chatRuntimes.find(r => r.id === id)?.enabled);
  $('compareAgentHint').textContent = missing ? 'Remove unavailable agents or enable them in Settings.' : ids.length < 2 ? 'Add at least two agents to compare their answers.' : `${ids.length} agents will respond side by side.`;
  $('sendButton').disabled = busy || comparing && (ids.length < 2 || missing);
  renderPlanUsage();
}
$('compareAddAgent').onchange = () => { const id = $('compareAddAgent').value; if (id && !busy) changeCompareAgents([...compareAgentIds(), id]); };
function elem(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = String(text); return node; }
function child(parent, tag, cls, text) { const node = elem(tag, cls, text); parent.append(node); return node; }
function teammate(id) { return state?.teammates.find(t => t.id === id); }
function createAvatar(id) {
  const agent = teammate(id);
  const node = elem('div', `agent-avatar avatar-${agent ? agent.id : id === 'you' ? 'you' : id === 'fusion' ? 'fusion' : /^(model|local):/.test(id) ? 'model' : 'system'}`);
  node.textContent = agent?.icon || (id === 'you' ? 'Y' : id === 'fusion' ? '✧' : /^(model|local):/.test(id) ? '◈' : '●');
  return node;
}
function room() { return state.conversations.find(c => c.id === currentRoomId) || state.conversations.find(c => !c.archivedAt); }
function setRoom(id) {
  if (['#settings', '#status'].includes(location.hash)) location.hash = '#chat';
  currentRoomId = id;
  localStorage.setItem('teammates-room', id);
  currentMode = room()?.type === 'group' ? 'discuss' : 'ask';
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
    const direct = state.conversations.find(c => c.type === 'direct' && !c.archivedAt && c.participantIds[0] === a.id);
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
  for (const c of state.conversations.filter(c => !c.archivedAt)) {
    const button = elem('button', 'nav-item');
    if (c.id === currentRoomId) button.classList.add('active');
    child(button, 'div', 'nav-icon', c.type === 'group' ? '#' : '✦');
    const metadata = child(button, 'div', 'item-meta');
    child(metadata, 'span', 'item-name', c.title);
    child(metadata, 'span', 'item-sub', `${c.participantIds.length} teammates`);
    button.onclick = () => setRoom(c.id);
    rooms.append(button);
  }
  const archived = state.conversations.filter(c => c.archivedAt);
  $('archiveCount').textContent = archived.length;
  const archiveList = $('archiveList'); archiveList.replaceChildren();
  for (const c of archived) {
    const button = child(archiveList, 'button', 'nav-item' + (c.id === currentRoomId ? ' active' : ''));
    button.title = c.title;
    child(button, 'span', 'nav-icon', '▤'); child(button, 'span', 'item-name', c.title);
    button.onclick = () => setRoom(c.id);
  }
  const caps = $('connectionStatus'); caps.replaceChildren();
  child(caps, 'span', chatRuntimes.some(r => r.enabled) ? 'connected' : '', `Local agents ${chatRuntimes.filter(r => r.enabled).length} ●`);
  child(caps, 'span', state.capabilities.paperclip ? 'connected' : '', `Paperclip ${state.capabilities.paperclip ? '●' : '○'}`);
}
function modelLabel(model, requestedModel) { return model ? `Model: ${model}` : requestedModel ? `Model: ${requestedModel} (selected)` : 'Model: CLI default (not disclosed)'; }
function typingCard(parent, agent, waiting = false) {
  const card = child(parent, 'article', 'message typing-message');
  card.append(createAvatar(`local:${agent.runtimeId}`));
  const inner = child(card, 'div', 'message-body');
  child(inner, 'div', 'message-name', chatRuntimeNames[agent.runtimeId] || agent.runtimeName);
  child(inner, 'div', 'model-label', agent.model || agent.requestedModel ? modelLabel(agent.model, agent.requestedModel) : 'Model: awaiting agent');
  const status = child(inner, 'div', 'typing-status', waiting ? 'Waiting to respond…' : `${chatRuntimeNames[agent.runtimeId] || agent.runtimeName} is typing`);
  if (!waiting) child(status, 'span', 'typing-dots', '•••');
  return card;
}
function renderMessages({ preserveScroll = false } = {}) {
  const messages = $('messages');
  const previousTop = messages.scrollTop;
  const atBottom = messages.scrollHeight - messages.clientHeight - previousTop < 70;
  messages.replaceChildren();
  if (!room()) return;
  const items = state.messages.filter(m => m.conversationId === room().id);
  const operation = state.operations?.find(item => item.conversationId === room().id);
  const active = operation?.agents || [];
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
  if (!items.length) {
    const empty = child(messages, 'div', 'empty'); const content = child(empty, 'div', 'empty-inner');
    child(content, 'span', 'empty-glyph', '✧');
    child(content, 'strong', `Start a conversation in ${room().title}`);
    child(content, 'p', 'Ask a question, invite multiple teammates, or explore several AI perspectives. Use @Builder or @Researcher for a focused response.');
  }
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
    const wrap = child(parent, 'article', `message ${msg.senderId === 'you' ? 'you' : ''} ${msg.kind || 'message'}`);
    wrap.append(createAvatar(msg.senderId));
    const inner = child(wrap, 'div', 'message-body');
    const heading = child(inner, 'div', 'message-top');
    const name = teammate(msg.senderId)?.name || (msg.senderId === 'you' ? 'You' : msg.senderId === 'fusion' ? 'Synthesis' : msg.senderId.startsWith('local:') ? chatRuntimeNames[msg.senderId.slice(6)] || msg.senderId.slice(6) : msg.senderId.startsWith('model:') ? msg.senderId.replace('model:', '') : 'System');
    child(heading, 'span', 'message-name', name);
    child(heading, 'time', 'time', new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    if (['comparison', 'fusion', 'task'].includes(msg.kind)) child(heading, 'span', 'kind-pill', msg.kind);
    if (msg.runtimeName && !msg.senderId.startsWith('local:')) child(heading, 'span', 'kind-pill', msg.runtimeName);
    if (msg.runtimeId || msg.senderId.startsWith('local:')) {
      const label = child(inner, 'div', 'model-label', modelLabel(msg.model, msg.requestedModel));
      label.title = msg.model ? 'Model reported by the agent.' : msg.requestedModel ? 'Model requested for this response. The CLI did not disclose the resolved model ID.' : 'The CLI returned no model metadata. Choose a model in Compare to request a specific model.';
    }
    const bubble = child(inner, 'div', 'bubble');
    bubble.append(renderMarkdown(msg.body));
    if (msg.senderId === 'you' && msg.comparisonId) comparisonGroup(msg.comparisonId, msg.comparisonRuntimeIds);
  }
  for (const agent of active) {
    const grouped = comparisonGroups.get(operation.replyToId)?.slots.get(agent.runtimeId);
    if (!grouped || operation.mode === 'fusion' && items.some(m => m.replyToId === operation.replyToId && m.runtimeId === agent.runtimeId && m.kind === 'comparison')) typingCard(messages, agent);
  }
  messages.scrollTop = preserveScroll && !atBottom ? previousTop : messages.scrollHeight;
}
function renderInspector() {
  const participants = $('participants'); participants.replaceChildren();
  const comparing = currentMode === 'compare';
  for (const id of comparing ? compareAgentIds() : room().participantIds) {
    const a = comparing ? chatRuntimes.find(r => r.id === id) : teammate(id);
    if (!a) continue;
    const item = child(participants, 'div', 'inspector-person'); item.append(createAvatar(comparing ? `local:${id}` : id));
    const info = child(item, 'div'); child(info, 'span', 'name', comparing ? chatRuntimeNames[id] : a.name); child(info, 'span', 'role', comparing ? a.enabled ? (compareModel(id) ? modelName(id, compareModel(id)) : defaultModelLabel(id)) : 'Unavailable' : a.title);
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
  const hints = { ask: 'One teammate · Selected local CLI', discuss: 'Up to 3 teammate replies · Selected local CLI', compare: 'Independent answers · Selected agents (minimum 2)', fusion: 'Compare local CLIs, then synthesize with selected agent', delegate: 'Create an assigned Paperclip task' };
  $('modeHint').textContent = hints[currentMode];
  const assignee = $('assignee'); assignee.replaceChildren();
  for (const id of selected.participantIds.filter(id => teammate(id)?.enabled)) {
    const option = elem('option', '', teammate(id)?.name || id); option.value = id; assignee.append(option);
  }
  if (selected.participantIds.includes('builder') && teammate('builder')?.enabled) assignee.value = 'builder';
  renderCompareAgents();
}
function render() {
  if (!state) return;
  const selected = room();
  currentRoomId = selected?.id || null;
  if (currentRoomId) localStorage.setItem('teammates-room', currentRoomId);
  else localStorage.removeItem('teammates-room');
  renderNavigation(); renderPage();
  $('archiveRoom').hidden = $('deleteRoom').hidden = !selected;
  document.querySelector('.compose-area').hidden = !selected || Boolean(selected.archivedAt);
  $('archiveRoom').textContent = selected?.archivedAt ? 'Restore' : 'Archive';
  const running = state.operations?.some(operation => operation.conversationId === selected?.id);
  $('archiveRoom').disabled = $('deleteRoom').disabled = busy || conversationMutation || running;
  if (!selected) {
    $('roomTitle').textContent = 'No conversation selected';
    $('roomSubtitle').textContent = 'Create a conversation or open an archived one';
    $('roomSymbol').textContent = '#'; $('messages').replaceChildren();
    const empty = child($('messages'), 'div', 'empty');
    child(empty, 'p', '', 'Start a conversation with a teammate, use + to create a room, or restore a conversation from Archived.');
    $('participants').replaceChildren(); $('taskList').replaceChildren(); return;
  }
  renderModes(); renderInspector(); renderMessages();
  if (selected.archivedAt) $('roomSubtitle').textContent = 'Archived conversation · Restore to continue chatting';
}
$('archiveRoom').onclick = async () => {
  const selected = room(); if (!selected || busy || conversationMutation) return;
  const archived = !selected.archivedAt;
  conversationMutation = true; render();
  try {
    await request('/api/conversations/' + selected.id, { method: 'PATCH', body: JSON.stringify({ archived }) });
    if (archived) { currentRoomId = null; $('archivedRooms').open = true; }
    toast(archived ? 'Conversation archived' : 'Conversation restored');
  } catch (error) { toast(error.message); }
  finally { conversationMutation = false; render(); }
};
$('deleteRoom').onclick = () => {
  const selected = room(); if (!selected || busy || conversationMutation) return;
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
  busy = value; $('sendButton').disabled = value; $('addRoom').disabled = value;
  $('chatRuntime').disabled = value;
  $('operationState').hidden = !value;
  $('operationState').textContent = message;
  renderCompareAgents();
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
async function pollChatProgress() {
  try {
    state = await request('/api/state');
    renderMessages({ preserveScroll: true });
    const operation = state.operations?.find(item => item.conversationId === room().id);
    $('operationState').textContent = operation?.agents.length ? operation.agents.map(agent => `${chatRuntimeNames[agent.runtimeId] || agent.runtimeName} is typing`).join(' · ') : 'Preparing response…';
  } catch { /* The submit request reports connection errors. */ }
}
$('composerForm').addEventListener('submit', async event => {
  event.preventDefault();
  const body = $('draft').value.trim(); if (!body || busy || !room() || room().archivedAt) return;
  if (currentMode === 'compare') {
    for (const input of document.querySelectorAll('.compare-custom-model:not([hidden])')) {
      if (!validModelId(input.value.trim())) { input.setCustomValidity('Enter a valid model ID.'); input.reportValidity(); return; }
    }
  }
  const conversationId = room().id;
  const mode = currentMode;
  const assignee = $('assignee').value;
  const runtimeId = chatRuntimeId;
  if (mode !== 'compare' && mode !== 'delegate' && !$('chatCustomModel').hidden) {
    const value = $('chatCustomModel').value.trim();
    if (!validModelId(value)) { $('chatCustomModel').setCustomValidity('Enter a valid model ID.'); $('chatCustomModel').reportValidity(); return; }
    saveChatModel(value);
  }
  const model = mode === 'compare' || mode === 'delegate' ? '' : chatModel();
  const teammateId = mode === 'ask' ? askTeammate() : undefined;
  const compareRuntimeIds = mode === 'compare' ? compareAgentIds() : undefined;
  const compareModels = mode === 'compare' ? Object.fromEntries(compareRuntimeIds.map(id => [id, compareModel(id)])) : undefined;
  if (mode === 'compare' && (compareRuntimeIds.length < 2 || compareRuntimeIds.some(id => !chatRuntimes.find(r => r.id === id)?.enabled))) { renderCompareAgents(); return; }
  $('draft').value = '';
  setBusy(true, mode === 'delegate' ? 'Creating a Paperclip task…' : mode === 'fusion' ? 'Comparing local agents and synthesizing…' : mode === 'compare' ? 'Comparing local agents…' : `Waiting for ${mode === 'ask' && teammateId ? `${teammate(teammateId)?.name} via ` : ''}${chatRuntimeNames[resolvedRuntime()?.id] || 'a local agent'}…`);
  chatPollTimer = setInterval(refreshChatProgress, 500);
  try { await request(`/api/conversations/${conversationId}/messages`, { method: 'POST', body: JSON.stringify({ body, mode, assignee, runtimeId, model, teammateId, compareRuntimeIds, compareModels }) }); }
  catch (error) { toast(error.message); }
  finally { clearInterval(chatPollTimer); await chatPollTask; await refreshChatProgress(); setBusy(false); render(); loadPlanUsage(true); }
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
$('toggleInfo').onclick = () => {
  const visible = $('toggleInfo').getAttribute('aria-expanded') === 'true';
  layoutPrefs.rightCollapsed = visible; rightOverlayOpen = !visible; saveLayout();
};
$('closeInfo').onclick = () => { layoutPrefs.rightCollapsed = true; rightOverlayOpen = false; saveLayout(); };
function renderPage() {
  const settings = location.hash === '#settings';
  const status = location.hash === '#status';
  const auxiliary = settings || status;
  $('settingsPage').hidden = !settings;
  $('statusPage').hidden = !status;
  $('chatPage').hidden = auxiliary;
  $('inspector').classList.toggle('hidden', auxiliary);
  document.querySelector('.shell').classList.toggle('show-settings', auxiliary);
  $('openSettings').classList.toggle('active', settings);
  $('openStatus').classList.toggle('active', status);
  for (const [id, active] of [['openSettings', settings], ['openStatus', status]]) {
    if (active) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  if (auxiliary) document.querySelectorAll('#agentList .active, #roomList .active').forEach(node => node.classList.remove('active'));
  renderPanels();
}
let statusLoading = false;
function updateChatRuntimes(result) {
  chatRuntimes = result.runtimes.filter(r => Object.hasOwn(chatRuntimeNames, r.id));
  const picker = $('chatRuntime'); picker.replaceChildren();
  const available = ['codex', 'claude', 'cursor-agent'].map(id => chatRuntimes.find(r => r.id === id)).filter(r => r?.enabled);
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
  chatRuntimeId = $('chatRuntime').value;
  localStorage.setItem('teammates-chat-runtime', chatRuntimeId);
  updateChatRuntimes({ runtimes: chatRuntimes });
};
async function loadChatRuntimes() {
  try { updateChatRuntimes(await request('/api/settings/runtimes')); }
  catch (error) { $('chatRuntimeHint').textContent = 'Could not check agents. Open Agent status to retry.'; }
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
    const priority = ['codex', 'claude', 'cursor', 'cursor-agent', 'gemini', 'opencode', 'antigravity'];
    for (const id of priority) {
      const runtime = result.runtimes.find(r => r.id === id);
      if (!runtime) continue;
      const status = !runtime.installed ? 'Not found' : runtime.enabled ? 'Available' : 'Disabled';
      const card = child(cards, 'article', 'agent-settings-card status-card');
      const heading = child(card, 'div', 'agent-settings-heading');
      child(heading, 'div', 'agent-avatar avatar-model', runtime.icon);
      const identity = child(heading, 'div', 'agent-settings-identity');
      child(identity, 'h3', '', runtime.name);
      child(identity, 'span', '', runtime.kind === 'cli' ? 'Agent CLI' : 'Desktop app');
      child(heading, 'span', 'runtime-status ' + (runtime.enabled ? 'installed' : ''), status);
      const facts = child(card, 'dl', 'status-facts');
      for (const [label, value] of [['Installation', runtime.installed ? 'Detected' : 'Not detected'], ['Workspace', runtime.selected ? 'Enabled' : 'Disabled'], ['Chat', Object.hasOwn(chatRuntimeNames, id) ? runtime.enabled ? 'Ready to try' : 'Unavailable' : 'No chat adapter'], ['Sign-in', 'Checked when you send']]) {
        const row = child(facts, 'div'); child(row, 'dt', '', label); child(row, 'dd', '', value);
      }
      if (runtime.executablePath) child(card, 'p', 'runtime-path', runtime.executablePath);
      else child(card, 'p', 'runtime-missing', 'No executable found in the scanned locations.');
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
    if (Object.hasOwn(chatRuntimeNames, runtime.id)) {
      const modelField = child(card, 'label', 'settings-field runtime-model');
      child(modelField, 'span', '', 'Chat model');
      const modelInput = child(modelField, 'input'); modelInput.name = 'model'; modelInput.value = runtime.model || ''; modelInput.maxLength = 150;
      modelInput.placeholder = 'CLI default';
      child(modelField, 'small', '', 'Optional model ID passed to this agent. Leave blank to use its default.');
    }
    const details = child(card, 'details', 'runtime-details'); child(details, 'summary', '', 'Custom executable path');
    const label = child(details, 'label', 'settings-field'); child(label, 'span', '', runtime.name + ' executable path');
    const input = child(label, 'input'); input.name = 'executablePath'; input.value = runtime.configuredPath; input.maxLength = 2048;
    input.placeholder = runtime.executablePath || (runtimeState.platform === 'win32' ? 'C:\\path\\to\\agent.exe' : '/absolute/path/to/agent');
    child(label, 'small', '', 'Optional. Leave blank for automatic discovery. Enter a file path, without command arguments.');
    if (runtime.kind === 'desktop') child(card, 'p', 'runtime-caption', 'Desktop installation detected separately from an agent CLI. For Cursor chat, install Cursor Agent CLI.');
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
  const runtimes = [...document.querySelectorAll('[data-runtime]')].map(card => ({ id: card.dataset.runtime, enabled: card.elements.namedItem('enabled').checked, executablePath: card.elements.namedItem('executablePath').value.trim(), model: card.elements.namedItem('model')?.value.trim() || '' }));
  runtimeLoading = true; $('saveRuntimeSettings').disabled = true; $('scanRuntimes').disabled = true;
  try {
    runtimeState = await request('/api/settings/runtimes', { method: 'PUT', body: JSON.stringify({ runtimes }) });
    renderRuntimeSettings(); updateChatRuntimes(runtimeState); loadChatModels(); $('settingsStatus').textContent = 'Runtime preferences saved.';
  } catch (error) { $('settingsStatus').textContent = error.message; }
  finally { runtimeLoading = false; $('saveRuntimeSettings').disabled = false; $('scanRuntimes').disabled = false; }
});
window.addEventListener('hashchange', () => { render(); if (location.hash === '#settings' && !runtimeState) scanRuntimes(); if (location.hash === '#status') refreshAgentStatus(); });
try {
  state = await request('/api/state');
  layoutPrefs = { ...layoutPrefs, ...state.uiSettings };
  if (!state.conversations.some(c => c.id === currentRoomId)) currentRoomId = state.conversations.find(c => !c.archivedAt)?.id;
  currentMode = room()?.type === 'group' ? 'discuss' : 'ask';
  render();
  loadChatRuntimes();
  loadChatModels();
  loadPlanUsage();
  if (location.hash === '#settings') scanRuntimes();
  if (location.hash === '#status') refreshAgentStatus();
} catch (err) { toast(`Cannot connect to local workspace: ${err.message}`); }
