const element = id => document.getElementById(id);
const sessionKey = 'convoke-mobile-session';
const draft = element('draft');
const thread = element('thread');
const messages = element('messages');
const rows = new Map();
let session = '';
let stream = null;
let retryTimer;
let connected = false;
let busy = false;
let sending = false;
let canSend = true;
const approvalRequests = new Set();

function syncComposer() {
  element('composer').hidden = !canSend;
  draft.disabled = !session || !canSend;
  element('send').disabled = !canSend || !connected || sending || busy || !draft.value.trim();
}

function connection(label, online = false) {
  connected = online;
  element('connection').textContent = label;
  element('connection').classList.toggle('connected', online);
  syncComposer();
}

function feedback(message = '') {
  element('feedback').textContent = message;
  element('feedback').hidden = !message;
}

function saveSession(token) {
  session = token;
  try {
    if (token) sessionStorage.setItem(sessionKey, token);
    else sessionStorage.removeItem(sessionKey);
  } catch { /* Browsers with storage disabled can still use the current page. */ }
}

function disconnect() {
  clearTimeout(retryTimer);
  stream?.abort();
  stream = null;
}

function requirePairing(hint) {
  disconnect();
  saveSession('');
  rows.clear();
  messages.replaceChildren();
  element('title').textContent = 'Mobile chat';
  element('live').hidden = true;
  element('liveText').textContent = '';
  element('projectStatus').hidden = true;
  canSend = true;
  element('hint').textContent = hint;
  element('hint').hidden = false;
  feedback();
  connection('Pairing required');
}

async function request(path, options = {}) {
  const headers = { ...options.headers };
  if (session) headers.Authorization = 'Bearer ' + session;
  const response = await fetch('/mobile/' + path, { ...options, headers, credentials: 'omit', cache: 'no-store', redirect: 'error' });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const error = new Error(detail?.error || 'The PC could not complete the request.');
    error.status = response.status;
    throw error;
  }
  return response;
}

function renderProjectStatus(summary) {
  const panel = element('projectStatus');
  panel.hidden = !summary;
  if (!summary) return;
  const latest = summary.latestReplyAt ? new Date(summary.latestReplyAt).toLocaleTimeString() : '';
  const label = summary.mode ? 'Running ' + summary.mode
    : latest ? (summary.failed ? 'Last reply failed at ' : 'Last reply finished at ') + latest : 'Waiting for a project run';
  const agents = summary.agents.map(agent => agent.name + ' · ' + agent.status);
  const text = [label, ...agents, summary.pending.length ? summary.pending.length + ' approval request(s)' : ''].filter(Boolean).join('\n');
  if (element('projectSummary').textContent !== text) element('projectSummary').textContent = text;
  const approvals = element('projectApprovals');
  const signature = JSON.stringify(summary.pending);
  if (approvals.dataset.signature === signature) return;
  approvals.dataset.signature = signature;
  approvals.replaceChildren();
  for (const approval of summary.pending) {
    const entry = document.createElement('article');
    const subject = document.createElement('h2');
    subject.textContent = approval.agent + ' · ' + approval.title;
    entry.append(subject);
    if (approval.detail) {
      const detail = document.createElement('p');
      detail.textContent = approval.detail;
      entry.append(detail);
    }
    for (const option of approval.options || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = option.label;
      button.onclick = async () => {
        if (approvalRequests.has(approval.id)) return;
        approvalRequests.add(approval.id);
        for (const control of entry.querySelectorAll('button')) control.disabled = true;
        feedback();
        try {
          await request('approval', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: approval.id, optionId: option.optionId }) });
          feedback('Approval response sent.');
        } catch (error) {
          for (const control of entry.querySelectorAll('button')) control.disabled = false;
          feedback(error.message);
        } finally { approvalRequests.delete(approval.id); }
      };
      entry.append(button);
    }
    approvals.append(entry);
  }
}

function renderSnapshot(snapshot) {
  const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  element('title').textContent = snapshot.title || 'Mobile chat';
  const keep = new Set();
  let next = messages.firstChild;
  for (const message of snapshot.messages) {
    keep.add(message.id);
    let row = rows.get(message.id);
    if (!row) {
      row = document.createElement('article');
      row.append(document.createElement('h2'), document.createElement('p'));
      row.lastChild.dir = 'auto';
      rows.set(message.id, row);
    }
    row.className = message.role === 'user' ? 'user' : 'assistant';
    const label = message.role === 'user' ? 'You' : 'Assistant';
    if (row.firstChild.textContent !== label) row.firstChild.textContent = label;
    if (row.lastChild.textContent !== message.text) row.lastChild.textContent = message.text;
    if (row !== next) messages.insertBefore(row, next);
    next = row.nextSibling;
  }
  for (const [id, row] of rows) {
    if (!keep.has(id)) { row.remove(); rows.delete(id); }
  }
  busy = Boolean(snapshot.busy);
  canSend = snapshot.canSend !== false;
  renderProjectStatus(snapshot.projectRun);
  element('live').hidden = !busy || Boolean(snapshot.projectRun);
  const text = snapshot.liveText || 'Waiting for a response…';
  if (element('liveText').textContent !== text) element('liveText').textContent = text;
  element('hint').textContent = 'Send a message to start this conversation.';
  element('hint').hidden = Boolean(snapshot.projectRun) || !!snapshot.messages.length || busy;
  syncComposer();
  if (atBottom) thread.scrollTop = thread.scrollHeight;
}

// Use fetch so that the SSE request carries the same bearer header as the chat requests.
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
        if (lines.includes('event: revoked')) {
          requirePairing('This session has ended. ' + newLinkHint);
          return;
        }
        if (lines.includes('event: snapshot')) {
          const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
          renderSnapshot(JSON.parse(data));
          if (!connected) connection('Connected', true);
        }
      }
    }
  } finally { reader.releaseLock(); }
}

function sessionDenied(error) {
  return error.status === 401 || error.status === 403;
}

const newLinkHint = 'Open a new pairing link from Convoke on your PC.';

async function connect() {
  disconnect();
  if (!session || document.hidden) return;
  const controller = new AbortController();
  const { signal } = controller;
  stream = controller;
  connection('Connecting…');
  try {
    const state = await request('state', { signal });
    const snapshot = await state.json();
    if (signal.aborted) return;
    renderSnapshot(snapshot);
    const events = await request('events', { signal, headers: { Accept: 'text/event-stream' } });
    await readEvents(events, signal);
  } catch (error) {
    if (signal.aborted) return;
    if (sessionDenied(error)) {
      requirePairing('This session has ended. ' + newLinkHint);
      return;
    }
  }
  if (!signal.aborted) {
    controller.abort();
    connection('Reconnecting…');
    retryTimer = setTimeout(connect, 2500);
  }
}

element('composer').addEventListener('submit', async event => {
  event.preventDefault();
  if (element('send').disabled) return;
  const submitted = draft.value;
  sending = true;
  feedback();
  syncComposer();
  try {
    await request('messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: submitted.trim() }),
    });
    if (draft.value === submitted) draft.value = '';
  } catch (error) {
    if (sessionDenied(error)) requirePairing('This session has ended. ' + newLinkHint);
    else feedback(error.status ? error.message : 'Send could not be confirmed. Check the conversation before sending again.');
  } finally {
    sending = false;
    syncComposer();
  }
});
draft.addEventListener('input', syncComposer);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && session) void connect();
});
window.addEventListener('online', () => { if (session) void connect(); });
window.addEventListener('pageshow', event => { if (event.persisted && session) void connect(); });
window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('token')) location.reload();
});

async function start() {
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (token) {
    saveSession('');
    try {
      const result = await request('pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const { sessionToken } = await result.json();
      if (!sessionToken) throw new Error('Missing session.');
      saveSession(sessionToken);
    } catch (error) {
      requirePairing(error.status ? 'This link could not pair your phone. ' + newLinkHint : 'Could not reach the PC. Reopen the pairing link when you are connected.');
      return;
    }
  } else {
    try { session = sessionStorage.getItem(sessionKey) || ''; } catch { /* Storage is optional. */ }
  }
  if (session) await connect();
  else requirePairing(newLinkHint);
}
void start();
