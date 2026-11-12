// Message interactions share the renderer's stable message nodes.
import { iconButton } from './rich-content.js';
const $ = id => document.getElementById(id);
const expanded = new Set();
let stars;
try { stars = new Set(JSON.parse(localStorage.getItem('convoke-stars') || '[]')); } catch { stars = new Set(); }
const button = (label, action) => { const node = document.createElement('button'); node.type = 'button'; node.className = 'prompt-action'; node.textContent = label; node.onclick = action; return node; };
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
export function enhanceMessage(wrap, msg, { quote, refreshStars, notify }) {
  const bubble = wrap.querySelector('.message-body > .bubble');
  if (bubble) foldContent(bubble, `message:${msg.id}`, msg.body?.length > 4000 || msg.body?.split('\n').length > 45);
  // Share the prompt/reply action row when there is one so the tools sit on a single line.
  const body = wrap.querySelector('.message-body');
  let actions = body.querySelector(':scope > .prompt-actions');
  if (!actions) { actions = document.createElement('div'); actions.className = 'prompt-actions message-tools'; body.append(actions); }
  const star = iconButton('star', 'Star', 'prompt-action star-action', { iconOnly: true });
  star.onclick = () => {
    stars.has(msg.id) ? stars.delete(msg.id) : stars.add(msg.id);
    try { localStorage.setItem('convoke-stars', JSON.stringify([...stars])); } catch { notify('Could not save stars'); }
    syncStars(); refreshStars();
  };
  star.dataset.starId = msg.id; actions.append(star); syncStar(star);
  if (msg.body && bubble) bubble.addEventListener('contextmenu', event => openQuoteMenu(event, bubble, quote));
}
// Right-clicking selected message text offers "Quote selection"; with no selection the browser menu stays.
const QUOTE_LIMIT = 1200;
let quoteMenu, quoteText = '', quoteHandler = null;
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
  item('Copy', () => navigator.clipboard?.writeText(quoteText).catch(() => {}));
  quoteMenu.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const options = [...quoteMenu.querySelectorAll('button')], index = options.indexOf(document.activeElement);
    options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].focus();
  });
  window.addEventListener('resize', () => quoteMenu.hidePopover());
  document.body.append(quoteMenu);
  return quoteMenu;
}
function openQuoteMenu(event, bubble, quote) {
  const text = selectionIn(bubble);
  if (!text) return;
  event.preventDefault();
  quoteText = text; quoteHandler = quote;
  const menu = ensureQuoteMenu();
  menu.showPopover();
  menu.style.left = `${Math.max(12, Math.min(event.clientX, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(event.clientY, innerHeight - menu.offsetHeight - 12))}px`;
  menu.querySelector('button').focus({ preventScroll: true });
}
function syncStar(node) {
  const active = stars.has(node.dataset.starId), label = active ? 'Unstar' : 'Star';
  node.title = label; node.setAttribute('aria-label', label); node.setAttribute('aria-pressed', String(active));
}
function syncStars() { for (const node of document.querySelectorAll('[data-star-id]')) syncStar(node); }
export function renderStarred(messages, jump) {
  const list = $('starredMessages'); list.replaceChildren();
  const saved = messages.filter(msg => stars.has(msg.id));
  if (!saved.length) { list.textContent = 'Star messages to keep them here.'; return; }
  for (const msg of saved) { const item = button((msg.body || 'Attachment').slice(0, 140), () => jump(msg.id)); item.classList.add('starred-item'); list.append(item); }
}
