// The page invited team members open. It keeps a durable sign-in in this browser, lists the
// rooms the host shared, and streams the selected room's messages and agent activity.
const element = id => document.getElementById(id);
const TOKEN_KEY = 'convoke-team-token';
const ROOM_KEY = 'convoke-team-room';
const draft = element('draft');
const thread = element('thread');
let token = '';
let roomId = '';
let stream = null;
let retryTimer;
let connected = false;
let sending = false;
let snapshot = null;
let renderedSignature = '';

const store = {
  get(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } },
  set(key, value) { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* Storage is optional. */ } },
};

function show(view) {
  for (const id of ['join', 'signedOut', 'app']) element(id).hidden = id !== view;
}

function feedback(message = '') {
  element('feedback').textContent = message;
  element('feedback').hidden = !message;
}

function connection(label, online = false) {
  connected = online;
  element('connection').textContent = label;
  element('connection').classList.toggle('connected', online);
  syncComposer();
}

async function request(path, options = {}) {
  const headers = { ...options.headers };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch('/team/' + path, { ...options, headers, credentials: 'omit', cache: 'no-store', redirect: 'error' });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw Object.assign(new Error(detail?.error || 'The host could not complete the request.'), { status: response.status });
  }
  return response;
}

function signOut(text) {
  disconnect();
  token = '';
  store.set(TOKEN_KEY, '');
  element('signedOutText').textContent = text;
  show('signedOut');
}

function disconnect() {
  clearTimeout(retryTimer);
  stream?.abort();
  stream = null;
}

const time = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

function messageArticle(message, me) {
  const article = document.createElement('article');
  const mine = message.author.kind === 'member' && message.author.id === me.id;
  article.className = [message.author.kind, message.kind === 'error' ? 'error' : '', mine ? 'me' : ''].filter(Boolean).join(' ');
  const heading = document.createElement('h3');
  heading.textContent = mine ? 'You' : message.author.name;
  if (message.author.kind === 'host') heading.textContent += ' (host)';
  const stamp = document.createElement('time');
  stamp.dateTime = message.createdAt || '';
  stamp.textContent = time(message.createdAt);
  heading.append(stamp);
  if (message.asked) {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = 'asked agents';
    heading.append(tag);
  }
  const body = document.createElement('p');
  body.dir = 'auto';
  body.textContent = message.text;
  article.append(heading, body);
  return article;
}

function renderSidebar(data) {
  element('whoami').textContent = `Signed in as ${data.me.name}${data.me.role === 'viewer' ? ' · viewer' : ''}`;
  const rooms = element('rooms');
  rooms.replaceChildren(...data.rooms.map(room => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-current', String(room.id === roomId));
    const title = document.createElement('span');
    title.textContent = room.title;
    button.append(title);
    if (room.busy) {
      const busy = document.createElement('span');
      busy.className = 'busy';
      busy.textContent = 'working';
      button.append(busy);
    }
    button.onclick = () => selectRoom(room.id);
    return button;
  }));
  element('noRooms').hidden = data.rooms.length > 0;
  const host = document.createElement('li');
  host.className = 'host';
  host.textContent = `${data.host} (host)`;
  element('people').replaceChildren(host, ...data.members.map(member => {
    const item = document.createElement('li');
    item.className = member.online ? 'online' : '';
    item.textContent = member.id === data.me.id ? `${member.name} (you)` : member.name;
    return item;
  }));
}

function renderRoom(data) {
  const room = data.room;
  element('roomTitle').textContent = room ? room.title : data.rooms.length ? 'Choose a room' : 'No shared rooms';
  element('roomMeta').textContent = room ? [room.project ? `Project: ${room.project}` : '', { read: 'Read only', chat: 'People can post', agents: 'People can ask agents' }[room.access], room.busy ? 'Agents are working' : ''].filter(Boolean).join(' · ') : '';
  element('hint').hidden = Boolean(room);
  const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  const messages = room?.messages || [];
  const signature = JSON.stringify([room?.id, data.me.id, messages.map(message => [message.id, message.text.length, message.author.name])]);
  if (signature !== renderedSignature) {
    renderedSignature = signature;
    element('messages').replaceChildren(...messages.map(message => messageArticle(message, data.me)));
  }
  const live = (room?.busy ? room.agents : []).map(agent => {
    const article = document.createElement('article');
    article.className = 'agent live';
    const heading = document.createElement('h3');
    heading.textContent = `${agent.name} · ${agent.status}`;
    const body = document.createElement('p');
    body.dir = 'auto';
    body.textContent = agent.live || 'Working…';
    article.append(heading, body);
    return article;
  });
  element('live').replaceChildren(...live);
  if (atBottom) thread.scrollTop = thread.scrollHeight;
}

function syncComposer() {
  const room = snapshot?.room;
  const canPost = Boolean(room) && snapshot.me.role === 'member' && room.access !== 'read';
  element('composer').hidden = !canPost;
  const note = !room ? '' : snapshot.me.role !== 'member' ? 'You can read shared rooms. Ask the host for member access to post.'
    : room.access === 'read' ? 'The host shared this room read-only.' : '';
  element('readOnly').textContent = note;
  element('readOnly').hidden = !note;
  const empty = !draft.value.trim();
  element('send').disabled = !connected || sending || empty;
  const ask = element('ask');
  ask.hidden = !room || room.access !== 'agents';
  ask.disabled = !connected || sending || empty || !room?.canAsk || room.busy;
  ask.title = room && room.access === 'agents' && !room.canAsk ? room.askBlocked || 'Asking agents needs HTTPS team sharing.' : room?.busy ? 'Agents are already working in this room.' : "Post and ask the room's agents to reply";
}

function render(data) {
  snapshot = data;
  if (roomId && !data.room) { roomId = ''; store.set(ROOM_KEY, ''); }
  renderSidebar(data);
  renderRoom(data);
  syncComposer();
}

async function readEvents(response, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (lines.includes('event: revoked')) return 'revoked';
        if (lines.includes('event: stopped')) return 'stopped';
        if (lines.includes('event: snapshot')) {
          render(JSON.parse(lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')));
          if (!connected) connection('Connected', true);
        }
      }
    }
  } finally { reader.releaseLock(); }
  return 'closed';
}

async function connect() {
  disconnect();
  if (!token) return;
  const controller = new AbortController();
  const { signal } = controller;
  stream = controller;
  connection('Connecting…');
  const query = roomId ? `?room=${encodeURIComponent(roomId)}` : '';
  let outcome = 'closed';
  try {
    render(await (await request('state' + query, { signal })).json());
    show('app');
    outcome = await readEvents(await request('events' + query, { signal, headers: { Accept: 'text/event-stream' } }), signal);
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 401) { signOut('Your sign-in is no longer valid. Ask the host for a new invite link.'); return; }
    if (error.status === 404 && roomId) { roomId = ''; store.set(ROOM_KEY, ''); }
  }
  if (signal.aborted) return;
  if (outcome === 'revoked') { signOut('The host removed your access or signed you in somewhere else.'); return; }
  controller.abort();
  connection(outcome === 'stopped' ? 'The host stopped sharing' : 'Reconnecting…');
  retryTimer = setTimeout(connect, outcome === 'stopped' ? 15000 : 2500);
}

function selectRoom(id) {
  roomId = id;
  store.set(ROOM_KEY, id);
  renderedSignature = '';
  element('app').classList.remove('rooms-open');
  feedback();
  void connect();
}

async function post(ask) {
  const room = snapshot?.room;
  const body = draft.value.trim();
  if (!room || !body || sending) return;
  sending = true;
  feedback();
  syncComposer();
  try {
    await request('messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId: room.id, body, ask }) });
    if (draft.value.trim() === body) draft.value = '';
  } catch (error) {
    if (error.status === 401) signOut('Your sign-in is no longer valid. Ask the host for a new invite link.');
    else feedback(error.status ? error.message : 'Sending could not be confirmed. Check the room before sending again.');
  } finally {
    sending = false;
    syncComposer();
  }
}

element('composer').addEventListener('submit', event => { event.preventDefault(); void post(false); });
element('ask').addEventListener('click', () => void post(true));
draft.addEventListener('input', syncComposer);
draft.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void post(false); }
});
element('showRooms').addEventListener('click', () => element('app').classList.toggle('rooms-open'));
document.addEventListener('visibilitychange', () => { if (!document.hidden && token && !connected) void connect(); });
window.addEventListener('online', () => { if (token) void connect(); });
window.addEventListener('hashchange', () => { if (new URLSearchParams(location.hash.slice(1)).has('invite')) location.reload(); });

element('joinForm').addEventListener('submit', async event => {
  event.preventDefault();
  const code = element('joinForm').dataset.code;
  element('joinButton').disabled = true;
  element('joinError').hidden = true;
  try {
    const result = await (await request('join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: element('joinName').value.trim() }) })).json();
    token = result.token;
    store.set(TOKEN_KEY, token);
    await connect();
  } catch (error) {
    element('joinError').textContent = error.status ? error.message : 'Could not reach the host. Check that you are on the same network.';
    element('joinError').hidden = false;
  } finally { element('joinButton').disabled = false; }
});

function start() {
  const invite = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (location.hash) history.replaceState(null, '', location.pathname);
  token = store.get(TOKEN_KEY);
  roomId = store.get(ROOM_KEY);
  if (invite) {
    element('joinForm').dataset.code = invite;
    element('joinTitle').textContent = token ? 'Sign in again' : 'Join the team';
    element('joinHint').textContent = 'Enter the name people and agents will see, or leave it blank to keep the name the host chose.';
    element('joinName').required = false;
    show('join');
    element('joinName').focus();
    return;
  }
  if (token) void connect();
  else show('signedOut');
}
start();
