// Filter sidebar history and search titles and individual message bodies.
// `openId` keeps the open chat listed even while it is still empty.
export function filterConversations(conversations = [], messages = [], query = '', { openId } = {}) {
  const term = query.trim().toLowerCase();
  const conversationIdsWithMessages = new Set();
  const matchingIds = new Set();
  for (const message of messages) {
    conversationIdsWithMessages.add(message.conversationId);
    if (term && typeof message.body === 'string' && message.body.toLowerCase().includes(term)) {
      matchingIds.add(message.conversationId);
    }
  }
  return conversations.filter(conversation => {
    if (conversation.spaceId) return false;
    const emptyScopedChat = conversation.id !== openId && (conversation.folderId || conversation.project?.path)
      && conversation.autoTitle && conversation.title === 'New chat'
      && !conversation.discussion?.notes?.trim() && !conversationIdsWithMessages.has(conversation.id);
    if (emptyScopedChat) return false;
    return !term || String(conversation.title || '').toLowerCase().includes(term) || matchingIds.has(conversation.id);
  });
}
