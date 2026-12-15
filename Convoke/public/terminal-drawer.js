// Bottom terminal drawer for chats whose project folder is a Git repository.
// Each chat keeps its own terminals; their shells keep running while you switch chats.
const OPEN_KEY = 'convoke-terminal-open';
const HEIGHT_KEY = 'convoke-terminal-height';
const DEFAULT_HEIGHT = 260;
const MIN_HEIGHT = 120;
const MIN_CHAT_HEIGHT = 220;

const AGENT_STATE_LABELS = { working: 'working', blocked: 'waiting for your answer', done: 'done', idle: 'idle' };
const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const writeJson = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };

export function installTerminalDrawer({ getRoom, request, toast, onHide }) {
  const $ = id => document.getElementById(id);
  const drawer = $('terminalDrawer');
  const panel = $('chatPage');
  const toggleButton = $('toggleTerminal');
  const repoStatus = new Map(); // project path -> true | false | 'pending'
  const openRooms = new Set(readJson(OPEN_KEY, []).filter(id => typeof id === 'string'));
  const roomTerminals = new Map(); // conversation id -> [{ id, title, cwd, exited }]
  const loading = new Map(); // conversation id -> Promise
  const activeTerminal = new Map(); // conversation id -> terminal id
  const frames = new Map(); // terminal id -> iframe
  let agentStates = new Map(); // terminal id -> { name, state, detail } for CLI agents running in terminals
  let height = Number(readJson(HEIGHT_KEY, DEFAULT_HEIGHT)) || DEFAULT_HEIGHT;
  let shownRoom = null;

  const saveOpen = () => writeJson(OPEN_KEY, [...openRooms].slice(-200));
  function maxHeight() { return Math.max(MIN_HEIGHT, panel.getBoundingClientRect().height - MIN_CHAT_HEIGHT); }
  function applyHeight(value = height) {
    const clamped = Math.round(Math.min(maxHeight(), Math.max(MIN_HEIGHT, value)));
    drawer.style.setProperty('--terminal-height', `${clamped}px`);
    $('terminalResizer').setAttribute('aria-valuenow', String(clamped));
    return clamped;
  }

  function eligibleRoom() {
    const room = getRoom();
    // Remote folders always get terminals; they open over SSH on the remote machine.
    if (room?.remote && !room.draft && !room.archivedAt) return room;
    const folder = room?.project?.path;
    if (!room || room.draft || room.archivedAt || !folder) return null;
    const status = repoStatus.get(folder);
    if (status === undefined) {
      repoStatus.set(folder, 'pending');
      request('/api/project/git-status', { method: 'POST', body: JSON.stringify({ path: folder }) })
        .then(result => repoStatus.set(folder, result?.repo === true || result?.multi === true), () => repoStatus.delete(folder))
        .finally(sync);
    }
    return status === true ? room : null;
  }

  function frameFor(terminal) {
    let frame = frames.get(terminal.id);
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = 'terminal-frame';
      frame.title = terminal.title;
      frame.dataset.terminalId = terminal.id;
      frame.src = `/terminal-frame?id=${encodeURIComponent(terminal.id)}`;
      frames.set(terminal.id, frame);
      $('terminalBody').append(frame);
    }
    return frame;
  }
  function post(terminalId, type) {
    frames.get(terminalId)?.contentWindow?.postMessage({ convokeTerminal: true, type }, location.origin);
  }
  function focusActive() {
    const id = shownRoom && activeTerminal.get(shownRoom);
    if (!id) return;
    const frame = frames.get(id);
    frame?.focus();
    post(id, 'focus');
  }

  async function loadTerminals(roomId) {
    if (roomTerminals.has(roomId)) return roomTerminals.get(roomId);
    if (!loading.has(roomId)) loading.set(roomId, request(`/api/conversations/${roomId}/terminals`).then(({ terminals }) => {
      roomTerminals.set(roomId, terminals.map(({ id, title, cwd, exited }) => ({ id, title, cwd, exited })));
      return roomTerminals.get(roomId);
    }).finally(() => loading.delete(roomId)));
    return loading.get(roomId);
  }

  async function createTerminal(roomId, target = {}) {
    const body = $('terminalBody').getBoundingClientRect();
    const cols = Math.max(20, Math.floor((body.width - 16) / 7.5)), rows = Math.max(5, Math.floor((body.height - 8) / 15));
    try {
      const { terminal } = await request(`/api/conversations/${roomId}/terminals`, { method: 'POST', body: JSON.stringify({ cols, rows, ...target }) });
      const list = roomTerminals.get(roomId) || [];
      list.push({ id: terminal.id, title: terminal.title, cwd: terminal.cwd, exited: false });
      roomTerminals.set(roomId, list);
      activeTerminal.set(roomId, terminal.id);
      sync();
      if (shownRoom === roomId) requestAnimationFrame(() => { if (shownRoom === roomId) focusActive(); });
      return terminal;
    } catch (error) {
      toast('Could not open a terminal: ' + error.message, { tone: 'error' });
      return null;
    }
  }

  function forget(roomId, terminalId) {
    frames.get(terminalId)?.remove();
    frames.delete(terminalId);
    const list = (roomTerminals.get(roomId) || []).filter(item => item.id !== terminalId);
    roomTerminals.set(roomId, list);
    if (activeTerminal.get(roomId) === terminalId) {
      if (list.length) activeTerminal.set(roomId, list.at(-1).id); else activeTerminal.delete(roomId);
    }
    if (!list.length && openRooms.delete(roomId)) { saveOpen(); if (roomId === shownRoom) onHide?.(); }
    sync();
  }
  async function closeTerminal(roomId, terminalId) {
    forget(roomId, terminalId);
    await request(`/api/terminals/${terminalId}`, { method: 'DELETE' }).catch(() => {});
  }

  function renderTabs(roomId) {
    const tabs = $('terminalTabs');
    const list = roomTerminals.get(roomId) || [];
    const active = activeTerminal.get(roomId);
    tabs.replaceChildren(...list.map(terminal => {
      const item = document.createElement('div');
      item.className = 'terminal-tab' + (terminal.id === active ? ' active' : '') + (terminal.exited ? ' exited' : '');
      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'terminal-tab-select';
      select.setAttribute('role', 'tab');
      select.setAttribute('aria-selected', String(terminal.id === active));
      select.tabIndex = terminal.id === active ? 0 : -1;
      select.title = terminal.cwd + (terminal.exited ? ' (exited)' : '');
      select.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 4 4-4 4"/><path d="M12 17h7"/></svg>';
      select.append(terminal.title);
      const agent = agentStates.get(terminal.id);
      if (agent?.state) {
        const dot = document.createElement('span');
        dot.className = `terminal-agent-state state-${agent.state}`;
        const label = `${agent.name}: ${AGENT_STATE_LABELS[agent.state] || agent.state}`;
        dot.title = agent.detail ? `${label} — ${agent.detail}` : label;
        dot.setAttribute('role', 'img');
        dot.setAttribute('aria-label', label);
        select.append(dot);
      }
      select.onclick = () => { activeTerminal.set(roomId, terminal.id); sync(); focusActive(); };
      select.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || list.length < 2) return;
        event.preventDefault();
        const index = list.findIndex(item => item.id === terminal.id);
        const next = list[(index + (event.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
        activeTerminal.set(roomId, next.id); sync();
        tabs.querySelector('[aria-selected="true"]')?.focus();
      });
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'terminal-tab-close';
      close.setAttribute('aria-label', `Close ${terminal.title}`);
      close.title = `Close ${terminal.title}`;
      close.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
      close.onclick = () => closeTerminal(roomId, terminal.id);
      item.append(select, close);
      return item;
    }));
    const current = list.find(item => item.id === active);
    $('terminalCwd').textContent = current?.cwd || '';
    $('terminalCwd').title = current?.cwd || '';
  }

  function syncToggleAttention(room) {
    const states = room ? (roomTerminals.get(room.id) || []).map(item => agentStates.get(item.id)?.state).filter(Boolean) : [];
    const top = ['blocked', 'done', 'working'].find(value => states.includes(value)) || '';
    toggleButton.classList.toggle('has-terminal-agent', Boolean(top));
    if (top) toggleButton.dataset.agentState = top; else delete toggleButton.dataset.agentState;
  }

  function sync() {
    const room = eligibleRoom();
    toggleButton.hidden = !room;
    syncToggleAttention(room);
    const open = Boolean(room && openRooms.has(room.id));
    toggleButton.setAttribute('aria-pressed', String(open));
    toggleButton.setAttribute('aria-expanded', String(open));
    const wasHidden = drawer.hidden;
    drawer.hidden = !open;
    panel.classList.toggle('terminal-open', open);
    shownRoom = open ? room.id : null;
    if (!open) { for (const frame of frames.values()) frame.hidden = true; return; }
    applyHeight();
    if (!roomTerminals.has(room.id)) {
      if (!loading.has(room.id)) loadTerminals(room.id).then(list => {
        // Opening the drawer on a chat without terminals starts one.
        if (!list.length && openRooms.has(room.id)) return createTerminal(room.id);
        sync();
      }, error => toast('Could not load terminals: ' + error.message, { tone: 'error' }));
      renderTabs(room.id);
      return;
    }
    const list = roomTerminals.get(room.id);
    if (!list.some(item => item.id === activeTerminal.get(room.id)) && list.length) activeTerminal.set(room.id, list.at(-1).id);
    const active = activeTerminal.get(room.id);
    for (const terminal of list) frameFor(terminal);
    for (const [id, frame] of frames) frame.hidden = id !== active;
    renderTabs(room.id);
    if (wasHidden && active) post(active, 'fit');
  }

  function toggle(force) {
    const room = eligibleRoom();
    if (!room) return false;
    const open = force ?? !openRooms.has(room.id);
    if (open) openRooms.add(room.id); else openRooms.delete(room.id);
    saveOpen();
    sync();
    if (open) requestAnimationFrame(focusActive); else onHide?.();
    return true;
  }

  async function openProjectTerminal(room, candidateOrOptions) {
    try {
      await loadTerminals(room.id);
      if (getRoom()?.id !== room.id || getRoom()?.project?.path !== room.project.path) return;
      openRooms.add(room.id);
      saveOpen();
      sync();
      const opts = candidateOrOptions && typeof candidateOrOptions === 'object'
        ? { ...(candidateOrOptions.candidateId ? { candidateId: candidateOrOptions.candidateId } : {}), ...(candidateOrOptions.repo ? { repo: candidateOrOptions.repo } : {}) }
        : (candidateOrOptions ? { candidateId: candidateOrOptions } : {});
      await createTerminal(room.id, { projectPath: room.project.path, ...opts });
    } catch (error) {
      toast('Could not load terminals: ' + error.message, { tone: 'error' });
    }
  }

  // Messages from the terminal frames.
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.origin !== location.origin || !data?.convokeTerminal || typeof data.id !== 'string') return;
    const frame = frames.get(data.id);
    if (!frame || event.source !== frame.contentWindow) return;
    const roomId = [...roomTerminals].find(([, list]) => list.some(item => item.id === data.id))?.[0];
    if (data.type === 'toggle') toggle(false);
    if (data.type === 'gone' && roomId) forget(roomId, data.id);
    if (data.type === 'exit' && roomId) {
      const terminal = roomTerminals.get(roomId).find(item => item.id === data.id);
      if (terminal) { terminal.exited = true; if (roomId === shownRoom) renderTabs(roomId); }
    }
  });

  toggleButton.onclick = () => toggle();
  $('hideTerminal').onclick = () => toggle(false);
  $('newTerminal').onclick = () => { if (shownRoom) createTerminal(shownRoom); };

  // Drag the top edge to resize; arrow keys work on the focused edge.
  const resizer = $('terminalResizer');
  resizer.setAttribute('aria-valuemin', String(MIN_HEIGHT));
  let drag = null;
  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizer.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, bottom: drawer.getBoundingClientRect().bottom };
    document.documentElement.classList.add('resizing-terminal');
  });
  resizer.addEventListener('pointermove', event => {
    if (drag?.pointerId === event.pointerId) height = applyHeight(drag.bottom - event.clientY);
  });
  const finish = event => {
    if (drag?.pointerId !== event.pointerId) return;
    drag = null;
    document.documentElement.classList.remove('resizing-terminal');
    writeJson(HEIGHT_KEY, height);
  };
  resizer.addEventListener('pointerup', finish);
  resizer.addEventListener('pointercancel', finish);
  resizer.addEventListener('dblclick', () => { height = applyHeight(DEFAULT_HEIGHT); writeJson(HEIGHT_KEY, height); });
  resizer.addEventListener('keydown', event => {
    const step = event.shiftKey ? 64 : 16;
    const next = { ArrowUp: height + step, ArrowDown: height - step }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    height = applyHeight(next);
    writeJson(HEIGHT_KEY, height);
  });
  window.addEventListener('resize', () => {
    if (drawer.hidden) return;
    resizer.setAttribute('aria-valuemax', String(Math.round(maxHeight())));
    applyHeight();
  });

  // Opens an SSH terminal in a conversation's remote folder, optionally starting an agent with a task.
  async function openRemoteTerminal(room, target = {}) {
    try {
      await loadTerminals(room.id);
      if (getRoom()?.id !== room.id || !getRoom()?.remote) return null;
      openRooms.add(room.id);
      saveOpen();
      sync();
      return await createTerminal(room.id, target);
    } catch (error) {
      toast('Could not open a terminal: ' + error.message, { tone: 'error' });
      return null;
    }
  }

  // Opens the drawer on a chat's terminal, e.g. from the Attention Inbox.
  async function showTerminal(roomId, terminalId) {
    if (!roomTerminals.get(roomId)?.some(item => item.id === terminalId)) roomTerminals.delete(roomId);
    try { await loadTerminals(roomId); } catch (error) { toast('Could not load terminals: ' + error.message, { tone: 'error' }); return false; }
    if (getRoom()?.id !== roomId || !(roomTerminals.get(roomId) || []).some(item => item.id === terminalId)) return false;
    openRooms.add(roomId);
    saveOpen();
    activeTerminal.set(roomId, terminalId);
    sync();
    requestAnimationFrame(focusActive);
    return true;
  }

  // Terminal agent states from the server, for tab badges.
  function setAgents(entries) {
    const next = new Map();
    for (const entry of entries || []) {
      if (entry?.terminalId && entry.agent) next.set(entry.terminalId, { name: entry.agent.name, state: entry.agent.state, detail: entry.agent.detail || '' });
      // Terminals started elsewhere (another window or the CLI) appear on the next load.
      if (entry?.conversationId && roomTerminals.has(entry.conversationId) && entry.terminalId && !entry.closed && !roomTerminals.get(entry.conversationId).some(item => item.id === entry.terminalId)) roomTerminals.delete(entry.conversationId);
    }
    const before = JSON.stringify([...agentStates]);
    agentStates = next;
    if (JSON.stringify([...agentStates]) !== before) sync();
  }

  return {
    sync,
    toggle,
    openProjectTerminal,
    openRemoteTerminal,
    showTerminal,
    setAgents,
    // The terminal on screen, if the drawer is open.
    visibleTerminal() { return shownRoom ? { roomId: shownRoom, terminalId: activeTerminal.get(shownRoom) || null } : null; },
    // Forget a project's Git status after its folder changes, so the next sync checks again.
    invalidate(folder) { if (folder) repoStatus.delete(folder); else repoStatus.clear(); },
    focus: focusActive,
  };
}
