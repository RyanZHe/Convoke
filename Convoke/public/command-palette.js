// Command palette: jump to a chat or run a command from the keyboard.
const MAX_CHATS = 8;
const MAX_RESULTS = 40;

// Higher is better; 0 means no match. Prefix beats word start beats substring beats scattered letters.
export function matchScore(text, query) {
  const haystack = String(text || '').toLowerCase();
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return 1;
  if (haystack.startsWith(needle)) return 100 - Math.min(haystack.length - needle.length, 50) / 10;
  const index = haystack.indexOf(needle);
  if (index > 0 && /[^\p{L}\p{N}]/u.test(haystack[index - 1])) return 80 - index / 100;
  if (index > 0) return 60 - index / 100;
  let position = 0;
  let gaps = 0;
  for (const char of needle) {
    if (char === ' ') continue;
    const found = haystack.indexOf(char, position);
    if (found < 0) return 0;
    gaps += found - position;
    position = found + 1;
  }
  return Math.max(1, 40 - gaps);
}

// Items: { id, group: 'Chats'|'Commands', label, detail?, shortcut?, keywords?, disabled?, run() }.
// A query starting with ">" lists commands only.
export function paletteResults({ query = '', commands = [], chats = [], messageMatches = new Set() } = {}) {
  const commandsOnly = query.trimStart().startsWith('>');
  const text = commandsOnly ? query.trimStart().slice(1).trim() : query.trim();
  const score = item => Math.max(matchScore(item.label, text), item.keywords ? matchScore(item.keywords, text) * 0.9 : 0);
  const ranked = list => list.map((item, order) => ({ item, order, score: score(item) })).filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order).map(entry => entry.item);
  const commandItems = ranked(commands.filter(item => !item.disabled));
  if (commandsOnly) return commandItems.slice(0, MAX_RESULTS);
  if (!text) return [...chats.slice(0, MAX_CHATS), ...commandItems].slice(0, MAX_RESULTS);
  const titled = ranked(chats);
  const seen = new Set(titled.map(item => item.id));
  const bodies = chats.filter(item => !seen.has(item.id) && messageMatches.has(item.conversationId)).map(item => ({ ...item, detail: [item.detail, 'Message match'].filter(Boolean).join(' · ') }));
  // Chats lead when a title matches better than any command.
  const chatResults = [...titled, ...bodies].slice(0, MAX_CHATS * 2);
  const chatsFirst = titled.length && (!commandItems.length || score(titled[0]) >= score(commandItems[0]));
  return (chatsFirst ? [...chatResults, ...commandItems] : [...commandItems, ...chatResults]).slice(0, MAX_RESULTS);
}

export function installCommandPalette({ dialog, input, list, child, getCommands, getChats, searchMessages = () => new Set() }) {
  let results = [];
  let selected = 0;
  let returnFocus = null;

  function option(index) { return list.querySelector(`[data-index="${index}"]`); }

  function select(index, scroll = true) {
    if (!results.length) return;
    selected = (index + results.length) % results.length;
    for (const node of list.querySelectorAll('[aria-selected="true"]')) node.setAttribute('aria-selected', 'false');
    const node = option(selected);
    node?.setAttribute('aria-selected', 'true');
    if (node) input.setAttribute('aria-activedescendant', node.id);
    if (scroll) node?.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    const query = input.value;
    const searching = query.trim() && !query.trimStart().startsWith('>');
    results = paletteResults({ query, commands: getCommands(), chats: getChats(), messageMatches: searching ? searchMessages(query.trim()) : new Set() });
    list.replaceChildren();
    input.removeAttribute('aria-activedescendant');
    if (!results.length) {
      child(list, 'p', 'command-palette-empty empty-hint', 'No chats or commands match.');
      return;
    }
    let group = '';
    results.forEach((item, index) => {
      if (item.group !== group) {
        group = item.group;
        child(list, 'p', 'command-palette-group', group).setAttribute('role', 'presentation');
      }
      const row = child(list, 'div', 'command-palette-item');
      row.id = 'command-palette-item-' + index;
      row.dataset.index = String(index);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      const text = child(row, 'span', 'command-palette-text');
      child(text, 'span', 'command-palette-label', item.label);
      if (item.detail) child(text, 'span', 'command-palette-detail', item.detail);
      if (item.shortcut) child(row, 'kbd', 'command-palette-shortcut', item.shortcut);
      row.onpointermove = () => { if (selected !== index) select(index, false); };
      row.onclick = () => run(index);
    });
    select(0);
  }

  function run(index = selected) {
    const item = results[index];
    if (!item) return;
    returnFocus = null;
    dialog.close();
    item.run();
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'n')) { event.preventDefault(); select(selected + 1); }
    else if (event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'p')) { event.preventDefault(); select(selected - 1); }
    else if (event.key === 'Home' && results.length) { event.preventDefault(); select(0); }
    else if (event.key === 'End' && results.length) { event.preventDefault(); select(results.length - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); run(); }
  });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    if (returnFocus?.isConnected) returnFocus.focus();
    returnFocus = null;
  });

  function open(prefix = '') {
    if (dialog.open) {
      input.value = prefix;
      render();
      input.focus();
      return;
    }
    returnFocus = document.activeElement;
    input.value = prefix;
    dialog.showModal();
    render();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  return { open, close: () => dialog.close(), isOpen: () => dialog.open };
}
