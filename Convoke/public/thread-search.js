// Find-in-conversation helpers: literal counting and safe DOM highlight wrapping.

export function findMessageMatches(messages = [], query = '') {
  const term = String(query || '').trim().toLowerCase();
  if (!term) return { total: 0, matches: [] };
  const matches = [];
  let total = 0;
  for (const message of messages) {
    if (typeof message?.body !== 'string' || !message.body) continue;
    const body = message.body.toLowerCase();
    let count = 0;
    let index = 0;
    while (true) {
      const found = body.indexOf(term, index);
      if (found < 0) break;
      count++;
      index = found + term.length;
    }
    if (count > 0) {
      matches.push({ messageId: message.id, count });
      total += count;
    }
  }
  return { total, matches };
}

export function clearThreadHighlights(root) {
  if (!root) return;
  const parents = new Set();
  for (const mark of [...root.querySelectorAll('mark.find-match')]) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    mark.replaceWith(document.createTextNode(mark.textContent || ''));
  }
  for (const parent of parents) parent.normalize();
}

export function highlightThreadMatches(root, query) {
  clearThreadHighlights(root);
  const term = String(query || '').trim();
  if (!root || !term) return [];
  const lowerTerm = term.toLowerCase();
  const marks = [];
  for (const bubble of root.querySelectorAll('.message-body > .bubble')) {
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.katex-mathml, script, style, button, textarea, svg, .inline-visual')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.toLowerCase().includes(lowerTerm)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP;
      },
    });
    const nodes = [];
    for (let current = walker.nextNode(); current; current = walker.nextNode()) nodes.push(current);
    for (const node of nodes) {
      const text = node.nodeValue;
      const lower = text.toLowerCase();
      let cursor = 0;
      const fragment = document.createDocumentFragment();
      while (cursor < text.length) {
        const index = lower.indexOf(lowerTerm, cursor);
        if (index < 0) {
          fragment.append(document.createTextNode(text.slice(cursor)));
          break;
        }
        if (index > cursor) fragment.append(document.createTextNode(text.slice(cursor, index)));
        const mark = document.createElement('mark');
        mark.className = 'find-match';
        mark.textContent = text.slice(index, index + term.length);
        fragment.append(mark);
        marks.push(mark);
        cursor = index + term.length;
      }
      node.parentNode.replaceChild(fragment, node);
    }
  }
  return marks;
}

export function setActiveMatch(marks, index, { scroll = true } = {}) {
  marks.forEach((mark, i) => mark.classList.toggle('find-match-current', i === index));
  const target = marks[index];
  if (target && scroll) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return target || null;
}
