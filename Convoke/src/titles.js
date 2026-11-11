import { sanitizeGeneratedTitle } from './core.js';
import { EFFORT_LEVELS, selectChatRuntime } from './local-agents.js';

const TITLE_SYSTEM = 'Reply with a short conversation title for the user\'s first message. Use 3 to 8 words. No quotes, no markdown, no trailing punctuation. Prefer title case. Output only the title.';

// One independent agent call after the first message. Skips if the user already renamed the chat.
export async function generateConversationTitle({ store, roomId, body, runtimeId = 'auto', detectRuntimesImpl, runLocalAgent, env, signal }) {
  const room = store.data.conversations.find(conversation => conversation.id === roomId);
  if (!room?.autoTitle) return null;
  const prompts = store.data.messages.filter(message => message.conversationId === roomId && message.senderId === 'you');
  if (prompts.length !== 1) return null;
  const { runtimes } = await detectRuntimesImpl({ env, settings: store.data.runtimeSettings || {} });
  const selected = selectChatRuntime(runtimes, runtimeId);
  const levels = EFFORT_LEVELS[selected.id];
  const runtime = levels ? { ...selected, effort: levels[0] } : selected;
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
