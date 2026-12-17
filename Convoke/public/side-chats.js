// Child chats: subagent runs and side chats. A side chat asks about part of a reply in a drawer beside
// the conversation, without adding to it; "Bring back" puts its answer into the main chat's draft.

// Child chats shown under one message: side chats started from it, and the subagents its turn used.
export function childChatsForMessage(conversations, parentId, message) {
  return (conversations || []).filter(chat => chat.parentId === parentId && (
    chat.sideChat?.messageId === message.id
    || (chat.subagent?.turnId && message.senderId !== 'you' && chat.subagent.turnId === message.replyToId && (!chat.subagent.leadRuntimeId || message.runtimeId === chat.subagent.leadRuntimeId))
  ));
}

const QUESTION_MARK = '\nQuestion: ';

export function sideChatPrompt(quote, question, sourcePrompt = '') {
  const quoted = String(quote).trim().split('\n').map(line => `> ${line}`).join('\n');
  const context = String(sourcePrompt || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return [
    'I am asking about this excerpt from an answer in another conversation:', '', quoted, '',
    ...(context ? [`(That answer replied to: “${context}”)`, ''] : []),
  ].join('\n') + QUESTION_MARK + String(question).trim();
}

// The first message carries the excerpt, which the drawer already shows; display only the question.
export function displayedQuestion(body) {
  const text = String(body || '');
  const index = text.indexOf(QUESTION_MARK);
  return text.startsWith('I am asking about this excerpt') && index >= 0 ? text.slice(index + QUESTION_MARK.length) : text;
}

export function latestReply(messages, chatId) {
  return (messages || []).findLast(message => message.conversationId === chatId && message.senderId !== 'you' && message.senderId !== 'system' && message.kind !== 'error' && message.body?.trim())?.body || '';
}

export function bringBackText(chat, reply) {
  const excerpt = String(chat?.sideChat?.quote || '').replace(/\s+/g, ' ').trim();
  const label = excerpt ? `From a side chat about “${excerpt.length > 80 ? excerpt.slice(0, 79) + '…' : excerpt}”:` : 'From a side chat:';
  return `${label}\n${String(reply).trim()}`;
}

export function installSideChats({ drawer, title, quote, list, form, input, sendButton, bringBackButton, openButton, closeButton, child, renderMarkdown, getState, isBusy, send, bringBack, openChat, toast }) {
  let chatId = null;
  let shownKey = '';
  const chat = () => getState()?.conversations?.find(item => item.id === chatId) || null;
  const messages = () => (getState()?.messages || []).filter(message => message.conversationId === chatId);

  function render() {
    const current = chat();
    if (!current) { if (!drawer.hidden) close(); return; }
    const busy = isBusy(current.id);
    const items = messages();
    const key = JSON.stringify([current.id, current.title, busy, items.map(item => [item.id, item.body.length, item.kind])]);
    sendButton.disabled = busy || Boolean(current.archivedAt);
    input.disabled = Boolean(current.archivedAt);
    bringBackButton.disabled = busy || !latestReply(items, current.id);
    if (key === shownKey) return;
    shownKey = key;
    title.textContent = current.sideChat ? 'Side chat' : current.title;
    quote.hidden = !current.sideChat?.quote;
    quote.textContent = current.sideChat?.quote || '';
    list.replaceChildren();
    if (!items.length && !busy) child(list, 'p', 'side-chat-empty empty-state is-compact', 'Ask a question about the selected text. The main conversation is not changed.');
    for (const message of items) {
      const mine = message.senderId === 'you';
      const row = child(list, 'div', `side-chat-message ${mine ? 'mine' : 'theirs'}${message.kind === 'error' ? ' error' : ''}`);
      if (mine) child(row, 'p', '', displayedQuestion(message.body));
      else row.append(renderMarkdown(message.body));
    }
    if (busy) child(list, 'p', 'side-chat-working', 'Working…');
    list.scrollTop = list.scrollHeight;
  }

  function open(id) {
    chatId = id;
    shownKey = '';
    drawer.hidden = false;
    render();
    if (!input.disabled) input.focus();
  }
  function close() {
    drawer.hidden = true;
    chatId = null;
    shownKey = '';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = chat();
    const question = input.value.trim();
    if (!current || !question || isBusy(current.id)) return;
    const first = !messages().length && current.sideChat;
    const sourcePrompt = first ? (() => {
      const all = getState()?.messages || [];
      const source = all.find(message => message.id === current.sideChat.messageId);
      return source?.senderId === 'you' ? '' : all.find(message => message.id === source?.replyToId)?.body || '';
    })() : '';
    input.value = '';
    try { await send(current, first ? sideChatPrompt(current.sideChat.quote, question, sourcePrompt) : question); }
    catch (error) { input.value = question; toast(error.message); }
    render();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    if (event.key === 'Escape') { event.preventDefault(); close(); }
  });
  bringBackButton.addEventListener('click', () => {
    const current = chat();
    const reply = current && latestReply(messages(), current.id);
    if (!reply) return;
    bringBack(current, bringBackText(current, reply));
    close();
  });
  openButton.addEventListener('click', () => { const id = chatId; close(); if (id) openChat(id); });
  closeButton.addEventListener('click', close);
  return { open, close, render, get openId() { return drawer.hidden ? null : chatId; } };
}
