import { MODEL_PRESETS } from './model-presets.js';

const MODES = { ask: 'Ask', compare: 'Compare', fusion: 'Synthesize' };
const $ = id => document.getElementById(id);

export function installPromptApps({ request, child, toast, getRoom, run }) {
  const endpoint = '/api/settings/prompt-templates';
  const form = $('promptAppEditor');
  const dialog = $('promptAppDialog');
  const picker = $('promptAppPicker');
  const preview = $('promptAppPreview');
  const launch = $('promptAppRun');
  const runForm = $('promptAppRunForm');
  let catalog = { items: [], skills: [] };
  let editingId;
  let prepared;
  let revision = 0;

  $('promptAppPreset').replaceChildren(new Option('Use defaults', ''), ...MODEL_PRESETS.map((preset, index) => new Option(preset.label, String(index))));

  function clearPreview() {
    revision++;
    prepared = null;
    preview.hidden = true;
    preview.textContent = '';
    launch.hidden = true;
  }

  function renderFields() {
    clearPreview();
    const fields = $('promptAppValues');
    fields.replaceChildren();
    const template = catalog.items.find(item => item.id === picker.value);
    for (const item of template?.fields || []) {
      const label = child(fields, 'label', '', item.key.replaceAll('_', ' '));
      const input = child(label, item.type === 'multiline' ? 'textarea' : 'input');
      input.name = item.key;
      if (item.type === 'boolean') input.type = 'checkbox';
      else {
        if (item.type === 'number') { input.type = 'number'; input.step = 'any'; }
        else input.maxLength = 12000;
        input.required = true;
      }
    }
    $('promptAppPrepare').disabled = !template;
  }

  function edit(item) {
    editingId = item?.id;
    $('promptAppName').value = item?.name || '';
    $('promptAppMode').value = item?.mode || 'ask';
    $('promptAppPreset').value = item?.preset ?? '';
    $('promptAppText').value = item?.body || '';
    $('promptAppFields').value = (item?.fields || []).map(field => field.key + ': ' + field.type).join('\n');
    const choices = $('promptAppSkills');
    choices.replaceChildren();
    for (const skill of catalog.skills) {
      const label = child(choices, 'label', 'avatar-toggle', skill.name + ' ');
      const input = child(label, 'input');
      input.type = 'checkbox';
      input.value = skill.id;
      input.checked = item?.skills.includes(skill.id) || false;
    }
    $('promptAppRemove').hidden = !item;
    form.hidden = false;
    $('promptAppName').focus();
  }

  function renderCatalog() {
    const list = $('promptAppList');
    list.replaceChildren();
    if (!catalog.items.length) child(list, 'p', 'settings-help', 'No saved prompt templates.');
    for (const item of catalog.items) {
      const button = child(list, 'button', 'secondary-button', item.name + ' · ' + MODES[item.mode]);
      button.type = 'button';
      button.onclick = () => edit(item);
    }
  }

  async function save(data) {
    const button = $('promptAppSave');
    button.disabled = true;
    try {
      catalog = await request(endpoint, { method: 'POST', body: JSON.stringify(data) });
      form.hidden = true;
      renderCatalog();
    } catch (error) { toast(error.message, { tone: 'error' }); }
    finally { button.disabled = false; }
  }

  async function load() {
    catalog = await request(endpoint);
    renderCatalog();
  }

  $('promptAppAdd').onclick = () => edit();
  $('promptAppCancel').onclick = () => { form.hidden = true; };
  $('promptAppRemove').onclick = () => save({ id: editingId, remove: true });
  form.onsubmit = event => {
    event.preventDefault();
    const fields = $('promptAppFields').value.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const [key, type] = line.split(':').map(part => part.trim());
      return { key, type };
    });
    const preset = $('promptAppPreset').value;
    void save({
      id: editingId, name: $('promptAppName').value, mode: $('promptAppMode').value, preset: preset === '' ? null : Number(preset),
      body: $('promptAppText').value, fields, skills: [...$('promptAppSkills').querySelectorAll('input:checked')].map(input => input.value),
    });
  };
  $('openPromptApps').onclick = async () => {
    const room = getRoom();
    if (!room || room.archivedAt) return;
    try {
      await load();
      if (dialog.open || getRoom()?.id !== room.id) return;
      picker.replaceChildren(...catalog.items.map(item => new Option(item.name + ' · ' + MODES[item.mode], item.id)));
      $('promptAppEmpty').hidden = Boolean(catalog.items.length);
      renderFields();
      dialog.showModal();
    } catch (error) { toast(error.message, { tone: 'error' }); }
  };
  $('closePromptApps').onclick = () => dialog.close();
  picker.onchange = renderFields;
  runForm.oninput = clearPreview;
  runForm.onsubmit = async event => {
    event.preventDefault();
    const id = picker.value;
    const template = catalog.items.find(item => item.id === id);
    if (!template) return;
    const generation = ++revision;
    const inputs = new Map([...$('promptAppValues').querySelectorAll('[name]')].map(input => [input.name, input]));
    const values = Object.fromEntries(template.fields.map(({ key, type }) => {
      const input = inputs.get(key);
      return [key, type === 'boolean' ? input.checked : type === 'number' ? input.valueAsNumber : input.value];
    }));
    try {
      const result = await request('/api/prompt-templates/' + encodeURIComponent(id) + '/prepare', { method: 'POST', body: JSON.stringify({ values }) });
      if (generation !== revision || !dialog.open || picker.value !== id) return;
      prepared = { ...result, roomId: getRoom()?.id };
      preview.hidden = false;
      preview.textContent = result.body;
      launch.hidden = false;
    } catch (error) { toast(error.message, { tone: 'error' }); }
  };
  launch.onclick = () => {
    if (!prepared || prepared.roomId !== getRoom()?.id) return;
    const selection = prepared;
    clearPreview();
    dialog.close();
    void run(selection);
  };
  return { load: () => load().catch(error => toast(error.message, { tone: 'error' })) };
}
