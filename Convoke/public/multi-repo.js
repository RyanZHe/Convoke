// Multi-repo folders in the project panel: each child repository's branch, sync, changes, and pull
// request, and coordinated worktrees (one branch in every selected repository, side by side).

const CACHE_MS = 30000;

export function repoBadges(repo) {
  if (repo.error) return [{ text: 'unreadable', tone: 'error', title: repo.error }];
  const badges = [{ text: repo.detached ? 'detached' : repo.branch || 'no branch', tone: 'branch', title: repo.upstream ? `Tracks ${repo.upstream}` : 'No upstream branch' }];
  if (repo.ahead) badges.push({ text: `↑${repo.ahead}`, tone: 'sync', title: `${repo.ahead} commit${repo.ahead === 1 ? '' : 's'} to push` });
  if (repo.behind) badges.push({ text: `↓${repo.behind}`, tone: 'sync', title: `${repo.behind} commit${repo.behind === 1 ? '' : 's'} to pull` });
  const changes = (repo.changed || 0) + (repo.untracked || 0);
  badges.push(changes ? { text: `${changes} changed`, tone: repo.conflicted ? 'error' : 'changed', title: repo.conflicted ? `${repo.conflicted} with conflicts` : `${repo.changed} modified, ${repo.untracked} new` } : { text: 'clean', tone: 'clean', title: 'No uncommitted changes' });
  if (repo.pullRequest) badges.push({ text: `#${repo.pullRequest.number} ${repo.pullRequest.state.toLowerCase()}`, tone: `pr pr-${repo.pullRequest.state.toLowerCase()}`, title: repo.pullRequest.title, url: repo.pullRequest.url });
  return badges;
}

export function suggestBranch(repos) {
  const branches = new Set(repos.map(repo => repo.branch).filter(Boolean));
  return branches.size === 1 && ![...branches][0].match(/^(main|master|trunk|develop)$/) ? '' : 'feature/';
}

export function installMultiRepo({ request, child, toast, confirmAction, createChat, canEdit, openTerminal }) {
  const cache = new Map();
  const forms = new Set();

  async function load(conversationId, projectPath, { fresh = false } = {}) {
    const key = `${conversationId}\0${projectPath}`;
    const hit = cache.get(key);
    if (hit && !fresh && (hit.pending || hit.expires > Date.now())) return hit.pending || hit.value;
    const entry = { pending: request(`/api/conversations/${conversationId}/repos`).then(value => { entry.value = value; entry.expires = Date.now() + CACHE_MS; entry.pending = null; return value; }, error => { cache.delete(key); throw error; }) };
    cache.set(key, entry);
    return entry.pending;
  }

  function renderBadges(parent, repo) {
    const row = child(parent, 'span', 'repo-badges');
    for (const badge of repoBadges(repo)) {
      const node = badge.url ? child(row, 'a', `repo-badge ${badge.tone}`, badge.text) : child(row, 'span', `repo-badge ${badge.tone}`, badge.text);
      if (badge.url) { node.href = badge.url; node.target = '_blank'; node.rel = 'noreferrer'; }
      node.title = badge.title || '';
    }
  }

  function renderWorktreeForm(section, conversation, data, rerender) {
    const form = child(section, 'form', 'repo-worktree-form');
    const label = child(form, 'label', 'form-label', 'Branch in each repository');
    const input = child(form, 'input');
    input.id = `repoBranch-${conversation.id}`;
    label.htmlFor = input.id;
    input.required = true; input.maxLength = 100; input.spellcheck = false; input.autocomplete = 'off';
    input.value = suggestBranch(data.repos);
    input.placeholder = 'feature/login';
    const list = child(form, 'fieldset', 'repo-worktree-repos');
    child(list, 'legend', 'form-label', 'Repositories');
    const boxes = data.repos.filter(repo => !repo.error).map(repo => {
      const option = child(list, 'label', 'repo-worktree-option');
      const box = child(option, 'input');
      box.type = 'checkbox'; box.checked = true; box.value = repo.name;
      child(option, 'span', '', repo.name);
      return box;
    });
    const actions = child(form, 'div', 'repo-worktree-actions');
    const cancel = child(actions, 'button', 'secondary-button', 'Cancel'); cancel.type = 'button';
    const create = child(actions, 'button', 'send-button', 'Create worktrees'); create.type = 'submit';
    cancel.onclick = () => { forms.delete(conversation.id); rerender(); };
    form.onsubmit = async event => {
      event.preventDefault();
      const repos = boxes.filter(box => box.checked).map(box => box.value);
      if (!repos.length) { toast('Choose at least one repository.'); return; }
      create.disabled = true; create.textContent = 'Creating…';
      try {
        const { worktree } = await request(`/api/conversations/${conversation.id}/repos/worktrees`, { method: 'POST', body: JSON.stringify({ branch: input.value.trim(), repos }) });
        forms.delete(conversation.id);
        toast(`Created ${worktree.branch} in ${worktree.repos.length} repositor${worktree.repos.length === 1 ? 'y' : 'ies'}.`, { tone: 'success' });
        await load(conversation.id, conversation.project.path, { fresh: true }).catch(() => {});
        rerender();
      } catch (error) {
        toast(error.message, { tone: 'error' });
        create.disabled = false; create.textContent = 'Create worktrees';
      }
    };
    queueMicrotask(() => input.focus());
  }

  async function removeSet(conversation, set, rerender, force = false) {
    try {
      await request(`/api/conversations/${conversation.id}/repos/worktrees/${set.id}${force ? '?force=1' : ''}`, { method: 'DELETE' });
      toast(`Removed the ${set.branch} worktrees. The branches stay in each repository.`);
    } catch (error) {
      if (!force && /Uncommitted changes/.test(error.message)) {
        confirmAction('Discard uncommitted changes?', `${error.message} Branches and commits are kept.`, false, () => removeSet(conversation, set, rerender, true), { confirmLabel: 'Remove anyway' });
        return;
      }
      toast(error.message, { tone: 'error' });
    }
    await load(conversation.id, conversation.project.path, { fresh: true }).catch(() => {});
    rerender();
  }

  function renderSection(section, conversation, data, busy, rerender) {
    section.replaceChildren();
    if (data.partOf) {
      const note = child(section, 'p', 'project-empty', `Coordinated worktrees on ${data.partOf.branch}. `);
      note.title = data.partOf.path;
    }
    if (!data.multi) { section.hidden = !data.partOf; return; }
    section.hidden = false;
    const head = child(section, 'div', 'repo-section-head');
    child(head, 'strong', '', `${data.repos.length} repositor${data.repos.length === 1 ? 'y' : 'ies'}`);
    const refresh = child(head, 'button', 'secondary-button repo-small-button', 'Refresh'); refresh.type = 'button';
    refresh.onclick = async () => { refresh.disabled = true; try { await load(conversation.id, conversation.project.path, { fresh: true }); } catch (error) { toast(error.message, { tone: 'error' }); } rerender(); };
    const list = child(section, 'ul', 'repo-list');
    for (const repo of data.repos) {
      const item = child(list, 'li', 'repo-row');
      child(item, 'span', 'repo-name', repo.name).title = repo.path;
      renderBadges(item, repo);
      if (openTerminal && !repo.error) {
        const termBtn = child(item, 'button', 'secondary-button repo-small-button', 'Terminal');
        termBtn.type = 'button';
        termBtn.title = `Open terminal in ${repo.name}`;
        termBtn.onclick = () => openTerminal(conversation, { repo: repo.name });
      }
    }
    if (data.truncated) child(section, 'p', 'project-empty', 'Showing the first repositories found. Attach a narrower folder to see the rest.');
    if (data.worktrees?.length) {
      child(section, 'strong', 'repo-subhead', 'Worktree sets');
      const sets = child(section, 'ul', 'repo-list');
      for (const set of data.worktrees) {
        const item = child(sets, 'li', 'repo-row repo-set');
        child(item, 'span', 'repo-name', set.branch).title = `${set.path}\n${set.repos.map(repo => repo.name).join(', ')}`;
        child(item, 'span', 'repo-badge clean', `${set.repos.length} repo${set.repos.length === 1 ? '' : 's'}`);
        const actions = child(item, 'span', 'repo-set-actions');
        const open = child(actions, 'button', 'secondary-button repo-small-button', 'Open chat'); open.type = 'button';
        open.title = 'Start a chat in these worktrees';
        open.onclick = () => createChat({ path: set.path, access: 'auto' });
        const remove = child(actions, 'button', 'secondary-button danger-button repo-small-button', 'Remove'); remove.type = 'button';
        remove.disabled = busy || !canEdit();
        remove.onclick = () => confirmAction(`Remove the ${set.branch} worktrees?`, `Deletes ${set.path}. The ${set.branch} branch and its commits stay in each repository.`, false, () => removeSet(conversation, set, rerender), { confirmLabel: 'Remove' });
      }
    }
    if (forms.has(conversation.id)) renderWorktreeForm(section, conversation, data, rerender);
    else {
      const start = child(section, 'button', 'secondary-button', 'New worktree set…'); start.type = 'button';
      start.disabled = busy || !canEdit();
      start.title = canEdit() ? 'Create one branch in each repository, checked out side by side' : 'Give the folder edit access to create worktrees';
      start.onclick = () => { forms.add(conversation.id); rerender(); };
    }
  }

  // Renders into the project panel; the section fills in when the status arrives.
  function render(panel, conversation, { busy = false } = {}) {
    const project = conversation?.project;
    if (!project?.path || conversation.draft) return;
    const section = child(panel, 'div', 'repo-section');
    section.hidden = true;
    const key = `${conversation.id}\0${project.path}`;
    const rerender = () => { if (section.isConnected) { const value = cache.get(key)?.value; if (value) renderSection(section, conversation, value, busy, rerender); } };
    const cached = cache.get(key)?.value;
    if (cached) renderSection(section, conversation, cached, busy, rerender);
    load(conversation.id, project.path).then(() => rerender(), () => {});
  }

  return { render, invalidate: () => cache.clear() };
}
