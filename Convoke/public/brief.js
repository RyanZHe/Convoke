// Today's Brief: calm proactive triage landing view combining Teammate Decision Cards,
// interrupted runs, overnight quiet digests, Attention Inbox items, and ready Feature Proposals.

import { agentPfpPreset, createPfp } from './teammate-pfp.js';
import { TEAMMATE_TEMPLATES } from './teammate-templates.js';

function teammatePfpImage(tm) {
  if (!tm?.pfp || tm.pfp.kind !== 'custom' || !tm.pfp.customAsset) return null;
  const v = tm.pfp.updatedAt ? `?v=${encodeURIComponent(tm.pfp.updatedAt)}` : '';
  return `/api/teammates/${encodeURIComponent(tm.id)}/pfp${v}`;
}

function relativeTime(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function greetingText() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

// Where teammates run: this computer (only while it is awake) or an always-on `convoke serve` host.
export function runtimeHostText(host) {
  if (host?.mode === 'headless') return `${String(host.label || 'Server').slice(0, 40)} · always on`;
  return 'Local · runs while awake';
}

export function renderDecisionCard(decision, { child, request, toast, onResolved, onOpenTeammate }) {
  const card = document.createElement('article');
  card.className = 'brief-card decision-card';
  card.dataset.decisionId = decision.id;

  const head = child(card, 'div', 'brief-card-head');
  const pfp = createPfp({
    preset: decision.pfp?.preset || agentPfpPreset(decision.teammateId),
    image: decision.pfp?.kind === 'custom' && decision.pfp?.customAsset
      ? `/api/teammates/${encodeURIComponent(decision.teammateId)}/pfp${decision.pfp.updatedAt ? `?v=${encodeURIComponent(decision.pfp.updatedAt)}` : ''}`
      : null,
    state: 'needs',
    label: decision.teammateName || 'Teammate',
    statusText: decision.title,
    interactive: true,
  });
  head.append(pfp);

  const meta = child(head, 'div', 'brief-card-meta');
  const whoRow = child(meta, 'div', 'brief-card-who');
  const nameBtn = child(whoRow, 'button', 'brief-teammate-link', decision.teammateName || 'Teammate');
  nameBtn.type = 'button';
  nameBtn.onclick = () => onOpenTeammate?.(decision.teammateId);
  child(whoRow, 'span', 'brief-pill brief-pill-tier3', 'Tier 3 · External act');
  if (decision.createdAt) child(whoRow, 'span', 'brief-time', relativeTime(decision.createdAt));

  child(meta, 'h3', 'brief-card-title', decision.title || 'Approval needed');
  if (decision.destination) {
    const dest = child(meta, 'div', 'brief-destination');
    child(dest, 'span', 'brief-dest-label', 'Target:');
    child(dest, 'code', 'brief-dest-value', decision.destination);
    if (decision.payloadSha256) {
      const hashBadge = child(dest, 'span', 'brief-hash', `sha256:${decision.payloadSha256.slice(0, 10)}`);
      hashBadge.title = `Bound payload SHA-256: ${decision.payloadSha256}`;
    }
  }

  if (decision.question) {
    child(card, 'p', 'brief-question', decision.question);
  }

  if (decision.payloadPreview) {
    const preview = child(card, 'pre', 'brief-payload', decision.payloadPreview);
    preview.setAttribute('aria-label', 'Exact payload preview');
  }

  // Inline panels for Edit & Approve and Revise & Remember Rule.
  const editWrap = child(card, 'div', 'brief-inline-panel');
  editWrap.hidden = true;
  const editArea = child(editWrap, 'textarea', 'brief-inline-textarea');
  editArea.rows = 6;
  editArea.value = typeof decision.payload === 'string' ? decision.payload : (decision.payloadPreview || '');
  editArea.setAttribute('aria-label', 'Edit payload before approving');
  const editBtns = child(editWrap, 'div', 'brief-inline-actions');
  const editCancel = child(editBtns, 'button', 'secondary-button', 'Cancel');
  editCancel.type = 'button';
  const editSubmit = child(editBtns, 'button', 'send-button', 'Save edit & approve');
  editSubmit.type = 'button';

  const reviseWrap = child(card, 'div', 'brief-inline-panel');
  reviseWrap.hidden = true;
  const reviseInput = child(reviseWrap, 'textarea', 'brief-inline-textarea');
  reviseInput.rows = 3;
  reviseInput.placeholder = 'Tell your teammate what to change (e.g., "Leave experimental flags out until enabled by default")…';
  reviseInput.setAttribute('aria-label', 'Revision feedback');
  const rememberLabel = child(reviseWrap, 'label', 'brief-remember-toggle');
  const rememberCheck = child(rememberLabel, 'input');
  rememberCheck.type = 'checkbox';
  rememberCheck.checked = true;
  child(rememberLabel, 'span', '', 'Remember this rule in RULES.md for future runs');
  const reviseBtns = child(reviseWrap, 'div', 'brief-inline-actions');
  const reviseCancel = child(reviseBtns, 'button', 'secondary-button', 'Cancel');
  reviseCancel.type = 'button';
  const reviseSubmit = child(reviseBtns, 'button', 'send-button', 'Send revision');
  reviseSubmit.type = 'button';

  const actions = child(card, 'div', 'brief-card-actions');
  const approveBtn = child(actions, 'button', 'send-button brief-approve-btn', 'Approve');
  approveBtn.type = 'button';
  const editBtn = child(actions, 'button', 'secondary-button brief-edit-btn', 'Edit & approve');
  editBtn.type = 'button';
  const reviseBtn = child(actions, 'button', 'secondary-button brief-revise-btn', 'Revise & save rule');
  reviseBtn.type = 'button';
  const dismissBtn = child(actions, 'button', 'secondary-button brief-dismiss-btn', 'Dismiss');
  dismissBtn.type = 'button';

  const setBusy = busy => {
    for (const btn of card.querySelectorAll('button')) btn.disabled = busy;
  };

  const resolve = async body => {
    setBusy(true);
    try {
      const res = await request(`/api/decisions/${encodeURIComponent(decision.id)}/resolve`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (body.action === 'approve') toast(`Approved: ${decision.title}`);
      else if (body.action === 'revise') toast(res.rememberedRule ? 'Saved rule to RULES.md and revising draft.' : 'Revision sent to teammate.');
      else toast('Decision dismissed.');
      await onResolved?.(res);
    } catch (error) {
      toast(error.message || 'Could not resolve decision.', { tone: 'error' });
      setBusy(false);
    }
  };

  approveBtn.onclick = () => resolve({ action: 'approve', expectedSha256: decision.payloadSha256 });
  dismissBtn.onclick = () => resolve({ action: 'dismiss' });
  editBtn.onclick = () => {
    reviseWrap.hidden = true;
    editWrap.hidden = !editWrap.hidden;
    if (!editWrap.hidden) editArea.focus();
  };
  editCancel.onclick = () => { editWrap.hidden = true; };
  editSubmit.onclick = () => resolve({
    action: 'approve',
    expectedSha256: decision.payloadSha256,
    editedPayload: editArea.value,
  });
  reviseBtn.onclick = () => {
    editWrap.hidden = true;
    reviseWrap.hidden = !reviseWrap.hidden;
    if (!reviseWrap.hidden) reviseInput.focus();
  };
  reviseCancel.onclick = () => { reviseWrap.hidden = true; };
  reviseSubmit.onclick = () => {
    const feedback = reviseInput.value.trim();
    if (!feedback) {
      toast('Enter feedback for your teammate.', { tone: 'error' });
      reviseInput.focus();
      return;
    }
    void resolve({
      action: 'revise',
      feedback,
      rememberRule: rememberCheck.checked ? feedback : false,
    });
  };

  return card;
}

export function installBrief({
  body,
  badge,
  request,
  child,
  toast,
  getState,
  getAttention,
  onOpenConversation,
  onOpenTeammate,
  onOpenFolderProposals,
  onNewTeammate,
  onNewChat,
  onRefreshState,
}) {
  let latestBrief = null;
  let loading = false;

  function attentionList() {
    const raw = getAttention?.();
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw?.items)) return raw.items;
    return [];
  }

  function computeBadgeCount() {
    const state = getState();
    const pendingDecisions = (state?.teammateDecisions || []).filter(item => item.status === 'pending').length;
    const interrupted = (state?.teammateRuns || []).filter(item => item.status === 'interrupted').length;
    const attentionCount = attentionList().filter(item => item.group === 'approval' || item.group === 'issue').length;
    return pendingDecisions + interrupted + attentionCount;
  }

  function updateBadge() {
    if (!badge) return;
    const count = computeBadgeCount();
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }

  async function load({ silent = true } = {}) {
    if (loading) return;
    loading = true;
    try {
      latestBrief = await request('/api/brief');
      render();
    } catch (error) {
      if (!silent) toast(error.message || 'Could not load Today’s Brief.', { tone: 'error' });
    } finally {
      loading = false;
    }
  }

  function deriveBriefFromState() {
    const state = getState();
    if (!state) return null;
    const byId = new Map((state.teammates || []).map(tm => [tm.id, tm]));
    const enrich = id => {
      const tm = byId.get(id);
      return tm ? { teammateName: tm.name, teammateSlug: tm.slug, pfp: tm.pfp } : { teammateName: 'Teammate', teammateSlug: 'teammate', pfp: null };
    };
    const pendingDecisions = (state.teammateDecisions || [])
      .filter(d => d.status === 'pending')
      .map(d => ({ ...d, ...enrich(d.teammateId) }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const interruptedRuns = (state.teammateRuns || [])
      .filter(r => r.status === 'interrupted')
      .map(r => ({ ...r, ...enrich(r.teammateId) }));
    const quietRuns = (state.teammateRuns || []).filter(r => r.quiet === true);
    const recentRuns = (state.teammateRuns || [])
      .filter(r => r.quiet !== true && r.status !== 'interrupted')
      .map(r => ({ ...r, ...enrich(r.teammateId) }))
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      .slice(0, 12);
    const folderNames = new Map((state.folders || []).map(f => [f.id, f.name]));
    const proposals = (state.features || [])
      .filter(f => f.stage === 'proposed')
      .map(f => ({ id: f.id, folderId: f.folderId, folderName: folderNames.get(f.folderId) || 'Project', title: f.title, problem: f.problem || '' }))
      .slice(0, 12);
    return {
      pendingDecisions,
      interruptedRuns,
      recentRuns,
      quietSummary: { count: quietRuns.length, runs: quietRuns.slice(0, 10) },
      proposals,
    };
  }

  function render() {
    updateBadge();
    if (!body) return;
    const state = getState();
    const brief = deriveBriefFromState() || latestBrief || {
      pendingDecisions: [],
      interruptedRuns: [],
      recentRuns: [],
      quietSummary: { count: 0, runs: [] },
      proposals: [],
    };
    const attention = attentionList();
    const teammates = state?.teammates || [];

    body.replaceChildren();

    // Hero summary bar
    const hero = child(body, 'section', 'brief-hero');
    const heroText = child(hero, 'div', 'brief-hero-text');
    const today = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    child(heroText, 'span', 'settings-eyebrow', today.toUpperCase());
    child(heroText, 'h2', '', greetingText());
    const hostBadge = child(heroText, 'span', `teammate-host-badge brief-host-badge${state?.runtimeHost?.alwaysOn ? ' always-on' : ''}`, runtimeHostText(state?.runtimeHost));
    hostBadge.title = state?.runtimeHost?.alwaysOn ? 'Teammates run on this always-on host, even while your computer sleeps.' : 'Teammates run on this computer and pause while it sleeps. Run `convoke serve` on a server to keep them going.';
    const actionableTotal = brief.pendingDecisions.length + brief.interruptedRuns.length + attention.length + brief.proposals.length;
    const subtitle = actionableTotal === 0
      ? (teammates.length
        ? 'All quiet. Your teammates will surface decisions here only when your judgment is needed.'
        : 'Assign ongoing responsibilities to persistent teammates, or jump straight into a multi-agent chat.')
      : `${actionableTotal} item${actionableTotal === 1 ? '' : 's'} ready for your review.`;
    child(heroText, 'p', 'brief-subtitle', subtitle);

    const heroActions = child(hero, 'div', 'brief-hero-actions');
    const newTmBtn = child(heroActions, 'button', 'send-button', '+ New teammate');
    newTmBtn.type = 'button';
    newTmBtn.id = 'briefNewTeammate';
    newTmBtn.onclick = () => onNewTeammate?.();
    const newChatBtn = child(heroActions, 'button', 'secondary-button', 'New chat');
    newChatBtn.type = 'button';
    newChatBtn.onclick = () => onNewChat?.();

    // 1. Needs your call: Pending Teammate Decision Cards & Interrupted Runs
    if (brief.pendingDecisions.length || brief.interruptedRuns.length) {
      const sec = child(body, 'section', 'brief-section');
      sec.id = 'briefDecisionsSection';
      const head = child(sec, 'div', 'brief-section-head');
      child(head, 'h3', '', 'Needs your call');
      child(head, 'span', 'brief-section-count', String(brief.pendingDecisions.length + brief.interruptedRuns.length));

      const list = child(sec, 'div', 'brief-card-list');
      for (const decision of brief.pendingDecisions) {
        const card = renderDecisionCard(decision, {
          child,
          request,
          toast,
          onOpenTeammate,
          onResolved: async () => {
            await onRefreshState?.();
            render();
          },
        });
        list.append(card);
      }

      for (const run of brief.interruptedRuns) {
        const card = child(list, 'article', 'brief-card brief-interrupted-card');
        const headRow = child(card, 'div', 'brief-card-head');
        headRow.append(createPfp({
          preset: run.pfp?.preset || agentPfpPreset(run.teammateId),
          image: run.pfp?.kind === 'custom' && run.pfp?.customAsset ? `/api/teammates/${encodeURIComponent(run.teammateId)}/pfp` : null,
          state: 'needs',
          label: run.teammateName,
          statusText: 'Interrupted during restart',
          interactive: true,
        }));
        const meta = child(headRow, 'div', 'brief-card-meta');
        child(meta, 'span', 'brief-pill brief-pill-warn', 'Interrupted on restart');
        child(meta, 'h3', 'brief-card-title', `${run.teammateName} paused mid-run`);
        const cp = run.checkpoint || {};
        child(meta, 'p', 'brief-question', `${run.summary || 'Runtime restarted mid-run.'}${cp.lastCommitSha ? ` Checkpoint: ${cp.lastCommitSha} (step ${cp.stepIndex || 0}).` : ''}`);
        const act = child(card, 'div', 'brief-card-actions');
        const resumeBtn = child(act, 'button', 'send-button', 'Resume run');
        resumeBtn.type = 'button';
        resumeBtn.onclick = async () => {
          resumeBtn.disabled = true;
          try {
            await request(`/api/teammates/${encodeURIComponent(run.teammateId)}/run`, {
              method: 'POST',
              body: JSON.stringify({ assignmentId: run.assignmentId || null, triggerReason: 'resume' }),
            });
            toast(`Resumed ${run.teammateName}.`);
            await onRefreshState?.();
          } catch (error) {
            toast(error.message, { tone: 'error' });
            resumeBtn.disabled = false;
          }
        };
        const inspectBtn = child(act, 'button', 'secondary-button', 'Inspect');
        inspectBtn.type = 'button';
        inspectBtn.onclick = () => onOpenTeammate?.(run.teammateId, 'activity');
      }
    }

    // 2. Teammates quick strip (when teammates exist)
    if (teammates.length) {
      const strip = child(body, 'section', 'brief-section');
      const head = child(strip, 'div', 'brief-section-head');
      child(head, 'h3', '', 'Your teammates');
      child(head, 'span', 'brief-section-count', String(teammates.length));
      const grid = child(strip, 'div', 'brief-teammate-grid');
      for (const tm of teammates) {
        const tile = child(grid, 'div', 'brief-teammate-tile');
        tile.dataset.teammateId = tm.id;
        const pfp = createPfp({
          preset: tm.pfp?.preset || agentPfpPreset(tm.id),
          image: teammatePfpImage(tm),
          state: tm.paused ? 'idle' : tm.status,
          label: tm.name,
          statusText: tm.paused ? 'Paused' : (tm.statusLine || tm.summary || 'Idle'),
          interactive: true,
        });
        tile.append(pfp);
        const info = child(tile, 'button', 'brief-teammate-tile-info');
        info.type = 'button';
        child(info, 'strong', '', tm.name);
        child(info, 'span', 'brief-teammate-status', tm.paused ? 'Paused' : (tm.statusLine || tm.summary || 'Quiet'));
        info.onclick = () => onOpenTeammate?.(tm.id);
      }
    }

    // 3. Attention Inbox items (chats, approvals, blocked terminals)
    if (attention.length) {
      const sec = child(body, 'section', 'brief-section');
      const head = child(sec, 'div', 'brief-section-head');
      child(head, 'h3', '', 'Chat & terminal attention');
      child(head, 'span', 'brief-section-count', String(attention.length));
      const list = child(sec, 'div', 'brief-compact-list');
      for (const item of attention.slice(0, 8)) {
        const row = child(list, 'button', 'brief-compact-row');
        row.type = 'button';
        child(row, 'span', `brief-pill brief-pill-${item.group || 'info'}`, item.badge || item.group || 'Attention');
        const info = child(row, 'span', 'brief-compact-info');
        child(info, 'strong', '', item.title || item.roomTitle || 'Conversation');
        if (item.detail || item.subtitle) child(info, 'span', 'brief-compact-detail', item.detail || item.subtitle);
        row.onclick = () => { if (item.conversationId) onOpenConversation?.(item.conversationId); };
      }
    }

    // 4. Ready Feature Proposals
    if (brief.proposals.length) {
      const sec = child(body, 'section', 'brief-section');
      const head = child(sec, 'div', 'brief-section-head');
      child(head, 'h3', '', 'Ready proposals');
      child(head, 'span', 'brief-section-count', String(brief.proposals.length));
      const list = child(sec, 'div', 'brief-compact-list');
      for (const prop of brief.proposals.slice(0, 6)) {
        const row = child(list, 'button', 'brief-compact-row');
        row.type = 'button';
        child(row, 'span', 'brief-pill', prop.folderName);
        const info = child(row, 'span', 'brief-compact-info');
        child(info, 'strong', '', prop.title);
        if (prop.problem) child(info, 'span', 'brief-compact-detail', prop.problem);
        row.onclick = () => onOpenFolderProposals?.(prop.folderId);
      }
    }

    // 5. Recent updates & quiet digests
    if (brief.recentRuns.length || brief.quietSummary.count > 0) {
      const sec = child(body, 'section', 'brief-section');
      const head = child(sec, 'div', 'brief-section-head');
      child(head, 'h3', '', 'Recent updates');
      const list = child(sec, 'div', 'brief-compact-list');
      for (const run of brief.recentRuns.slice(0, 6)) {
        const row = child(list, 'button', 'brief-compact-row');
        row.type = 'button';
        child(row, 'span', `brief-pill brief-pill-run-${run.status}`, run.status.replace('_', ' '));
        const info = child(row, 'span', 'brief-compact-info');
        child(info, 'strong', '', run.teammateName);
        child(info, 'span', 'brief-compact-detail', run.summary || 'Completed run');
        if (run.finishedAt || run.startedAt) child(row, 'span', 'brief-time', relativeTime(run.finishedAt || run.startedAt));
        row.onclick = () => onOpenTeammate?.(run.teammateId, 'activity');
      }
      if (brief.quietSummary.count > 0) {
        const details = child(sec, 'details', 'brief-quiet-digest');
        child(details, 'summary', '', `${brief.quietSummary.count} quiet check${brief.quietSummary.count === 1 ? '' : 's'} — nothing needed your call`);
        const ul = child(details, 'ul', 'brief-quiet-list');
        for (const qr of brief.quietSummary.runs) {
          child(ul, 'li', '', `${qr.teammateName || 'Teammate'}: ${qr.summary || 'No changes'} (${relativeTime(qr.finishedAt)})`);
        }
      }
    }

    // Empty onboarding state when no teammates and no actionable items exist yet
    if (!teammates.length && !actionableTotal) {
      const empty = child(body, 'section', 'brief-empty-card empty-state');
      child(empty, 'h3', 'empty-state-title', 'Start with a persistent teammate');
      child(empty, 'p', 'empty-state-text', 'Pick a role to start. A teammate works quietly in the background on a schedule, writes drafts locally, remembers rules in RULES.md, and pauses with an exact Decision Card before any external action.');
      const cta = child(empty, 'div', 'brief-empty-actions empty-state-actions');
      TEAMMATE_TEMPLATES.slice(0, 3).forEach((template, index) => {
        const btn = child(cta, 'button', index === 0 ? 'send-button' : 'secondary-button', template.label);
        btn.type = 'button';
        btn.title = template.summary;
        btn.onclick = () => onNewTeammate?.({ template: template.key });
      });
      const otherBtn = child(cta, 'button', 'secondary-button', 'Other role…');
      otherBtn.type = 'button';
      otherBtn.onclick = () => onNewTeammate?.();
    }
  }

  return { render, load, updateBadge };
}
