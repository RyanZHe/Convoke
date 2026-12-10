// Persistent Teammates UI: sidebar roster with live Basic Interactive Pfp,
// role-template Teammate creation modal, and Teammate Home (Chat, Activity, Memory & Rules, Computer).

import { PFP_PRESETS, agentPfpPreset, createPfp } from './teammate-pfp.js';
import { renderDecisionCard, runtimeHostText } from './brief.js';
import { renderTeammateComputer } from './teammate-computer.js';
import {
  TEAMMATE_TEMPLATES, deriveTeammateSummary, findTeammateTemplate, folderRepoPath, scheduleTrigger, uniqueTeammateName,
} from './teammate-templates.js';

function pfpImageUrl(tm) {
  if (!tm?.pfp || tm.pfp.kind !== 'custom' || !tm.pfp.customAsset) return null;
  const v = tm.pfp.updatedAt ? `?v=${encodeURIComponent(tm.pfp.updatedAt)}` : '';
  return `/api/teammates/${encodeURIComponent(tm.id)}/pfp${v}`;
}

function triggerLabel(trigger) {
  if (!trigger || trigger.kind === 'manual') return 'Manual';
  if (trigger.kind === 'cron') return `Cron: ${trigger.expr}`;
  if (trigger.kind === 'interval') return `Every ${trigger.everyMinutes}m`;
  return 'Scheduled';
}

export function parseTeammateHash(hash = location.hash) {
  const match = String(hash || '').match(/^#teammate\/(tm_[a-z0-9_-]{1,62})(?:\/(chat|activity|memory|computer))?$/);
  if (!match) return null;
  return { id: match[1], tab: match[2] || 'chat' };
}

export function installTeammates({
  sidebarList,
  addBtn,
  pageRoot,
  dialog,
  request,
  child,
  toast,
  confirmAction,
  getState,
  getRuntimes,
  onOpenBrief,
  onOpenTeammate,
  onOpenConversation,
  onRefreshState,
}) {
  let activeDetail = null; // cached GET /api/teammates/:id response
  let detailTeammateId = null;
  let activeTab = 'chat';
  let activeFileTab = 'SOUL.md';
  const expandedLineage = new Map(); // runId -> entries[]

  function statusSummary(tm) {
    if (tm.paused) return 'Paused';
    if (tm.statusLine) return tm.statusLine;
    if (tm.status === 'working') return 'Working…';
    if (tm.status === 'needs') return 'Needs your call';
    if (tm.status === 'done') return 'Ready to review';
    return tm.summary || 'Quiet';
  }

  function renderSidebar(activeId = null) {
    if (!sidebarList) return;
    const teammates = getState()?.teammates || [];
    sidebarList.replaceChildren();
    if (!teammates.length) {
      const hint = child(sidebarList, 'p', 'sidebar-teammate-empty', 'No teammates yet');
      hint.setAttribute('aria-live', 'polite');
      return;
    }
    for (const tm of teammates) {
      const row = child(sidebarList, 'div', 'nav-item teammate-nav-item');
      row.dataset.teammateId = tm.id;
      const isCurrent = activeId === tm.id;
      row.classList.toggle('active', isCurrent);

      const pfp = createPfp({
        preset: tm.pfp?.preset || agentPfpPreset(tm.id),
        image: pfpImageUrl(tm),
        state: tm.paused ? 'idle' : tm.status,
        label: tm.name,
        statusText: statusSummary(tm),
        interactive: true,
      });
      row.append(pfp);

      const btn = child(row, 'button', 'teammate-nav-button');
      btn.type = 'button';
      if (isCurrent) btn.setAttribute('aria-current', 'page');
      child(btn, 'span', 'item-name', tm.name);
      child(btn, 'span', 'teammate-nav-status', statusSummary(tm));
      btn.onclick = () => onOpenTeammate?.(tm.id);
    }
  }

  // 1-click Teammate creation modal: pick a role, check the name, create.
  const PROVIDER_KEY = 'convoke.teammateProvider';
  const AUTO_PRESET = '';
  let appliedTemplate = null; // values the last template filled in, so a new pick replaces only those
  let draftRef = null; // the chat draft this dialog finishes, if it was opened from one
  const $d = id => dialog?.querySelector(`#${id}`);

  function rememberedProvider() {
    try { return localStorage.getItem(PROVIDER_KEY) || ''; } catch { return ''; }
  }
  function rememberProvider(id) {
    try { if (id) localStorage.setItem(PROVIDER_KEY, id); } catch { /* storage unavailable */ }
  }

  function syncCronField() {
    const cronWrap = $d('tmCreateCronWrap');
    if (cronWrap) cronWrap.hidden = $d('tmCreateSchedule')?.value !== 'custom';
  }

  function renderTemplateChips(activeKey) {
    const list = $d('tmCreateTemplates');
    if (!list) return;
    list.replaceChildren();
    const options = [{ key: '', label: 'Blank' }, ...TEAMMATE_TEMPLATES];
    for (const template of options) {
      const chip = child(list, 'button', 'tm-template-chip', template.label);
      chip.type = 'button';
      chip.dataset.template = template.key;
      chip.setAttribute('aria-pressed', String(template.key === (activeKey || '')));
      if (template.summary) chip.title = template.summary;
      chip.onclick = () => applyTemplate(template.key);
    }
  }

  // Fills the role fields from a template. A field the person already edited is kept;
  // an empty field, or one still holding the previous template's text, is replaced.
  function applyTemplate(key) {
    const template = findTeammateTemplate(key);
    const existingNames = (getState()?.teammates || []).map(tm => tm.name);
    const next = template ? {
      name: uniqueTeammateName(template.name, existingNames),
      summary: template.summary,
      instruction: template.instruction,
      schedule: template.schedulePreset,
    } : { name: '', summary: '', instruction: '', schedule: 'weekday-morning' };
    const fields = { name: $d('tmCreateName'), summary: $d('tmCreateSummary'), instruction: $d('tmCreateInstruction') };
    for (const [field, el] of Object.entries(fields)) {
      if (!el) continue;
      const untouched = !el.value.trim() || el.value === appliedTemplate?.[field];
      if (untouched) el.value = next[field];
    }
    const scheduleEl = $d('tmCreateSchedule');
    if (scheduleEl && scheduleEl.value === appliedTemplate?.schedule) scheduleEl.value = next.schedule;
    syncCronField();
    appliedTemplate = next;
    renderTemplateChips(template?.key || '');

    // Code-focused roles need a repository; open the options so the person sees where it goes.
    const more = $d('tmCreateMore');
    if (template?.wantsRepo && more && !$d('tmCreateRepo')?.value.trim()) more.open = true;
    if (template?.instruction.includes('TOPIC')) {
      const inst = fields.instruction;
      const at = inst?.value.indexOf('TOPIC') ?? -1;
      if (inst && at >= 0) { inst.focus(); inst.setSelectionRange(at, at + 'TOPIC'.length); return; }
    }
    fields.name?.focus();
    fields.name?.select();
  }

  function fillFolderRepo() {
    const repoEl = $d('tmCreateRepo');
    if (!repoEl || repoEl.value.trim() && repoEl.dataset.auto !== 'true') return;
    const path = folderRepoPath(getState()?.conversations, $d('tmCreateFolder')?.value || null);
    repoEl.value = path || '';
    repoEl.dataset.auto = path ? 'true' : 'false';
  }

  function openCreateModal(prefill = {}) {
    if (!dialog) return;
    const form = $d('teammateCreateForm');
    if (!form) return;
    form.reset();
    appliedTemplate = null;
    draftRef = prefill.draftRef || null;

    const nameEl = $d('tmCreateName');
    const summaryEl = $d('tmCreateSummary');
    const instEl = $d('tmCreateInstruction');
    const repoEl = $d('tmCreateRepo');
    const folderEl = $d('tmCreateFolder');
    const scheduleEl = $d('tmCreateSchedule');
    const cronEl = $d('tmCreateCron');
    const providerEl = $d('tmCreateProvider');
    const observeEl = $d('tmCreateObserveProvider');
    const presetEl = $d('tmCreatePreset');
    const photoEl = $d('tmCreatePhoto');
    const more = $d('tmCreateMore');
    const browseBtn = $d('tmCreateBrowseRepo');

    if (more) more.open = false;
    if (cronEl) cronEl.value = prefill.cron || '30 8 * * 1-5';
    if (repoEl) { repoEl.value = prefill.repoPath || ''; repoEl.dataset.auto = 'false'; }

    // Populate folders & providers dynamically
    const folders = getState()?.folders || [];
    if (folderEl) {
      folderEl.replaceChildren();
      const none = child(folderEl, 'option', '', 'No folder');
      none.value = '';
      for (const f of folders) {
        const opt = child(folderEl, 'option', '', f.name);
        opt.value = f.id;
      }
      if (prefill.folderId && folders.some(f => f.id === prefill.folderId)) folderEl.value = prefill.folderId;
      folderEl.onchange = fillFolderRepo;
    }
    if (repoEl) repoEl.oninput = () => { repoEl.dataset.auto = 'false'; };

    const runtimes = (getRuntimes?.() || []).filter(r => r.enabled);
    const fillProviders = (select, includeSame = false) => {
      if (!select) return;
      select.replaceChildren();
      if (includeSame) {
        const same = child(select, 'option', '', 'Same as default');
        same.value = '';
      }
      if (!runtimes.length) {
        const fallback = child(select, 'option', '', 'Codex');
        fallback.value = 'codex';
        return;
      }
      for (const rt of runtimes) {
        const opt = child(select, 'option', '', rt.name || rt.id);
        opt.value = rt.id;
      }
    };
    fillProviders(providerEl, false);
    fillProviders(observeEl, true);
    const lastProvider = rememberedProvider();
    const wantedProvider = prefill.runtimeId || lastProvider;
    if (providerEl && wantedProvider && runtimes.some(rt => rt.id === wantedProvider)) providerEl.value = wantedProvider;

    if (presetEl) {
      presetEl.replaceChildren();
      const auto = child(presetEl, 'option', '', 'Auto (a different face for each teammate)');
      auto.value = AUTO_PRESET;
      for (const key of Object.keys(PFP_PRESETS)) {
        const opt = child(presetEl, 'option', '', key.replace('-', ' · '));
        opt.value = key;
      }
      presetEl.value = prefill.preset && Object.hasOwn(PFP_PRESETS, prefill.preset) ? prefill.preset : AUTO_PRESET;
    }

    if (scheduleEl) scheduleEl.onchange = syncCronField;
    if (browseBtn) {
      const canBrowse = Boolean(globalThis.convokeFiles?.pickFolder || getState()?.capabilities?.folderPicker);
      browseBtn.hidden = !canBrowse;
      browseBtn.onclick = async () => {
        browseBtn.disabled = true;
        try {
          const picked = globalThis.convokeFiles?.pickFolder
            ? await globalThis.convokeFiles.pickFolder()
            : (await request('/api/project/pick', { method: 'POST', body: '{}' })).path;
          if (picked && repoEl) { repoEl.value = picked; repoEl.dataset.auto = 'false'; }
        } catch (error) {
          toast(error.message || 'Could not open the folder picker.', { tone: 'error' });
        } finally {
          browseBtn.disabled = false;
        }
      };
    }

    if (photoEl) photoEl.value = '';
    if (folderEl?.value) fillFolderRepo();

    if (prefill.template && findTeammateTemplate(prefill.template)) {
      if (scheduleEl) scheduleEl.value = 'weekday-morning';
      appliedTemplate = { name: '', summary: '', instruction: '', schedule: scheduleEl?.value || '' };
      dialog.showModal();
      applyTemplate(prefill.template);
      return;
    }
    if (nameEl) nameEl.value = prefill.name || '';
    if (summaryEl) summaryEl.value = prefill.summary || '';
    if (instEl) instEl.value = prefill.instruction || '';
    if (scheduleEl) scheduleEl.value = prefill.schedulePreset || 'weekday-morning';
    syncCronField();
    // What the dialog opened with counts as untouched, so picking a role can replace it.
    appliedTemplate = {
      name: nameEl?.value || '', summary: summaryEl?.value || '', instruction: instEl?.value || '', schedule: scheduleEl?.value || '',
    };
    renderTemplateChips('');
    dialog.showModal();
    nameEl?.focus();
  }

  $d('tmCreateCancel')?.addEventListener('click', () => dialog.close());
  $d('teammateCreateForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const submitBtn = $d('tmCreateSubmit');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const name = $d('tmCreateName')?.value.trim() || '';
      const instruction = $d('tmCreateInstruction')?.value.trim() || '';
      const summary = $d('tmCreateSummary')?.value.trim() || deriveTeammateSummary(instruction);
      const repoPath = $d('tmCreateRepo')?.value.trim() || null;
      const folderId = $d('tmCreateFolder')?.value || null;
      const scheduleKey = $d('tmCreateSchedule')?.value || 'manual';
      const customCron = $d('tmCreateCron')?.value.trim() || '';
      const defaultRuntimeId = $d('tmCreateProvider')?.value || 'codex';
      const observeRuntimeId = $d('tmCreateObserveProvider')?.value || '';
      const preset = $d('tmCreatePreset')?.value || AUTO_PRESET;
      const photoFile = $d('tmCreatePhoto')?.files?.[0] || null;

      if (instruction.includes('TOPIC')) {
        const inst = $d('tmCreateInstruction');
        const at = instruction.indexOf('TOPIC');
        inst?.focus();
        inst?.setSelectionRange(at, at + 'TOPIC'.length);
        toast('Replace TOPIC with what this teammate should research.', { tone: 'error' });
        return;
      }
      if (scheduleKey === 'custom' && !customCron) {
        $d('tmCreateCron')?.focus();
        toast('Enter a cron expression, or pick another schedule.', { tone: 'error' });
        return;
      }

      const trigger = scheduleTrigger(scheduleKey, customCron);

      const stepOverrides = observeRuntimeId ? { observe: observeRuntimeId, draft: defaultRuntimeId } : {};
      const created = await request('/api/teammates', {
        method: 'POST',
        body: JSON.stringify({
          name,
          summary,
          instruction: instruction || undefined,
          trigger,
          workspace: { repoPath, folderId, useWorktree: true },
          routing: { defaultRuntimeId, stepOverrides, executionMode: 'api-or-pty' },
          ...(preset ? { pfp: { preset } } : {}),
        }),
      });
      rememberProvider(defaultRuntimeId);

      if (photoFile && created?.teammate?.id) {
        const bytes = await photoFile.arrayBuffer();
        const res = await fetch(`/api/teammates/${encodeURIComponent(created.teammate.id)}/pfp`, {
          method: 'POST',
          headers: { 'Content-Type': photoFile.type || 'application/octet-stream' },
          body: bytes,
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          toast(err.error || 'Teammate created, but photo upload failed.', { tone: 'error' });
        }
      }

      if (draftRef && created?.teammate?.id) {
        const ref = draftRef;
        await request(`/api/conversations/${encodeURIComponent(ref.conversationId)}/messages/${encodeURIComponent(ref.messageId)}/teammate-draft`, {
          method: 'POST',
          body: JSON.stringify({ action: 'link', teammateId: created.teammate.id }),
        }).catch(() => { /* the teammate exists; the chat card just keeps showing the draft */ });
      }
      draftRef = null;
      dialog.close();
      toast(`Created teammate ${created.teammate.name}.`);
      await onRefreshState?.();
      onOpenTeammate?.(created.teammate.id);
    } catch (error) {
      toast(error.message || 'Could not create teammate.', { tone: 'error' });
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  addBtn?.addEventListener('click', () => openCreateModal());

  async function loadDetail(id) {
    if (!id) return;
    detailTeammateId = id;
    try {
      activeDetail = await request(`/api/teammates/${encodeURIComponent(id)}`);
      renderPage(id, activeTab);
    } catch (error) {
      toast(error.message || 'Could not load teammate.', { tone: 'error' });
    }
  }

  function renderPage(id, tab = 'chat') {
    if (!pageRoot) return;
    const state = getState();
    const tm = (state?.teammates || []).find(item => item.id === id);
    if (!tm) {
      pageRoot.replaceChildren();
      return;
    }
    activeTab = tab || 'chat';
    if (detailTeammateId !== id) {
      activeDetail = null;
      void loadDetail(id);
    }

    const detail = detailTeammateId === id ? activeDetail : null;
    const assignments = (state.teammateAssignments || []).filter(a => a.teammateId === id);
    const runs = (state.teammateRuns || []).filter(r => r.teammateId === id).sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    const decisions = (state.teammateDecisions || []).filter(d => d.teammateId === id && d.status === 'pending');

    pageRoot.replaceChildren();

    // Header
    const header = child(pageRoot, 'header', 'teammate-home-header');
    const ident = child(header, 'div', 'teammate-home-ident');
    const pfp = createPfp({
      preset: tm.pfp?.preset || agentPfpPreset(tm.id),
      image: pfpImageUrl(tm),
      state: tm.paused ? 'idle' : tm.status,
      label: tm.name,
      statusText: statusSummary(tm),
      interactive: true,
    });
    pfp.classList.add('teammate-home-pfp');
    ident.append(pfp);

    const titleWrap = child(ident, 'div', 'teammate-home-title');
    const nameRow = child(titleWrap, 'div', 'teammate-home-name-row');
    child(nameRow, 'h1', '', tm.name);
    child(nameRow, 'span', `brief-pill brief-pill-tm-${tm.paused ? 'paused' : tm.status}`, tm.paused ? 'Paused' : tm.status);
    child(nameRow, 'span', 'teammate-host-badge', runtimeHostText(state?.runtimeHost));
    child(titleWrap, 'p', 'teammate-home-summary', tm.summary || statusSummary(tm));

    const headerActions = child(header, 'div', 'teammate-home-actions');
    const photoInput = child(headerActions, 'input');
    photoInput.type = 'file';
    photoInput.accept = 'image/png,image/jpeg,image/webp';
    photoInput.hidden = true;
    const photoBtn = child(headerActions, 'button', 'secondary-button', tm.pfp?.kind === 'custom' ? 'Change photo' : 'Photo');
    photoBtn.type = 'button';
    photoBtn.onclick = () => photoInput.click();
    photoInput.onchange = async () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      try {
        const res = await fetch(`/api/teammates/${encodeURIComponent(tm.id)}/pfp`, {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: await file.arrayBuffer(),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || 'Could not upload photo.');
        toast('Updated teammate photo.');
        await onRefreshState?.();
        void loadDetail(tm.id);
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        photoInput.value = '';
      }
    };
    if (tm.pfp?.kind === 'custom') {
      const clearPhotoBtn = child(headerActions, 'button', 'secondary-button', 'Clear photo');
      clearPhotoBtn.type = 'button';
      clearPhotoBtn.onclick = async () => {
        try {
          await request(`/api/teammates/${encodeURIComponent(tm.id)}/pfp`, { method: 'DELETE' });
          toast('Restored built-in avatar.');
          await onRefreshState?.();
          void loadDetail(tm.id);
        } catch (error) { toast(error.message, { tone: 'error' }); }
      };
    }

    const runNowBtn = child(headerActions, 'button', 'send-button', 'Run now');
    runNowBtn.type = 'button';
    runNowBtn.id = 'teammateRunNow';
    runNowBtn.disabled = tm.paused;
    runNowBtn.onclick = async () => {
      runNowBtn.disabled = true;
      try {
        await request(`/api/teammates/${encodeURIComponent(tm.id)}/run`, { method: 'POST', body: JSON.stringify({}) });
        toast(`Started run for ${tm.name}.`);
        await onRefreshState?.();
        void loadDetail(tm.id);
      } catch (error) {
        toast(error.message, { tone: 'error' });
        runNowBtn.disabled = false;
      }
    };

    const pauseBtn = child(headerActions, 'button', 'secondary-button', tm.paused ? 'Resume' : 'Pause');
    pauseBtn.type = 'button';
    pauseBtn.onclick = async () => {
      try {
        await request(`/api/teammates/${encodeURIComponent(tm.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ paused: !tm.paused, revision: tm.revision }),
        });
        toast(tm.paused ? `Resumed ${tm.name}.` : `Paused ${tm.name}.`);
        await onRefreshState?.();
      } catch (error) { toast(error.message, { tone: 'error' }); }
    };

    const deleteBtn = child(headerActions, 'button', 'secondary-button danger-button', 'Delete');
    deleteBtn.type = 'button';
    deleteBtn.onclick = () => confirmAction(
      `Delete ${tm.name}?`,
      'This removes the teammate, its SOUL.md, RULES.md, MEMORY.md, drafts, and schedules.',
      false,
      async () => {
        try {
          await request(`/api/teammates/${encodeURIComponent(tm.id)}`, { method: 'DELETE' });
          toast(`Deleted ${tm.name}.`);
          await onRefreshState?.();
          onOpenBrief?.();
        } catch (error) { toast(error.message, { tone: 'error' }); }
      },
      { confirmLabel: 'Delete teammate' },
    );

    // 4 Clean Tabs: Chat | Activity | Memory & Rules | Computer
    const tabs = child(pageRoot, 'nav', 'workbench-tabs teammate-tabs');
    tabs.setAttribute('aria-label', 'Teammate sections');
    for (const [key, label] of [
      ['chat', 'Chat'],
      ['activity', `Activity${runs.length ? ` (${runs.length})` : ''}`],
      ['memory', 'Memory & Rules'],
      ['computer', 'Computer'],
    ]) {
      const a = child(tabs, 'a', key === activeTab ? 'active' : '', label);
      a.href = `#teammate/${encodeURIComponent(tm.id)}/${key}`;
      a.dataset.teammateTab = key;
      if (key === activeTab) a.setAttribute('aria-current', 'page');
    }

    const content = child(pageRoot, 'div', 'teammate-home-body');

    if (activeTab === 'chat') {
      renderChatTab(content, tm, decisions, state);
    } else if (activeTab === 'activity') {
      renderActivityTab(content, tm, runs, detail);
    } else if (activeTab === 'memory') {
      renderMemoryTab(content, tm, assignments, detail);
    } else {
      renderComputerTab(content, tm);
    }
  }

  function renderChatTab(container, tm, decisions, state) {
    if (decisions.length) {
      const decSection = child(container, 'section', 'brief-section');
      child(decSection, 'h3', '', 'Pending decisions');
      const list = child(decSection, 'div', 'brief-card-list');
      for (const dec of decisions) {
        list.append(renderDecisionCard({ ...dec, teammateName: tm.name, pfp: tm.pfp }, {
          child,
          request,
          toast,
          onOpenTeammate,
          onResolved: async () => {
            await onRefreshState?.();
            void loadDetail(tm.id);
          },
        }));
      }
    }

    const chatSection = child(container, 'section', 'teammate-chat-section');
    const head = child(chatSection, 'div', 'brief-section-head');
    child(head, 'h3', '', `Direct chat with ${tm.name}`);
    if (tm.conversationId) {
      const openBtn = child(head, 'button', 'secondary-button', 'Open in full chat ↗');
      openBtn.type = 'button';
      openBtn.onclick = () => onOpenConversation?.(tm.conversationId);
    }

    const messages = (state.messages || []).filter(m => m.conversationId === tm.conversationId).slice(-25);
    const feed = child(chatSection, 'div', 'teammate-chat-feed');
    if (!messages.length) {
      child(feed, 'p', 'settings-help', `No messages yet. Run ${tm.name} or send a direct instruction below.`);
    } else {
      for (const msg of messages) {
        const bubble = child(feed, 'article', `teammate-chat-msg ${msg.senderId === 'you' ? 'from-user' : 'from-teammate'}`);
        child(bubble, 'div', 'teammate-chat-sender', msg.senderId === 'you' ? 'You' : (msg.runtimeName || tm.name));
        child(bubble, 'div', 'teammate-chat-text', msg.body || '');
      }
    }

    const form = child(chatSection, 'form', 'teammate-quick-send');
    const input = child(form, 'input');
    input.type = 'text';
    input.placeholder = `Give ${tm.name} a task or ask a question…`;
    input.maxLength = 12000;
    const sendBtn = child(form, 'button', 'send-button', 'Send');
    sendBtn.type = 'submit';
    form.onsubmit = async event => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      sendBtn.disabled = true;
      try {
        await request(`/api/teammates/${encodeURIComponent(tm.id)}/run`, {
          method: 'POST',
          body: JSON.stringify({ triggerReason: 'chat', instruction: text }),
        });
        input.value = '';
        toast(`Sent task to ${tm.name}.`);
        await onRefreshState?.();
        void loadDetail(tm.id);
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        sendBtn.disabled = false;
      }
    };
  }

  function renderActivityTab(container, tm, runs, detail) {
    if (!runs.length) {
      child(container, 'p', 'settings-help', 'No runs yet. Click "Run now" to start the first check.');
      return;
    }
    const list = child(container, 'div', 'teammate-run-list');
    for (const [index, run] of runs.entries()) {
      const card = child(list, 'article', 'teammate-run-card');
      card.dataset.runId = run.id;
      const head = child(card, 'div', 'teammate-run-head');
      child(head, 'span', `brief-pill brief-pill-run-${run.status}`, run.status.replace('_', ' '));
      child(head, 'span', 'teammate-run-trigger', run.triggerReason || 'manual');
      if (run.providersUsed?.length) {
        child(head, 'span', 'teammate-run-providers', run.providersUsed.join(' → '));
      }
      if (run.totalTokens) {
        child(head, 'span', 'teammate-run-tokens', `${run.totalTokens.toLocaleString()} tok`);
      }
      child(head, 'span', 'brief-time', new Date(run.startedAt).toLocaleString());

      if (run.summary) child(card, 'p', 'teammate-run-summary', run.summary);

      const extras = child(card, 'div', 'teammate-run-actions');
      if (run.artifactPaths?.length) {
        for (const art of run.artifactPaths) {
          const btn = child(extras, 'button', 'secondary-button', `Draft: ${art.replace(/^drafts\//, '')}`);
          btn.type = 'button';
          btn.onclick = async () => {
            try {
              const name = art.replace(/^drafts\//, '');
              const res = await request(`/api/teammates/${encodeURIComponent(tm.id)}/drafts/${encodeURIComponent(name)}`);
              let pre = card.querySelector('.teammate-draft-preview');
              if (!pre) pre = child(card, 'pre', 'brief-payload teammate-draft-preview');
              pre.textContent = res.content;
            } catch (error) { toast(error.message, { tone: 'error' }); }
          };
        }
      }

      const isLive = run.status === 'running' || run.status === 'queued';
      const lineageBtn = child(extras, 'button', 'secondary-button', `${isLive ? 'Live steps' : 'Activity lineage'} (${run.lineageCount || 0})`);
      lineageBtn.type = 'button';
      const lineageBox = child(card, 'ol', 'teammate-lineage-list tm-timeline');
      const cached = expandedLineage.get(run.id);
      lineageBox.hidden = !cached;

      const TIER_LABELS = { 1: 'T1 Observe', 2: 'T2 Prepare', 3: 'T3 External Act' };
      const paintLineage = entries => {
        lineageBox.replaceChildren();
        if (!entries.length) {
          child(lineageBox, 'li', 'settings-help', isLive ? 'Waiting for first step…' : 'No lineage steps recorded.');
          return;
        }
        for (const step of entries) {
          const li = child(lineageBox, 'li', `teammate-lineage-step tm-timeline-node status-${step.status || 'ok'}`);
          const row = child(li, 'div', 'tm-timeline-row');
          child(row, 'span', 'tm-timeline-index', `#${step.stepIndex || 1}`);
          child(row, 'span', `brief-pill brief-pill-tier${step.tier || 1}`, TIER_LABELS[step.tier || 1] || 'T1');
          child(row, 'strong', 'tm-timeline-tool', step.toolName || 'step');
          if (step.providerId) child(row, 'span', 'brief-pill tm-timeline-provider', step.model ? `${step.providerId} · ${step.model}` : step.providerId);
          if (step.status && step.status !== 'ok') child(row, 'span', `brief-pill brief-pill-run-${step.status}`, step.status.replace('_', ' '));
          if (step.durationMs != null) child(row, 'span', 'brief-time', `${step.durationMs}ms`);
          if (step.inputSummary || step.outputExcerpt || step.artifactRef) {
            const det = child(li, 'details', 'tm-timeline-details');
            child(det, 'summary', '', step.inputSummary ? step.inputSummary.slice(0, 90) : 'Inspect input & output');
            if (step.inputSummary) {
              const inWrap = child(det, 'div', 'tm-timeline-io');
              child(inWrap, 'span', 'tm-timeline-io-label', 'Input');
              child(inWrap, 'pre', 'brief-payload', step.inputSummary);
            }
            if (step.outputExcerpt) {
              const outWrap = child(det, 'div', 'tm-timeline-io');
              child(outWrap, 'span', 'tm-timeline-io-label', 'Output');
              child(outWrap, 'pre', 'brief-payload', step.outputExcerpt);
            }
            if (step.artifactRef) {
              child(det, 'p', 'settings-help', `Artifact: ${step.artifactRef}`);
            }
          }
        }
      };

      if (cached) paintLineage(cached);
      else if (isLive && index === 0) {
        expandedLineage.set(run.id, []);
        lineageBox.hidden = false;
        void request(`/api/runs/${encodeURIComponent(run.id)}/lineage`).then(res => {
          expandedLineage.set(run.id, res.lineage || []);
          paintLineage(res.lineage || []);
        }).catch(() => {});
      }

      lineageBtn.onclick = async () => {
        if (!lineageBox.hidden) {
          lineageBox.hidden = true;
          expandedLineage.delete(run.id);
          return;
        }
        try {
          const res = await request(`/api/runs/${encodeURIComponent(run.id)}/lineage`);
          expandedLineage.set(run.id, res.lineage || []);
          paintLineage(res.lineage || []);
          lineageBox.hidden = false;
        } catch (error) { toast(error.message, { tone: 'error' }); }
      };
    }

    if (detail?.drafts?.length) {
      const sec = child(container, 'section', 'brief-section');
      child(sec, 'h3', '', 'Workspace drafts');
      const ul = child(sec, 'ul', 'brief-quiet-list');
      for (const d of detail.drafts) child(ul, 'li', '', d);
    }
  }

  function renderMemoryTab(container, tm, assignments, detail) {
    // Markdown file editor (SOUL.md, RULES.md, MEMORY.md)
    const filesCard = child(container, 'section', 'settings-card teammate-files-card');
    const head = child(filesCard, 'div', 'settings-section-title');
    child(head, 'h3', '', 'Editable Memory & Rules');
    const fileTabs = child(head, 'div', 'usage-segments');
    for (const fileName of ['SOUL.md', 'RULES.md', 'MEMORY.md']) {
      const btn = child(fileTabs, 'button', fileName === activeFileTab ? 'selected' : '', fileName);
      btn.type = 'button';
      btn.dataset.fileTab = fileName;
      btn.setAttribute('aria-pressed', String(fileName === activeFileTab));
      btn.onclick = () => {
        activeFileTab = fileName;
        renderPage(tm.id, 'memory');
      };
    }

    const editor = child(filesCard, 'textarea', 'teammate-md-editor');
    editor.id = 'teammateMarkdownEditor';
    editor.rows = 12;
    editor.value = detail?.files?.[activeFileTab] ?? 'Loading…';
    editor.disabled = !detail;

    const fileActions = child(filesCard, 'div', 'dialog-actions');
    const saveFileBtn = child(fileActions, 'button', 'send-button', `Save ${activeFileTab}`);
    saveFileBtn.type = 'button';
    saveFileBtn.disabled = !detail;
    saveFileBtn.onclick = async () => {
      saveFileBtn.disabled = true;
      try {
        await request(`/api/teammates/${encodeURIComponent(tm.id)}/files/${encodeURIComponent(activeFileTab)}`, {
          method: 'PUT',
          body: JSON.stringify({ content: editor.value }),
        });
        if (detail?.files) detail.files[activeFileTab] = editor.value;
        toast(`Saved ${activeFileTab}.`);
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        saveFileBtn.disabled = false;
      }
    };

    // Assignments / Schedule
    const asgCard = child(container, 'section', 'settings-card');
    child(asgCard, 'h3', '', 'Schedules & Assignments');
    if (!assignments.length) {
      child(asgCard, 'p', 'settings-help', 'No scheduled assignments yet.');
    } else {
      for (const asg of assignments) {
        const row = child(asgCard, 'div', 'teammate-asg-row');
        const info = child(row, 'div', 'teammate-asg-info');
        child(info, 'strong', '', asg.title);
        child(info, 'p', 'settings-help', asg.instruction);
        child(info, 'span', 'brief-pill', `${triggerLabel(asg.trigger)}${asg.quietIfNoChange ? ' · Quiet if no change' : ''}`);
        const toggleBtn = child(row, 'button', 'secondary-button', asg.enabled ? 'Disable' : 'Enable');
        toggleBtn.type = 'button';
        toggleBtn.onclick = async () => {
          try {
            await request(`/api/teammates/${encodeURIComponent(tm.id)}/assignments/${encodeURIComponent(asg.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ enabled: !asg.enabled, revision: asg.revision }),
            });
            await onRefreshState?.();
          } catch (error) { toast(error.message, { tone: 'error' }); }
        };
      }
    }

    // Routing & Sentinel Permissions summary
    const permCard = child(container, 'section', 'settings-card');
    child(permCard, 'h3', '', 'Routing & 3-Tier Sentinel Permissions');
    const dl = child(permCard, 'dl', 'teammate-meta-dl');
    child(dl, 'dt', '', 'Default provider');
    child(dl, 'dd', '', `${tm.routing?.defaultRuntimeId || 'codex'} (${tm.routing?.executionMode || 'api-or-pty'})`);
    const overrides = Object.entries(tm.routing?.stepOverrides || {});
    if (overrides.length) {
      child(dl, 'dt', '', 'Step routing');
      child(dl, 'dd', '', overrides.map(([k, v]) => `${k}: ${v}`).join(' · '));
    }
    child(dl, 'dt', '', 'Tier 1 Observe');
    child(dl, 'dd', '', tm.permissions?.observe === 'ask' ? 'Ask' : 'Auto (silent reads)');
    child(dl, 'dt', '', 'Tier 2 Prepare');
    child(dl, 'dd', '', tm.permissions?.prepare === 'ask' ? 'Ask' : 'Auto (local drafts)');
    child(dl, 'dt', '', 'Tier 3 External Act');
    child(dl, 'dd', '', 'Always ask (exact target + payload SHA-256 required)');
    child(dl, 'dt', '', 'Run budget');
    child(dl, 'dd', '', `${(tm.budget?.maxTokensPerRun || 80000).toLocaleString()} tokens · ${tm.budget?.maxStepsPerRun || 25} steps`);

    // Event-Driven Triggers card (Milestone 2.3)
    const trigCard = child(container, 'section', 'settings-card');
    const trigHead = child(trigCard, 'div', 'settings-section-title');
    child(trigHead, 'h3', '', 'Event Triggers & Webhook');
    const rotateBtn = child(trigHead, 'button', 'secondary-button', detail?.hasTriggerSecret ? 'Rotate webhook secret' : 'Create webhook secret');
    rotateBtn.type = 'button';
    const secretBox = child(trigCard, 'div', 'tm-secret-box');
    secretBox.hidden = true;
    rotateBtn.onclick = async () => {
      try {
        const res = await request(`/api/teammates/${encodeURIComponent(tm.id)}/trigger-secret`, { method: 'POST', body: '{}' });
        secretBox.replaceChildren();
        secretBox.hidden = false;
        child(secretBox, 'p', 'settings-help', 'Copy this bearer secret now — it is shown once:');
        child(secretBox, 'pre', 'brief-payload', `POST /api/teammates/${tm.id}/trigger\nAuthorization: Bearer ${res.secret}`);
        toast('Generated new webhook trigger secret.');
      } catch (error) { toast(error.message, { tone: 'error' }); }
    };

    const triggers = detail?.triggers || (getState()?.teammateTriggers || []).filter(item => item.teammateId === tm.id);
    if (!triggers.length) {
      child(trigCard, 'p', 'settings-help', 'No event triggers yet. Add a Git push, PR, CI failure, file watch, or webhook trigger below.');
    } else {
      for (const trg of triggers) {
        const row = child(trigCard, 'div', 'teammate-asg-row');
        const info = child(row, 'div', 'teammate-asg-info');
        child(info, 'strong', '', trg.kind.replace('_', ' '));
        const extra = [trg.branch && `branch: ${trg.branch}`, trg.label && `label: ${trg.label}`, trg.watchPath && `path: ${trg.watchPath}`, trg.repository].filter(Boolean).join(' · ');
        if (extra) child(info, 'p', 'settings-help', extra);
        const delBtn = child(row, 'button', 'secondary-button', 'Remove');
        delBtn.type = 'button';
        delBtn.onclick = async () => {
          try {
            await request(`/api/teammates/${encodeURIComponent(tm.id)}/triggers/${encodeURIComponent(trg.id)}`, { method: 'DELETE' });
            await onRefreshState?.();
            void loadDetail(tm.id);
          } catch (error) { toast(error.message, { tone: 'error' }); }
        };
      }
    }

    const trigForm = child(trigCard, 'form', 'tm-trigger-form');
    const kindSel = child(trigForm, 'select');
    for (const [val, label] of [
      ['ci_failed', 'CI check failed'],
      ['pr_opened', 'PR opened / updated'],
      ['git_push', 'New Git commits'],
      ['issue_labeled', 'Issue labeled'],
      ['file_change', 'Local file changed'],
      ['webhook', 'Local webhook'],
    ]) {
      const opt = child(kindSel, 'option', '', label);
      opt.value = val;
    }
    const targetInput = child(trigForm, 'input');
    targetInput.type = 'text';
    targetInput.placeholder = 'Optional filter (branch, label, or repo-relative path)';
    const addTrigBtn = child(trigForm, 'button', 'secondary-button', '+ Add trigger');
    addTrigBtn.type = 'submit';
    trigForm.onsubmit = async event => {
      event.preventDefault();
      addTrigBtn.disabled = true;
      try {
        const kind = kindSel.value;
        const val = targetInput.value.trim();
        const body = {
          kind,
          ...(kind === 'git_push' && val ? { branch: val } : {}),
          ...(kind === 'issue_labeled' && val ? { label: val } : {}),
          ...(kind === 'file_change' && val ? { watchPath: val } : {}),
          ...(['ci_failed', 'pr_opened'].includes(kind) && val ? { repository: val } : {}),
        };
        await request(`/api/teammates/${encodeURIComponent(tm.id)}/triggers`, { method: 'POST', body: JSON.stringify(body) });
        targetInput.value = '';
        toast(`Added ${kind.replace('_', ' ')} trigger.`);
        await onRefreshState?.();
        void loadDetail(tm.id);
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        addTrigBtn.disabled = false;
      }
    };

    // MCP Connectors & Sentinel Tier Mapping card (Milestone 2.4)
    const mcpCard = child(container, 'section', 'settings-card');
    const mcpHead = child(mcpCard, 'div', 'settings-section-title');
    child(mcpHead, 'h3', '', 'MCP Connectors & Sentinel Tiers');
    const mcpLink = child(mcpHead, 'a', 'secondary-button', 'Manage MCP in Settings ↗');
    mcpLink.href = '#settings/extensions';
    const allowedServers = new Set(tm.permissions?.allowedMcpServers || []);
    const configuredMcp = detail?.mcpServers || [];
    if (!configuredMcp.length) {
      child(mcpCard, 'p', 'settings-help', 'No MCP servers enabled for this teammate yet. Register connectors in Settings → Extensions (presets for GitHub, Linear, Gmail, Calendar, Slack, Notion) and enable them here.');
    } else {
      for (const srv of configuredMcp) {
        const box = child(mcpCard, 'div', 'tm-mcp-server-box');
        const row = child(box, 'div', 'teammate-asg-row');
        child(row, 'strong', '', `${srv.name} (${srv.id})`);
        const removeBtn = child(row, 'button', 'secondary-button', 'Revoke');
        removeBtn.type = 'button';
        removeBtn.onclick = async () => {
          const next = [...allowedServers].filter(id => id !== srv.id);
          await request(`/api/teammates/${encodeURIComponent(tm.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ revision: tm.revision, permissions: { ...tm.permissions, allowedMcpServers: next } }),
          });
          await onRefreshState?.();
          void loadDetail(tm.id);
        };
        const tiers = child(box, 'div', 'tm-mcp-tiers');
        for (const [tool, tier] of Object.entries(srv.resolvedTiers || {})) {
          child(tiers, 'span', `brief-pill brief-pill-tier${tier}`, `${tool} · T${tier}`);
        }
      }
    }
  }

  function renderComputerTab(container, tm) {
    const detail = detailTeammateId === tm.id ? activeDetail : null;
    renderTeammateComputer(container, tm, detail, {
      child,
      request,
      toast,
      onOpenConversation,
      onRefreshState,
      onReloadDetail: loadDetail,
    });
  }

  function pushLineageStep(payload) {
    if (!payload?.runId || !payload?.entry) return;
    const list = expandedLineage.get(payload.runId);
    if (!list) return;
    list.push(payload.entry);
    if (detailTeammateId === payload.teammateId && activeTab === 'activity') {
      renderPage(payload.teammateId, 'activity');
    }
  }

  function invalidateDetail(id = null) {
    if (!id || id === detailTeammateId) {
      const target = detailTeammateId;
      activeDetail = null;
      if (target && parseTeammateHash()?.id === target) void loadDetail(target);
    }
  }

  return {
    renderSidebar,
    renderPage,
    openCreateModal,
    invalidateDetail,
    pushLineageStep,
  };
}
