// Shared Spaces: one room where the host, invited Team members, and several Teammates work together.
// The room is an ordinary conversation tagged with `spaceId`; shared notes live in spaces/<id>/SPACE.md.
// People ask teammates with @Name. A teammate's reply may hand work to another teammate the same way,
// but every chain stops after MAX_SPACE_HOPS handoffs and MAX_CHAIN_RUNS runs so two teammates cannot
// keep calling each other.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addMessage, newConversation } from './core.js';
import { folderRepositories } from './features.js';
import { ROOM_ACCESS, SHARED_AGENT_USE_REQUIRED, sharedAgentUse } from './team.js';
import { atomicWriteFileSync, findTeammate } from './teammates.js';

export const MAX_SPACES = 30;
export const MAX_SPACE_TEAMMATES = 12;
export const MAX_SPACE_MEMBERS = 50;
export const MAX_PINNED_FOLDERS = 8;
export const MAX_SPACE_HOPS = 3;
export const MAX_CHAIN_RUNS = 8;
export const MAX_SPACE_NOTES_BYTES = 64 * 1024;
export const SPACE_NOTES_FILE = 'SPACE.md';
const TRANSCRIPT_MESSAGES = 12;
const TRANSCRIPT_CHARS = 6000;
const PINNED_BRIEF_CHARS = 1200;
const PINNED_MAX_REPOS = 6;
const PINNED_MAX_TASKS = 8;
const PINNED_MAX_FEATURES = 8;
const SPACE_ID_RE = /^spc_[a-z0-9][a-z0-9_-]{0,61}$/;
const DEFAULT_NOTES = name => `# ${name}\n\nShared notes for everyone in this Space. Teammates read this before each request.\n`;

function failure(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

class StaleSpaceError extends Error {
  constructor(message) { super(message); this.status = 409; this.stale = true; }
}

export function spacesRoot(env = process.env, stateFilename = null) {
  if (typeof env.CONVOKE_SPACES_DIR === 'string' && env.CONVOKE_SPACES_DIR.trim()) return path.resolve(env.CONVOKE_SPACES_DIR.trim());
  const base = stateFilename || env.DATA_FILE || path.join(os.homedir(), '.convoke', 'state.json');
  return path.join(path.dirname(path.resolve(base)), 'spaces');
}

export function validateSpaceId(id) {
  if (typeof id !== 'string' || !SPACE_ID_RE.test(id)) throw failure('Invalid Space ID.');
  return id;
}

function spaceDir(root, id) {
  validateSpaceId(id);
  const resolved = path.resolve(root);
  const target = path.resolve(resolved, id);
  if (path.dirname(target) !== resolved) throw failure('Invalid Space path.');
  return target;
}

export function readSpaceNotes(root, id) {
  const file = path.join(spaceDir(root, id), SPACE_NOTES_FILE);
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return '';
    return fs.readFileSync(file, 'utf8');
  }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

export function writeSpaceNotes(root, id, content) {
  if (typeof content !== 'string') throw failure('Space notes must be text.');
  if (Buffer.byteLength(content, 'utf8') > MAX_SPACE_NOTES_BYTES) throw failure(`Keep Space notes under ${MAX_SPACE_NOTES_BYTES / 1024} KB.`, 413);
  atomicWriteFileSync(path.join(spaceDir(root, id), SPACE_NOTES_FILE), content);
  return content;
}

function cleanName(value) {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name) throw failure('Give the Space a name.');
  if (name.length > 80) throw failure('Keep the Space name under 80 characters.');
  return name;
}

function idList(value, { known, label, max }) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw failure(`${label} must be a list.`);
  const out = [];
  for (const id of value) {
    if (typeof id !== 'string' || !known.has(id)) throw failure(`Unknown ${label.toLowerCase().replace(/s$/, '')}: ${String(id).slice(0, 60)}`);
    if (!out.includes(id)) out.push(id);
  }
  if (out.length > max) throw failure(`A Space can include at most ${max} ${label.toLowerCase()}.`);
  return out;
}

const teammateIds = data => new Set((data.teammates || []).map(item => item.id));
const memberIds = data => new Set((data.team?.members || []).map(item => item.id));
const folderIds = data => new Set((data.folders || []).map(item => item.id));

function spaceAccess(value) {
  if (value === undefined || value === null || value === '' || value === 'private') return null;
  if (!ROOM_ACCESS.includes(value)) throw failure('Choose private, read, chat, or agents access.');
  return value;
}

export function findSpace(data, id) {
  return (data.spaces || []).find(item => item.id === id) || null;
}

export function spaceForConversation(data, conversationId) {
  const room = (data.conversations || []).find(item => item.id === conversationId);
  return room?.spaceId ? findSpace(data, room.spaceId) : null;
}

const spaceRoom = (data, space) => (data.conversations || []).find(item => item.id === space.conversationId) || null;

// Sharing a Space uses the Team room permissions that already exist: read, chat, or agents. A Space
// with members limits the room to them; one without members is visible to every Team member.
function applySharing(data, space, access) {
  const room = spaceRoom(data, space);
  if (!room) return;
  if (access === 'agents' && !sharedAgentUse(data)) throw failure(SHARED_AGENT_USE_REQUIRED, 409);
  if (!access) { delete room.team; return; }
  room.team = {
    access,
    sharedAt: room.team?.sharedAt || new Date().toISOString(),
    ...(space.memberIds.length ? { memberIds: [...space.memberIds] } : {}),
  };
}

export function migrateSpaces(data) {
  if (!Array.isArray(data.spaces)) { data.spaces = []; return; }
  const rooms = new Map((data.conversations || []).map(room => [room.id, room]));
  const known = { teammates: teammateIds(data), members: memberIds(data), folders: folderIds(data) };
  const seen = new Set();
  data.spaces = data.spaces.filter(item => {
    if (!item || typeof item !== 'object' || !SPACE_ID_RE.test(item.id || '') || seen.has(item.id) || !rooms.has(item.conversationId)) return false;
    seen.add(item.id);
    item.name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : 'Space';
    item.teammateIds = Array.isArray(item.teammateIds) ? [...new Set(item.teammateIds.filter(id => known.teammates.has(id)))].slice(0, MAX_SPACE_TEAMMATES) : [];
    item.memberIds = Array.isArray(item.memberIds) ? [...new Set(item.memberIds.filter(id => known.members.has(id)))].slice(0, MAX_SPACE_MEMBERS) : [];
    item.pinnedFolderIds = Array.isArray(item.pinnedFolderIds) ? [...new Set(item.pinnedFolderIds.filter(id => known.folders.has(id)))].slice(0, MAX_PINNED_FOLDERS) : [];
    item.folderId = item.folderId && known.folders.has(item.folderId) ? item.folderId : null;
    item.revision = Number.isSafeInteger(item.revision) && item.revision >= 1 ? item.revision : 1;
    const room = rooms.get(item.conversationId);
    room.spaceId = item.id;
    if (room.team && item.memberIds.length) room.team.memberIds = [...item.memberIds];
    else if (room.team) delete room.team.memberIds;
    return true;
  });
}

function newSpaceId(data, name) {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'space';
  let id = `spc_${base}`;
  while (findSpace(data, id)) id = `spc_${base}-${randomUUID().slice(0, 6)}`;
  return id;
}

export function createSpace(data, root, input = {}, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('Provide Space details.');
  data.spaces ||= [];
  if (data.spaces.length >= MAX_SPACES) throw failure(`Space limit reached (${MAX_SPACES}).`);
  const name = cleanName(input.name);
  const known = folderIds(data);
  const folderId = input.folderId ? (known.has(input.folderId) ? input.folderId : (() => { throw failure('Folder not found.', 404); })()) : null;
  const iso = new Date(now).toISOString();
  const space = {
    id: newSpaceId(data, name),
    name,
    conversationId: null,
    folderId,
    teammateIds: idList(input.teammateIds, { known: teammateIds(data), label: 'Teammates', max: MAX_SPACE_TEAMMATES }),
    memberIds: idList(input.memberIds, { known: memberIds(data), label: 'Members', max: MAX_SPACE_MEMBERS }),
    pinnedFolderIds: idList(input.pinnedFolderIds, { known, label: 'Pinned folders', max: MAX_PINNED_FOLDERS }),
    revision: 1,
    createdAt: iso,
    updatedAt: iso,
  };
  const access = spaceAccess(input.access);
  if (access === 'agents' && !sharedAgentUse(data)) throw failure(SHARED_AGENT_USE_REQUIRED, 409);
  const notes = input.notes === undefined ? DEFAULT_NOTES(name) : input.notes;
  if (typeof notes !== 'string' || Buffer.byteLength(notes, 'utf8') > MAX_SPACE_NOTES_BYTES) throw failure('Space notes must be text under 64 KB.');
  const room = newConversation(data, name, { folderId });
  room.spaceId = space.id;
  space.conversationId = room.id;
  data.spaces.push(space);
  writeSpaceNotes(root, space.id, notes);
  applySharing(data, space, access);
  return { space, conversation: room };
}

export function updateSpace(data, root, id, patch = {}, { revision, now = Date.now() } = {}) {
  const space = findSpace(data, id);
  if (!space) throw failure('Space not found.', 404);
  if (revision !== undefined && revision !== space.revision) throw new StaleSpaceError('This Space changed in another window. Reload to see the latest version.');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw failure('Provide Space updates.');
  const room = spaceRoom(data, space);
  const next = { ...space };
  if (patch.name !== undefined) next.name = cleanName(patch.name);
  if (patch.teammateIds !== undefined) next.teammateIds = idList(patch.teammateIds, { known: teammateIds(data), label: 'Teammates', max: MAX_SPACE_TEAMMATES });
  if (patch.memberIds !== undefined) next.memberIds = idList(patch.memberIds, { known: memberIds(data), label: 'Members', max: MAX_SPACE_MEMBERS });
  if (patch.pinnedFolderIds !== undefined) next.pinnedFolderIds = idList(patch.pinnedFolderIds, { known: folderIds(data), label: 'Pinned folders', max: MAX_PINNED_FOLDERS });
  const access = patch.access !== undefined ? spaceAccess(patch.access) : room?.team?.access || null;
  if (patch.access !== undefined && access === 'agents' && !sharedAgentUse(data)) throw failure(SHARED_AGENT_USE_REQUIRED, 409);
  if (patch.notes !== undefined) writeSpaceNotes(root, id, patch.notes);
  Object.assign(space, next, { revision: space.revision + 1, updatedAt: new Date(now).toISOString() });
  if (room && patch.name !== undefined) room.title = space.name;
  applySharing(data, space, access);
  return space;
}

export function deleteSpace(data, root, id) {
  const index = (data.spaces || []).findIndex(item => item.id === id);
  if (index < 0) throw failure('Space not found.', 404);
  const [space] = data.spaces.splice(index, 1);
  const room = spaceRoom(data, space);
  if (room) {
    delete room.spaceId;
    delete room.team;
    if (!(data.messages || []).some(message => message.conversationId === room.id)) {
      data.conversations = data.conversations.filter(item => item.id !== room.id);
    }
  }
  try { fs.rmSync(spaceDir(root, id), { recursive: true, force: true }); } catch {}
  return space;
}

// Keep Spaces consistent when a teammate, member, or folder they name is removed.
export function cleanupSpaceReferences(data) {
  migrateSpaces(data);
}

export function publicSpacesState(data) {
  return (data.spaces || []).map(space => {
    const room = spaceRoom(data, space);
    return { ...space, access: room?.team?.access || null };
  });
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Teammates in this Space named by @Name or @slug, in order of first mention. `all` reports @all.
export function spaceMentions(data, space, body) {
  const text = String(body || '');
  const found = [];
  for (const id of space.teammateIds) {
    const teammate = findTeammate(data, id);
    if (!teammate) continue;
    const names = [...new Set([teammate.name, teammate.slug, teammate.name.replace(/\s+/g, '')].filter(Boolean))]
      .sort((a, b) => b.length - a.length);
    let first = -1;
    for (const name of names) {
      const match = new RegExp(`(?<![\\w@.])@${escapeRegExp(name)}(?![\\w-])`, 'i').exec(text);
      if (match && (first < 0 || match.index < first)) first = match.index;
    }
    if (first >= 0) found.push({ id, index: first });
  }
  const all = /(?<![\w@.])@(?:all|everyone)(?![\w-])/i.test(text);
  return { all, ids: found.sort((a, b) => a.index - b.index).map(item => item.id) };
}

// Who a handoff reaches. A teammate never hands work to itself, @all only works for people, and a
// chain stops once it reaches the hop or run limit; blocked handoffs are reported, never queued.
export function planHandoffs(data, space, body, { fromTeammateId = null, hop = 0, chainRuns = 0 } = {}) {
  const { all, ids } = spaceMentions(data, space, body);
  const named = fromTeammateId ? ids : all ? [...space.teammateIds] : ids;
  const targets = [];
  const blocked = [];
  let runs = chainRuns;
  for (const id of named) {
    if (id === fromTeammateId) continue;
    const teammate = findTeammate(data, id);
    if (!teammate) continue;
    if (teammate.paused) { blocked.push({ teammateId: id, reason: 'paused' }); continue; }
    if (fromTeammateId && hop >= MAX_SPACE_HOPS) { blocked.push({ teammateId: id, reason: 'hop-limit' }); continue; }
    if (runs >= MAX_CHAIN_RUNS) { blocked.push({ teammateId: id, reason: 'run-limit' }); continue; }
    runs++;
    targets.push(id);
  }
  return { targets, blocked, hop: fromTeammateId ? hop + 1 : 0 };
}

function messageText(message, data) {
  if (message.senderId === 'you') {
    const who = message.member?.name || data.team?.hostName || 'Host';
    return `${who}: ${message.body}`;
  }
  if (message.teammateId) {
    const teammate = findTeammate(data, message.teammateId);
    return `${teammate?.name || message.runtimeName || 'Teammate'}: ${message.body}`;
  }
  if (message.kind === 'info') return `Convoke: ${message.body}`;
  return `${message.runtimeName || 'Agent'}: ${message.body}`;
}

function recentTranscript(data, space) {
  const lines = [];
  let size = 0;
  const messages = (data.messages || []).filter(item => item.conversationId === space.conversationId && ['message', 'info'].includes(item.kind));
  for (let index = messages.length - 1; index >= 0 && lines.length < TRANSCRIPT_MESSAGES; index--) {
    const line = messageText(messages[index], data).slice(0, 1500);
    if (size + line.length > TRANSCRIPT_CHARS) break;
    size += line.length;
    lines.unshift(line);
  }
  return lines.join('\n\n');
}

export function pinnedFolderContext(data, space) {
  const folders = new Map((data.folders || []).map(folder => [folder.id, folder]));
  const out = [];
  for (const id of space?.pinnedFolderIds || []) {
    const folder = folders.get(id);
    if (!folder) continue;
    const brief = typeof folder.brief === 'string' ? folder.brief.trim().slice(0, PINNED_BRIEF_CHARS) : '';
    const repositories = folderRepositories(data, folder.id).slice(0, PINNED_MAX_REPOS);
    const openTasks = (data.projectTasks || [])
      .filter(task => task.folderId === folder.id && task.status !== 'done')
      .slice(0, PINNED_MAX_TASKS)
      .map(task => ({ id: String(task.id || '').slice(0, 8), status: task.status, title: String(task.title || '').slice(0, 160) }));
    const features = (data.features || [])
      .filter(feature => feature.folderId === folder.id && (feature.decision === 'accepted' || feature.decision === 'proposed'))
      .slice(0, PINNED_MAX_FEATURES)
      .map(feature => ({ title: String(feature.title || '').slice(0, 160), decision: feature.decision, stage: feature.stage || null }));
    out.push({ id: folder.id, name: folder.name, brief, repositories, openTasks, features });
  }
  return out;
}

const BLOCK_REASONS = {
  paused: name => `${name} is paused, so they were not asked.`,
  'hop-limit': name => `Handoff limit reached (${MAX_SPACE_HOPS} hops). ${name} was not asked; reply here to continue.`,
  'run-limit': name => `This request already started ${MAX_CHAIN_RUNS} teammate runs. ${name} was not asked; reply here to continue.`,
};

export function createSpaceRouter({ store, root, runner, onEvent = () => {}, onStateChange = () => {} }) {
  const chains = new Map();
  const emit = (event, payload) => { try { onEvent(event, payload); } catch {} };

  function note(space, text) {
    addMessage(store.data, space.conversationId, 'system', text, 'info', { spaceId: space.id });
  }

  function blockedNotes(space, blocked) {
    for (const { teammateId, reason } of blocked) {
      const name = findTeammate(store.data, teammateId)?.name || 'A teammate';
      note(space, BLOCK_REASONS[reason](name));
    }
  }

  function enqueue(space, targets, { chainId, hop, from, messageId }) {
    const runs = [];
    for (const teammateId of targets) {
      const { run } = runner.enqueueRun(teammateId, {
        triggerReason: hop ? 'space-handoff' : 'space',
        instruction: null,
        space: { id: space.id, chainId, hop, from, messageId },
      });
      runs.push(run.id);
    }
    return runs;
  }

  // Add a person's message to the Space and ask the teammates it names. Members reach teammates only
  // when `ask` is set; the Team server has already checked their role, room access, HTTPS, and the
  // host's shared-agent confirmation, and the gate is checked again here.
  function post(spaceId, { body, author = { kind: 'host' }, ask = true } = {}) {
    const space = findSpace(store.data, spaceId);
    if (!space) throw failure('Space not found.', 404);
    const room = spaceRoom(store.data, space);
    if (!room || room.archivedAt) throw failure('Restore this Space before posting.', 409);
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw failure('Write a message first.');
    const member = author.kind === 'member' ? author.member : null;
    if (member && space.memberIds.length && !space.memberIds.includes(member.id)) {
      throw failure('You do not have access to this Space.', 403);
    }
    if (member && ask && (!sharedAgentUse(store.data) || room.team?.access !== 'agents')) {
      throw failure('The host has not allowed team members to ask teammates.', 403);
    }
    const plan = ask ? planHandoffs(store.data, space, text) : { targets: [], blocked: [] };
    const message = addMessage(store.data, room.id, 'you', text, 'message', {
      teamNote: true,
      spaceId: space.id,
      // agentRequest records that the host let this member direct agents when it was posted.
      ...(member ? { member: { id: member.id, name: member.name, ...(ask ? { agentRequest: true } : {}) } } : {}),
    });
    const chainId = `chn_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    if (chains.size >= 500) chains.delete(chains.keys().next().value);
    chains.set(chainId, { spaceId: space.id, runs: plan.targets.length });
    blockedNotes(space, plan.blocked);
    store.save();
    const runIds = enqueue(space, plan.targets, { chainId, hop: 0, from: member ? member.name : store.data.team?.hostName || 'Host', messageId: message.id });
    if (!plan.targets.length) chains.delete(chainId);
    emit('space:message', { spaceId: space.id, messageId: message.id });
    onStateChange();
    return { message, runIds, blocked: plan.blocked };
  }

  function context(info) {
    const space = findSpace(store.data, info?.id);
    if (!space || !spaceRoom(store.data, space)) return null;
    const teammates = space.teammateIds.map(id => findTeammate(store.data, id)).filter(Boolean).map(item => ({ id: item.id, name: item.name }));
    const request = (store.data.messages || []).find(item => item.id === info.messageId);
    return {
      id: space.id,
      name: space.name,
      conversationId: space.conversationId,
      notes: readSpaceNotes(root, space.id),
      pinnedFolders: pinnedFolderContext(store.data, space),
      teammates,
      transcript: recentTranscript(store.data, space),
      request: request ? request.body : '',
      from: info.from || 'Host',
      hop: info.hop || 0,
      canHandOff: (info.hop || 0) < MAX_SPACE_HOPS,
    };
  }

  // Called by the runner after a teammate's reply lands in the Space.
  function afterReply({ runRecord, teammate, body, messageId }) {
    const info = runRecord?.space;
    const space = info && findSpace(store.data, info.id);
    if (!space || !teammate) return { runIds: [], blocked: [] };
    const chain = chains.get(info.chainId) || { spaceId: space.id, runs: 1 };
    const plan = planHandoffs(store.data, space, body, { fromTeammateId: teammate.id, hop: info.hop || 0, chainRuns: chain.runs });
    chain.runs += plan.targets.length;
    chains.set(info.chainId, chain);
    blockedNotes(space, plan.blocked);
    if (plan.blocked.length) store.save();
    const runIds = enqueue(space, plan.targets, { chainId: info.chainId, hop: plan.hop, from: teammate.name, messageId });
    if (runIds.length || plan.blocked.length) {
      emit('space:message', { spaceId: space.id, handoff: { from: teammate.id, to: plan.targets, hop: plan.hop } });
      onStateChange();
    }
    return { runIds, blocked: plan.blocked };
  }

  return { post, context, afterReply };
}
