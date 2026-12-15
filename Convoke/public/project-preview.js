import { projectPreviewPartition, projectPreviewUrl } from './project-preview-url.js';

export function installProjectPreview({ panel, child, candidateLabel, openTerminal }) {
  const enabled = Boolean(globalThis.convokeNavigation);
  const projects = new Map();
  let cards = [];
  let shownKey = '';

  function projectState(room) {
    const key = JSON.stringify([room.id, room.project.path]);
    if (!projects.has(key)) projects.set(key, { targets: [''], urls: new Map() });
    return projects.get(key);
  }

  function mount(card, url, { conflict = false, reload = false } = {}) {
    if (!reload && card.mountedUrl === (url?.href || null) && card.conflict === conflict) return;
    card.mountedUrl = url?.href || null;
    card.conflict = conflict;
    card.frame.replaceChildren();
    card.status.textContent = conflict ? 'Start each worktree’s dev server on a different port.'
      : url ? 'Connecting…' : 'Start your dev server in the terminal, then enter its URL.';
    if (!url) return;
    const view = document.createElement('webview');
    view.className = 'preview-frame';
    view.setAttribute('title', card.picker.selectedOptions[0].textContent + ' live preview');
    view.setAttribute('partition', projectPreviewPartition(url));
    view.setAttribute('src', url.href);
    const updateStatus = text => { if (view.parentElement === card.frame) card.status.textContent = text; };
    view.addEventListener('did-start-loading', () => updateStatus('Connecting…'));
    view.addEventListener('did-stop-loading', () => {
      if (card.status.textContent === 'Connecting…') updateStatus('');
    });
    view.addEventListener('did-fail-load', event => {
      if (event.isMainFrame && event.errorCode !== -3) {
        updateStatus('Could not load the page. Check the dev server and select Load to retry.');
      }
    });
    view.addEventListener('render-process-gone', () => {
      updateStatus('Preview closed. Select Load to reopen it.');
    });
    card.frame.append(view);
  }

  function serverPort(url) {
    return url?.port || (url?.protocol === 'https:' ? '443' : '80');
  }

  function loadCards(preview, reloadId) {
    const primary = projectPreviewUrl(preview.urls.get(preview.targets[0]), location.href);
    for (const [index, card] of cards.entries()) {
      const url = projectPreviewUrl(preview.urls.get(card.id), location.href);
      const conflict = Boolean(index === 1 && primary && url && serverPort(primary) === serverPort(url));
      mount(card, conflict ? null : url, { conflict, reload: reloadId === card.id });
    }
  }

  function sync(room) {
    const preview = room && projectState(room);
    const candidates = room && (room.worktrees || []).filter(tree => tree.source === room.project.path);
    const targets = room && new Map([
      ['', room.askWorkspace?.branch || 'Attached project'],
      ...candidates.map(tree => [tree.id, candidateLabel(tree)]),
    ]);
    if (preview) {
      for (const id of preview.urls.keys()) if (!targets.has(id)) preview.urls.delete(id);
      preview.targets = preview.targets.filter(id => targets.has(id));
      if (!preview.targets.length) preview.targets.push('');
    }
    const key = preview ? JSON.stringify([room.id, room.project.path, [...targets], preview.targets]) : '';
    if (key === shownKey) return;
    const sameProject = cards[0]?.preview === preview;
    const prior = sameProject ? cards : [];
    shownKey = key;
    if (!preview) {
      panel.replaceChildren();
      cards = [];
      return;
    }
    if (!sameProject) {
      panel.replaceChildren();
      const toolbar = child(panel, 'div', 'preview-toolbar');
      child(toolbar, 'span', 'preview-title', 'Live project preview');
      child(toolbar, 'button', 'secondary-button', 'Compare');
      child(panel, 'div', 'project-preview-grid');
    }
    const compare = panel.querySelector('.preview-toolbar button');
    compare.hidden = targets.size < 2;
    compare.textContent = preview.targets.length === 2 ? 'Close comparison' : 'Compare';
    compare.onclick = () => {
      if (preview.targets.length === 2) preview.targets.pop();
      else {
        const primary = candidates.find(tree => tree.id === preview.targets[0]);
        const sibling = primary && candidates.find(tree => tree.id !== primary.id && tree.turnId === primary.turnId);
        preview.targets.push(sibling?.id ?? [...targets.keys()].find(id => id !== preview.targets[0]));
      }
      sync(room);
    };
    const grid = panel.querySelector('.project-preview-grid');
    grid.classList.toggle('comparing', preview.targets.length === 2);
    cards = preview.targets.map((id, index) => {
      const other = preview.targets[1 - index];
      const card = prior[index] || createCard(grid, preview, index);
      const changedTarget = card.id !== id;
      card.id = id;
      card.picker.replaceChildren(...[...targets].filter(([target]) => target !== other).map(([target, label]) => new Option(label, target)));
      card.picker.value = id;
      card.picker.onchange = () => { preview.targets[index] = card.picker.value; sync(room); };
      card.terminal.onclick = () => openTerminal(room, id);
      if (changedTarget) card.input.value = preview.urls.get(id) || '';
      return card;
    });
    for (const extra of prior.slice(cards.length)) extra.section.remove();
    loadCards(preview);
  }

  function createCard(grid, preview, index) {
    const name = index === 0 ? 'Primary' : 'Comparison';
    const section = child(grid, 'section', 'project-preview-card');
    section.setAttribute('aria-label', name + ' preview');
    const controls = child(section, 'div', 'project-preview-controls');
    const picker = child(controls, 'select', 'review-target');
    picker.setAttribute('aria-label', name + ' worktree');
    const terminal = child(controls, 'button', 'secondary-button', 'Terminal');
    terminal.type = 'button';
    terminal.setAttribute('aria-label', 'Open ' + name.toLowerCase() + ' worktree terminal');
    const form = child(section, 'form', 'project-preview-controls');
    const input = child(form, 'input');
    input.setAttribute('aria-label', name + ' dev server URL');
    input.placeholder = 'http://localhost:3000';
    input.autocomplete = 'off';
    input.spellcheck = false;
    child(form, 'button', 'secondary-button', 'Load');
    const status = child(section, 'p', 'preview-note');
    status.setAttribute('role', 'status');
    const frame = child(section, 'div', 'preview-body project-preview-frame');
    const card = { section, picker, terminal, input, status, frame, preview };
    form.onsubmit = event => {
      event.preventDefault();
      const url = projectPreviewUrl(input.value, location.href);
      if (!url) {
        status.textContent = 'Enter a local dev server URL using localhost, 127.0.0.1, or [::1].';
        return;
      }
      const other = projectPreviewUrl(preview.urls.get(preview.targets[1 - index]), location.href);
      if (other && serverPort(other) === serverPort(url)) {
        status.textContent = 'Start each worktree’s dev server on a different port.';
        return;
      }
      input.value = url.href;
      preview.urls.set(card.id, url.href);
      loadCards(preview, card.id);
    };
    return card;
  }

  return {
    enabled,
    sync,
    select(room, id) {
      const preview = projectState(room);
      preview.targets = [id, ...preview.targets.filter(target => target !== id)].slice(0, preview.targets.length);
    },
  };
}
