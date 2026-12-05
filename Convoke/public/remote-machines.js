// Remote machines over SSH: the Settings list, the remote folder panel in the Workspace view,
// and the machine filter that groups the sidebar by computer.
const FILTER_KEY = 'convoke-machine-filter';
const AGENT_ORDER = ['claude', 'codex', 'opencode', 'gemini', 'aider'];

export function machineFilterMatches(filter, conversation) {
  if (!filter || filter === 'all') return true;
  if (filter === 'local') return !conversation.remote;
  return conversation.remote?.machineId === filter;
}

export function remoteLabel(remote, machines = []) {
  if (!remote) return '';
  const machine = machines.find(item => item.id === remote.machineId);
  const folder = String(remote.path || '').replace(/\/+$/, '').split('/').pop() || remote.path;
  return `${machine?.name || remote.machineId}: ${folder}`;
}

export function statusText(status) {
  if (!status) return 'Not checked yet';
  if (!status.ok) return status.error || 'Unavailable';
  const parts = ['Connected'];
  if (status.os) parts.push(status.os);
  if (status.agents?.length) parts.push(`agents: ${status.agents.join(', ')}`);
  else if (status.agents) parts.push('no agent CLIs found');
  return parts.join(' · ');
}

export function installRemoteMachines({ request, child, toast, confirmAction, getState, getRoom, openTerminal, startAgent, showDiff, onFilterChange }) {
  const $ = id => document.getElementById(id);
  let agentNames = {};
  let filter = 'all';
  try { filter = localStorage.getItem(FILTER_KEY) || 'all'; } catch {}
  let editingId = null;
  const remoteStatus = new Map(); // conversation id -> { loading, status, error }

  const machines = () => getState()?.machines || [];
  const machine = id => machines().find(item => item.id === id);

  async function saveMachines(list) {
    await request('/api/settings/machines', { method: 'PUT', body: JSON.stringify({ machines: list.map(({ status, ...rest }) => rest) }) });
  }

  async function check(id, button) {
    if (button) { button.disabled = true; button.textContent = 'Checking…'; }
    try {
      const { machine: result } = await request(`/api/machines/${encodeURIComponent(id)}/check`, { method: 'POST', body: '{}' });
      const state = getState();
      if (state?.machines) state.machines = state.machines.map(item => item.id === id ? result : item);
      if (!result.status?.ok) toast(`${result.name}: ${result.status?.error || 'Unavailable'}`, { tone: 'error' });
    } catch (error) { toast(error.message, { tone: 'error' }); }
    renderSettings();
    onFilterChange();
  }

  function dot(parent, status) {
    const node = child(parent, 'span', `machine-dot ${status ? (status.ok ? 'ok' : 'error') : 'unknown'}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function renderSettings() {
    const list = $('machineList');
    if (!list) return;
    list.replaceChildren();
    if (!machines().length) child(list, 'p', 'settings-help', 'No remote machines yet. Add one to attach folders on it to conversations.');
    for (const item of machines()) {
      const row = child(list, 'article', 'machine-row');
      const head = child(row, 'div', 'machine-row-head');
      const title = child(head, 'div', '');
      const name = child(title, 'h3', '');
      dot(name, item.status);
      name.append(item.name);
      child(title, 'span', 'plugin-meta', `${item.host}${item.port ? `:${item.port}` : ''} · ${item.id}`);
      const actions = child(head, 'div', 'machine-actions');
      const checkButton = child(actions, 'button', 'secondary-button', 'Check connection');
      checkButton.type = 'button';
      checkButton.onclick = () => check(item.id, checkButton);
      const edit = child(actions, 'button', 'secondary-button', 'Edit');
      edit.type = 'button';
      edit.onclick = () => showEditor(item);
      const status = child(row, 'p', `machine-status${item.status && !item.status.ok ? ' error' : ''}`, statusText(item.status));
      status.setAttribute('role', 'status');
    }
  }

  function showEditor(item) {
    editingId = item?.id || null;
    $('machineEditor').reset();
    $('machineName').value = item?.name || '';
    $('machineId').value = item?.id || '';
    $('machineId').readOnly = Boolean(item);
    $('machineHost').value = item?.host || '';
    $('machinePort').value = item?.port || '';
    $('machineIdentity').value = item?.identityFile || '';
    $('deleteMachine').hidden = !item;
    $('machineEditor').hidden = false;
    $('machineName').focus();
  }

  $('addMachine')?.addEventListener('click', () => showEditor(null));
  $('cancelMachine')?.addEventListener('click', () => { $('machineEditor').hidden = true; });
  $('machineName')?.addEventListener('input', () => {
    if (editingId || $('machineId').dataset.edited) return;
    $('machineId').value = $('machineName').value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 40);
  });
  $('machineId')?.addEventListener('input', () => { $('machineId').dataset.edited = '1'; });
  $('machineEditor')?.addEventListener('submit', async event => {
    event.preventDefault();
    const entry = { id: $('machineId').value.trim(), name: $('machineName').value.trim(), host: $('machineHost').value.trim(), port: $('machinePort').value.trim() || null, identityFile: $('machineIdentity').value.trim() };
    const list = machines().filter(item => item.id !== editingId);
    const index = machines().findIndex(item => item.id === editingId);
    if (index >= 0) list.splice(index, 0, entry); else list.push(entry);
    $('saveMachine').disabled = true;
    try {
      await saveMachines(list);
      $('machineEditor').hidden = true;
      delete $('machineId').dataset.edited;
      await refresh();
      await check(entry.id);
    } catch (error) { toast(error.message, { tone: 'error' }); }
    finally { $('saveMachine').disabled = false; }
  });
  $('deleteMachine')?.addEventListener('click', () => {
    const item = machine(editingId);
    if (!item) return;
    confirmAction(`Remove ${item.name}?`, 'Conversations must detach their folders on this machine first. Open terminals on it keep running until you close them.', false, async () => {
      try { await saveMachines(machines().filter(entry => entry.id !== item.id)); $('machineEditor').hidden = true; await refresh(); }
      catch (error) { toast(error.message, { tone: 'error' }); }
    }, { confirmLabel: 'Remove' });
  });

  async function refresh() {
    try {
      const result = await request('/api/machines');
      agentNames = Object.fromEntries(Object.entries(result.agents || {}).map(([id, agent]) => [id, agent.name]));
      const state = getState();
      if (state) state.machines = result.machines || [];
    } catch {}
    renderSettings();
    renderFilter();
  }

  // The sidebar's machine filter. Each chip shows the machine's connection and working terminal agents.
  function renderFilter() {
    const bar = $('machineFilter');
    if (!bar) return;
    const list = machines();
    if (filter !== 'all' && filter !== 'local' && !list.some(item => item.id === filter)) filter = 'all';
    bar.hidden = !list.length;
    bar.replaceChildren();
    if (!list.length) return;
    const conversations = (getState()?.conversations || []).filter(item => !item.archivedAt);
    const agents = getState()?.terminalAgents || [];
    const chip = (value, label, count, status, title) => {
      const button = child(bar, 'button', 'machine-chip');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(filter === value));
      if (status !== undefined) dot(button, status);
      button.append(label);
      if (count) child(button, 'span', 'machine-chip-count', String(count));
      button.title = title;
      button.onclick = () => { setFilter(filter === value && value !== 'all' ? 'all' : value); };
    };
    chip('all', 'All', 0, undefined, 'Show conversations on every machine');
    chip('local', 'This computer', conversations.filter(item => !item.remote).length, undefined, 'Conversations with no remote folder');
    for (const item of list) {
      const working = agents.filter(entry => entry.machine?.id === item.id && entry.agent?.state === 'working').length;
      const waiting = agents.filter(entry => entry.machine?.id === item.id && entry.agent?.state === 'blocked').length;
      const extra = [working && `${working} agent${working === 1 ? '' : 's'} working`, waiting && `${waiting} waiting for you`].filter(Boolean).join(', ');
      chip(item.id, item.name, conversations.filter(entry => entry.remote?.machineId === item.id).length, item.status, `${item.name} (${item.host}) — ${statusText(item.status)}${extra ? ` · ${extra}` : ''}`);
    }
  }

  function setFilter(value) {
    filter = value;
    try { localStorage.setItem(FILTER_KEY, value); } catch {}
    renderFilter();
    onFilterChange();
  }

  async function loadStatus(room) {
    const entry = remoteStatus.get(room.id) || {};
    if (entry.loading) return;
    remoteStatus.set(room.id, { ...entry, loading: true, error: '' });
    try {
      const { status } = await request(`/api/conversations/${encodeURIComponent(room.id)}/remote/status`);
      remoteStatus.set(room.id, { status, loadedFor: room.remote.path });
    } catch (error) {
      remoteStatus.set(room.id, { error: error.message, loadedFor: room.remote.path });
    }
    if (getRoom()?.id === room.id) renderPanelInto();
  }

  let panelTarget = null;
  function renderPanelInto() { if (panelTarget) renderRemotePanel(...panelTarget); }

  // The Workspace panel's view of a remote folder.
  function renderRemotePanel(panel, room, { busy = false, change } = {}) {
    panelTarget = [panel, room, { busy, change }];
    const item = machine(room.remote.machineId);
    panel.querySelector('.remote-panel')?.remove();
    const box = child(panel, 'div', 'remote-panel');
    const head = child(box, 'p', 'remote-machine');
    dot(head, item?.status);
    head.append(item ? `${item.name} · ${item.host}` : `${room.remote.machineId} (removed)`);
    child(box, 'p', 'project-path', room.remote.path).title = room.remote.path;
    const entry = remoteStatus.get(room.id);
    if (room.remote.git && item) {
      if (!entry || entry.loadedFor !== room.remote.path) void loadStatus(room);
      const git = child(box, 'p', 'remote-git');
      git.setAttribute('role', 'status');
      if (entry?.status) {
        const { branch, ahead, behind, changed } = entry.status;
        git.textContent = [branch && `Branch ${branch}`, ahead && `${ahead} ahead`, behind && `${behind} behind`, changed ? `${changed} changed file${changed === 1 ? '' : 's'}` : 'No changes'].filter(Boolean).join(' · ');
      } else git.textContent = entry?.error || 'Reading Git status…';
      if (entry?.error) git.classList.add('error');
    } else if (!room.remote.git) child(box, 'p', 'project-empty', 'Not a Git repository.');
    const actions = child(box, 'div', 'remote-actions');
    const terminal = child(actions, 'button', 'secondary-button', 'Open terminal');
    terminal.type = 'button';
    terminal.disabled = busy || !item || Boolean(room.archivedAt);
    terminal.onclick = () => openTerminal(room);
    if (room.remote.git && item) {
      const refresh = child(actions, 'button', 'secondary-button', 'Refresh status');
      refresh.type = 'button';
      refresh.onclick = () => { remoteStatus.delete(room.id); void loadStatus(room); renderPanelInto(); };
      const diff = child(actions, 'button', 'secondary-button', 'View changes');
      diff.type = 'button';
      diff.onclick = async () => {
        diff.disabled = true;
        try {
          const { diff: text } = await request(`/api/conversations/${encodeURIComponent(room.id)}/remote/diff`);
          showDiff(text || 'No changes.', `${item.name} changes`);
        } catch (error) { toast(error.message, { tone: 'error' }); }
        finally { diff.disabled = false; }
      };
    }
    const changeButton = child(actions, 'button', 'secondary-button', 'Change or detach…');
    changeButton.type = 'button';
    changeButton.disabled = busy;
    changeButton.onclick = change;
    // Agents installed on the machine run there in a terminal; text in the message box becomes their task.
    const available = item?.status?.ok && item.status.agents?.length ? AGENT_ORDER.filter(id => item.status.agents.includes(id)) : [];
    const agentBox = child(box, 'div', 'remote-agents');
    if (!item) return;
    if (!item.status) {
      const checkButton = child(agentBox, 'button', 'secondary-button', 'Find agents on this machine');
      checkButton.type = 'button';
      checkButton.onclick = () => check(item.id, checkButton);
      return;
    }
    if (!available.length) { child(agentBox, 'p', 'project-empty', item.status.ok ? 'No agent CLIs found on this machine’s PATH.' : statusText(item.status)); return; }
    child(agentBox, 'p', 'project-empty', 'Start an agent on this machine. Text in the message box becomes its first task. Chat replies in this conversation cannot see the remote folder.');
    const row = child(agentBox, 'div', 'remote-actions');
    for (const id of available) {
      const button = child(row, 'button', 'secondary-button', `Start ${agentNames[id] || id}`);
      button.type = 'button';
      button.disabled = busy || Boolean(room.archivedAt);
      button.onclick = async () => {
        button.disabled = true;
        try { await startAgent(room, id); }
        finally { button.disabled = false; }
      };
    }
  }

  return {
    refresh,
    renderSettings,
    renderFilter,
    renderRemotePanel,
    matches: conversation => machineFilterMatches(filter, conversation),
    get filter() { return filter; },
    machineName: id => machine(id)?.name || id,
    machines,
    agentName: id => agentNames[id] || id,
  };
}
