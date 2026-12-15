import { migrateTokenUsage } from './token-usage.js';
import { cleanupFolderTasks, migrateProjectTasks } from './project-tasks.js';
import { cleanupFolderFeatures, migrateFeatures } from './features.js';
import { migrateDiscovery } from './discovery.js';
import { migrateFeatureExecution } from './feature-execution.js';
import { migrateFeatureDelivery } from './feature-delivery.js';
import { cleanupFolderTeammates, migrateTeammates } from './teammates.js';
import { migrateTeammateTriggers } from './teammate-triggers.js';
import { migrateSpaces } from './spaces.js';
import { migrateRepoWorktrees } from './multi-repo.js';
import { DEFAULT_TASK_AGENT_POLICY, normalizeTaskAgentPolicy } from './project-task-agent.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const VALID_MODES = new Set(['ask', 'compare', 'fusion', 'discuss']);
export const MAX_MESSAGE_CHARS = 200000;

export function seededData() {
  return { version: 1, starterConversationsRemoved: true, folders: [], conversations: [], messages: [], tasks: [], projectTasks: [], features: [], featureRoadmaps: {}, featureDiscovery: {}, featureExecution: {}, teammates: [], teammateAssignments: [], teammateRuns: [], teammateDecisions: [], spaces: [], repoWorktrees: [], taskAgentPolicy: DEFAULT_TASK_AGENT_POLICY };
}

// Provisional title from the first user message until an agent generates a better one.
export function titleFromMessage(body) {
  const firstLine = String(body || '').split('\n').find(line => line.trim())?.trim() || 'New chat';
  return firstLine.length > 60 ? firstLine.slice(0, 57).trimEnd() + '…' : firstLine;
}

// Agents often wrap titles in quotes or add a trailing period; keep a short plain label.
export function sanitizeGeneratedTitle(text, fallback = 'New chat') {
  let title = String(text || '').split('\n').find(line => line.trim())?.trim() || '';
  title = title.replace(/^["'«»“”‘’]+|["'«»“”‘’]+$/g, '').replace(/^Title:\s*/i, '').trim();
  title = title.replace(/[.!?…]+$/u, '').trim();
  if (!title) title = fallback;
  if (title.length > 80) title = title.slice(0, 77).trimEnd() + '…';
  return title || fallback;
}

export function newConversation(data, title, { autoTitle = false, folderId = null } = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle || cleanTitle.length > 80) throw new Error('Provide a title (max 80 characters)');
  const room = { id: randomUUID(), type: 'chat', title: cleanTitle, createdAt: new Date().toISOString(), ...(autoTitle ? { autoTitle: true } : {}) };
  if (folderId) {
    if (!data.folders.some(folder => folder.id === folderId)) throw new Error('Folder not found');
    room.folderId = folderId;
  }
  data.conversations.push(room);
  return room;
}

// A chat that belongs to another: a subagent's run, or a side chat about part of a reply. It is a
// full conversation that can be continued, listed under its parent rather than in the sidebar.
export function newChildConversation(data, parent, title, fields = {}) {
  const chat = newConversation(data, String(title || 'Side chat').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Side chat');
  chat.parentId = parent.id;
  return Object.assign(chat, fields);
}

// A finished subagent call becomes a child chat: the lead's task as the prompt, the answer as the reply.
export function recordSubagentChat(data, parent, { runtimeId, runtimeName, model, task, content, leadRuntimeId, turnId }) {
  const chat = newChildConversation(data, parent, `${runtimeName} subagent: ${titleFromMessage(task)}`, {
    subagent: { runtimeId, model: model || null, leadRuntimeId: leadRuntimeId || null, turnId: turnId || null },
    preferredRuntimeId: runtimeId, ...(model ? { preferredModel: model } : {}),
  });
  const prompt = addMessage(data, chat.id, 'you', String(task).slice(0, MAX_MESSAGE_CHARS), 'message', { mode: 'ask', subagentTask: true });
  addMessage(data, chat.id, `local:${runtimeId}`, String(content || '(No answer.)').slice(0, MAX_MESSAGE_CHARS), 'message', { runtimeId, runtimeName, model: model || null, replyToId: prompt.id });
  return chat;
}

// Sidebar organizers for conversations. Separate from the filesystem project folder attached to a chat.
export function newFolder(data, name) {
  if (!Array.isArray(data.folders)) data.folders = [];
  if (data.folders.length >= 100) throw new Error('Folder limit reached (100).');
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 80) throw new Error('Provide a folder name (max 80 characters)');
  const folder = { id: randomUUID(), name: cleanName, createdAt: new Date().toISOString() };
  data.folders.push(folder);
  return folder;
}

export function setConversationFolder(data, room, folderId) {
  if (folderId === null || folderId === undefined || folderId === '') {
    delete room.folderId;
    delete room.repoFolder;
    return null;
  }
  if (typeof folderId !== 'string' || !data.folders.some(folder => folder.id === folderId)) throw new Error('Folder not found');
  room.folderId = folderId;
  // A manual placement stops automatic filing by repository.
  delete room.repoFolder;
  return folderId;
}

// Files a conversation that works in a Git repository under the sidebar folder named after it,
// creating that folder when needed. Conversations the user placed in a folder stay put;
// ones filed automatically follow the repository when the project changes.
export function fileUnderRepoFolder(data, room, repoName) {
  const name = String(repoName || '').trim().slice(0, 80);
  if (!name) return null;
  if (room.folderId && !room.repoFolder) return null;
  if (!Array.isArray(data.folders)) data.folders = [];
  const key = name.toLocaleLowerCase();
  let folder = data.folders.find(item => item.name.trim().toLocaleLowerCase() === key);
  if (!folder) {
    try { folder = newFolder(data, name); } catch { return null; }
  }
  room.folderId = folder.id;
  room.repoFolder = true;
  return folder;
}

export function deleteFolder(data, folderId) {
  const index = data.folders.findIndex(folder => folder.id === folderId);
  if (index < 0) throw new Error('Folder not found');
  data.folders.splice(index, 1);
  for (const room of data.conversations) {
    if (room.folderId === folderId) { delete room.folderId; delete room.repoFolder; }
  }
  cleanupFolderTasks(data, folderId);
  cleanupFolderFeatures(data, folderId);
  cleanupFolderTeammates(data, folderId);
  migrateSpaces(data);
}
export function addMessage(data, conversationId, senderId, body, kind = 'message', meta = {}) {
  if (!data.conversations.some(c => c.id === conversationId)) throw new Error('Conversation not found');
  const text = String(body || '').trim();
  // A message may be only attachments, such as a pasted screenshot.
  if ((!text && !meta.attachments?.length) || text.length > MAX_MESSAGE_CHARS) throw new Error('Message must contain 1–200,000 characters');
  const message = { id: randomUUID(), conversationId, senderId, body: text, kind, createdAt: new Date().toISOString(), ...meta };
  data.messages.push(message);
  return message;
}
// Copy history with fresh IDs; provider sessions and task ownership stay with the source.
export function branchConversation(data, source, messages, title) {
  const branch = newConversation(data, title.slice(0, 80));
  for (const key of ['project', 'compareSettings', 'discussion']) {
    if (source[key]) branch[key] = structuredClone(source[key]);
  }
  if (source.askWorkspace) branch.project = { path: source.askWorkspace.source, access: 'read' };
  if (source.folderId) branch.folderId = source.folderId;
  if (source.repoFolder) branch.repoFolder = true;
  branch.branchedFromId = source.id;
  const ids = new Map(messages.map(message => [message.id, randomUUID()]));
  for (const message of messages) {
    const copy = { ...structuredClone(message), id: ids.get(message.id), conversationId: branch.id };
    delete copy.workspaceChanges;
    for (const key of ['replyToId', 'comparisonId', 'retryOfId', 'replyToMessageId', 'responseVersionOf', 'responseVersionId']) {
      if (copy[key]) { if (ids.has(copy[key])) copy[key] = ids.get(copy[key]); else delete copy[key]; }
    }
    data.messages.push(copy);
  }
  return branch;
}
export class Store {
  constructor(filename) {
    this.filename = filename;
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    if (fs.existsSync(filename)) {
      this.data = JSON.parse(fs.readFileSync(filename, 'utf8'));
    } else {
      this.data = seededData();
    }
    if (!this.data.starterConversationsRemoved) {
      const starterIds = new Set(this.data.conversations
        .filter(room => ['product-room', 'manager-dm', 'builder-dm'].includes(room.id) || /^(Product Lab|Manager|Builder)$/i.test(room.title))
        .map(room => room.id));
      this.data.conversations = this.data.conversations.filter(room => !starterIds.has(room.id));
      this.data.messages = this.data.messages.filter(message => !starterIds.has(message.conversationId));
      this.data.tasks = (this.data.tasks || []).filter(task => !starterIds.has(task.conversationId));
      this.data.starterConversationsRemoved = true;
    }
    if (!Array.isArray(this.data.folders)) this.data.folders = [];
    const folderIds = new Set(this.data.folders.map(folder => folder.id));
    for (const room of this.data.conversations) {
      room.type = 'chat';
      delete room.participantIds;
      if (room.folderId && !folderIds.has(room.folderId)) delete room.folderId;
      if (!room.folderId) delete room.repoFolder;
    }
    // Features first, so task links to removed features are dropped.
    migrateFeatures(this.data);
    migrateDiscovery(this.data);
    migrateProjectTasks(this.data);
    migrateFeatureExecution(this.data);
    migrateFeatureDelivery(this.data);
    migrateTeammates(this.data);
    migrateTeammateTriggers(this.data);
    migrateSpaces(this.data);
    migrateRepoWorktrees(this.data);
    this.data.taskAgentPolicy = normalizeTaskAgentPolicy(this.data.taskAgentPolicy);
    if (!this.data.antigravityAcpMigrated) {
      // The old Antigravity entry described the desktop application, not ACP.
      // Never launch a previously saved desktop executable as a protocol server.
      if (this.data.runtimeSettings?.antigravity) {
        this.data.runtimeSettings['antigravity-desktop'] ??= this.data.runtimeSettings.antigravity;
        delete this.data.runtimeSettings.antigravity;
      }
      this.data.antigravityAcpMigrated = true;
    }
    migrateTokenUsage(this.data);
    delete this.data.agentSettings;
    this.save();
  }
  save() {
    const temp = this.filename + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.filename);
  }
}
