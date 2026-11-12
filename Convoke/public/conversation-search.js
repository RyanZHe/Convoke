// Literal, case-insensitive search across titles and individual message bodies.
export function filterConversations(conversations = [], messages = [], query = '') {
  const term = query.trim().toLowerCase();
  if (!term) return conversations;
  const matchingIds = new Set();
  for (const message of messages) {
    if (typeof message.body === 'string' && message.body.toLowerCase().includes(term)) {
      matchingIds.add(message.conversationId);
    }
  }
  return conversations.filter(conversation =>
    String(conversation.title || '').toLowerCase().includes(term) || matchingIds.has(conversation.id));
}
