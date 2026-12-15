import { git } from './git-review.js';
import { FAILED_CHECK_STATES, PENDING_CHECK_STATES } from './pull-requests.js';

const SEARCH_FIELDS = 'number,title,url,repository,author,updatedAt,isDraft';
const SEARCH_LIMIT = '30';

// owner/name for a GitHub remote URL (HTTPS, SSH, or scp-style), lowercased for matching.
export function remoteRepository(remote) {
  const text = String(remote || '').trim();
  const match = text.match(/^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/\s]+@)([^/:]+)[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  return match ? { host: match[1].toLowerCase().replace(/:\d+$/, ''), slug: (match[2] + '/' + match[3]).toLowerCase() } : null;
}

// Local repositories behind your conversations: the checkout a worktree came from, or the attached folder.
export function localRepositoryRoots(conversations) {
  const roots = new Map();
  for (const room of conversations) {
    if (room.remote) continue;
    const root = room.askWorkspace?.source || room.project?.path;
    if (!root || String(root).startsWith('\\\\wsl')) continue;
    const access = room.project?.access;
    // Prefer the most capable access any conversation has for the repository.
    const rank = value => ({ read: 0, ask: 1, auto: 2, edit: 3, 'approve-all': 3 })[value || 'auto'] ?? 0;
    if (!roots.has(root) || rank(access) > rank(roots.get(root).access)) roots.set(root, { path: root, access: access || 'auto' });
  }
  return [...roots.values()];
}

function searchItem(item, projects) {
  const slug = String(item.repository?.nameWithOwner || '').toLowerCase();
  const project = projects.get(slug) || null;
  return {
    number: item.number, title: String(item.title || '').slice(0, 300), url: item.url,
    repository: item.repository?.nameWithOwner || '', author: item.author?.login || '',
    updatedAt: item.updatedAt || '', draft: Boolean(item.isDraft), project,
  };
}

export function createPullRequestQueue({ gh, reader, conversations, now = () => Date.now() }) {
  let cache = null;
  async function projectsByRepository() {
    const found = new Map();
    await Promise.all(localRepositoryRoots(conversations()).map(async project => {
      const origin = remoteRepository(await git(project.path, ['remote', 'get-url', 'origin']).catch(() => ''));
      if (origin && !found.has(origin.slug)) found.set(origin.slug, project);
    }));
    return found;
  }

  async function search(filter) {
    return JSON.parse(await gh(undefined, ['search', 'prs', filter, '--state=open', '--limit', SEARCH_LIMIT, '--json', SEARCH_FIELDS]));
  }

  async function linked() {
    const links = conversations()
      .filter(room => !room.archivedAt)
      .flatMap(room => (room.pullRequests || []).map(link => ({ room, link })))
      .slice(-40);
    return Promise.all(links.map(async ({ room, link }) => {
      const base = { conversationId: room.id, conversationTitle: room.title, linkId: link.id, url: link.url, head: link.head, watch: link.watch ? { enabled: Boolean(link.watch.enabled), status: link.watch.status, note: link.watch.note || '' } : null };
      try {
        const status = await reader.status(link);
        const failing = status.checks.filter(check => FAILED_CHECK_STATES.has(check.state)).length;
        const pending = status.checks.filter(check => PENDING_CHECK_STATES.has(check.state)).length;
        return { ...base, number: status.number, title: status.title, prState: status.prState, reviewDecision: status.reviewDecision || '', mergeable: status.mergeable, checks: { total: status.checks.length, failing, pending } };
      } catch (error) {
        return { ...base, error: String(error.message || error).slice(0, 300) };
      }
    }));
  }

  async function load({ fresh = false } = {}) {
    if (!fresh && cache && cache.expires > now()) return cache.value;
    const pending = (async () => {
      const [items, projects, requested, authored] = await Promise.all([
        linked(), projectsByRepository(),
        search('--review-requested=@me').then(value => ({ value }), error => ({ error })),
        search('--author=@me').then(value => ({ value }), error => ({ error })),
      ]);
      const error = requested.error || authored.error;
      return {
        linked: items,
        reviewRequested: (requested.value || []).map(item => searchItem(item, projects)),
        authored: (authored.value || []).map(item => searchItem(item, projects)),
        ...(error ? { searchError: 'GitHub search is unavailable. Sign in with gh auth login to see review requests. ' + String(error.stderr || error.message || '').trim().slice(0, 200) } : {}),
        refreshedAt: new Date(now()).toISOString(),
      };
    })();
    cache = { expires: Infinity, value: pending };
    try {
      await pending;
      cache.expires = now() + 30_000;
    } catch (error) { cache = null; throw error; }
    return pending;
  }

  return { load };
}
