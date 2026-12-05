export function installMemoryPanel({ request, child, toast, conversations }) {
  const $ = id => document.getElementById(id);
  const form = $('memoryEditor');
  const list = $('memoryList');
  let editing = null;

  function edit(item) {
    editing = item;
    const scope = $('memoryScope');
    const projects = new Map(conversations().filter(room => room.project?.path).map(room => [room.project.path, room]));
    scope.replaceChildren(new Option('All conversations', ''), ...[...projects].map(([path, room]) => new Option(path, room.id)));
    if (item?.projectPath && !projects.has(item.projectPath)) scope.add(new Option(item.projectPath + ' (no attached conversation)', 'keep'));
    scope.value = item?.projectPath ? projects.get(item.projectPath)?.id || 'keep' : '';
    $('memoryTitle').value = item?.title || '';
    $('memoryText').value = item?.text || '';
    $('memoryEnabled').checked = item?.enabled !== false;
    $('memoryRemove').hidden = !item;
    form.hidden = false;
    $('memoryTitle').focus();
  }

  function render(items) {
    list.replaceChildren();
    if (!items.length) child(list, 'p', 'settings-help', 'No saved memories.');
    for (const item of items) {
      const row = child(list, 'article', 'schedule-row');
      child(row, 'h3', '', item.title);
      child(row, 'p', 'settings-help', [item.projectPath || 'All conversations', item.enabled ? '' : 'Disabled'].filter(Boolean).join(' · '));
      child(row, 'p', 'schedule-text', item.text);
      const button = child(row, 'button', 'secondary-button', 'Edit');
      button.type = 'button';
      button.onclick = () => edit(item);
    }
  }

  async function save(data) {
    $('memorySave').disabled = $('memoryRemove').disabled = true;
    try {
      const result = await request('/api/settings/memory', { method: 'POST', body: JSON.stringify(data) });
      form.hidden = true;
      render(result.items);
    } catch (error) { toast(error.message, { tone: 'error' }); }
    finally { $('memorySave').disabled = $('memoryRemove').disabled = false; }
  }

  $('memoryAdd').onclick = () => edit(null);
  $('memoryCancel').onclick = () => { form.hidden = true; };
  $('memoryRemove').onclick = () => save({ id: editing?.id, remove: true });
  form.onsubmit = event => {
    event.preventDefault();
    void save({ id: editing?.id, title: $('memoryTitle').value, text: $('memoryText').value, enabled: $('memoryEnabled').checked, projectId: $('memoryScope').value });
  };

  return {
    async load() {
      try { render((await request('/api/settings/memory')).items); }
      catch (error) { toast(error.message, { tone: 'error' }); }
    },
  };
}
