import { activeMessages } from '../public/response-versions.js';

const MAX_TRANSCRIPT_CHARS = 256000;
const MAX_VISIBLE_MESSAGES = 100;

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

export function mobileRuntime(runtimes, data, roomId) {
  const last = roomId ? data.messages.findLast(item => item.conversationId === roomId && item.runtimeId && item.kind === 'message') : null;
  // Both SDKs explicitly supply an empty tool list for a project-free turn with
  // web search disabled. CLI compatibility and other transports don't share that contract.
  const eligible = runtimes.filter(item => item.enabled && item.transport === 'native' && ['claude', 'cursor-agent'].includes(item.id));
  const runtime = eligible.find(item => item.id === last?.runtimeId) || eligible[0];
  if (!runtime) throw new Error('Enable a native Claude or Cursor connection in Settings to send messages from your phone.');
  return { ...runtime, webSearch: false };
}

export function mobileChatRooms(data, runningRooms = new Set()) {
  const latestAt = new Map();
  for (const item of data.messages) {
    if (!item.conversationId) continue;
    const stamp = item.createdAt || '';
    if (stamp > (latestAt.get(item.conversationId) || '')) latestAt.set(item.conversationId, stamp);
  }
  return data.conversations
    .filter(room => mobileChatRoom(data, room.id))
    .map(room => ({
      id: room.id,
      title: room.title || 'New chat',
      busy: runningRooms.has(room.id),
      sortAt: latestAt.get(room.id) || room.updatedAt || room.createdAt || '',
    }))
    .sort((a, b) => b.sortAt.localeCompare(a.sortAt))
    .slice(0, 50)
    .map(({ id, title, busy }) => ({ id, title, busy }));
}

export function mobileMultiSnapshot(data, selectedId, operations, runningRooms) {
  const conversations = mobileChatRooms(data, runningRooms);
  const activeId = conversations.some(room => room.id === selectedId) ? selectedId : (conversations[0]?.id || null);
  const base = (activeId && mobileSnapshot(data, activeId, operations.get(activeId), runningRooms.has(activeId)))
    || { title: 'New chat', messages: [], liveText: '', busy: false };
  return { ...base, multi: true, conversationId: activeId, conversations };
}

export function mobileSnapshot(data, id, operation, busy) {
  const room = mobileChatRoom(data, id);
  if (!room) return null;
  const history = activeMessages(data.messages.filter(item => item.conversationId === id));
  const messages = [];
  let remaining = MAX_TRANSCRIPT_CHARS;
  for (let index = history.length - 1; index >= 0 && messages.length < MAX_VISIBLE_MESSAGES; index--) {
    const item = history[index];
    if (!item.mobileReplyFailed && item.kind !== 'message') continue;
    const user = item.senderId === 'you';
    if (!user && !item.senderId?.startsWith('local:')) continue;
    const text = item.mobileReplyFailed ? 'The reply could not be completed. Check Convoke on the PC.' : item.body;
    if (!text) continue;
    if (text.length > remaining) break;
    messages.push({ id: item.id, role: user ? 'user' : 'assistant', text });
    remaining -= text.length;
  }
  const agent = operation?.mode === 'ask' && operation.agents.find(item => item.phase === 'answer');
  const liveText = agent?.activity?.entries?.filter(entry => entry.kind === 'text' && typeof entry.text === 'string')
    .map(entry => entry.text).join('\n\n').slice(0, 64000) || '';
  return { title: room.title, messages: messages.reverse(), liveText, busy };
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
      id: message.id, role: message.senderId === 'you' ? 'user' : 'assistant', text: String(message.body || '').slice(0, 4000),
    })) : [];
  return {
    title: room.title, messages, busy, canSend: canControl, mode: scope.mode,
    projectRun: { mode: operation?.mode || null, agents, pending, latestReplyAt: latestReply?.createdAt || null, failed: latestReply?.kind === 'error' },
  };
}
