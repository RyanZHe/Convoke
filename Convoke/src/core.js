import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const WELCOME_MESSAGE = 'Product Lab is ready. Choose a local agent below and try Discuss, Ask, Compare, or Synthesize. Sign in through the agent’s own CLI. No OpenRouter key is needed.';
const OLD_WELCOME_MESSAGES = [
  'Product Lab is ready. Choose a local agent below and try Ask, Compare, or Synthesize. Sign in through the agent’s own CLI. No OpenRouter key is needed.',
  'Product Lab is ready. Try @Builder, Discuss, Compare, Fusion or Delegate. Live model execution requires an OpenRouter API key.',
  'Product Lab is ready. Choose a local agent below and try Ask or Discuss. Sign in through the agent’s own CLI. No OpenRouter key is needed.',
];

export const TEAMMATES = Object.freeze([
  { id: 'manager', name: 'Manager', title: 'Coordinator', icon: '✦', modelRole: 'You are a pragmatic project manager. Clarify scope, identify decisions, and make concrete action plans. Never claim work was executed unless a real task record proves it.' },
  { id: 'builder', name: 'Builder', title: 'Engineer', icon: '⌘', modelRole: 'You are an experienced software engineer. Focus on implementation details, technical tradeoffs, tests, and interfaces. Do not claim to have run code or edited a repository unless you actually did.' },
  { id: 'researcher', name: 'Researcher', title: 'Analyst', icon: '◎', modelRole: 'You are a careful research analyst. Distinguish evidence from inference; identify verification gaps. Never invent citations or pretend to have performed live web research.' },
]);
export const VALID_MODES = new Set(['ask', 'discuss', 'compare', 'fusion', 'delegate']);
// Group rooms only discuss (plus API-only Paperclip delegation); Ask, Compare and Synthesize belong to direct chats.
export const GROUP_MODES = new Set(['discuss', 'delegate']);
export function configuredAgents(data) {
  return TEAMMATES.map(agent => ({ ...agent, enabled: true, model: '', ...data.agentSettings?.[agent.id] }));
}
export function updateAgentSettings(data, agents) {
  if (!Array.isArray(agents) || agents.length !== TEAMMATES.length || new Set(agents.map(a => a?.id)).size !== TEAMMATES.length) throw new Error('Provide settings for all three teammates');
  const settings = {};
  for (const agent of agents) {
    if (!TEAMMATES.some(a => a.id === agent?.id)) throw new Error('Unknown teammate');
    if (typeof agent.enabled !== 'boolean') throw new Error('Availability must be true or false');
    const clean = { enabled: agent.enabled };
    for (const [field, max] of Object.entries({ name: 40, title: 80, modelRole: 4000, model: 200 })) {
      if (typeof agent[field] !== 'string') throw new Error(`Invalid ${field}`);
      clean[field] = agent[field].trim();
      if ((!clean[field] && field !== 'model') || clean[field].length > max) throw new Error(`Provide ${field} (max ${max} characters)`);
    }
    if (clean.model && !/^[a-zA-Z0-9_.:/-]+$/.test(clean.model)) throw new Error('Use a valid model ID');
    settings[agent.id] = clean;
  }
  if (!Object.values(settings).some(a => a.enabled)) throw new Error('Keep at least one teammate available');
  data.agentSettings = settings;
}
export const MAX_GROUP_REPLIES = 3;

export function seededData() {
  const now = new Date().toISOString();
  return {
    version: 1,
    conversations: [
      { id: 'product-room', type: 'group', title: 'Product Lab', participantIds: ['manager', 'builder', 'researcher'], createdAt: now },
      { id: 'manager-dm', type: 'direct', title: 'Manager', participantIds: ['manager'], createdAt: now },
    ],
    messages: [
      { id: randomUUID(), conversationId: 'product-room', senderId: 'system', kind: 'info', body: WELCOME_MESSAGE, createdAt: now },
    ],
    tasks: [],
  };
}
export function newConversation(data, title, participantIds) {
  if (!Array.isArray(participantIds) || !participantIds.length || participantIds.length > TEAMMATES.length) throw new Error('Choose 1–3 teammates');
  const ids = [...new Set(participantIds)];
  if (ids.some(id => !TEAMMATES.some(a => a.id === id))) throw new Error('Unknown teammate');
  if (ids.some(id => !configuredAgents(data).find(a => a.id === id)?.enabled)) throw new Error('Selected teammate is disabled');
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle || cleanTitle.length > 80) throw new Error('Provide a title (max 80 characters)');
  const room = { id: randomUUID(), type: ids.length === 1 ? 'direct' : 'group', title: cleanTitle, participantIds: ids, createdAt: new Date().toISOString() };
  data.conversations.push(room);
  return room;
}
export function addMessage(data, conversationId, senderId, body, kind = 'message', meta = {}) {
  if (!data.conversations.some(c => c.id === conversationId)) throw new Error('Conversation not found');
  const text = String(body || '').trim();
  if (!text || text.length > 10000) throw new Error('Message must contain 1–10,000 characters');
  const message = { id: randomUUID(), conversationId, senderId, body: text, kind, createdAt: new Date().toISOString(), ...meta };
  data.messages.push(message);
  return message;
}
export function mentionedParticipants(text, participantIds) {
  const mentions = [...String(text).matchAll(/@([a-z][\w-]*)\b/gi)].map(m => m[1].toLowerCase());
  return TEAMMATES.filter(a => participantIds.includes(a.id) && mentions.includes(a.id)).map(a => a.id);
}
export function discussionTargets(room, text, mode = 'discuss', preferredId) {
  const mentioned = mentionedParticipants(text, room.participantIds);
  const preferred = room.participantIds.includes(preferredId) ? preferredId : null;
  if (mode === 'ask') return [mentioned[0] || preferred || room.participantIds[0]];
  return (mentioned.length ? mentioned : room.participantIds).slice(0, MAX_GROUP_REPLIES);
}
export class Store {
  constructor(filename) {
    this.filename = filename;
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    if (fs.existsSync(filename)) {
      this.data = JSON.parse(fs.readFileSync(filename, 'utf8'));
      for (const message of this.data.messages) {
        // Earlier welcome texts named modes that no longer exist.
        if (message.senderId === 'system' && message.kind === 'info' && OLD_WELCOME_MESSAGES.includes(message.body)) message.body = WELCOME_MESSAGE;
      }
    } else {
      this.data = seededData();
      this.save();
    }
  }
  save() {
    const temp = this.filename + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.filename);
  }
}
