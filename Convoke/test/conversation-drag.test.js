import test from 'node:test';
import assert from 'node:assert/strict';
import { installConversationDragDrop } from '../public/conversation-drag.js';
import { createApp } from '../src/server.js';

test('the browser can load the drag-and-drop module', async () => {
  const app = createApp({ store: { data: { conversations: [], messages: [], tasks: [] }, save() {} }, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/conversation-drag.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(await response.text(), /export function installConversationDragDrop/);
  } finally { await new Promise(resolve => app.close(resolve)); }
});

function setup() {
  const listeners = {};
  function node(dataset, parent = null) {
    const classes = new Set();
    return {
      dataset, parent,
      classList: { add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value) },
      contains(other) { return Boolean(other && (other === this || this.contains(other.parent))); },
      closest(selector) {
        if (selector.startsWith('.nav-item') && this.dataset.roomId) return this;
        if (selector.startsWith('.nav-folder') && this.dataset.folderId) return this;
        return parent?.closest(selector) || null;
      },
    };
  }
  const root = node({});
  root.addEventListener = (name, handler) => { listeners[name] = handler; };
  const folder = node({ folderId: 'project' }, root);
  const label = node({}, folder);
  const row = node({ roomId: 'chat' }, root);
  const conversation = { id: 'chat' };
  const moves = [];
  let enabled = true;
  installConversationDragDrop(root, {
    getConversation: id => id === conversation.id ? conversation : undefined,
    canMove: () => enabled,
    move: (...args) => moves.push(args),
  });
  const dataTransfer = { setData(type, id) { this.type = type; this.id = id; } };
  function fire(name, target, extra = {}) {
    const event = {
      target, dataTransfer, prevented: false,
      preventDefault() { this.prevented = true; }, stopPropagation() {}, ...extra,
    };
    listeners[name](event);
    return event;
  }
  return { root, row, folder, label, conversation, moves, dataTransfer, fire, disable: () => { enabled = false; } };
}

test('moves the dragged chat into a folder, including a drop on its label', () => {
  const app = setup();
  app.fire('dragstart', app.row);
  assert.equal(app.dataTransfer.effectAllowed, 'move');
  assert.equal(app.dataTransfer.id, 'chat');
  assert.ok(app.row.classList.contains('dragging'));
  assert.ok(app.fire('dragover', app.label).prevented);
  assert.equal(app.dataTransfer.dropEffect, 'move');
  assert.ok(app.folder.classList.contains('drop-target'));
  assert.ok(app.fire('drop', app.label).prevented);
  assert.deepEqual(app.moves, [['chat', 'project']]);
  assert.ok(!app.row.classList.contains('dragging'));
  assert.ok(!app.folder.classList.contains('drop-target'));
  app.fire('drop', app.folder);
  assert.equal(app.moves.length, 1);
});

test('supports moving between folders but ignores the current folder', () => {
  const app = setup();
  app.conversation.folderId = 'project';
  app.fire('dragstart', app.row);
  assert.ok(!app.fire('dragover', app.folder).prevented);
  app.fire('drop', app.folder);
  assert.deepEqual(app.moves, []);
  app.conversation.folderId = 'other';
  app.fire('dragstart', app.row);
  app.fire('drop', app.folder);
  assert.deepEqual(app.moves, [['chat', 'project']]);
});

test('external text and file drops cannot move a conversation', () => {
  const app = setup();
  app.dataTransfer.id = 'chat';
  assert.ok(!app.fire('dragover', app.folder).prevented);
  app.fire('drop', app.folder);
  assert.deepEqual(app.moves, []);
});

test('leaving and cancelling clear feedback without moving a conversation', () => {
  const app = setup();
  app.fire('dragstart', app.row);
  app.fire('dragover', app.label);
  app.fire('dragleave', app.label, { relatedTarget: app.folder });
  assert.ok(app.folder.classList.contains('drop-target'));
  app.fire('dragleave', app.folder, { relatedTarget: null });
  assert.ok(!app.folder.classList.contains('drop-target'));
  app.fire('dragover', app.folder);
  app.fire('dragend', app.row);
  assert.ok(!app.folder.classList.contains('drop-target'));
  assert.ok(!app.row.classList.contains('dragging'));
  app.fire('drop', app.folder);
  assert.deepEqual(app.moves, []);
});

test('blocks moves during another mutation, including one started during a drag', () => {
  const app = setup();
  app.fire('dragstart', app.row);
  app.disable();
  assert.ok(!app.fire('dragover', app.folder).prevented);
  app.fire('drop', app.folder);
  assert.deepEqual(app.moves, []);
  assert.ok(app.fire('dragstart', app.row).prevented);
});

test('archived and missing conversations cannot start a drag', () => {
  const app = setup();
  app.conversation.archivedAt = '2026-11-12';
  assert.ok(app.fire('dragstart', app.row).prevented);
  delete app.conversation.archivedAt;
  app.row.dataset.roomId = 'missing';
  assert.ok(app.fire('dragstart', app.row).prevented);
  app.fire('drop', app.folder);
  assert.deepEqual(app.moves, []);
});
