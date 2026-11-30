export function responseVersions(messages) {
  const byId = new Map(messages.map(message => [message.id, message]));
  const versions = new Map();
  for (const message of messages) {
    const original = byId.get(message.responseVersionOf);
    if (!original) continue;
    if (!versions.has(original.id)) versions.set(original.id, [original]);
    versions.get(original.id).push(message);
  }
  return versions;
}

function responseLinks(messages) {
  const lastPrompt = new Map();
  const links = new Map();
  for (const message of messages) {
    if (message.senderId === 'you') {
      if (!message.responseVersionOf) lastPrompt.set(message.conversationId, message.id);
      continue;
    }
    const explicit = message.replyToId || message.comparisonId;
    const legacy = message.kind === 'error' && message.senderId === 'system' && message.body?.startsWith('Operation not completed:')
      || ['message', 'error', 'comparison', 'fusion'].includes(message.kind) && (message.senderId?.startsWith('local:') || message.senderId === 'fusion');
    if (explicit || legacy) links.set(message.id, explicit || lastPrompt.get(message.conversationId));
  }
  return links;
}

// Keep one prompt and its selected set of replies at the original turn's position.
export function activeMessages(messages, { versions = responseVersions(messages), turn } = {}) {
  if (!versions.size) return messages;
  const selected = new Map();
  const alternateIds = new Set();
  const repliesByVersion = new Map();
  for (const [originalId, [original, ...alternates]] of versions) {
    for (const alternate of alternates) alternateIds.add(alternate.id);
    const id = (turn?.responseVersionOf || turn?.id) === originalId ? turn.id : original.responseVersionId;
    const alternate = alternates.find(message => message.id === id);
    if (alternate) {
      selected.set(originalId, alternate);
      repliesByVersion.set(alternate.id, []);
    }
  }
  const links = responseLinks(messages);
  for (const message of messages) repliesByVersion.get(links.get(message.id))?.push(message);
  return messages.flatMap(message => {
    const replyTo = links.get(message.id);
    if (message.responseVersionOf || alternateIds.has(replyTo) || selected.has(replyTo)) return [];
    const alternate = selected.get(message.id);
    return alternate ? [alternate, ...repliesByVersion.get(alternate.id)] : [message];
  });
}

// Actions on a whole turn carry its hidden responses along with the visible transcript.
export function withResponseVersions(messages, visible) {
  const ids = new Set(visible.map(message => message.id));
  const promptIds = new Set(visible.filter(message => message.senderId === 'you').map(message => message.responseVersionOf || message.id));
  for (const message of messages) {
    if (promptIds.has(message.responseVersionOf)) ids.add(message.id);
  }
  for (const id of promptIds) ids.add(id);
  const links = responseLinks(messages);
  return messages.filter(message => ids.has(message.id) || ids.has(links.get(message.id)));
}
