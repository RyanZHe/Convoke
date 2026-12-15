export function installWorkspaceFiles({ panel, child, request, addComment }) {
  let active = null;

  async function openFile(view, file) {
    const ticket = ++view.ticket;
    view.selected = file;
    view.preview.replaceChildren();
    child(view.preview, 'p', 'project-empty', 'Reading ' + file + '…');
    try {
      const query = new URLSearchParams(view.query);
      query.set('file', file);
      const result = await request(view.endpoint + '?' + query);
      if (active !== view || ticket !== view.ticket) return;
      view.preview.replaceChildren();
      const header = child(view.preview, 'div', 'workspace-file-heading', result.path);
      header.title = result.path;
      const code = child(view.preview, 'div', 'workspace-file-lines');
      const lines = result.content.split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      let rendered = 0;
      let anchor = null;
      const more = child(view.preview, 'button', 'secondary-button', 'Show more lines');
      more.type = 'button';
      function appendLines() {
        const fragment = document.createDocumentFragment();
        for (let end = Math.min(lines.length, rendered + 500); rendered < end; rendered++) {
          const index = rendered;
          const row = child(fragment, 'div', 'workspace-file-line');
          const number = child(row, 'button', 'workspace-line-number', String(index + 1));
          number.type = 'button';
          number.disabled = view.readOnly;
          number.title = 'Comment on line ' + (index + 1) + '. Shift-click to extend the previous selection.';
          number.onclick = event => {
            const from = event.shiftKey && anchor !== null ? Math.min(anchor, index) : index;
            const to = event.shiftKey && anchor !== null ? Math.max(anchor, index) : index;
            anchor = index;
            addComment(view.roomId, view.candidate, result.path + ':' + (from + 1) + (from === to ? '' : '-' + (to + 1)), lines.slice(from, to + 1).join('\n'));
          };
          child(row, 'code', '', lines[index]);
        }
        code.append(fragment);
        more.hidden = rendered >= lines.length;
      }
      more.onclick = appendLines;
      appendLines();
      if (!lines.length) child(code, 'p', 'project-empty', 'Empty file.');
      drawList(view);
    } catch (error) {
      if (active !== view || ticket !== view.ticket) return;
      view.preview.replaceChildren();
      child(view.preview, 'p', 'project-empty', error.message);
    }
  }

  function drawList(view) {
    const term = view.filter.value.trim().toLowerCase();
    const filtered = view.files.filter(file => file.toLowerCase().includes(term));
    view.list.replaceChildren();
    for (const file of filtered.slice(0, 300)) {
      const button = child(view.list, 'button', 'workspace-file-item', file);
      button.type = 'button';
      button.title = file;
      if (file === view.selected) button.setAttribute('aria-current', 'true');
      button.onclick = () => void openFile(view, file);
    }
    if (!filtered.length) child(view.list, 'p', 'project-empty', term ? 'No matching files.' : 'No files to show.');
    else if (filtered.length > 300 || view.truncated) child(view.list, 'p', 'project-empty', 'Search by path to narrow this list.');
  }

  async function load(view) {
    view.status.textContent = 'Reading workspace files…';
    try {
      const { files, truncated } = await request(view.endpoint + '?' + view.query);
      if (active !== view) return;
      view.files = files;
      view.truncated = truncated;
      view.status.textContent = truncated ? 'Showing the first 5,000 files.' : '';
      drawList(view);
      if (view.selected) void openFile(view, view.selected);
    } catch (error) {
      if (active === view) view.status.textContent = error.message;
    }
  }

  function sync(room, candidate) {
    const key = room ? JSON.stringify([room.id, room.project.path, candidate || '', Boolean(room.archivedAt)]) : '';
    if (key === (active?.key || '')) return;
    active = null;
    panel.replaceChildren();
    if (!room) return;
    const toolbar = child(panel, 'div', 'review-actions');
    const filter = child(toolbar, 'input', 'workspace-file-filter');
    filter.type = 'search';
    filter.placeholder = 'Find a file';
    filter.setAttribute('aria-label', 'Find workspace files');
    const refresh = child(toolbar, 'button', 'secondary-button', 'Refresh');
    refresh.type = 'button';
    const status = child(panel, 'p', 'project-empty workspace-file-status');
    status.setAttribute('role', 'status');
    const list = child(panel, 'div', 'workspace-file-list');
    const preview = child(panel, 'div', 'workspace-file-preview');
    const query = new URLSearchParams(candidate ? { candidate } : {});
    const view = { key, roomId: room.id, candidate, readOnly: Boolean(room.archivedAt), filter, status, list, preview, query,
      endpoint: `/api/conversations/${encodeURIComponent(room.id)}/workspace-files`, files: [], ticket: 0 };
    active = view;
    refresh.onclick = () => void load(view);
    filter.oninput = () => drawList(view);
    void load(view);
  }

  return { sync };
}
