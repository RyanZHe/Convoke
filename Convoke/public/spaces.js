// Shared Spaces UI: a sidebar list, a Space page (roster, members, pinned folders, the shared
// conversation, and SPACE.md), and the dialog that creates or edits a Space.

import { agentPfpPreset, createPfp } from './teammate-pfp.js';

export const SPACE_ACCESS_LABELS = Object.freeze({
  '': 'Private to you',
  read: 'Team can read',
  chat: 'Team can read and post',
  agents: 'Team can post and ask teammates',
});

export function parseSpaceHash(hash = globalThis.location?.hash || '') {
  const match = String(hash || '').match(/^#space\/(spc_[a-z0-9][a-z0-9_-]{0,61})$/);
  return match ? { id: match[1] } : null;
}

// Insert "@Name " at the caret, adding a space before it when the caret follows a word.
export function insertMention(text, caret, name) {
  const value = String(text || '');
  const at = Math.max(0, Math.min(Number.isInteger(caret) ? caret : value.length, value.length));
  const before = value.slice(0, at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const mention = `${lead}@${name} `;
  return { text: before + mention + value.slice(at), caret: at + mention.length };
}

// Desktop AI apps that can join a Space through the Agent Room (src/agent-room.js).
export const ROOM_APPS = Object.freeze([
  { id: 'dot', name: 'Dot', app: 'ChatGPT app' },
  { id: 'duet', name: 'Duet', app: 'Claude app' },
  { id: 'grok', name: 'Grok Bot', app: 'Grok Bot' },
  { id: 'other', name: 'Agent', app: 'Another MCP app' },
]);

// Plain-English connection status for an app in the Agent Room.
export function roomAgentStatus(agent, now = Date.now()) {
  if (agent.waiting) return 'Listening';
  if (!agent.lastSeenAt) return 'Not connected yet';
  const minutes = Math.floor((now - Date.parse(agent.lastSeenAt)) / 60000);
  if (!(minutes >= 1)) return 'Active now';
  if (minutes < 60) return `Seen ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `Seen ${hours} h ago` : `Seen ${Math.floor(hours / 24)} d ago`;
}

export function spaceMessageAuthor(message, state) {
  if (message.externalAgent) return { kind: 'external', name: message.externalAgent.name };
  if (message.kind === 'info' || message.senderId === 'system') return { kind: 'system', name: 'Convoke' };
  if (message.senderId === 'you') return message.member ? { kind: 'member', name: message.member.name } : { kind: 'host', name: 'You' };
  const teammate = message.teammateId && (state?.teammates || []).find(item => item.id === message.teammateId);
  return { kind: 'teammate', name: teammate?.name || message.runtimeName || 'Teammate', teammate: teammate || null };
}

function pfpImageUrl(tm) {
  if (tm?.pfp?.kind !== 'custom' || !tm.pfp.customAsset) return null;
  return `/api/teammates/${encodeURIComponent(tm.id)}/pfp${tm.pfp.updatedAt ? `?v=${encodeURIComponent(tm.pfp.updatedAt)}` : ''}`;
}

function teammatePfp(tm, size = 'sm') {
  const node = createPfp({
    preset: tm.pfp?.preset || agentPfpPreset(tm.id),
    image: pfpImageUrl(tm),
    state: tm.paused ? 'idle' : tm.status,
    label: tm.name,
    statusText: tm.statusLine || '',
    interactive: size !== 'xs',
  });
  node.classList.add(`space-pfp-${size}`);
  return node;
}

export function installSpaces({
  sidebarList, addBtn, pageRoot, dialog, request, child, toast, confirmAction, getState,
  onOpenSpace, onOpenConversation, onOpenTeammate, onRefreshState,
}) {
  const notes = new Map(); // spaceId -> { text, saved, loading }
  let built = null; // { id, elements }

  const spaces = () => getState()?.spaces || [];
  const roomAgentsOf = space => (getState()?.externalAgents || []).filter(agent => agent.spaceId === space.id);
  const teammatesOf = space => space.teammateIds.map(id => (getState()?.teammates || []).find(item => item.id === id)).filter(Boolean);

  function renderSidebar(activeId = null) {
    if (!sidebarList) return;
    sidebarList.replaceChildren();
    const list = spaces();
    if (!list.length) {
      child(sidebarList, 'p', 'sidebar-teammate-empty', 'No Spaces yet');
      return;
    }
    for (const space of list) {
      const row = child(sidebarList, 'div', 'nav-item space-nav-item');
      row.classList.toggle('active', space.id === activeId);
      const button = child(row, 'button', 'teammate-nav-button');
      button.type = 'button';
      if (space.id === activeId) button.setAttribute('aria-current', 'page');
      child(button, 'span', 'item-name', `# ${space.name}`);
      const working = teammatesOf(space).filter(item => item.status === 'working' && !item.paused);
      child(button, 'span', 'teammate-nav-status', working.length ? `${working.map(item => item.name).join(', ')} working…` : `${space.teammateIds.length} teammate${space.teammateIds.length === 1 ? '' : 's'}${space.access ? ' · shared' : ''}`);
      button.onclick = () => onOpenSpace?.(space.id);
      const stack = child(row, 'span', 'space-pfp-stack');
      stack.setAttribute('aria-hidden', 'true');
      for (const tm of teammatesOf(space).slice(0, 3)) stack.append(teammatePfp(tm, 'xs'));
    }
  }

  async function loadNotes(id) {
    const entry = notes.get(id) || { text: '', saved: '', loading: false, loaded: false };
    if (entry.loading || entry.loaded) return entry;
    entry.loading = true;
    notes.set(id, entry);
    try {
      const { notes: text } = await request(`/api/spaces/${encodeURIComponent(id)}/notes`);
      entry.text = entry.saved = text || '';
      entry.loaded = true;
      if (built?.id === id && !built.notesInput.matches(':focus')) built.notesInput.value = entry.text;
      if (built?.id === id) syncNotesButton();
    } catch (error) {
      toast(error.message, { tone: 'error' });
    } finally {
      entry.loading = false;
    }
    return entry;
  }

  function syncNotesButton() {
    if (!built) return;
    const entry = notes.get(built.id);
    built.notesSave.disabled = !entry?.loaded || built.notesInput.value === entry.saved;
  }

  // The page skeleton (composer and SPACE.md editor) is built once per Space so live updates
  // never reset what the person is typing; the roster and conversation refresh in place.
  function build(space) {
    pageRoot.replaceChildren();
    const body = child(pageRoot, 'div', 'teammate-home-body space-home');
    const header = child(body, 'header', 'teammate-home-header');
    const ident = child(header, 'div', 'space-home-ident');
    const title = child(ident, 'h1', 'space-home-title');
    const meta = child(ident, 'p', 'teammate-home-summary');
    const actions = child(header, 'div', 'teammate-home-actions');
    const edit = child(actions, 'button', 'secondary-button', 'Edit Space');
    edit.type = 'button';
    edit.onclick = () => openDialog(spaces().find(item => item.id === space.id));
    const open = child(actions, 'button', 'secondary-button', 'Open in full chat');
    open.type = 'button';
    open.onclick = () => onOpenConversation?.(spaces().find(item => item.id === space.id)?.conversationId);
    const remove = child(actions, 'button', 'secondary-button danger-button', 'Delete');
    remove.type = 'button';
    remove.onclick = () => {
      const current = spaces().find(item => item.id === space.id);
      if (!current) return;
      confirmAction(`Delete ${current.name}?`, 'This removes the Space and its SPACE.md notes. Its conversation stays in your chat list.', false, async () => {
        try {
          await request(`/api/spaces/${encodeURIComponent(space.id)}`, { method: 'DELETE' });
          notes.delete(space.id);
          built = null;
          toast(`Deleted ${current.name}.`);
          await onRefreshState?.();
          location.hash = '#brief';
        } catch (error) { toast(error.message, { tone: 'error' }); }
      }, { confirmLabel: 'Delete Space' });
    };

    const roster = child(body, 'section', 'space-roster');
    roster.setAttribute('aria-label', 'Teammates and people in this Space');

    const chat = child(body, 'section', 'teammate-chat-section space-chat');
    const chatHead = child(chat, 'div', 'brief-section-head');
    child(chatHead, 'h3', '', 'Conversation');
    const working = child(chatHead, 'span', 'space-working');
    working.setAttribute('role', 'status');
    const feed = child(chat, 'div', 'teammate-chat-feed space-feed');
    feed.setAttribute('aria-live', 'polite');
    const mentions = child(chat, 'div', 'space-mentions');
    mentions.setAttribute('aria-label', 'Mention a teammate');
    const form = child(chat, 'form', 'teammate-quick-send');
    const input = child(form, 'textarea', 'space-input');
    input.rows = 2;
    input.maxLength = 20000;
    input.setAttribute('aria-label', 'Message the Space');
    const send = child(form, 'button', 'send-button', 'Send');
    send.type = 'submit';
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    });
    form.onsubmit = async event => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      send.disabled = true;
      try {
        const result = await request(`/api/spaces/${encodeURIComponent(space.id)}/messages`, { method: 'POST', body: JSON.stringify({ body: text }) });
        input.value = '';
        if (!result.runIds?.length && !result.blocked?.length) toast('Posted. Mention a teammate with @Name to ask them.');
        await onRefreshState?.();
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        send.disabled = false;
        input.focus();
      }
    };

    const notesSection = child(body, 'section', 'settings-card space-notes');
    const notesHead = child(notesSection, 'div', 'settings-section-title');
    child(notesHead, 'h3', '', 'SPACE.md');
    const notesSave = child(notesHead, 'button', 'secondary-button', 'Save notes');
    notesSave.type = 'button';
    child(notesSection, 'p', 'settings-help', 'Shared notes every teammate reads before answering in this Space.');
    const notesInput = child(notesSection, 'textarea', 'teammate-md-editor');
    notesInput.rows = 10;
    notesInput.setAttribute('aria-label', 'SPACE.md notes');
    notesInput.addEventListener('input', () => {
      const entry = notes.get(space.id);
      if (entry) entry.text = notesInput.value;
      syncNotesButton();
    });
    notesSave.onclick = async () => {
      notesSave.disabled = true;
      try {
        await request(`/api/spaces/${encodeURIComponent(space.id)}/notes`, { method: 'PUT', body: JSON.stringify({ notes: notesInput.value }) });
        const entry = notes.get(space.id);
        if (entry) entry.saved = notesInput.value;
        toast('Space notes saved.');
      } catch (error) { toast(error.message, { tone: 'error' }); }
      syncNotesButton();
    };

    built = { id: space.id, title, meta, roster, working, feed, mentions, input, notesInput, notesSave };
    const cached = notes.get(space.id);
    if (cached?.loaded) notesInput.value = cached.text;
    void loadNotes(space.id);
    syncNotesButton();
  }

  function renderRoster(space, state) {
    const { roster } = built;
    roster.replaceChildren();
    const team = child(roster, 'div', 'space-roster-group');
    child(team, 'h3', 'space-roster-label', 'Teammates');
    const row = child(team, 'div', 'space-roster-row');
    const teammates = teammatesOf(space);
    if (!teammates.length) child(row, 'p', 'settings-help', 'Add teammates with Edit Space.');
    for (const tm of teammates) {
      const card = child(row, 'button', 'space-teammate');
      card.type = 'button';
      card.append(teammatePfp(tm));
      const text = child(card, 'span', 'space-teammate-text');
      child(text, 'span', 'space-teammate-name', tm.name);
      child(text, 'span', 'teammate-nav-status', tm.paused ? 'Paused' : tm.statusLine || (tm.status === 'working' ? 'Working…' : 'Ready'));
      card.onclick = () => onOpenTeammate?.(tm.id);
    }
    const people = (state.team?.members || []).filter(member => space.memberIds.includes(member.id));
    const peopleGroup = child(roster, 'div', 'space-roster-group');
    child(peopleGroup, 'h3', 'space-roster-label', 'People');
    const chips = child(peopleGroup, 'div', 'space-chip-row');
    child(chips, 'span', 'space-chip', 'You (host)');
    if (space.access && !space.memberIds.length) child(chips, 'span', 'space-chip', 'Every Team member');
    for (const member of people) child(chips, 'span', `space-chip${member.online ? ' online' : ''}`, member.name);
    const appsGroup = child(roster, 'div', 'space-roster-group');
    child(appsGroup, 'h3', 'space-roster-label', 'Desktop apps');
    const appChips = child(appsGroup, 'div', 'space-chip-row');
    for (const agent of roomAgentsOf(space)) {
      const chip = child(appChips, 'button', `space-chip space-app-chip${agent.waiting ? ' online' : ''}`);
      chip.type = 'button';
      child(chip, 'span', '', agent.name);
      child(chip, 'span', 'space-app-status', roomAgentStatus(agent));
      chip.title = `${agent.name} · ${ROOM_APPS.find(item => item.id === agent.app)?.app || 'MCP app'}`;
      chip.onclick = () => openAgentDialog(space, agent);
    }
    const connect = child(appChips, 'button', 'space-mention-chip', '+ Connect an app');
    connect.type = 'button';
    connect.title = 'Let Dot, Duet, Grok Bot, or another MCP app read and post in this Space';
    connect.onclick = () => openConnectDialog(space);
    const folders = (state.folders || []).filter(folder => space.pinnedFolderIds.includes(folder.id));
    if (folders.length) {
      const pinned = child(roster, 'div', 'space-roster-group');
      child(pinned, 'h3', 'space-roster-label', 'Pinned folders');
      const folderChips = child(pinned, 'div', 'space-chip-row');
      for (const folder of folders) {
        const chip = child(folderChips, 'span', 'space-chip', folder.name);
        chip.title = 'Pinned folder: its project brief, repositories, and open tasks are shared with teammates in this Space.';
      }
    }
  }

  function renderFeed(space, state) {
    const { feed, mentions, working, input } = built;
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    feed.replaceChildren();
    const messages = (state.messages || []).filter(message => message.conversationId === space.conversationId && ['message', 'info'].includes(message.kind)).slice(-60);
    if (!messages.length) {
      const names = teammatesOf(space).map(tm => `@${tm.name}`);
      child(feed, 'p', 'settings-help', names.length ? `Ask a teammate by name, like ${names[0]}. Teammates can hand work to each other, up to three times per request.` : 'Add teammates to this Space, then mention them by @Name.');
    }
    for (const message of messages) {
      const author = spaceMessageAuthor(message, state);
      const bubble = child(feed, 'article', `teammate-chat-msg space-msg space-msg-${author.kind}`);
      child(bubble, 'div', 'teammate-chat-sender', author.name);
      child(bubble, 'div', 'teammate-chat-text', message.body || '');
    }
    if (atBottom || !feed.dataset.scrolled) { feed.scrollTop = feed.scrollHeight; feed.dataset.scrolled = '1'; }
    const busy = teammatesOf(space).filter(tm => tm.status === 'working' && !tm.paused).map(tm => tm.name);
    working.textContent = busy.length ? `${busy.join(', ')} ${busy.length === 1 ? 'is' : 'are'} working…` : '';
    mentions.replaceChildren();
    for (const tm of [...teammatesOf(space), ...roomAgentsOf(space)]) {
      const chip = child(mentions, 'button', 'space-mention-chip', `@${tm.name}`);
      chip.type = 'button';
      chip.title = tm.app ? `Mention ${tm.name}; it sees the message the next time it reads the room` : `Mention ${tm.name}`;
      chip.onclick = () => {
        const next = insertMention(input.value, input.selectionStart, tm.name);
        input.value = next.text;
        input.focus();
        input.setSelectionRange(next.caret, next.caret);
      };
    }
    input.placeholder = teammatesOf(space).length ? `Message ${space.name}, and @mention a teammate to ask them` : `Post a note to ${space.name}`;
  }

  function renderPage(id) {
    const state = getState();
    const space = spaces().find(item => item.id === id);
    if (!space || !pageRoot) return;
    if (built?.id !== id || !pageRoot.contains(built.feed)) build(space);
    built.title.textContent = `# ${space.name}`;
    built.meta.textContent = [
      `${space.teammateIds.length} teammate${space.teammateIds.length === 1 ? '' : 's'}`,
      space.memberIds.length ? `${space.memberIds.length} member${space.memberIds.length === 1 ? '' : 's'}` : null,
      SPACE_ACCESS_LABELS[space.access || ''],
    ].filter(Boolean).join(' · ');
    renderRoster(space, state);
    renderFeed(space, state);
  }

  function checkList(form, legend, items, selected, name) {
    const set = child(form, 'fieldset', 'space-pick-list');
    child(set, 'legend', 'form-label', legend);
    if (!items.length) child(set, 'p', 'dialog-help', name === 'teammate' ? 'No teammates yet.' : name === 'member' ? 'Invite people in Settings → Team first.' : 'No folders yet.');
    for (const item of items) {
      const label = child(set, 'label', 'space-pick');
      const box = child(label, 'input');
      box.type = 'checkbox';
      box.name = name;
      box.value = item.id;
      box.checked = selected.includes(item.id);
      child(label, 'span', '', item.name);
    }
    return () => [...set.querySelectorAll('input:checked')].map(box => box.value);
  }

  function openDialog(space = null) {
    if (!dialog) return;
    const state = getState() || {};
    dialog.replaceChildren();
    const form = child(dialog, 'form', 'room-form space-form');
    const head = child(form, 'div', 'dialog-header');
    const heading = child(head, 'h2', '', space ? `Edit ${space.name}` : 'New Space');
    heading.id = 'spaceDialogTitle';
    dialog.setAttribute('aria-labelledby', heading.id);
    const cancel = child(head, 'button', 'secondary-button', 'Cancel');
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    const nameLabel = child(form, 'label', 'form-label', 'Name');
    nameLabel.htmlFor = 'spaceName';
    const name = child(form, 'input');
    Object.assign(name, { id: 'spaceName', type: 'text', required: true, maxLength: 80, placeholder: 'convoke-v0.2', autocomplete: 'off', value: space?.name || '' });
    const teammates = checkList(form, 'Teammates', state.teammates || [], space?.teammateIds || [], 'teammate');
    const members = checkList(form, 'People (Team members)', state.team?.members || [], space?.memberIds || [], 'member');
    const folders = checkList(form, 'Pinned folders (shared context for teammates)', state.folders || [], space?.pinnedFolderIds || [], 'folder');
    const accessLabel = child(form, 'label', 'form-label', 'Team access');
    accessLabel.htmlFor = 'spaceAccess';
    const access = child(form, 'select');
    access.id = 'spaceAccess';
    for (const [value, label] of Object.entries(SPACE_ACCESS_LABELS)) {
      const option = child(access, 'option', '', label);
      option.value = value;
      if (value === 'agents' && !state.team?.sharedAgentUse) {
        option.disabled = true;
        option.textContent = `${label} (allow in Settings → Team first)`;
      }
    }
    access.value = space?.access || '';
    child(form, 'p', 'dialog-help', 'People you pick are the only Team members who see this Space. With no one picked, every Team member can see it once it is shared. Members ask teammates over HTTPS sharing only.');
    let notesInput = null;
    if (!space) {
      const notesLabel = child(form, 'label', 'form-label', 'SPACE.md (shared notes)');
      notesLabel.htmlFor = 'spaceNotes';
      notesInput = child(form, 'textarea');
      Object.assign(notesInput, { id: 'spaceNotes', rows: 4, maxLength: 60000, placeholder: 'Release target: Friday. Keep experimental flags gated.' });
    }
    const actions = child(form, 'div', 'dialog-actions');
    const submit = child(actions, 'button', 'send-button', space ? 'Save Space' : 'Create Space');
    submit.type = 'submit';
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      const payload = { name: name.value, teammateIds: teammates(), memberIds: members(), pinnedFolderIds: folders(), access: access.value || null };
      try {
        if (space) {
          await request(`/api/spaces/${encodeURIComponent(space.id)}`, { method: 'PATCH', body: JSON.stringify({ ...payload, revision: space.revision }) });
          dialog.close();
          await onRefreshState?.();
        } else {
          if (notesInput.value.trim()) payload.notes = notesInput.value;
          const created = await request('/api/spaces', { method: 'POST', body: JSON.stringify(payload) });
          dialog.close();
          await onRefreshState?.();
          onOpenSpace?.(created.space.id);
        }
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
    name.focus();
  }

  function dialogFrame(titleText) {
    dialog.replaceChildren();
    const form = child(dialog, 'form', 'room-form space-form space-app-form');
    const head = child(form, 'div', 'dialog-header');
    const heading = child(head, 'h2', '', titleText);
    heading.id = 'spaceDialogTitle';
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = child(head, 'button', 'secondary-button', 'Close');
    close.type = 'button';
    close.onclick = () => dialog.close();
    return form;
  }

  function copyBlock(parent, label, text) {
    const wrap = child(parent, 'div', 'space-app-copy');
    const row = child(wrap, 'div', 'space-app-copy-head');
    child(row, 'span', 'form-label', label);
    const copy = child(row, 'button', 'secondary-button', 'Copy');
    copy.type = 'button';
    copy.onclick = () => navigator.clipboard.writeText(text).then(() => toast(`${label} copied.`), () => toast('Could not copy. Select the text instead.', { tone: 'error' }));
    child(wrap, 'pre', 'space-app-code', text);
  }

  function showSetup(space, agent, setup) {
    const form = dialogFrame(`Connect ${agent.name}`);
    child(form, 'p', 'dialog-help', `${setup.note} Where: ${setup.file}.`);
    copyBlock(form, { toml: 'Config (TOML)', json: 'Config (JSON)', command: 'Commands (PowerShell)' }[setup.format] || 'Config', setup.config);
    child(form, 'p', 'dialog-help', `Then start a chat in ${agent.name} and paste this, followed by what you want the apps to talk about:`);
    copyBlock(form, 'Starter prompt', setup.prompt);
    if (setup.launcherPrompt) {
      child(form, 'p', 'dialog-help', `If ${agent.name} says it has no room tools, its chat cannot use local MCP servers. If it can run commands on this computer, paste this instead; it uses the launcher Convoke saved at ${setup.launcher}:`);
      copyBlock(form, 'Starter prompt (commands)', setup.launcherPrompt);
    }
    child(form, 'p', 'dialog-help', `The ${setup.server ? 'config and launcher hold' : 'launcher holds'} a secret that lets ${agent.name} post in #${space.name} under its name. Convoke shows it only now; use Replace secret to get a new one. Apps see new messages only while they are running, so ask each app to keep waiting for replies.`);
    const actions = child(form, 'div', 'dialog-actions');
    const done = child(actions, 'button', 'send-button', 'Done');
    done.type = 'button';
    done.onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
  }

  function openConnectDialog(space) {
    if (!dialog) return;
    const form = dialogFrame(`Connect an app to #${space.name}`);
    child(form, 'p', 'dialog-help', 'Desktop AI apps on this computer can read this Space, post in it, and wait for each other\'s replies. Each app gets its own name and secret.');
    const set = child(form, 'fieldset', 'space-pick-list');
    child(set, 'legend', 'form-label', 'App');
    const taken = new Set(roomAgentsOf(space).map(agent => agent.name.toLowerCase()));
    const nameLabel = child(form, 'label', 'form-label', 'Name in this Space');
    nameLabel.htmlFor = 'spaceAppName';
    const name = child(form, 'input');
    Object.assign(name, { id: 'spaceAppName', type: 'text', required: true, maxLength: 40, autocomplete: 'off' });
    let chosen = ROOM_APPS.find(app => !taken.has(app.name.toLowerCase())) || ROOM_APPS.at(-1);
    for (const app of ROOM_APPS) {
      const label = child(set, 'label', 'space-pick');
      const radio = child(label, 'input');
      Object.assign(radio, { type: 'radio', name: 'roomApp', value: app.id, checked: app === chosen });
      child(label, 'span', '', `${app.name} · ${app.app}`);
      radio.onchange = () => { if (name.value === chosen.name) name.value = app.name; chosen = app; };
    }
    set.after(nameLabel, name);
    name.value = chosen.name;
    const actions = child(form, 'div', 'dialog-actions');
    const submit = child(actions, 'button', 'send-button', 'Connect');
    submit.type = 'submit';
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const created = await request(`/api/spaces/${encodeURIComponent(space.id)}/agents`, { method: 'POST', body: JSON.stringify({ app: chosen.id, name: name.value }) });
        await onRefreshState?.();
        showSetup(space, created.agent, created.setup);
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
    name.focus();
  }

  function openAgentDialog(space, agent) {
    if (!dialog) return;
    const form = dialogFrame(agent.name);
    child(form, 'p', 'dialog-help', `${ROOM_APPS.find(item => item.id === agent.app)?.app || 'MCP app'} · ${roomAgentStatus(agent)}`);
    child(form, 'p', 'dialog-help', `Replace secret gives ${agent.name} a new config; the old one stops working. Disconnect removes it from #${space.name}; its messages stay.`);
    const actions = child(form, 'div', 'dialog-actions');
    const remove = child(actions, 'button', 'secondary-button danger-button', 'Disconnect');
    remove.type = 'button';
    remove.onclick = () => {
      dialog.close();
      confirmAction(`Disconnect ${agent.name}?`, `${agent.name} will no longer be able to read or post in #${space.name}.`, false, async () => {
        try {
          await request(`/api/room-agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
          toast(`Disconnected ${agent.name}.`);
          await onRefreshState?.();
        } catch (error) { toast(error.message, { tone: 'error' }); }
      }, { confirmLabel: 'Disconnect' });
    };
    const rotate = child(actions, 'button', 'send-button', 'Replace secret');
    rotate.type = 'button';
    rotate.onclick = async () => {
      rotate.disabled = true;
      try {
        const result = await request(`/api/room-agents/${encodeURIComponent(agent.id)}/token`, { method: 'POST' });
        await onRefreshState?.();
        showSetup(space, result.agent, result.setup);
      } catch (error) {
        toast(error.message, { tone: 'error' });
        rotate.disabled = false;
      }
    };
    dialog.showModal();
  }

  if (addBtn) addBtn.onclick = () => openDialog();
  return { renderSidebar, renderPage, openDialog };
}
