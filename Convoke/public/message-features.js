// Message interactions share the renderer's stable message nodes.
const $ = id => document.getElementById(id);
const expanded = new Set();
let stars;
try { stars = new Set(JSON.parse(localStorage.getItem('convoke-stars') || '[]')); } catch { stars = new Set(); }
const button = (label, action) => { const node = document.createElement('button'); node.type = 'button'; node.className = 'prompt-action'; node.textContent = label; node.onclick = action; return node; };
export function foldContent(content, key, long) {
  if (!long) return;
  const toggle = button('', () => { expanded.has(key) ? expanded.delete(key) : expanded.add(key); sync(); });
  function sync() {
    const open = expanded.has(key); content.classList.toggle('content-folded', !open);
    toggle.textContent = open ? 'Show less' : 'Show more'; toggle.setAttribute('aria-expanded', String(open));
  }
  content.after(toggle); sync();
}
export function enhanceMessage(wrap, msg, { quote, refreshStars, notify }) {
  const bubble = wrap.querySelector('.message-body > .bubble');
  if (bubble) foldContent(bubble, `message:${msg.id}`, msg.body?.length > 4000 || msg.body?.split('\n').length > 45);
  const actions = document.createElement('div'); actions.className = 'message-tools';
  const star = button(stars.has(msg.id) ? '? Starred' : '? Star', () => {
    stars.has(msg.id) ? stars.delete(msg.id) : stars.add(msg.id);
    try { localStorage.setItem('convoke-stars', JSON.stringify([...stars])); } catch { notify('Could not save stars'); }
    syncStars(); refreshStars();
  });
  star.dataset.starId = msg.id; star.setAttribute('aria-pressed', String(stars.has(msg.id))); actions.append(star);
  if (msg.senderId !== 'you' && msg.body) {
    let selected = '';
    const quoteButton = button('Quote selection', () => { if (selected) { quote(selected); selected = ''; quoteButton.hidden = true; } });
    quoteButton.hidden = true;
    const capture = () => {
      const selection = window.getSelection();
      selected = selection && bubble?.contains(selection.anchorNode) && bubble?.contains(selection.focusNode) ? selection.toString().trim() : '';
      quoteButton.hidden = !selected;
    };
    wrap.addEventListener('pointerup', capture); wrap.addEventListener('keyup', capture);
    quoteButton.onpointerdown = event => event.preventDefault(); actions.append(quoteButton);

  }
  wrap.querySelector('.message-body').append(actions);
}
function syncStars() {
  for (const node of document.querySelectorAll('[data-star-id]')) { const active = stars.has(node.dataset.starId); node.textContent = active ? '? Starred' : '? Star'; node.setAttribute('aria-pressed', String(active)); }
}
export function renderStarred(messages, jump) {
  const list = $('starredMessages'); list.replaceChildren();
  const saved = messages.filter(msg => stars.has(msg.id));
  if (!saved.length) { list.textContent = 'Star messages to keep them here.'; return; }
  for (const msg of saved) { const item = button((msg.body || 'Attachment').slice(0, 140), () => jump(msg.id)); item.classList.add('starred-item'); list.append(item); }
}
