const $ = id => document.getElementById(id);

function scheduleLabel(schedule) {
  if (schedule.kind === 'cron') return 'Cron ' + schedule.cron;
  if (schedule.kind === 'reminder') return 'One-shot reminder';
  return 'Every ' + schedule.interval;
}

export function installSchedulesPanel({ child, request, toast, conversations, agents }) {
  const list = $('scheduleList');
  const form = $('scheduleEditor');
  let rows = [];
  let revision = 0;

  const button = (parent, name, action) => {
    const node = child(parent, 'button', 'secondary-button', name);
    node.type = 'button';
    node.onclick = action;
    return node;
  };

  function syncKind() {
    const reminder = $('scheduleKind').value === 'reminder';
    $('scheduleCronField').hidden = reminder;
    $('scheduleCron').required = !reminder;
    $('scheduleTimeField').hidden = !reminder;
    $('scheduleTime').required = reminder;
    $('scheduleAgentField').hidden = reminder;
  }

  function edit(row) {
    const rooms = conversations().filter(room => !room.archivedAt && !room.draft);
    if (!rooms.length) return toast('Create a conversation before adding a task.');
    const roomPicker = $('scheduleRoom');
    const agentPicker = $('scheduleAgent');
    form.reset();
    roomPicker.replaceChildren(...rooms.map(room => new Option(room.title, room.id)));
    agentPicker.replaceChildren(new Option('Auto', 'auto'), ...agents().map(agent => new Option(agent.name, agent.id)));
    if (row) {
      const { schedule } = row;
      roomPicker.value = row.id;
      $('scheduleKind').value = schedule.kind;
      $('scheduleText').value = schedule.options.body;
      $('scheduleCron').value = schedule.cron || '';
      agentPicker.value = [...agentPicker.options].some(item => item.value === schedule.options.runtimeId) ? schedule.options.runtimeId : 'auto';
      if (schedule.kind === 'reminder') {
        const date = new Date(schedule.nextAt);
        $('scheduleTime').value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      }
    }
    form.hidden = false;
    syncKind();
    roomPicker.focus();
  }

  async function change(id, action, submitter, fields = {}) {
    submitter.disabled = true;
    try {
      await request('/api/conversations/' + encodeURIComponent(id) + '/schedule', {
        method: 'PUT', body: JSON.stringify({ action, ...fields }),
      });
      if (action === 'save') form.hidden = true;
      await load();
      if (action === 'run') toast('Scheduled task dispatched.');
    } catch (error) { toast(error.message, { tone: 'error' }); }
    finally { submitter.disabled = false; }
  }

  function render() {
    list.replaceChildren();
    if (!rows.length) child(list, 'p', 'settings-help', 'No scheduled tasks.');
    for (const row of rows) {
      const item = child(list, 'article', 'schedule-row');
      child(item, 'h3', '', row.title);
      const detail = [scheduleLabel(row.schedule), row.schedule.paused ? 'Paused' : new Date(row.schedule.nextAt).toLocaleString(), row.archived ? 'Archived' : ''];
      child(item, 'p', 'settings-help', detail.filter(Boolean).join(' · '));
      child(item, 'p', 'schedule-text', row.schedule.options.body);
      const actions = child(item, 'div', 'schedule-actions');
      if (row.schedule.kind && !row.archived) button(actions, 'Edit', () => edit(row));
      button(actions, row.schedule.paused ? 'Resume' : 'Pause', event => change(row.id, row.schedule.paused ? 'resume' : 'pause', event.currentTarget));
      const run = button(actions, 'Run now', event => change(row.id, 'run', event.currentTarget));
      run.disabled = row.archived || row.busy;
      button(actions, 'Remove', event => change(row.id, 'remove', event.currentTarget));
    }
  }

  async function load() {
    const generation = ++revision;
    try {
      const data = await request('/api/schedules');
      if (generation !== revision) return;
      rows = data.schedules;
      render();
    } catch (error) {
      if (generation === revision) toast(error.message, { tone: 'error' });
    }
  }

  $('scheduleAdd').onclick = () => edit();
  $('scheduleRefresh').onclick = () => load();
  $('scheduleCancel').onclick = () => { form.hidden = true; };
  $('scheduleKind').onchange = syncKind;
  form.onsubmit = event => {
    event.preventDefault();
    const kind = $('scheduleKind').value;
    const at = kind === 'reminder' ? new Date($('scheduleTime').value) : null;
    if (at && !Number.isFinite(at.getTime())) return toast('Choose a valid reminder time.');
    void change($('scheduleRoom').value, 'save', $('scheduleSave'), {
      kind, cron: $('scheduleCron').value, at: at?.toISOString(), body: $('scheduleText').value, runtimeId: $('scheduleAgent').value,
    });
  };
  return { load };
}
