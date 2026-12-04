import { isFreeRoute } from '../public/model-presets.js';
import { sanitizeGeneratedTitle } from './core.js';
import { EFFORT_LEVELS, selectChatRuntime } from './local-agents.js';
import { activeMessages } from '../public/response-versions.js';

const REGENERATE_SYSTEM = 'Reply with a short title for the conversation below. Capture its main topic. Use 3 to 8 words. No quotes, no markdown, no trailing punctuation. Prefer title case. Output only the title.';
const TITLE_SYSTEM = 'Reply with a short conversation title for the user\'s first message. Use 3 to 8 words. No quotes, no markdown, no trailing punctuation. Prefer title case. Output only the title.';

// One independent agent call after the first message. Skips if the user already renamed the chat.
export async function generateConversationTitle({ store, roomId, body, runtimeId = 'auto', freeModel, detectRuntimesImpl, runLocalAgent, env, signal }) {
  const room = store.data.conversations.find(conversation => conversation.id === roomId);
  if (!room?.autoTitle) return null;
  const prompts = store.data.messages.filter(message => message.conversationId === roomId && message.senderId === 'you' && !message.responseVersionOf);
  if (prompts.length !== 1) return null;
  const runtime = await titleRuntime({ store, runtimeId, freeModel, detectRuntimesImpl, env });
  const result = await runLocalAgent({
    runtime,
    messages: [
      { role: 'system', content: TITLE_SYSTEM },
      { role: 'user', content: String(body || '').slice(0, 2000) },
    ],
    env,
    signal,
    conversationId: roomId,
    turnId: `title:${prompts[0].id}`,
    persistent: false,
  });
  const current = store.data.conversations.find(conversation => conversation.id === roomId);
  if (!current?.autoTitle) return null;
  const title = sanitizeGeneratedTitle(result.content, current.title);
  current.title = title;
  store.save();
  return title;
}

export async function titleRuntime({ store, runtimeId, freeModel, detectRuntimesImpl, env }) {
  const { runtimes } = await detectRuntimesImpl({ env, settings: store.data.runtimeSettings || {} });
  const selected = selectChatRuntime(runtimes, runtimeId);
  if (freeModel !== undefined) {
    if (!isFreeRoute(selected.id, freeModel) || (selected.allowedModels && !selected.allowedModels.includes(freeModel))) throw new Error('Choose an enabled free OpenRouter model.');
    return { ...selected, model: freeModel };
  }
  const levels = EFFORT_LEVELS[selected.id];
  // Titles need little thinking, but 'minimal' is rejected by some models (e.g. newer Codex
  // models only accept low and up), so use 'low' wherever the agent offers it.
  const effort = levels?.includes('low') ? 'low' : levels?.[0];
  return effort ? { ...selected, effort } : selected;
}

// Excerpt of the conversation for a title: the opening prompt plus the most recent turns.
export function titleTranscript(messages, limit = 4000) {
  const turns = messages.filter(message => message.kind === 'message' && String(message.body || '').trim());
  const picked = turns.length > 7 ? [turns[0], ...turns.slice(-6)] : turns;
  const text = picked.map(message => `${message.senderId === 'you' ? 'User' : 'Assistant'}: ${String(message.body).trim().slice(0, 600)}`).join('\n\n');
  return text.slice(0, limit);
}

// On-demand title from the whole conversation. Works whether or not the chat was renamed;
// skips saving if the user renames it while the agent is still working.
export async function regenerateConversationTitle({ store, roomId, runtimeId = 'auto', freeModel, detectRuntimesImpl, runLocalAgent, env, signal }) {
  const room = store.data.conversations.find(conversation => conversation.id === roomId);
  if (!room) throw new Error('Conversation not found');
  const history = activeMessages(store.data.messages.filter(message => message.conversationId === roomId));
  if (!history.some(message => message.senderId === 'you' && message.kind === 'message')) throw new Error('Send a message before generating a title.');
  const before = room.title;
  const result = await runLocalAgent({
    runtime: await titleRuntime({ store, runtimeId, freeModel, detectRuntimesImpl, env }),
    messages: [
      { role: 'system', content: REGENERATE_SYSTEM },
      { role: 'user', content: titleTranscript(history) },
    ],
    env,
    signal,
    conversationId: roomId,
    turnId: `title:regenerate:${Date.now()}`,
    persistent: false,
  });
  const current = store.data.conversations.find(conversation => conversation.id === roomId);
  if (!current || current.title !== before) return null;
  current.title = sanitizeGeneratedTitle(result.content, before);
  store.save();
  return current.title;
}
