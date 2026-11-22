// Inline @mention autocomplete for Discuss mode. Pure helpers are exported for tests.

export function mentionQueryAt(text, cursor) {
  const value = String(text ?? '');
  const pos = Number.isInteger(cursor) ? Math.max(0, Math.min(value.length, cursor)) : value.length;
  const before = value.slice(0, pos);
  const match = before.match(/(?:^|[\s([{"'.,!?;:])@([a-z-]*)$/i);
  if (!match) return null;
  const query = match[1].toLowerCase();
  const start = pos - query.length - 1;
  return { start, end: pos, query };
}

export function filterMentionCandidates(candidates = [], query = '') {
  const term = String(query || '').trim().toLowerCase();
  if (!term) return candidates.slice();
  const starts = [];
  const contains = [];
  for (const candidate of candidates) {
    const alias = String(candidate.alias || '').toLowerCase();
    const label = String(candidate.label || '').toLowerCase();
    if (alias.startsWith(term) || label.startsWith(term)) starts.push(candidate);
    else if (alias.includes(term) || label.includes(term)) contains.push(candidate);
  }
  return [...starts, ...contains];
}

export function applyMention(text, match, alias) {
  const value = String(text ?? '');
  if (!match) return { text: value, cursor: value.length };
  const insertion = `@${alias} `;
  const before = value.slice(0, match.start);
  const after = value.slice(match.end);
  const nextAfter = after.startsWith(' ') ? after.slice(1) : after;
  return { text: before + insertion + nextAfter, cursor: before.length + insertion.length };
}

export function installMentionAutocomplete({ textarea, menu, getCandidates }) {
  let items = [];
  let activeMatch = null;
  let selectedIndex = 0;

  const isOpen = () => !menu.hidden && items.length > 0;

  function close() {
    items = [];
    activeMatch = null;
    selectedIndex = 0;
    menu.hidden = true;
    menu.replaceChildren();
    textarea.removeAttribute('aria-activedescendant');
    textarea.setAttribute('aria-expanded', 'false');
  }

  function commit(index) {
    const item = items[index];
    if (!item || !activeMatch) return false;
    const { text, cursor } = applyMention(textarea.value, activeMatch, item.alias);
    textarea.value = text;
    textarea.setSelectionRange(cursor, cursor);
    close();
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    return true;
  }

  function render() {
    menu.replaceChildren();
    if (!items.length) {
      close();
      return;
    }
    menu.hidden = false;
    textarea.setAttribute('aria-expanded', 'true');
    items.forEach((candidate, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.id = `mention-option-${candidate.alias}`;
      option.className = `mention-option${index === selectedIndex ? ' active' : ''}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === selectedIndex));
      if (candidate.icon) {
        const img = document.createElement('img');
        img.className = 'company-icon';
        img.src = candidate.icon;
        img.alt = '';
        if (candidate.company) img.dataset.company = candidate.company;
        option.append(img);
      } else {
        const glyph = document.createElement('span');
        glyph.className = 'mention-glyph';
        glyph.textContent = '✦';
        glyph.setAttribute('aria-hidden', 'true');
        option.append(glyph);
      }
      const name = document.createElement('span');
      name.className = 'mention-label';
      name.textContent = candidate.label;
      const alias = document.createElement('span');
      alias.className = 'mention-alias';
      alias.textContent = `@${candidate.alias}`;
      option.append(name, alias);
      if (candidate.hint) {
        const hint = document.createElement('small');
        hint.className = 'mention-hint';
        hint.textContent = candidate.hint;
        option.append(hint);
      }
      option.addEventListener('mousedown', event => {
        // Keep focus in the textarea while clicking an option.
        event.preventDefault();
        commit(index);
      });
      option.addEventListener('pointerenter', () => {
        if (selectedIndex === index) return;
        selectedIndex = index;
        syncActive();
      });
      menu.append(option);
    });
    syncActive();
  }

  function syncActive() {
    const children = [...menu.children];
    children.forEach((node, index) => {
      const active = index === selectedIndex;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', String(active));
      if (active) textarea.setAttribute('aria-activedescendant', node.id);
    });
  }

  function update() {
    const candidates = getCandidates?.() || [];
    if (!candidates.length || textarea.selectionStart !== textarea.selectionEnd) {
      close();
      return;
    }
    const match = mentionQueryAt(textarea.value, textarea.selectionStart);
    if (!match) {
      close();
      return;
    }
    const filtered = filterMentionCandidates(candidates, match.query);
    if (!filtered.length) {
      close();
      return;
    }
    activeMatch = match;
    items = filtered;
    if (selectedIndex >= items.length) selectedIndex = 0;
    render();
  }

  textarea.setAttribute('aria-haspopup', 'listbox');
  textarea.setAttribute('aria-controls', menu.id);
  textarea.setAttribute('aria-expanded', 'false');

  textarea.addEventListener('input', update);
  textarea.addEventListener('click', update);
  textarea.addEventListener('keyup', event => {
    if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
    update();
  });
  textarea.addEventListener('keydown', event => {
    if (!isOpen()) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selectedIndex = (selectedIndex + 1) % items.length;
      syncActive();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selectedIndex = (selectedIndex - 1 + items.length) % items.length;
      syncActive();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      event.stopImmediatePropagation();
      commit(selectedIndex);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }, true);
  textarea.addEventListener('blur', () => {
    setTimeout(() => { if (document.activeElement !== textarea) close(); }, 120);
  });

  return { isOpen, close, refresh: update };
}
