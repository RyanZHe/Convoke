import { projectPreviewPartition, projectPreviewUrl } from './project-preview-url.js';
import {
  CANCEL_PICK_SCRIPT, DRAIN_SCRIPT, KEY_CODES, PICKER_SCRIPT, RECORDER_SCRIPT, SNAPSHOT_SCRIPT, STOP_RECORDER_SCRIPT,
  consoleLevel, focusScript, formatConsole, formatElementComment, formatRepro, formatSnapshot, previewTarget, targetScript,
} from './preview-tools.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const AGENT_ACTIVE_MS = 15000;
const PRESENCE_MS = 20000;

export function installProjectPreview({ panel, child, candidateLabel, openTerminal, request = null, addToDraft = null, askNote = null, toast = () => {} }) {
  // Desktop only, and not for a remote runtime host, whose window cannot open local pages.
  const enabled = Boolean(globalThis.convokeNavigation && globalThis.convokePreview);
  const projects = new Map();
  let cards = [];
  let shownKey = '';
  let shownRoomId = null;
  // This window's identity for agent commands; the server sends each command to one window.
  const clientId = globalThis.crypto?.randomUUID?.() || String(Math.random()).slice(2) + Date.now();
  let presence = null;
  let presenceTimer = null;

  async function capture(view, rect) {
    const clip = rect && { x: Math.max(0, Math.floor(rect.x)), y: Math.max(0, Math.floor(rect.y)), width: Math.max(1, Math.ceil(rect.width)), height: Math.max(1, Math.ceil(rect.height)) };
    if (globalThis.convokePreview?.capture) return globalThis.convokePreview.capture(view.getWebContentsId(), clip || null);
    const image = await view.capturePage(...(clip ? [clip] : []));
    return image.toDataURL();
  }

  // The primary card's preview is the one agents in this chat may use while it is open.
  function syncPresence() {
    const card = cards[0];
    const next = request && shownRoomId && card?.view && card.mountedUrl ? { roomId: shownRoomId, url: card.mountedUrl } : null;
    const same = next && presence && next.roomId === presence.roomId && next.url === presence.url;
    if (same) return;
    if (presence) request(`/api/conversations/${presence.roomId}/preview-session`, { method: 'DELETE', body: JSON.stringify({ clientId }) }).catch(() => {});
    presence = next;
    clearInterval(presenceTimer);
    presenceTimer = null;
    if (!presence) return;
    const checkIn = () => presence && request(`/api/conversations/${presence.roomId}/preview-session`, { method: 'POST', body: JSON.stringify({ clientId, url: presence.url }) }).catch(() => {});
    checkIn();
    presenceTimer = setInterval(checkIn, PRESENCE_MS);
  }

  function renderAgentBar(card) {
    const active = card.agentAt && Date.now() - card.agentAt < AGENT_ACTIVE_MS;
    card.agentBar.hidden = !active && !card.paused;
    card.section.classList.toggle('agent-driving', Boolean(active && !card.paused));
    card.agentText.textContent = card.paused ? 'Agent control is paused.' : `${card.agentName || 'The agent'} is using this preview.`;
    card.agentToggle.textContent = card.paused ? 'Resume' : 'Pause agent';
    clearTimeout(card.agentTimer);
    if (active) card.agentTimer = setTimeout(() => renderAgentBar(card), AGENT_ACTIVE_MS);
  }

  async function settle(view) {
    await sleep(250);
    if (!view.isLoading?.()) return;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); view.removeEventListener('did-stop-loading', done); resolve(); };
      const timer = setTimeout(done, 8000);
      view.addEventListener('did-stop-loading', done);
    });
  }

  function pressKey(view, key) {
    const keyCode = KEY_CODES[key];
    if (!keyCode) throw new Error('Unsupported key.');
    view.focus();
    view.sendInputEvent({ type: 'keyDown', keyCode });
    if (key === 'Enter') view.sendInputEvent({ type: 'char', keyCode: '\r' });
    if (key === 'Space') view.sendInputEvent({ type: 'char', keyCode: ' ' });
    view.sendInputEvent({ type: 'keyUp', keyCode });
  }

  async function execute(card, tool, args) {
    const view = card.view;
    if (tool === 'preview_snapshot') return { text: formatSnapshot(await view.executeJavaScript(SNAPSHOT_SCRIPT)) };
    if (tool === 'preview_screenshot') return { text: `Screenshot of ${view.getURL()}`, image: await capture(view) };
    if (tool === 'preview_console') return { text: formatConsole(card.consoleEntries, args.errorsOnly) };
    if (tool === 'preview_click') {
      const point = await view.executeJavaScript(targetScript(args.ref));
      if (!point) return { error: `No element has ref ${args.ref}. Take a new preview_snapshot.` };
      if (point.disabled) return { error: `${args.ref} is disabled.` };
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) view.sendInputEvent({ type, x: point.x, y: point.y, ...(type === 'mouseMove' ? {} : { button: 'left', clickCount: 1 }) });
      await settle(view);
      return { text: `Clicked ${args.ref}. The page is now ${view.getURL()}.` };
    }
    if (tool === 'preview_type') {
      if (!await view.executeJavaScript(focusScript(args.ref, args.clear))) return { error: `Could not focus ${args.ref}. Take a new preview_snapshot.` };
      view.focus();
      if (args.text) await view.insertText(args.text);
      if (args.submit) pressKey(view, 'Enter');
      await settle(view);
      return { text: `Typed into ${args.ref}${args.submit ? ' and pressed Enter' : ''}. The page is now ${view.getURL()}.` };
    }
    if (tool === 'preview_press') {
      pressKey(view, args.key);
      await settle(view);
      return { text: `Pressed ${args.key}. The page is now ${view.getURL()}.` };
    }
    if (tool === 'preview_navigate') {
      if (args.action === 'back') { if (!view.canGoBack()) return { error: 'There is no earlier page.' }; view.goBack(); }
      else if (args.action === 'forward') { if (!view.canGoForward()) return { error: 'There is no later page.' }; view.goForward(); }
      else if (args.action === 'reload') view.reload();
      else await view.loadURL(previewTarget(args.url, view.getURL())).catch(error => { if (!/ERR_ABORTED|-3/.test(String(error?.message))) throw error; });
      await settle(view);
      return { text: `The page is now ${view.getURL()} (${view.getTitle() || 'untitled'}).` };
    }
    return { error: 'Unknown preview tool.' };
  }

  // Commands from an agent in this chat, sent by the server to this window.
  async function runCommand(command, agentName) {
    if (!request || command?.clientId !== clientId) return;
    const card = cards[0];
    let result;
    try {
      if (!card?.view || presence?.roomId !== command.conversationId) result = { error: 'The live preview is closed.' };
      else if (card.paused) result = { error: 'The user paused agent control of the preview. Continue without it.' };
      else {
        card.agentAt = Date.now();
        card.agentName = agentName;
        renderAgentBar(card);
        result = await execute(card, command.tool, command.args || {});
        card.agentAt = Date.now();
        renderAgentBar(card);
      }
    } catch (error) {
      result = { error: String(error?.message || error).slice(0, 500) };
    }
    await request(`/api/preview-commands/${command.id}`, { method: 'POST', body: JSON.stringify({ clientId, result }) }).catch(() => {});
  }

  async function pickElement(card) {
    const view = card.view;
    if (!view) return;
    if (card.picking) { view.executeJavaScript(CANCEL_PICK_SCRIPT).catch(() => {}); return; }
    card.picking = true;
    card.pick.textContent = 'Cancel';
    card.status.textContent = 'Click an element in the preview. Press Esc to cancel.';
    try {
      const info = await view.executeJavaScript(PICKER_SCRIPT, true);
      if (!info || card.view !== view) return;
      const pad = 12;
      const rect = { x: info.rect.x - pad, y: info.rect.y - pad, width: info.rect.width + pad * 2, height: info.rect.height + pad * 2 };
      rect.width = Math.min(rect.width, info.viewport.width - Math.max(0, rect.x));
      rect.height = Math.min(rect.height, info.viewport.height - Math.max(0, rect.y));
      const image = await capture(view, rect).catch(() => null);
      askNote(info, note => addToDraft({ text: formatElementComment(info, note), image, name: 'preview-element.png' }));
    } catch (error) {
      toast('Could not pick an element: ' + String(error?.message || error).slice(0, 200));
    } finally {
      card.picking = false;
      card.pick.textContent = 'Comment on element';
      if (card.status.textContent.startsWith('Click an element')) card.status.textContent = '';
    }
  }

  async function drainRecording(card) {
    const events = await card.view?.executeJavaScript(DRAIN_SCRIPT).catch(() => []);
    if (card.recording && Array.isArray(events)) card.recording.events.push(...events);
  }

  async function toggleRecording(card) {
    const view = card.view;
    if (!view) return;
    if (!card.recording) {
      card.recording = { startUrl: view.getURL(), events: [], consoleStart: card.consoleEntries.length };
      await view.executeJavaScript(DRAIN_SCRIPT).catch(() => {});
      await view.executeJavaScript(RECORDER_SCRIPT).catch(() => {});
      card.recordTimer = setInterval(() => drainRecording(card), 1000);
      card.record.textContent = 'Stop recording';
      card.section.classList.add('recording');
      card.status.textContent = 'Recording. Reproduce the problem in the preview, then select Stop recording.';
      return;
    }
    clearInterval(card.recordTimer);
    await drainRecording(card);
    view.executeJavaScript(STOP_RECORDER_SCRIPT).catch(() => {});
    const recording = card.recording;
    card.recording = null;
    card.record.textContent = 'Record repro';
    card.section.classList.remove('recording');
    card.status.textContent = '';
    const image = await capture(view).catch(() => null);
    addToDraft({ text: formatRepro({ startUrl: recording.startUrl, events: recording.events, consoleEntries: card.consoleEntries.slice(recording.consoleStart) }), image, name: 'preview-repro.png' });
  }

  function stopTools(card) {
    clearInterval(card.recordTimer);
    card.recording = null;
    card.picking = false;
    card.record.textContent = 'Record repro';
    card.pick.textContent = 'Comment on element';
    card.section.classList.remove('recording', 'agent-driving');
  }

  function projectState(room) {
    const key = JSON.stringify([room.id, room.project.path]);
    if (!projects.has(key)) projects.set(key, { targets: [''], urls: new Map() });
    return projects.get(key);
  }

  function mount(card, url, { conflict = false, reload = false } = {}) {
    if (!reload && card.mountedUrl === (url?.href || null) && card.conflict === conflict) return;
    card.mountedUrl = url?.href || null;
    card.conflict = conflict;
    card.frame.replaceChildren();
    card.view = null;
    card.consoleEntries = [];
    stopTools(card);
    card.tools.hidden = !url || !addToDraft;
    card.status.textContent = conflict ? 'Start each worktree’s dev server on a different port.'
      : url ? 'Connecting…' : 'Start your dev server in the terminal, then enter its URL.';
    if (!url) return;
    const view = document.createElement('webview');
    view.className = 'preview-frame';
    view.setAttribute('title', card.picker.selectedOptions[0].textContent + ' live preview');
    view.setAttribute('partition', projectPreviewPartition(url));
    view.setAttribute('src', url.href);
    const updateStatus = text => { if (view.parentElement === card.frame) card.status.textContent = text; };
    view.addEventListener('did-start-loading', () => updateStatus('Connecting…'));
    view.addEventListener('did-stop-loading', () => {
      if (card.status.textContent === 'Connecting…') updateStatus('');
    });
    view.addEventListener('did-fail-load', event => {
      if (event.isMainFrame && event.errorCode !== -3) {
        updateStatus('Could not load the page. Check the dev server and select Load to retry.');
      }
    });
    view.addEventListener('render-process-gone', () => {
      updateStatus('Preview closed. Select Load to reopen it.');
    });
    view.addEventListener('console-message', event => {
      card.consoleEntries.push({ level: consoleLevel(event.level), message: String(event.message || '').slice(0, 1000), source: String(event.sourceId || '').slice(0, 300), line: event.line || 0 });
      if (card.consoleEntries.length > 300) card.consoleEntries.splice(0, card.consoleEntries.length - 300);
    });
    const navigated = event => { if (card.recording && card.view === view) card.recording.events.push({ type: 'navigate', url: event.url }); };
    view.addEventListener('did-navigate', navigated);
    view.addEventListener('did-navigate-in-page', event => { if (event.isMainFrame) navigated(event); });
    // A new document needs the recorder again; events from the last one wait in sessionStorage.
    view.addEventListener('dom-ready', () => { if (card.recording && card.view === view) view.executeJavaScript(RECORDER_SCRIPT).catch(() => {}); });
    card.frame.append(view);
    card.view = view;
  }

  function serverPort(url) {
    return url?.port || (url?.protocol === 'https:' ? '443' : '80');
  }

  function loadCards(preview, reloadId) {
    const primary = projectPreviewUrl(preview.urls.get(preview.targets[0]), location.href);
    for (const [index, card] of cards.entries()) {
      const url = projectPreviewUrl(preview.urls.get(card.id), location.href);
      const conflict = Boolean(index === 1 && primary && url && serverPort(primary) === serverPort(url));
      mount(card, conflict ? null : url, { conflict, reload: reloadId === card.id });
    }
  }

  function sync(room) {
    const preview = room && projectState(room);
    const candidates = room && (room.worktrees || []).filter(tree => tree.source === room.project.path);
    const targets = room && new Map([
      ['', room.askWorkspace?.branch || 'Attached project'],
      ...candidates.map(tree => [tree.id, candidateLabel(tree)]),
    ]);
    if (preview) {
      for (const id of preview.urls.keys()) if (!targets.has(id)) preview.urls.delete(id);
      preview.targets = preview.targets.filter(id => targets.has(id));
      if (!preview.targets.length) preview.targets.push('');
    }
    const key = preview ? JSON.stringify([room.id, room.project.path, [...targets], preview.targets]) : '';
    shownRoomId = room?.id || null;
    if (key === shownKey) { syncPresence(); return; }
    const sameProject = cards[0]?.preview === preview;
    const prior = sameProject ? cards : [];
    shownKey = key;
    if (!preview) {
      panel.replaceChildren();
      cards = [];
      syncPresence();
      return;
    }
    if (!sameProject) {
      panel.replaceChildren();
      const toolbar = child(panel, 'div', 'preview-toolbar');
      child(toolbar, 'span', 'preview-title', 'Live project preview');
      child(toolbar, 'button', 'secondary-button', 'Compare');
      child(panel, 'div', 'project-preview-grid');
    }
    const compare = panel.querySelector('.preview-toolbar button');
    compare.hidden = targets.size < 2;
    compare.textContent = preview.targets.length === 2 ? 'Close comparison' : 'Compare';
    compare.onclick = () => {
      if (preview.targets.length === 2) preview.targets.pop();
      else {
        const primary = candidates.find(tree => tree.id === preview.targets[0]);
        const sibling = primary && candidates.find(tree => tree.id !== primary.id && tree.turnId === primary.turnId);
        preview.targets.push(sibling?.id ?? [...targets.keys()].find(id => id !== preview.targets[0]));
      }
      sync(room);
    };
    const grid = panel.querySelector('.project-preview-grid');
    grid.classList.toggle('comparing', preview.targets.length === 2);
    cards = preview.targets.map((id, index) => {
      const other = preview.targets[1 - index];
      const card = prior[index] || createCard(grid, preview, index);
      const changedTarget = card.id !== id;
      card.id = id;
      card.picker.replaceChildren(...[...targets].filter(([target]) => target !== other).map(([target, label]) => new Option(label, target)));
      card.picker.value = id;
      card.picker.onchange = () => { preview.targets[index] = card.picker.value; sync(room); };
      card.terminal.onclick = () => openTerminal(room, id);
      if (changedTarget) card.input.value = preview.urls.get(id) || '';
      return card;
    });
    for (const extra of prior.slice(cards.length)) extra.section.remove();
    loadCards(preview);
    syncPresence();
  }

  function createCard(grid, preview, index) {
    const name = index === 0 ? 'Primary' : 'Comparison';
    const section = child(grid, 'section', 'project-preview-card');
    section.setAttribute('aria-label', name + ' preview');
    const controls = child(section, 'div', 'project-preview-controls');
    const picker = child(controls, 'select', 'review-target');
    picker.setAttribute('aria-label', name + ' worktree');
    const terminal = child(controls, 'button', 'secondary-button', 'Terminal');
    terminal.type = 'button';
    terminal.setAttribute('aria-label', 'Open ' + name.toLowerCase() + ' worktree terminal');
    const form = child(section, 'form', 'project-preview-controls');
    const input = child(form, 'input');
    input.setAttribute('aria-label', name + ' dev server URL');
    input.placeholder = 'http://localhost:3000';
    input.autocomplete = 'off';
    input.spellcheck = false;
    child(form, 'button', 'secondary-button', 'Load');
    const status = child(section, 'p', 'preview-note');
    status.setAttribute('role', 'status');
    const frame = child(section, 'div', 'preview-body project-preview-frame');
    const card = { section, picker, terminal, input, status, frame, preview };
    form.onsubmit = event => {
      event.preventDefault();
      const url = projectPreviewUrl(input.value, location.href);
      if (!url) {
        status.textContent = 'Enter a local dev server URL using localhost, 127.0.0.1, or [::1].';
        return;
      }
      const other = projectPreviewUrl(preview.urls.get(preview.targets[1 - index]), location.href);
      if (other && serverPort(other) === serverPort(url)) {
        status.textContent = 'Start each worktree’s dev server on a different port.';
        return;
      }
      input.value = url.href;
      preview.urls.set(card.id, url.href);
      loadCards(preview, card.id);
      syncPresence();
    };
    const tools = child(section, 'div', 'project-preview-tools');
    tools.hidden = true;
    const pick = child(tools, 'button', 'secondary-button', 'Comment on element');
    pick.type = 'button';
    pick.title = 'Pick an element in the preview and add a comment about it to your message';
    const record = child(tools, 'button', 'secondary-button', 'Record repro');
    record.type = 'button';
    record.title = 'Record your clicks, typing, navigation and console errors as repro steps for your message';
    const agentBar = child(section, 'div', 'preview-agent-bar');
    agentBar.hidden = true;
    agentBar.setAttribute('role', 'status');
    const agentText = child(agentBar, 'span', '');
    const agentToggle = child(agentBar, 'button', 'secondary-button', 'Pause agent');
    agentToggle.type = 'button';
    section.insertBefore(tools, frame);
    section.insertBefore(agentBar, frame);
    Object.assign(card, { tools, pick, record, agentBar, agentText, agentToggle, consoleEntries: [] });
    pick.onclick = () => pickElement(card);
    record.onclick = () => toggleRecording(card);
    agentToggle.onclick = () => { card.paused = !card.paused; renderAgentBar(card); };
    return card;
  }

  return {
    enabled,
    sync,
    runCommand,
    select(room, id) {
      const preview = projectState(room);
      preview.targets = [id, ...preview.targets.filter(target => target !== id)].slice(0, preview.targets.length);
    },
  };
}
