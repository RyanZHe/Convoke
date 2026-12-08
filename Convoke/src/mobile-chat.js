import { createHash } from 'node:crypto';
import { CHAT_RUNTIME_IDS, selectChatRuntime } from './local-agents.js';
import { projectName } from './projects.js';
import { providerCapabilities } from './provider-capabilities.js';
import { buildBrief } from './teammate-decisions.js';
import { activeMessages, responseVersions } from '../public/response-versions.js';

const MAX_TRANSCRIPT_CHARS = 256000;
const MAX_VISIBLE_MESSAGES = 100;
const MAX_PREVIEW_CHARS = 120;
const MAX_LIVE_CHARS = 32000;
// Modes a phone can start. Discuss stays on the PC; its replies still show on the phone.
export const MOBILE_MODES = ['ask', 'compare', 'fusion'];

// Re-evaluated whenever we publish or accept a message. Desktop edits can change
// a conversation's capabilities while a phone is connected.
// `full` sharing (HTTPS) runs turns like the desktop, so project, task and multi-agent chats qualify.
// Goals, research, scheduled loops and remote chats are managed on the PC.
export function mobileChatRoom(data, id, { full = false } = {}) {
  const room = data.conversations.find(item => item.id === id);
  if (!room || room.archivedAt || room.remote || room.goal || room.research || room.loopSchedule) return null;
  if (full) return room;
  if (room.project) return null;
  if (data.projectTasks?.some(task => task.conversationId === id)) return null;
  const latest = data.messages.findLast(item => item.conversationId === id && item.senderId === 'you');
  if ((latest?.mode ?? latest?.requestOptions?.mode ?? 'ask') !== 'ask') return null;
  return room;
}

// Both SDKs explicitly supply an empty tool list for a project-free turn with
// web search disabled. CLI compatibility and other transports don't share that contract.
const phoneEligible = runtimes => runtimes.filter(item => item.enabled && item.transport === 'native' && ['claude', 'cursor-agent'].includes(item.id));

// The agents a phone may pick from. Only ids, display names and project support leave the PC.
export function mobileAgents(runtimes, { full = false } = {}) {
  if (!full) return phoneEligible(runtimes).map(({ id, name }) => ({ id, name: name || id }));
  return CHAT_RUNTIME_IDS.flatMap(id => {
    let runtime;
    try { runtime = selectChatRuntime(runtimes, id); } catch { return []; }
    return [{ id, name: runtime.name || id, project: Boolean(providerCapabilities(runtime)?.projectRead) }];
  });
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

// Phones group project chats by an opaque key; the folder path stays on the PC.
export const mobileProjectKey = projectPath => createHash('sha256').update(String(projectPath)).digest('hex').slice(0, 16);
function projectInfo(room) {
  const projectPath = room.project?.path;
  if (!projectPath) return null;
  return { key: mobileProjectKey(projectPath), name: projectName(room.project) || 'Project' };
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

export function mobileChatRooms(data, runningRooms = new Set(), { full = false } = {}) {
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
    .filter(room => mobileChatRoom(data, room.id, { full }))
    .map(room => {
      const entry = latest.get(room.id);
      const project = full && projectInfo(room);
      return {
        id: room.id,
        title: room.title || 'New chat',
        busy: runningRooms.has(room.id),
        at: entry?.at || room.updatedAt || room.createdAt || '',
        preview: entry?.preview || '',
        ...(project ? { project } : {}),
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, full ? 200 : 50);
}

// Compact Today's Brief payload for the paired phone: pending Decision Cards, recent runs, and teammates.
export function mobileBriefSnapshot(data, { canResolve = false } = {}) {
  const brief = buildBrief(data);
  const teammates = (data.teammates || []).map(tm => ({
    id: tm.id,
    name: tm.name,
    status: tm.status || 'idle',
    statusLine: tm.statusLine || '',
    paused: Boolean(tm.paused),
    pfp: tm.pfp ? { kind: tm.pfp.kind, preset: tm.pfp.preset } : null,
  }));
  const decisions = brief.pendingDecisions.map(dec => ({
    id: dec.id,
    teammateId: dec.teammateId,
    teammateName: dec.teammateName,
    pfp: dec.pfp ? { kind: dec.pfp.kind, preset: dec.pfp.preset } : null,
    actionType: dec.actionType,
    destination: dec.destination || '',
    title: dec.title,
    question: dec.question || '',
    payloadPreview: String(dec.payloadPreview || '').slice(0, 2000),
    payloadSha256: dec.payloadSha256,
    createdAt: dec.createdAt,
  }));
  const recentRuns = brief.recentRuns.slice(0, 10).map(run => ({
    id: run.id,
    teammateId: run.teammateId,
    teammateName: run.teammateName,
    status: run.status,
    summary: run.summary || '',
    finishedAt: run.finishedAt || run.startedAt,
  }));
  return {
    canResolve: Boolean(canResolve),
    decisions,
    recentRuns,
    quietCount: brief.quietSummary.count,
    teammates,
    counts: {
      decisions: decisions.length,
      interrupted: brief.interruptedRuns.length,
    },
  };
}

export function mobileMultiSnapshot(data, selectedId, operations, runningRooms, options = {}) {
  const conversations = mobileChatRooms(data, runningRooms, { full: options.full });
  const activeId = conversations.some(room => room.id === selectedId) ? selectedId : (conversations[0]?.id || null);
  const base = (activeId && mobileSnapshot(data, activeId, operations.get(activeId), runningRooms.has(activeId), options))
    || { title: 'New chat', messages: [], liveText: '', busy: false, ...agentChoice(data, null, options.agents), ...(options.full ? fullChoices(data, null, options.agents) : {}), ...(options.full ? { brief: mobileBriefSnapshot(data, { canResolve: true }) } : {}) };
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

// Tool-free phone chats show prompts and replies only; failures stay generic.
function restrictedEntry(item, versions) {
  if (!item.mobileReplyFailed && item.kind !== 'message') return null;
  const user = item.senderId === 'you';
  if (!user && !item.senderId?.startsWith('local:')) return null;
  const text = item.mobileReplyFailed
    ? (item.stopped ? 'Stopped before a reply arrived.' : 'The reply could not be completed. Check Convoke on the PC.')
    : item.body;
  if (!text) return null;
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
  return entry;
}

// Full sharing mirrors the desktop transcript: Compare answers carry their prompt as `group`,
// Synthesize adds a synthesis reply, and system notes explain failures.
function fullEntry(item, versions) {
  const sender = item.senderId || '';
  const text = String(item.body || '');
  if (!text) return null;
  const base = { id: item.id, text, at: item.createdAt || null };
  if (sender === 'you') {
    if (item.kind !== 'message') return null;
    const entry = { ...base, role: 'user' };
    const mode = item.mode || item.requestOptions?.mode;
    if (mode && mode !== 'ask') entry.mode = mode;
    const version = versionInfo(versions, item);
    if (version) entry.versions = version;
    return entry;
  }
  if (sender === 'system') return ['info', 'error'].includes(item.kind) ? { ...base, role: 'system', ...(item.kind === 'error' ? { failed: true } : {}) } : null;
  const synthesis = sender === 'fusion';
  if ((!synthesis && !sender.startsWith('local:')) || !['message', 'comparison', 'fusion', 'error'].includes(item.kind)) return null;
  const agentId = item.runtimeId || (synthesis ? null : sender.slice(6));
  const entry = { ...base, role: 'assistant', agent: synthesis ? 'Synthesis' : item.runtimeName || agentId };
  if (agentId) entry.agentId = agentId;
  if (synthesis) {
    entry.synthesis = true;
    if (item.runtimeName) entry.by = item.runtimeName;
    if (item.replyToId) entry.replyTo = item.replyToId;
  }
  if (item.model) entry.model = item.model;
  if (item.comparisonId || item.kind === 'comparison') entry.group = item.comparisonId || item.replyToId || item.id;
  if (item.kind === 'error') entry.failed = true;
  if (item.stopped) entry.stopped = true;
  return entry;
}

function liveAgent(agent) {
  const entries = agent.activity?.entries || [];
  const text = entries.filter(entry => entry.kind === 'text' && typeof entry.text === 'string').map(entry => entry.text).join('\n\n');
  const last = entries.at(-1);
  const status = agent.approvals?.length ? 'approval' : last?.kind === 'text' ? 'writing' : last?.kind === 'thinking' ? 'thinking' : last ? 'working' : 'waiting';
  const detail = last?.kind === 'step' ? [last.label || last.action, last.detail].filter(Boolean).join(' · ').replace(/\s+/g, ' ').slice(0, 120) : '';
  return { id: agent.runtimeId || null, name: agent.runtimeName || agent.runtimeId || 'Agent', phase: agent.phase || 'answer', status, ...(detail ? { detail } : {}), text };
}

// Every running agent's status. Compare answers stream side by side; the main card shows
// the Ask reply or the synthesis.
function fullLive(data, operation, busy) {
  if (!busy || !operation) return { liveText: '' };
  const agents = (operation.agents || []).map(liveAgent);
  const main = agents.find(agent => agent.phase !== 'comparison');
  const synthesis = Boolean(main && operation.mode !== 'ask' && operation.mode !== 'discuss' && main.phase === 'answer');
  const turn = operation.replyToId && data.messages.find(item => item.id === operation.replyToId);
  return {
    liveText: main?.text.slice(0, MAX_LIVE_CHARS) || '',
    live: {
      status: main?.status || (agents.length ? 'working' : 'waiting'),
      agent: synthesis ? 'Synthesis' : main?.name || null,
      agentId: synthesis ? 'fusion' : main?.id || null,
      ...(synthesis ? { by: main.name } : {}),
      ...(main?.detail ? { detail: main.detail } : {}),
      since: turn?.createdAt || null,
      mode: operation.mode || 'ask',
      turnId: operation.replyToId || null,
      agents: agents.filter(agent => agent.phase === 'comparison')
        .map(({ id, name, status, detail, text }) => ({ id, name, status, ...(detail ? { detail } : {}), text: text.slice(0, MAX_LIVE_CHARS / 2) })),
    },
  };
}

// Agents name approval options by kind; the desktop labels them the same way.
const APPROVAL_LABELS = { allow_once: 'Allow once', allow_always: 'Allow for this chat', reject_once: 'Deny', reject_always: 'Always deny' };
const approvalOptions = options => (options || []).map(({ optionId, kind, name, label }) => ({
  optionId, label: String(name || label || APPROVAL_LABELS[kind] || 'Choose').slice(0, 60), ...(typeof kind === 'string' ? { kind } : {}),
}));

function approvalsFor(operation) {
  return (operation?.agents || []).flatMap(agent => (agent.approvals || []).map(approval => ({
    id: approval.id,
    agent: agent.runtimeName || agent.runtimeId || 'Agent',
    title: String(approval.title || 'Approval needed').slice(0, 200),
    detail: String(approval.detail || '').slice(0, 3000),
    options: approvalOptions(approval.options),
  })));
}

// Composer defaults for full sharing: the modes a room supports, the agent the PC last asked
// (one that can work in the folder, for a project chat) and the agents of its last Compare.
function fullChoices(data, room, agents = []) {
  const prompts = room ? data.messages.filter(item => item.conversationId === room.id && item.senderId === 'you' && item.kind === 'message') : [];
  const modeOf = item => item?.mode || item?.requestOptions?.mode || 'ask';
  const modes = room?.isolatedAgent || agents.length < 2 ? ['ask'] : MOBILE_MODES;
  const lastMode = modeOf(prompts.at(-1));
  const askable = room?.project ? agents.filter(agent => agent.project) : agents;
  const previous = lastRuntimeId(data, room?.id);
  const lastCompare = prompts.findLast(item => modeOf(item) === 'compare');
  const saved = lastCompare?.comparisonRuntimeIds || lastCompare?.requestOptions?.compareRuntimeIds || room?.compareSettings?.runtimeIds;
  const compareIds = Array.isArray(saved) ? saved.filter(id => agents.some(agent => agent.id === id)) : [];
  const project = room && projectInfo(room);
  return {
    full: true,
    modes,
    mode: modes.includes(lastMode) ? lastMode : 'ask',
    agentId: (askable.find(agent => agent.id === previous) || askable[0])?.id || null,
    compareIds: compareIds.length >= 2 ? compareIds : agents.map(agent => agent.id),
    ...(project ? { project } : {}),
  };
}

// `turn` selects a regenerated prompt before its reply exists, so the phone (and the
// agent's context) see the new attempt in place of the previous answer.
export function mobileSnapshot(data, id, operation, busy, { agents, turn, full = false } = {}) {
  const room = mobileChatRoom(data, id, { full });
  if (!room) return null;
  const roomMessages = data.messages.filter(item => item.conversationId === id);
  const versions = responseVersions(roomMessages);
  const pendingTurn = turn || (operation?.responseVersionOf && roomMessages.find(item => item.id === operation.replyToId));
  const history = activeMessages(roomMessages, { versions, ...(pendingTurn ? { turn: pendingTurn } : {}) });
  // A Compare prompt with answers and no synthesis yet can still be synthesized.
  const synthesized = new Set(history.filter(item => item.senderId === 'fusion').map(item => item.replyToId));
  const compared = new Set(history.filter(item => item.kind === 'comparison').map(item => item.replyToId));
  // A turn whose agents already show their errors needs no second "Operation not completed" note.
  const failedTurns = new Set(history.filter(item => item.kind === 'error' && item.senderId !== 'system').map(item => item.replyToId));
  const messages = [];
  let remaining = MAX_TRANSCRIPT_CHARS;
  for (let index = history.length - 1; index >= 0 && messages.length < MAX_VISIBLE_MESSAGES; index--) {
    const item = history[index];
    if (full && item.senderId === 'system' && item.kind === 'error' && failedTurns.has(item.replyToId)) continue;
    const entry = full ? fullEntry(item, versions) : restrictedEntry(item, versions);
    if (!entry) continue;
    if (entry.text.length > remaining) break;
    if (entry.mode === 'compare' && compared.has(item.id) && !synthesized.has(item.id)) entry.synthesizable = true;
    messages.push(entry);
    remaining -= entry.text.length;
  }
  return {
    title: room.title, messages: messages.reverse(), busy,
    ...(full ? fullLive(data, operation, busy) : liveProgress(data, operation, busy)),
    ...agentChoice(data, id, agents),
    ...(full ? { ...fullChoices(data, room, agents), approvals: busy ? approvalsFor(operation) : [], brief: mobileBriefSnapshot(data, { canResolve: true }) } : {}),
  };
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
    ...(canControl ? { detail: String(approval.detail || '').slice(0, 3000), options: approvalOptions(approval.options) } : {}),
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
    brief: mobileBriefSnapshot(data, { canResolve: canControl }),
  };
}
