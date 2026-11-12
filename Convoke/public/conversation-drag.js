// Keep the dragged id local: file drops and text from other apps must never move chats.
export function installConversationDragDrop(root, { getConversation, canMove, move }) {
  const type = 'application/x-convoke-conversation';
  let draggedId = null;
  let source = null;
  let highlighted = null;
  function highlight(folder) {
    if (highlighted === folder) return;
    highlighted?.classList.remove('drop-target');
    highlighted = folder;
    highlighted?.classList.add('drop-target');
  }
  function reset() {
    highlight(null);
    source?.classList.remove('dragging');
    source = null;
    draggedId = null;
  }
  function destination(event) {
    const folder = event.target.closest('.nav-folder[data-folder-id]');
    const conversation = draggedId && getConversation(draggedId);
    return folder && root.contains(folder) && conversation && !conversation.archivedAt
      && canMove() && conversation.folderId !== folder.dataset.folderId ? folder : null;
  }
  root.addEventListener('dragstart', event => {
    reset();
    const row = event.target.closest('.nav-item[data-room-id]');
    const conversation = row && getConversation(row.dataset.roomId);
    if (!conversation || conversation.archivedAt || !canMove() || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    draggedId = conversation.id;
    source = row;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(type, draggedId);
    source.classList.add('dragging');
  });
  root.addEventListener('dragover', event => {
    const folder = destination(event);
    highlight(folder);
    if (!folder) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  });
  root.addEventListener('dragleave', event => {
    if (highlighted && !highlighted.contains(event.relatedTarget)) highlight(null);
  });
  root.addEventListener('drop', event => {
    const folder = destination(event);
    const id = draggedId;
    reset();
    if (!folder) return;
    event.preventDefault();
    event.stopPropagation();
    move(id, folder.dataset.folderId);
  });
  root.addEventListener('dragend', reset);
}
