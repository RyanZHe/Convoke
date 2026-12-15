// Message interactions share the renderer's stable message nodes.
import { copyText, flashCopied, iconButton } from './rich-content.js';
import { growFrom } from './chat-helpers.js';
const $ = id => document.getElementById(id);
const expanded = new Set();
// Mirrors the server's starredAt flags for the open conversation, so cached message nodes can update in place.
const stars = new Set();
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '🎯', '💡', '👀'];

export function foldContent(content, key, long) {
  if (!long) return;
  const toggle = iconButton('expand', 'Show more', 'prompt-action fold-toggle', { iconOnly: true });
  toggle.onclick = () => { expanded.has(key) ? expanded.delete(key) : expanded.add(key); sync(); };
  function sync() {
    const open = expanded.has(key), label = open ? 'Show less' : 'Show more';
    content.classList.toggle('content-folded', !open);
    toggle.title = label; toggle.setAttribute('aria-label', label); toggle.setAttribute('aria-expanded', String(open));
  }
  content.after(toggle); sync();
}

export function renderReactionBar(wrap, msg, { onReact } = {}) {
  const body = wrap.querySelector('.message-body');
  if (!body) return;
  body.querySelector(':scope > .reaction-bar')?.remove();
  const entries = Object.entries(msg.reactions || {}).filter(([, users]) => Array.isArray(users) && users.length > 0);
  if (!entries.length) return;
  const bar = document.createElement('div');
  bar.className = 'reaction-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Message reactions');
  for (const [emoji, users] of entries) {
    const reacted = users.includes('you');
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `reaction-chip${reacted ? ' reacted' : ''}`;
    chip.setAttribute('aria-pressed', String(reacted));
    chip.title = reacted ? `Remove ${emoji} reaction` : `React with ${emoji}`;
    const symbol = document.createElement('span');
    symbol.className = 'reaction-emoji';
    symbol.textContent = emoji;
    const count = document.createElement('span');
    count.className = 'reaction-count';
    count.textContent = String(users.length);
    chip.append(symbol, count);
    chip.onclick = () => onReact?.(msg.id, emoji);
    bar.append(chip);
  }
  const actions = body.querySelector(':scope > .prompt-actions');
  if (actions) actions.before(bar);
  else body.append(bar);
}

let reactionPicker, reactionHandler = null, reactionAnchor = null;
function closeReactionPicker() {
  if (!reactionPicker?.matches(':popover-open')) return;
  reactionPicker.hidePopover();
}
function ensureReactionPicker() {
  if (reactionPicker) return reactionPicker;
  reactionPicker = document.createElement('div');
  reactionPicker.className = 'reaction-picker';
  reactionPicker.popover = 'auto';
  reactionPicker.setAttribute('role', 'menu');
  reactionPicker.setAttribute('aria-label', 'Add reaction');
  for (const emoji of REACTION_EMOJIS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reaction-option';
    button.textContent = emoji;
    button.setAttribute('role', 'menuitem');
    button.setAttribute('aria-label', `React with ${emoji}`);
    button.tabIndex = -1;
    button.onclick = () => {
      const handler = reactionHandler;
      closeReactionPicker();
      handler?.(emoji);
      if (reactionAnchor?.isConnected) reactionAnchor.focus();
    };
    reactionPicker.append(button);
  }
  reactionPicker.addEventListener('keydown', event => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const options = [...reactionPicker.querySelectorAll('button')];
    const index = options.indexOf(document.activeElement);
    const delta = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1;
    options[(index + delta + options.length) % options.length].focus();
  });
  window.addEventListener('resize', closeReactionPicker);
  document.body.append(reactionPicker);
  return reactionPicker;
}

export function openReactionPicker(anchor, { onPick } = {}) {
  const picker = ensureReactionPicker();
  reactionHandler = onPick || null;
  reactionAnchor = anchor;
  picker.showPopover();
  const rect = anchor.getBoundingClientRect();
  picker.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - picker.offsetWidth - 12))}px`;
  const above = rect.top - picker.offsetHeight - 6;
  const top = above >= 12 ? above : Math.min(rect.bottom + 6, innerHeight - picker.offsetHeight - 12);
  picker.style.top = `${Math.max(12, top)}px`;
  growFrom(picker, rect.left + rect.width / 2, rect.top);
  picker.querySelector('button')?.focus({ preventScroll: true });
}

export function enhanceMessage(wrap, msg, { quote, addTodo, canTodo, setStarred, onReply, onReact, isDiscuss = false } = {}) {
  installSelectionToolbar(quote, addTodo, canTodo);
  const bubble = wrap.querySelector('.message-body > .bubble');
  if (bubble) foldContent(bubble, `message:${msg.id}`, msg.body?.length > 4000 || msg.body?.split('\n').length > 45);
  // Share the prompt/reply action row when there is one so the tools sit on a single line.
  const body = wrap.querySelector('.message-body');
  let actions = body.querySelector(':scope > .prompt-actions');
  if (!actions) { actions = document.createElement('div'); actions.className = 'prompt-actions message-tools'; body.append(actions); }
  if (isDiscuss && msg.senderId !== 'system') {
    if (onReply) {
      const reply = iconButton('reply', 'Reply', 'prompt-action reply-action', { iconOnly: true });
      reply.title = 'Reply to this message in Discuss';
      reply.onclick = () => onReply(msg);
      actions.append(reply);
    }
    if (onReact) {
      const react = iconButton('react', 'React', 'prompt-action react-action', { iconOnly: true });
      react.title = 'Add reaction';
      react.setAttribute('aria-haspopup', 'menu');
      react.onclick = () => openReactionPicker(react, { onPick: emoji => onReact(msg.id, emoji) });
      actions.append(react);
    }
  }
  const star = iconButton('star', 'Star', 'prompt-action star-action', { iconOnly: true });
  star.onclick = () => setStarred(msg.id, !stars.has(msg.id));
  star.dataset.starId = msg.id; actions.append(star); syncStar(star);
  renderReactionBar(wrap, msg, { onReact });
  if (msg.body && bubble) bubble.addEventListener('contextmenu', event => openQuoteMenu(event, bubble, quote, addTodo, canTodo));
}

// Right-clicking selected message text offers "Quote selection" and "Add to TODO"; with no selection the browser menu stays.
// Selecting text in a message bubble also shows a compact floating Quote / Copy / Add to TODO toolbar above the selection.
const QUOTE_LIMIT = 1200;
let quoteMenu, quoteText = '', quoteHtml = '', quoteMessageId = null, quoteHandler = null;
let todoHandler = null, canAddTodo = () => false, selectionMessageId = null;
// Opens a side chat about the selected text; set by the app when side chats are available.
let sideChatHandler = null, sideChatButton = null, sideChatMenuItem = null;
export function setSideChatHandler(handler) {
  sideChatHandler = handler;
  if (sideChatButton) sideChatButton.hidden = !handler;
  if (sideChatMenuItem) sideChatMenuItem.hidden = !handler;
}
let selectionToolbar, todoBtn, todoMenuItem, selectionText = '', selectionHtml = '', selectionTimer = 0, selectionToolbarInstalled = false;
let copyFormatMenu, copyFormatState = null;

function selectionRangeHtml(range) {
  if (!range) return '';
  const holder = document.createElement('div');
  holder.append(range.cloneContents());
  for (const el of holder.querySelectorAll('.code-actions, .table-toolbar, .fold-toggle, .visual-toolbar, button')) el.remove();
  return holder.innerHTML.trim();
}

export function cleanBubbleContents(bubble) {
  if (!bubble) return { text: '', html: '' };
  const clone = bubble.cloneNode(true);
  for (const el of clone.querySelectorAll('.code-actions, .table-toolbar, .fold-toggle, .visual-toolbar')) el.remove();
  return { text: clone.innerText?.trim() || clone.textContent?.trim() || '', html: clone.innerHTML.trim() };
}

function ensureCopyFormatMenu() {
  if (copyFormatMenu) return copyFormatMenu;
  copyFormatMenu = document.createElement('div');
  copyFormatMenu.className = 'room-actions-menu';
  copyFormatMenu.popover = 'auto';
  copyFormatMenu.setAttribute('role', 'menu');
  copyFormatMenu.setAttribute('aria-label', 'Copy options');
  const addItem = (label, mode) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('role', 'menuitem');
    button.tabIndex = -1;
    button.onclick = async () => {
      copyFormatMenu.hidePopover();
      if (!copyFormatState) return;
      const { markdown, bubble, onCopied } = copyFormatState;
      let ok = false;
      if (mode === 'markdown') {
        ok = await copyText(markdown);
      } else {
        const clean = cleanBubbleContents(bubble);
        ok = mode === 'rich'
          ? await copyText(clean.text || markdown, clean.html || undefined)
          : await copyText(clean.text || markdown);
      }
      onCopied?.(ok, mode);
    };
    copyFormatMenu.append(button);
  };
  addItem('Copy as Markdown', 'markdown');
  addItem('Copy formatted (rich text)', 'rich');
  addItem('Copy plain text', 'plain');
  copyFormatMenu.addEventListener('keydown', event => {
    if (event.key === 'Tab') { copyFormatMenu.hidePopover(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = [...copyFormatMenu.querySelectorAll('button')];
    const index = options.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  });
  window.addEventListener('resize', () => copyFormatMenu.hidePopover());
  document.body.append(copyFormatMenu);
  return copyFormatMenu;
}

export function openCopyFormatMenu(anchor, { markdown, bubble, onCopied, event } = {}) {
  copyFormatState = { markdown, bubble, onCopied };
  const menu = ensureCopyFormatMenu();
  menu.showPopover();
  const rect = anchor.getBoundingClientRect();
  const x = event?.clientX || rect.left;
  const y = event?.clientY || rect.bottom + 4;
  menu.style.left = `${Math.max(12, Math.min(x, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(y, innerHeight - menu.offsetHeight - 12))}px`;
  growFrom(menu, x, y);
  menu.querySelector('button')?.focus({ preventScroll: true });
}

function selectionIn(container) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return '';
  return selection.toString().trim();
}
// Long selections are cut at a word boundary so the composer gets a readable excerpt.
function excerpt(text) {
  if (text.length <= QUOTE_LIMIT) return text;
  const cut = text.slice(0, QUOTE_LIMIT), space = cut.search(/\s\S*$/);
  return `${(space > QUOTE_LIMIT * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
function ensureQuoteMenu() {
  if (quoteMenu) return quoteMenu;
  quoteMenu = document.createElement('div');
  quoteMenu.className = 'room-actions-menu'; quoteMenu.popover = 'auto';
  quoteMenu.setAttribute('role', 'menu'); quoteMenu.setAttribute('aria-label', 'Selection options');
  const item = (label, run) => {
    const node = document.createElement('button'); node.type = 'button'; node.textContent = label;
    node.setAttribute('role', 'menuitem'); node.tabIndex = -1;
    node.onclick = () => { quoteMenu.hidePopover(); run(); };
    quoteMenu.append(node); return node;
  };
  item('Quote selection', () => quoteHandler?.(excerpt(quoteText)));
  sideChatMenuItem = item('Ask in side chat', () => sideChatHandler?.(excerpt(quoteText), quoteMessageId));
  sideChatMenuItem.hidden = !sideChatHandler;
  todoMenuItem = item('Add to TODO', () => todoHandler?.(quoteText, quoteMessageId));
  item('Copy formatted', () => copyText(quoteText, quoteHtml || undefined));
  item('Copy plain text', () => copyText(quoteText));
  quoteMenu.addEventListener('keydown', event => {
    if (event.key === 'Tab') { quoteMenu.hidePopover(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = [...quoteMenu.querySelectorAll('button:not([hidden])')], index = options.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    if (options.length) options[next]?.focus();
  });
  window.addEventListener('resize', () => quoteMenu.hidePopover());
  document.body.append(quoteMenu);
  return quoteMenu;
}
function hideSelectionToolbar() {
  clearTimeout(selectionTimer);
  if (selectionToolbar) selectionToolbar.hidden = true;
}
function ensureSelectionToolbar() {
  if (selectionToolbar) return selectionToolbar;
  selectionToolbar = document.createElement('div');
  selectionToolbar.className = 'selection-toolbar';
  selectionToolbar.setAttribute('role', 'toolbar');
  selectionToolbar.setAttribute('aria-label', 'Selection actions');
  selectionToolbar.hidden = true;
  const quoteBtn = iconButton('quote', 'Quote', 'selection-toolbar-btn');
  todoBtn = iconButton('todo', 'Add to TODO', 'selection-toolbar-btn');
  const copyBtn = iconButton('copy', 'Copy', 'selection-toolbar-btn');
  sideChatButton = iconButton('side', 'Side chat', 'selection-toolbar-btn');
  sideChatButton.title = 'Ask about this in a side chat without adding to this conversation';
  sideChatButton.hidden = !sideChatHandler;
  sideChatButton.onclick = () => {
    const text = selectionText;
    const messageId = selectionMessageId;
    hideSelectionToolbar();
    window.getSelection()?.removeAllRanges();
    if (text) sideChatHandler?.(excerpt(text), messageId);
  };
  // Prevent mousedown from collapsing the text selection before click runs.
  for (const button of [quoteBtn, todoBtn, copyBtn, sideChatButton]) {
    button.addEventListener('mousedown', event => event.preventDefault());
  }
  quoteBtn.onclick = () => {
    const text = selectionText;
    hideSelectionToolbar();
    window.getSelection()?.removeAllRanges();
    if (text) quoteHandler?.(excerpt(text));
  };
  todoBtn.onclick = () => {
    const text = selectionText;
    const messageId = selectionMessageId;
    hideSelectionToolbar();
    window.getSelection()?.removeAllRanges();
    if (text) todoHandler?.(text, messageId);
  };
  copyBtn.onclick = async event => {
    const text = selectionText;
    if (!text) return;
    const html = selectionHtml;
    flashCopied(copyBtn, await copyText(text, event.shiftKey ? undefined : (html || undefined)));
  };
  selectionToolbar.append(quoteBtn, sideChatButton, todoBtn, copyBtn);
  document.body.append(selectionToolbar);
  return selectionToolbar;
}
function selectedBubbleMatch() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const anchorEl = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
  const focusEl = selection.focusNode instanceof Element ? selection.focusNode : selection.focusNode?.parentElement;
  const bubble = anchorEl?.closest('.message-body > .bubble');
  if (!bubble || focusEl?.closest('.message-body > .bubble') !== bubble) return null;
  if (!bubble.closest('#messages')) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const messageId = bubble.closest('[data-message-id]')?.dataset.messageId || null;
  return { text, range: selection.getRangeAt(0), messageId };
}
function updateSelectionToolbar() {
  if (quoteMenu?.matches(':popover-open')) { hideSelectionToolbar(); return; }
  const match = selectedBubbleMatch();
  if (!match) { hideSelectionToolbar(); return; }
  const rect = match.range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) { hideSelectionToolbar(); return; }
  selectionText = match.text;
  selectionHtml = selectionRangeHtml(match.range);
  selectionMessageId = match.messageId;
  const toolbar = ensureSelectionToolbar();
  if (todoBtn) todoBtn.hidden = !(todoHandler && canAddTodo());
  toolbar.hidden = false;
  const width = toolbar.offsetWidth || 136;
  const height = toolbar.offsetHeight || 32;
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, innerWidth - width - 12));
  const above = rect.top - height - 8;
  const top = above >= 12 ? above : Math.min(rect.bottom + 8, innerHeight - height - 12);
  toolbar.style.left = `${Math.round(left)}px`;
  toolbar.style.top = `${Math.round(top)}px`;
}
function scheduleSelectionToolbar() {
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(updateSelectionToolbar, 60);
}
function installSelectionToolbar(quote, addTodo, canTodo) {
  if (quote) quoteHandler = quote;
  if (addTodo) todoHandler = addTodo;
  if (canTodo) canAddTodo = canTodo;
  if (selectionToolbarInstalled) return;
  selectionToolbarInstalled = true;
  document.addEventListener('mouseup', scheduleSelectionToolbar);
  document.addEventListener('keyup', event => {
    if (event.key === 'Escape') { hideSelectionToolbar(); return; }
    if (event.shiftKey || event.key.startsWith('Arrow')) scheduleSelectionToolbar();
  });
  document.addEventListener('selectionchange', () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) hideSelectionToolbar();
  });
  document.addEventListener('pointerdown', event => {
    if (selectionToolbar && !selectionToolbar.contains(event.target)) hideSelectionToolbar();
  });
  window.addEventListener('resize', hideSelectionToolbar);
  $('messages')?.addEventListener('scroll', hideSelectionToolbar, { passive: true });
}
function openQuoteMenu(event, bubble, quote, addTodo, canTodo) {
  const selection = window.getSelection();
  const text = selectionIn(bubble);
  if (!text) return;
  event.preventDefault();
  hideSelectionToolbar();
  quoteText = text;
  quoteHtml = selection && selection.rangeCount ? selectionRangeHtml(selection.getRangeAt(0)) : '';
  quoteMessageId = bubble.closest('[data-message-id]')?.dataset.messageId || null;
  quoteHandler = quote;
  if (addTodo) todoHandler = addTodo;
  if (canTodo) canAddTodo = canTodo;
  const menu = ensureQuoteMenu();
  if (todoMenuItem) todoMenuItem.hidden = !(todoHandler && canAddTodo());
  menu.showPopover();
  menu.style.left = `${Math.max(12, Math.min(event.clientX, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(event.clientY, innerHeight - menu.offsetHeight - 12))}px`;
  growFrom(menu, event.clientX, event.clientY);
  menu.querySelector('button:not([hidden])')?.focus({ preventScroll: true });
}
function syncStar(node) {
  const active = stars.has(node.dataset.starId), label = active ? 'Unstar' : 'Star';
  node.title = label; node.setAttribute('aria-label', label); node.setAttribute('aria-pressed', String(active));
}
function syncStars() { for (const node of document.querySelectorAll('[data-star-id]')) syncStar(node); }
export function renderStarred(messages, { senderName, renderMarkdown, jump }) {
  const list = $('starredMessages'); list.replaceChildren();
  const saved = messages.filter(msg => msg.starredAt);
  stars.clear(); for (const msg of saved) stars.add(msg.id);
  syncStars();
  if (!saved.length) { list.textContent = 'Star messages to keep them here.'; list.className = 'starred-empty'; return; }
  list.className = 'starred-list';
  for (const msg of saved) {
    // A card rather than a <button> so rendered links stay valid markup; links are inert and the whole card jumps.
    const item = document.createElement('div');
    item.className = 'starred-item'; item.tabIndex = 0; item.setAttribute('role', 'button');
    const name = senderName(msg);
    item.setAttribute('aria-label', `Jump to starred message from ${name}`);
    const head = document.createElement('div'); head.className = 'starred-head';
    const who = document.createElement('span'); who.className = 'starred-name'; who.textContent = name;
    const when = document.createElement('time'); when.className = 'starred-time';
    if (msg.createdAt) { const date = new Date(msg.createdAt); when.dateTime = date.toISOString(); when.textContent = date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    head.append(who, when);
    const preview = document.createElement('div'); preview.className = 'starred-preview';
    if (msg.body) {
      // Only the opening of long messages is shown, so skip rendering the rest.
      try { preview.append(renderMarkdown(msg.body.slice(0, 1200))); } catch { preview.textContent = msg.body.slice(0, 280); }
    } else preview.textContent = 'Attachment';
    item.append(head, preview);
    item.onclick = () => jump(msg.id);
    item.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); jump(msg.id); } };
    list.append(item);
  }
}
