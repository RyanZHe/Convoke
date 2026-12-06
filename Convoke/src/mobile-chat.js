import { activeMessages, responseVersions } from '../public/response-versions.js';

const MAX_TRANSCRIPT_CHARS = 256000;
const MAX_VISIBLE_MESSAGES = 100;
const MAX_PREVIEW_CHARS = 120;

// Re-evaluated whenever we publish or accept a message. Desktop edits can change
// a conversation's capabilities while a phone is connected.
export function mobileChatRoom(data, id) {
  const room = data.conversations.find(item => item.id === id);
  if (!room || room.archivedAt || room.project || room.remote || room.goal || room.research || room.loopSchedule) return null;
  if (data.projectTasks?.some(task => task.conversationId === id)) return null;
  const latest = data.messages.findLast(item => item.conversationId === id && item.senderId === 'you');
  if ((latest?.mode ?? latest?.requestOptions?.mode ?? 'ask') !== 'ask') return null;
  return room;
}

// Both SDKs explicitly supply an empty tool list for a project-free turn with
// web search disabled. CLI compatibility and other transports don't share that contract.
const phoneEligible = runtimes => runtimes.filter(item => item.enabled && item.transport === 'native' && ['claude', 'cursor-agent'].includes(item.id));

// The agents a phone may pick from. Only ids and display names leave the PC.
export function mobileAgents(runtimes) {
  return phoneEligible(runtimes).map(({ id, name }) => ({ id, name: name || id }));
}

const lastRuntimeId = (data, roomId) => roomId
  ? data.messages.findLast(item => item.conversationId === roomId && item.runtimeId && item.kind === 'message')?.runtimeId
  : undefined;

export function mobileRuntime(runtimes, data, roomId, requestedId) {
  const eligible = phoneEligible(runtimes);
  const previous = lastRuntimeId(data, roomId);
  const runtime = eligible.find(item => item.id === requestedId) || eligible.find(item => item.id === previous) || eligible[0];
  if (!runtime) throw new Error('Enable a native Claude or Cursor connection in Settings to send messages from your phone.');
  return { ...runtime, webSearch: false };
}

// One line of plain text for the chat list.
function previewText(body) {
  return String(body || '')
    .replace(/```[\s\S]*?(```|$)/g, ' [code] ')
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|?)+[ \t]*$/gm, ' ')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' [image] ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/[`*_#>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PREVIEW_CHARS);
}

export function mobileChatRooms(data, runningRooms = new Set()) {
  const latest = new Map();
  for (const item of data.messages) {
    if (!item.conversationId) continue;
    const stamp = item.createdAt || '';
    const entry = latest.get(item.conversationId) || { at: '', preview: '', previewAt: '' };
    if (stamp > entry.at) entry.at = stamp;
    const visibleText = item.kind === 'message' && (item.senderId === 'you' || item.senderId?.startsWith('local:'));
    if (visibleText && stamp >= entry.previewAt) {
      entry.previewAt = stamp;
      entry.preview = previewText(item.body);
    }
    latest.set(item.conversationId, entry);
  }
  return data.conversations
    .filter(room => mobileChatRoom(data, room.id))
    .map(room => {
      const entry = latest.get(room.id);
      return {
        id: room.id,
        title: room.title || 'New chat',
        busy: runningRooms.has(room.id),
        at: entry?.at || room.updatedAt || room.createdAt || '',
        preview: entry?.preview || '',
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 50);
}

export function mobileMultiSnapshot(data, selectedId, operations, runningRooms, options = {}) {
  const conversations = mobileChatRooms(data, runningRooms);
  const activeId = conversations.some(room => room.id === selectedId) ? selectedId : (conversations[0]?.id || null);
  const base = (activeId && mobileSnapshot(data, activeId, operations.get(activeId), runningRooms.has(activeId), options))
    || { title: 'New chat', messages: [], liveText: '', busy: false, ...agentChoice(data, null, options.agents) };
  return { ...base, multi: true, conversationId: activeId, conversations };
}

function agentChoice(data, roomId, agents) {
  if (!Array.isArray(agents)) return {};
  const previous = lastRuntimeId(data, roomId);
  return { agents, agentId: (agents.find(agent => agent.id === previous) || agents[0])?.id || null };
}

// Live progress for the phone: the streamed answer text plus a coarse status. Thinking
// and tool output stay on the PC.
function liveProgress(data, operation, busy) {
  const agent = operation?.mode === 'ask' && operation.agents.find(item => item.phase === 'answer');
  const entries = agent?.activity?.entries || [];
  const liveText = entries.filter(entry => entry.kind === 'text' && typeof entry.text === 'string')
    .map(entry => entry.text).join('\n\n').slice(0, 64000);
  if (!busy) return { liveText: liveText || '' };
  const last = entries.at(-1);
  const status = last?.kind === 'text' ? 'writing' : last?.kind === 'thinking' ? 'thinking' : last ? 'working' : 'waiting';
  const turn = operation?.replyToId && data.messages.find(item => item.id === operation.replyToId);
  return {
    liveText: liveText || '',
    live: { status, agent: agent?.runtimeName || null, since: turn?.createdAt || null },
  };
}

function versionInfo(versions, item) {
  const list = versions.get(item.responseVersionOf || item.id);
  if (!list || list.length < 2) return null;
  return { originalId: list[0].id, ids: list.map(message => message.id), index: list.findIndex(message => message.id === item.id) };
}

// `turn` selects a regenerated prompt before its reply exists, so the phone (and the
// agent's context) see the new attempt in place of the previous answer.
export function mobileSnapshot(data, id, operation, busy, { agents, turn } = {}) {
  const room = mobileChatRoom(data, id);
  if (!room) return null;
  const roomMessages = data.messages.filter(item => item.conversationId === id);
  const versions = responseVersions(roomMessages);
  const pendingTurn = turn || (operation?.responseVersionOf && roomMessages.find(item => item.id === operation.replyToId));
  const history = activeMessages(roomMessages, { versions, ...(pendingTurn ? { turn: pendingTurn } : {}) });
  const messages = [];
  let remaining = MAX_TRANSCRIPT_CHARS;
  for (let index = history.length - 1; index >= 0 && messages.length < MAX_VISIBLE_MESSAGES; index--) {
    const item = history[index];
    if (!item.mobileReplyFailed && item.kind !== 'message') continue;
    const user = item.senderId === 'you';
    if (!user && !item.senderId?.startsWith('local:')) continue;
    const text = item.mobileReplyFailed
      ? (item.stopped ? 'Stopped before a reply arrived.' : 'The reply could not be completed. Check Convoke on the PC.')
      : item.body;
    if (!text) continue;
    if (text.length > remaining) break;
    const entry = { id: item.id, role: user ? 'user' : 'assistant', text, at: item.createdAt || null };
    if (user) {
      const version = versionInfo(versions, item);
      if (version) entry.versions = version;
    } else {
      if (item.runtimeName) entry.agent = item.runtimeName;
      if (item.model) entry.model = item.model;
      if (item.mobileReplyFailed) entry.failed = true;
      if (item.stopped) entry.stopped = true;
    }
    messages.push(entry);
    remaining -= text.length;
  }
  return { title: room.title, messages: messages.reverse(), busy, ...liveProgress(data, operation, busy), ...agentChoice(data, id, agents) };
}

// The prompt a phone regenerates: the latest visible prompt, when it carries only text.
export function mobileRegenerationTarget(data, id) {
  const roomMessages = data.messages.filter(item => item.conversationId === id);
  const prompt = activeMessages(roomMessages).findLast(item => item.senderId === 'you' && item.kind === 'message');
  if (!prompt?.body || prompt.attachments?.length) return null;
  const original = roomMessages.find(item => item.id === (prompt.responseVersionOf || prompt.id));
  return original ? { prompt, original } : null;
}

export function mobileProjectRoom(data, id, projectPath) {
  const room = data.conversations.find(item => item.id === id);
  return room?.project?.path === projectPath && projectPath && !room.archivedAt ? room : null;
}

export function mobileProjectSnapshot(data, id, scope, operation, busy) {
  const room = mobileProjectRoom(data, id, scope.projectPath);
  if (!room) return null;
  const canControl = scope.mode === 'control';
  const agents = (operation?.agents || []).map(agent => ({
    name: agent.runtimeName || agent.runtimeId,
    phase: agent.phase,
    status: agent.approvals?.length ? 'Awaiting approval' : agent.status || 'Working',
  }));
  const pending = (operation?.agents || []).flatMap(agent => (agent.approvals || []).map(approval => ({
    id: approval.id, title: canControl ? String(approval.title || 'Approval needed').slice(0, 200) : 'Approval needed', agent: agent.runtimeName || agent.runtimeId,
    ...(canControl ? { detail: String(approval.detail || '').slice(0, 3000), options: approval.options.map(({ optionId, label }) => ({ optionId, label })) } : {}),
  })));
  const latestReply = data.messages.findLast(message => message.conversationId === id && (message.senderId?.startsWith('local:') || message.kind === 'error'));
  const messages = canControl ? activeMessages(data.messages.filter(message => message.conversationId === id)).filter(message => message.kind === 'message'
    && (message.senderId === 'you' || message.senderId?.startsWith('local:'))).slice(-20).map(message => ({
      id: message.id, role: message.senderId === 'you' ? 'user' : 'assistant', text: String(message.body || '').slice(0, 4000), at: message.createdAt || null,
      ...(message.senderId !== 'you' && message.runtimeName ? { agent: message.runtimeName } : {}),
    })) : [];
  return {
    title: room.title, messages, busy, canSend: canControl, mode: scope.mode,
    projectRun: { mode: operation?.mode || null, agents, pending, latestReplyAt: latestReply?.createdAt || null, failed: latestReply?.kind === 'error' },
  };
}
