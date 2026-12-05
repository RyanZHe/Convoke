// Kanban board example plugin. Cards are saved with convoke.storage, one board per project or chat.
const COLUMNS = [['todo', 'To do'], ['doing', 'Doing'], ['done', 'Done']];
const board = document.getElementById('board');
const form = document.getElementById('addForm');
const input = document.getElementById('newCard');
let key = null;
let cards = [];

function boardKey(context) {
  const conversation = context && context.conversation;
  if (!conversation) return null;
  return conversation.project && conversation.project.path ? 'project:' + conversation.project.path : 'chat:' + conversation.id;
}

async function save() {
  if (key) await convoke.storage.set(key, cards).catch(error => convoke.notify('Could not save the board: ' + error.message, { tone: 'error' }));
}

function move(card, column) {
  card.column = column;
  card.updatedAt = Date.now();
  render();
  save();
}

function render() {
  board.replaceChildren();
  for (const [column, title] of COLUMNS) {
    const list = cards.filter(card => card.column === column);
    const section = document.createElement('section');
    section.className = 'column';
    section.dataset.column = column;
    const heading = document.createElement('h2');
    heading.textContent = title;
    const count = document.createElement('span');
    count.textContent = String(list.length);
    heading.append(count);
    section.append(heading);
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No cards';
      section.append(empty);
    }
    for (const card of list) section.append(cardNode(card));
    section.addEventListener('dragover', event => { event.preventDefault(); section.classList.add('drop'); });
    section.addEventListener('dragleave', () => section.classList.remove('drop'));
    section.addEventListener('drop', event => {
      event.preventDefault();
      section.classList.remove('drop');
      const card = cards.find(item => item.id === event.dataTransfer.getData('text/plain'));
      if (card && card.column !== column) move(card, column);
    });
    board.append(section);
  }
}

function button(label, onClick) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.onclick = onClick;
  return node;
}

function cardNode(card) {
  const node = document.createElement('article');
  node.className = 'card';
  node.draggable = true;
  node.tabIndex = 0;
  node.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', card.id));
  const text = document.createElement('p');
  text.textContent = card.text;
  const actions = document.createElement('div');
  actions.className = 'actions';
  const index = COLUMNS.findIndex(([column]) => column === card.column);
  if (index > 0) actions.append(button('← ' + COLUMNS[index - 1][1], () => move(card, COLUMNS[index - 1][0])));
  if (index < COLUMNS.length - 1) actions.append(button(COLUMNS[index + 1][1] + ' →', () => move(card, COLUMNS[index + 1][0])));
  actions.append(button('Ask agent', async () => {
    try { await convoke.insertDraft(card.text); if (card.column === 'todo') move(card, 'doing'); }
    catch (error) { convoke.notify(error.message, { tone: 'error' }); }
  }));
  actions.append(button('Delete', () => { cards = cards.filter(item => item !== card); render(); save(); }));
  node.append(text, actions);
  return node;
}

async function load(context) {
  const nextKey = boardKey(context);
  const conversation = context && context.conversation;
  document.getElementById('scope').textContent = conversation
    ? (conversation.project ? 'Project: ' + (conversation.project.name || conversation.project.path) : 'Chat: ' + conversation.title)
    : 'Open a conversation to see its board.';
  input.disabled = form.querySelector('button').disabled = !nextKey;
  if (nextKey === key) return;
  key = nextKey;
  cards = key ? (await convoke.storage.get(key).catch(() => null)) || [] : [];
  render();
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || !key) return;
  cards.push({ id: Math.random().toString(36).slice(2), text, column: 'todo', updatedAt: Date.now() });
  input.value = '';
  render();
  save();
});

convoke.on('context', load);
convoke.getContext().then(load);
