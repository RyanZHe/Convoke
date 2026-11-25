// Filter sidebar history and search titles and individual message bodies.
export function filterConversations(conversations = [], messages = [], query = '') {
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
    const emptyScopedChat = (conversation.folderId || conversation.project?.path)
      && conversation.autoTitle && conversation.title === 'New chat'
      && !conversation.discussion?.notes?.trim() && !conversationIdsWithMessages.has(conversation.id);
    if (emptyScopedChat) return false;
    return !term || String(conversation.title || '').toLowerCase().includes(term) || matchingIds.has(conversation.id);
  });
}
