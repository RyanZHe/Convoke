// Teammate Computer tab (Milestone 2.1):
//   - Embedded isolated per-teammate Electron browser (`persist:teammate-<id>`)
//   - Inline domain allowlist management & one-click "Take control / Hand back"
//   - Scoped workspace terminal launcher and workspace drafts list.

import { setCloseIcon } from './close-icon.js';

export function renderTeammateComputer(container, tm, detail, { child, request, toast, onOpenConversation, onRefreshState, onReloadDetail }) {
  const browserState = detail?.browser || {
    partition: tm.workspace?.browserPartition || `persist:teammate-${tm.id}`,
    controlMode: 'agent',
    url: '',
  };
  const domains = tm.permissions?.allowedDomains || [];
  const inUserControl = browserState.controlMode === 'user';
  const electronBrowser = globalThis.convokeTeammateBrowser || null;

  if (electronBrowser) {
    void electronBrowser.configure(tm.id, domains).catch(() => {});
  }

  // 1. Isolated Browser card
  const browserCard = child(container, 'section', 'settings-card tm-computer-card');
  const head = child(browserCard, 'div', 'settings-section-title tm-computer-head');
  const titleWrap = child(head, 'div', 'tm-computer-title');
  child(titleWrap, 'h3', '', 'Isolated Browser');
  child(titleWrap, 'span', 'brief-pill', browserState.partition);
  child(titleWrap, 'span', `brief-pill ${inUserControl ? 'brief-pill-warn' : 'brief-pill-tm-working'}`, inUserControl ? 'You are in control' : 'Agent mode');

  const controlBtns = child(head, 'div', 'tm-computer-actions');
  const takeControlBtn = child(controlBtns, 'button', inUserControl ? 'send-button' : 'secondary-button', inUserControl ? 'Hand back to teammate' : 'Take control');
  takeControlBtn.type = 'button';
  takeControlBtn.id = 'tmBrowserControlToggle';
  takeControlBtn.onclick = async () => {
    takeControlBtn.disabled = true;
    const nextMode = inUserControl ? 'agent' : 'user';
    try {
      await request(`/api/teammates/${encodeURIComponent(tm.id)}/browser/control`, {
        method: 'POST',
        body: JSON.stringify({ mode: nextMode }),
      });
      toast(nextMode === 'user' ? 'You are in control — agent browser automation paused.' : 'Handed browser session back to teammate.');
      await onReloadDetail?.(tm.id);
    } catch (error) {
      toast(error.message || 'Could not toggle browser control.', { tone: 'error' });
      takeControlBtn.disabled = false;
    }
  };

  if (electronBrowser) {
    const clearBtn = child(controlBtns, 'button', 'secondary-button', 'Clear session');
    clearBtn.type = 'button';
    clearBtn.onclick = async () => {
      try {
        await electronBrowser.clear(tm.id);
        toast('Cleared cookies and storage for this teammate browser.');
      } catch (error) { toast(error.message || 'Could not clear session.', { tone: 'error' }); }
    };
  }

  child(
    browserCard,
    'p',
    'settings-help',
    inUserControl
      ? 'Agent automation is paused. Sign in, finish 2FA/CAPTCHAs, or fill forms directly, then click "Hand back to teammate".'
      : 'This browser uses an isolated session partition with zero access to your personal browser profile. Form submissions on external origins pause for Tier 3 approval.',
  );

  // Domain allowlist chips + quick add
  const domainBar = child(browserCard, 'div', 'tm-domain-bar');
  child(domainBar, 'span', 'tm-domain-label', 'Allowed domains:');
  if (!domains.length) {
    child(domainBar, 'span', 'settings-help', 'None yet — add a domain below to allow browsing.');
  } else {
    for (const domain of domains) {
      const chip = child(domainBar, 'span', 'tm-domain-chip');
      child(chip, 'span', '', domain);
      const rmBtn = setCloseIcon(child(chip, 'button', 'tm-domain-remove'), 11);
      rmBtn.type = 'button';
      rmBtn.setAttribute('aria-label', `Remove ${domain}`);
      rmBtn.onclick = async () => {
        try {
          const nextDomains = domains.filter(d => d !== domain);
          await request(`/api/teammates/${encodeURIComponent(tm.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              revision: tm.revision,
              permissions: { ...tm.permissions, allowedDomains: nextDomains },
            }),
          });
          if (electronBrowser) await electronBrowser.configure(tm.id, nextDomains);
          await onRefreshState?.();
          await onReloadDetail?.(tm.id);
        } catch (error) { toast(error.message, { tone: 'error' }); }
      };
    }
  }

  const domainForm = child(browserCard, 'form', 'tm-domain-form');
  const domainInput = child(domainForm, 'input');
  domainInput.type = 'text';
  domainInput.placeholder = 'Add allowed domain (e.g. github.com)';
  domainInput.maxLength = 200;
  const domainAddBtn = child(domainForm, 'button', 'secondary-button', 'Allow domain');
  domainAddBtn.type = 'submit';
  domainForm.onsubmit = async event => {
    event.preventDefault();
    const raw = domainInput.value.trim();
    if (!raw) return;
    domainAddBtn.disabled = true;
    try {
      const nextDomains = [...domains, raw];
      const res = await request(`/api/teammates/${encodeURIComponent(tm.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          revision: tm.revision,
          permissions: { ...tm.permissions, allowedDomains: nextDomains },
        }),
      });
      if (electronBrowser) await electronBrowser.configure(tm.id, res.teammate.permissions.allowedDomains);
      domainInput.value = '';
      toast(`Allowed ${raw} for ${tm.name}.`);
      await onRefreshState?.();
      await onReloadDetail?.(tm.id);
    } catch (error) {
      toast(error.message, { tone: 'error' });
    } finally {
      domainAddBtn.disabled = false;
    }
  };

  // URL navigation bar + live webview stage
  const navForm = child(browserCard, 'form', 'tm-browser-nav');
  const urlInput = child(navForm, 'input');
  urlInput.type = 'url';
  urlInput.id = 'tmBrowserUrl';
  urlInput.placeholder = domains.length ? `https://${domains[0]}` : 'Add an allowed domain first…';
  urlInput.value = browserState.url || '';
  const goBtn = child(navForm, 'button', 'secondary-button', 'Open');
  goBtn.type = 'submit';
  const reloadBtn = child(navForm, 'button', 'secondary-button', 'Reload');
  reloadBtn.type = 'button';

  const stage = child(browserCard, 'div', 'tm-browser-stage');
  let mountedView = null;

  const mountUrl = async targetUrl => {
    if (!targetUrl) return;
    if (!electronBrowser) {
      stage.replaceChildren();
      child(stage, 'p', 'settings-help', `Browser partition ${browserState.partition} is active in the Convoke Desktop app. Target URL: ${targetUrl}`);
      return;
    }
    await electronBrowser.configure(tm.id, domains);
    stage.replaceChildren();
    const view = document.createElement('webview');
    view.className = 'tm-computer-webview';
    view.setAttribute('partition', browserState.partition);
    view.setAttribute('src', targetUrl);
    view.setAttribute('title', `${tm.name} isolated browser`);
    stage.append(view);
    mountedView = view;
  };

  if (browserState.url && electronBrowser) {
    void mountUrl(browserState.url);
  } else {
    child(stage, 'p', 'settings-help tm-browser-placeholder', electronBrowser
      ? 'Enter an allowlisted URL above to open this teammate’s isolated browser session.'
      : 'Open Convoke Desktop to view and take control of the embedded isolated browser.');
  }

  navForm.onsubmit = async event => {
    event.preventDefault();
    const targetUrl = urlInput.value.trim();
    if (!targetUrl) return;
    goBtn.disabled = true;
    try {
      await request(`/api/teammates/${encodeURIComponent(tm.id)}/browser/command`, {
        method: 'POST',
        body: JSON.stringify({ action: 'navigate', url: targetUrl, byUser: true }),
      });
      await mountUrl(targetUrl);
    } catch (error) {
      toast(error.message || 'Navigation blocked.', { tone: 'error' });
    } finally {
      goBtn.disabled = false;
    }
  };
  reloadBtn.onclick = () => {
    if (mountedView?.reload) mountedView.reload();
    else if (urlInput.value.trim()) void mountUrl(urlInput.value.trim());
  };

  // 2. Scoped Workspace & Terminal card
  const wsCard = child(container, 'section', 'settings-card');
  child(wsCard, 'h3', '', 'Workspace & Terminal');
  const dl = child(wsCard, 'dl', 'teammate-meta-dl');
  child(dl, 'dt', '', 'Repository path');
  child(dl, 'dd', '', tm.workspace?.repoPath || 'Not attached');
  child(dl, 'dt', '', 'Git worktree');
  child(dl, 'dd', '', tm.workspace?.useWorktree ? 'Isolated worktree enabled' : 'Direct repository');
  child(dl, 'dt', '', 'Draft artifacts');
  child(dl, 'dd', '', detail?.drafts?.length ? detail.drafts.join(', ') : 'None yet');

  const wsActions = child(wsCard, 'div', 'brief-card-actions');
  if (tm.conversationId) {
    const openChatBtn = child(wsActions, 'button', 'secondary-button', 'Open workspace chat & terminal ↗');
    openChatBtn.type = 'button';
    openChatBtn.onclick = () => onOpenConversation?.(tm.conversationId);
  }
}
