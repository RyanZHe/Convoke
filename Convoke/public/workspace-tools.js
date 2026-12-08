export function installWorkspaceTools({ request, child, toast, getRoom }) {
  const $ = id => document.getElementById(id);
  const catalog = $('workspaceToolCatalog');
  const editor = $('workspaceToolEditor');
  const picker = $('workspaceToolScope');
  const dialog = $('workspaceToolDialog');
  let items = [];
  let presets = [];
  let editingId = null;
  let roomId, selection;

  function showEditor(item, { preset = false } = {}) {
    editingId = preset ? null : (item?.id || null);
    editor.reset();
    $('workspaceToolId').value = item?.id || '';
    $('workspaceToolId').readOnly = Boolean(item && !preset);
    $('workspaceToolName').value = item?.name || '';
    $('workspaceToolKind').value = item?.kind || 'mcp';
    $('workspaceToolUrl').value = item?.url || '';
    $('workspaceToolToken').value = item?.tokenEnv || '';
    $('workspaceToolNames').value = item?.tools?.join(', ') || '';
    $('workspaceSkillInstructions').value = item?.instructions || '';
    $('deleteWorkspaceTool').hidden = !item || preset;
    editor.hidden = false;
    syncKind();
    if (item?.setupNote) toast(item.setupNote);
    $('workspaceToolName').focus();
  }

  function syncKind() {
    const skill = $('workspaceToolKind').value === 'skill';
    $('workspaceMcpFields').hidden = skill;
    $('workspaceSkillFields').hidden = !skill;
    $('workspaceToolUrl').required = !skill;
    $('workspaceToolNames').required = !skill;
    $('workspaceSkillInstructions').required = skill;
  }

  function renderCatalog() {
    catalog.replaceChildren();
    if (!items.length) child(catalog, 'p', 'settings-help', 'No workspace tools registered.');
    for (const item of items) {
      const button = child(catalog, 'button', 'secondary-button', item.name + (item.kind === 'skill' ? ' · Skill' : ' · MCP'));
      button.type = 'button';
      button.onclick = () => showEditor(item);
    }
    if (presets.length) {
      const presetWrap = child(catalog, 'div', 'mcp-preset-strip');
      child(presetWrap, 'span', 'settings-help', 'Curated MCP presets:');
      for (const preset of presets) {
        const already = items.some(item => item.id === preset.id);
        const btn = child(presetWrap, 'button', 'secondary-button', `+ ${preset.name}${already ? ' (added)' : ''}`);
        btn.type = 'button';
        btn.disabled = already;
        btn.title = preset.setupNote || '';
        btn.onclick = () => showEditor(preset, { preset: true });
      }
    }
  }

  async function saveCatalog(next) {
    const { items: saved } = await request('/api/settings/workspace-tools', { method: 'PUT', body: JSON.stringify({ items: next }) });
    items = saved;
    editor.hidden = true;
    renderCatalog();
  }

  async function loadCatalog() {
    try {
      const [toolsRes, presetsRes] = await Promise.all([
        request('/api/settings/workspace-tools'),
        request('/api/mcp/presets').catch(() => ({ presets: [] })),
      ]);
      items = toolsRes.items || [];
      presets = presetsRes.presets || [];
      renderCatalog();
    } catch (error) { toast(error.message, { tone: 'error' }); }
  }

  $('addWorkspaceTool').onclick = () => showEditor(null);
  $('workspaceToolKind').onchange = syncKind;
  $('cancelWorkspaceTool').onclick = () => { editor.hidden = true; };
  $('deleteWorkspaceTool').onclick = async () => {
    try { await saveCatalog(items.filter(item => item.id !== editingId)); }
    catch (error) { toast(error.message, { tone: 'error' }); }
  };
  editor.onsubmit = async event => {
    event.preventDefault();
    const id = $('workspaceToolId').value.trim();
    const name = $('workspaceToolName').value.trim();
    const kind = $('workspaceToolKind').value;
    const item = kind === 'skill' ? { id, name, kind, instructions: $('workspaceSkillInstructions').value }
      : { id, name, kind, url: $('workspaceToolUrl').value.trim(), tokenEnv: $('workspaceToolToken').value.trim(), tools: $('workspaceToolNames').value.split(/[\s,]+/).filter(Boolean) };
    const submit = $('saveWorkspaceTool');
    submit.disabled = true;
    try { await saveCatalog(editingId ? items.map(old => old.id === editingId ? item : old) : [...items, item]); }
    catch (error) { toast(error.message, { tone: 'error' }); }
    finally { submit.disabled = false; }
  };

  function renderSelection() {
    const list = $('workspaceToolChoices');
    const project = picker.value === 'project';
    const inherited = $('inheritWorkspaceTools');
    $('inheritWorkspaceToolsLabel').hidden = project;
    inherited.checked = selection.conversationIds === null;
    const enabled = project ? selection.projectIds : selection.conversationIds ?? selection.projectIds;
    list.replaceChildren();
    if (!selection.items.length) child(list, 'p', 'dialog-help', 'Add tools and skills in Settings first.');
    for (const item of selection.items) {
      const label = child(list, 'label', 'avatar-toggle');
      const input = child(label, 'input');
      input.type = 'checkbox';
      input.value = item.id;
      input.checked = enabled.includes(item.id);
      input.disabled = !project && inherited.checked;
      label.append(document.createTextNode(' ' + item.name + (item.kind === 'skill' ? ' · Skill' : ' · MCP')));
    }
  }

  picker.onchange = renderSelection;
  $('inheritWorkspaceTools').onchange = event => {
    selection.conversationIds = event.target.checked ? null : [...selection.projectIds];
    renderSelection();
  };
  $('workspaceToolScopeForm').onsubmit = async event => {
    event.preventDefault();
    const scope = picker.value;
    const ids = scope === 'conversation' && $('inheritWorkspaceTools').checked ? null
      : [...$('workspaceToolChoices').querySelectorAll('input:checked')].map(input => input.value);
    try {
      await request('/api/conversations/' + encodeURIComponent(roomId) + '/workspace-tools', {
        method: 'PUT', body: JSON.stringify({ scope, ids, projectPath: selection.projectPath }),
      });
      dialog.close();
      toast('Workspace tools saved.');
    } catch (error) { toast(error.message, { tone: 'error' }); }
  };
  $('cancelWorkspaceToolScope').onclick = () => dialog.close();
  return {
    loadCatalog,
    async openScope() {
      const room = getRoom();
      if (!room || room.draft || room.archivedAt) return;
      try {
        const result = await request('/api/conversations/' + encodeURIComponent(room.id) + '/workspace-tools');
        if (getRoom()?.id !== room.id || dialog.open) return;
        roomId = room.id;
        selection = result;
        picker.value = 'conversation';
        picker.querySelector('[value=project]').disabled = !result.projectPath;
        renderSelection();
        dialog.showModal();
      } catch (error) { toast(error.message, { tone: 'error' }); }
    },
  };
}
