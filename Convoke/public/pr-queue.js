// Pull requests across projects: those linked to your chats, those waiting for your review, and your own.
const STATE_LABELS = { OPEN: 'Open', DRAFT: 'Draft', MERGED: 'Merged', CLOSED: 'Closed' };
const REVIEW_LABELS = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required' };

export function checksLabel(checks) {
  if (!checks?.total) return 'No checks';
  if (checks.failing) return `${checks.failing} failing`;
  if (checks.pending) return `${checks.pending} running`;
  return 'Checks passed';
}

// Linked PRs that need you come first: failing checks, then changes requested, then the rest.
export function linkedOrder(item) {
  if (item.error) return 3;
  if (['MERGED', 'CLOSED'].includes(item.prState)) return 4;
  if (item.checks?.failing || item.watch?.status === 'paused') return 0;
  if (item.reviewDecision === 'CHANGES_REQUESTED') return 1;
  return 2;
}

export function installPullRequestQueue({ body, child, request, toast, openLinked, startWorktree, timeAgo }) {
  let loading = null;
  let data = null;
  let failure = '';

  function link(parent, label, url) {
    const anchor = child(parent, 'a', 'pr-queue-link', label);
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  }

  function button(parent, label, action, primary = false) {
    const node = child(parent, 'button', primary ? 'send-button' : 'secondary-button', label);
    node.type = 'button';
    node.onclick = action;
    return node;
  }

  function section(title, count, empty) {
    const block = child(body, 'section', 'pr-queue-section');
    const head = child(block, 'h2', 'pr-queue-heading', title);
    child(head, 'span', 'pr-queue-count', String(count));
    if (!count) child(block, 'p', 'pr-queue-empty empty-state is-compact', empty);
    return child(block, 'div', 'pr-queue-list');
  }

  function renderLinked(list, items) {
    for (const item of [...items].sort((a, b) => linkedOrder(a) - linkedOrder(b))) {
      const row = child(list, 'article', 'pr-queue-row');
      row.dataset.order = String(linkedOrder(item));
      const main = child(row, 'div', 'pr-queue-main');
      const number = item.number || new URL(item.url).pathname.split('/').at(-1);
      link(main, `#${number} ${item.title || item.head || ''}`.trim(), item.url);
      const meta = item.error
        ? ['Could not read: ' + item.error]
        : [STATE_LABELS[item.prState] || item.prState, checksLabel(item.checks), REVIEW_LABELS[item.reviewDecision], item.mergeable === 'CONFLICTING' && 'Conflicts'];
      child(main, 'p', 'pr-meta', ['In ' + item.conversationTitle, ...meta].filter(Boolean).join(' · '));
      const status = child(row, 'span', 'pr-queue-badge' + (item.checks?.failing ? ' is-failing' : item.reviewDecision === 'APPROVED' && !item.checks?.pending ? ' is-ready' : ''),
        item.watch?.enabled ? (item.watch.status === 'paused' ? 'Watch paused' : 'Watching') : '');
      status.hidden = !item.watch?.enabled;
      if (item.watch?.note) status.title = item.watch.note;
      button(row, 'Open chat', () => openLinked(item.conversationId, item.linkId));
    }
  }

  function renderSearch(list, items, verb) {
    for (const item of items) {
      const row = child(list, 'article', 'pr-queue-row');
      const main = child(row, 'div', 'pr-queue-main');
      link(main, `#${item.number} ${item.title}`, item.url);
      child(main, 'p', 'pr-meta', [item.repository, item.author && 'by ' + item.author, item.draft && 'Draft', item.updatedAt && 'updated ' + timeAgo(Date.parse(item.updatedAt)) + ' ago'].filter(Boolean).join(' · '));
      if (item.project) button(row, verb, () => startWorktree(item.project, item.url));
      else child(row, 'span', 'pr-meta pr-queue-hint', 'Attach a clone of ' + item.repository + ' to work on it here.');
    }
  }

  function render() {
    body.replaceChildren();
    const toolbar = child(body, 'div', 'pr-queue-toolbar');
    child(toolbar, 'p', 'pr-meta', data?.refreshedAt ? 'Updated ' + new Date(data.refreshedAt).toLocaleTimeString() : loading ? 'Loading pull requests…' : '');
    const refresh = button(toolbar, loading ? 'Refreshing…' : 'Refresh', () => void load(true));
    refresh.disabled = Boolean(loading);
    if (failure) child(body, 'p', 'pr-queue-error', failure);
    if (!data) return;
    renderLinked(section('In your chats', data.linked.length, 'Pull requests you open or link from a chat appear here.'), data.linked);
    if (data.searchError) child(body, 'p', 'pr-queue-error', data.searchError);
    renderSearch(section('Waiting for your review', data.reviewRequested.length, 'No open pull requests are waiting for your review.'), data.reviewRequested, 'Review in worktree');
    renderSearch(section('Your open pull requests', data.authored.length, 'You have no open pull requests.'), data.authored, 'Open in worktree');
  }

  async function load(fresh = false) {
    if (loading) return loading;
    failure = '';
    loading = request('/api/pull-request-queue' + (fresh ? '?refresh=1' : ''))
      .then(result => { data = result; }, error => { failure = error.message; if (fresh) toast(error.message, { tone: 'error' }); })
      .finally(() => { loading = null; if (body.isConnected) render(); });
    render();
    return loading;
  }

  return { show: () => { render(); void load(); }, load };
}
