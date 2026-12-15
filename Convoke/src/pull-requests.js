import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

const MAX_FEEDBACK = 12000;
export const FAILED_CHECK_STATES = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'CANCELLED', 'STALE', 'ERROR']);
const FAILED = FAILED_CHECK_STATES;
export const PENDING_CHECK_STATES = new Set(['PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING', 'REQUESTED']);
export const MERGE_METHODS = ['squash', 'merge', 'rebase'];

export function pullRequestLocation(value) {
  const url = typeof value === 'string' && URL.parse(value);
  const match = url?.pathname?.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)\/?$/);
  if (!match || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) throw new Error('GitHub did not return a valid pull request URL.');
  const [, owner, repo, number] = match;
  return { url, repository: url.host + '/' + owner + '/' + repo, apiBase: 'repos/' + owner + '/' + repo, number };
}

export function rememberPullRequest(room, { url, branch, head, pushUrl }, projectPath, candidateId = null) {
  const location = pullRequestLocation(url);
  room.pullRequests ??= [];
  const existing = room.pullRequests.find(item => item.url === location.url.href && item.projectPath === projectPath && item.candidateId === candidateId);
  const linked = { id: existing?.id || randomUUID(), url: location.url.href, branch, head, projectPath, candidateId, linkedAt: existing?.linkedAt || new Date().toISOString(), ...(pushUrl ? { pushUrl } : {}), ...(existing?.watch ? { watch: existing.watch } : {}) };
  if (existing) Object.assign(existing, linked);
  else room.pullRequests.push(linked);
  return linked;
}

function feedback(value) {
  const text = typeof value === 'string' ? stripVTControlCharacters(value).trim() : '';
  return text.length <= MAX_FEEDBACK ? text : '[Earlier text omitted]\n' + text.slice(-MAX_FEEDBACK);
}

function httpsLink(value) {
  const url = typeof value === 'string' && URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password ? url.href : '';
}

function actionsJobId(link, location) {
  const url = link && URL.parse(link);
  if (url?.host !== location.url.host) return null;
  const match = url.pathname.match(/^(\/[\w.-]+\/[\w.-]+)\/actions\/runs\/[1-9]\d*\/job\/([1-9]\d*)\/?$/);
  if (!match || match[1].toLowerCase() !== location.url.pathname.split('/pull/')[0].toLowerCase()) return null;
  return match[2];
}

function normalizeCheck(check, location) {
  const url = httpsLink(check.detailsUrl || check.targetUrl);
  const state = check.conclusion || check.status || check.state || 'UNKNOWN';
  return {
    name: (check.name || check.context || 'Check').slice(0, 300), workflow: (check.workflowName || '').slice(0, 200),
    state, canReadLog: FAILED.has(state) && Boolean(actionsJobId(url, location)), url,
  };
}

function reviewFeedback(item, kind) {
  return {
    kind, author: (item.author?.login || item.user?.login || 'Unknown reviewer').slice(0, 100),
    state: item.state || '', date: item.submittedAt || item.createdAt || item.created_at || '',
    body: feedback(item.body), url: httpsLink(item.url || item.html_url),
    path: typeof item.path === 'string' ? item.path.slice(0, 1024) : '',
    line: item.line || item.original_line || null,
    commit: item.commit_id || '',
  };
}

export function createPullRequestReader(runGh) {
  const snapshots = new Map();
  async function loadStatus(location) {
    const github = args => runGh(undefined, args);
    const result = await Promise.allSettled([
      github(['pr', 'view', location.number, '--repo', location.repository, '--json', 'title,state,isDraft,headRefOid,headRefName,baseRefName,isCrossRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,reviews,comments']),
      github(['api', '--hostname', location.url.host, location.apiBase + '/pulls/' + location.number + '/comments?per_page=50&sort=created&direction=desc']),
    ]);
    if (result[0].status === 'rejected') throw result[0].reason;
    const pr = JSON.parse(result[0].value);
    const inline = result[1].status === 'fulfilled' ? JSON.parse(result[1].value) : [];
    return {
      number: location.number, title: pr.title, prState: pr.isDraft && pr.state === 'OPEN' ? 'DRAFT' : pr.state,
      headSha: pr.headRefOid, reviewDecision: pr.reviewDecision,
      headRef: pr.headRefName || '', baseRef: pr.baseRefName || '', mergeable: pr.mergeable || '', mergeState: pr.mergeStateStatus || '', crossRepository: Boolean(pr.isCrossRepository),
      checks: (pr.statusCheckRollup || []).map(check => normalizeCheck(check, location)),
      feedback: [
        ...(pr.reviews || []).slice(-50).map(item => reviewFeedback(item, 'Review')),
        ...(pr.comments || []).slice(-50).map(item => reviewFeedback(item, 'Conversation comment')),
        ...inline.map(item => reviewFeedback(item, 'Inline comment')),
      ].sort((a, b) => b.date.localeCompare(a.date)),
      inlineUnavailable: result[1].status === 'rejected', refreshedAt: new Date().toISOString(),
    };
  }

  async function status(link, { fresh = false } = {}) {
    const now = Date.now();
    for (const [url, entry] of snapshots) if (entry.expires <= now) snapshots.delete(url);
    if (fresh && snapshots.get(link.url)?.expires !== Infinity) snapshots.delete(link.url);
    if (!snapshots.has(link.url)) {
      const entry = { expires: Infinity, pending: loadStatus(pullRequestLocation(link.url)) };
      snapshots.set(link.url, entry);
      entry.pending.then(() => { entry.expires = Date.now() + 10000; }, () => snapshots.delete(link.url));
    }
    return snapshots.get(link.url).pending;
  }

  async function log(link, { url, headSha }) {
    const location = pullRequestLocation(link.url);
    const snapshot = await status(link);
    const check = snapshot.checks.find(item => item.canReadLog && item.url === url);
    if (!check || snapshot.headSha !== headSha) throw new Error('This check changed. Refresh the pull request before loading logs.');
    const job = actionsJobId(check.url, location);
    let output;
    try {
      output = await runGh(undefined, ['run', 'view', '--job', job, '--repo', location.repository, '--log-failed']);
    } catch (error) {
      if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || !error.stdout) throw error;
      output = error.stdout + '\n[Log exceeded the download limit]';
    }
    const excerpt = feedback(output);
    if (!excerpt) throw new Error('GitHub returned no failed steps for this job. Open the check to see its details.');
    return { excerpt, check };
  }

  // Merges only the commit you reviewed: GitHub refuses if the branch moved since.
  async function merge(link, { method, headSha, deleteBranch = false } = {}) {
    if (!MERGE_METHODS.includes(method)) throw new Error('Choose squash, merge, or rebase.');
    if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/i.test(headSha)) throw new Error('Refresh the pull request before merging.');
    const location = pullRequestLocation(link.url);
    const snapshot = await status(link, { fresh: true });
    if (snapshot.headSha !== headSha) throw new Error('The pull request changed. Review the new commit before merging.');
    if (snapshot.prState !== 'OPEN') throw new Error(snapshot.prState === 'DRAFT' ? 'Mark the draft ready for review before merging.' : 'This pull request is ' + snapshot.prState.toLowerCase() + '.');
    await runGh(undefined, ['pr', 'merge', location.number, '--repo', location.repository, '--' + method, '--match-head-commit', headSha]);
    snapshots.delete(link.url);
    let branchDeleted = false;
    // Only a branch in the same repository is removed; a fork's branch belongs to its owner.
    if (deleteBranch && snapshot.headRef && !snapshot.crossRepository && snapshot.headRef !== snapshot.baseRef) {
      try {
        await runGh(undefined, ['api', '--hostname', location.url.host, '-X', 'DELETE', location.apiBase + '/git/refs/heads/' + snapshot.headRef.split('/').map(encodeURIComponent).join('/')]);
        branchDeleted = true;
      } catch {}
    }
    return { ...await status(link, { fresh: true }), branchDeleted };
  }

  async function ready(link) {
    const location = pullRequestLocation(link.url);
    await runGh(undefined, ['pr', 'ready', location.number, '--repo', location.repository]);
    snapshots.delete(link.url);
    return status(link, { fresh: true });
  }

  return { status, log, merge, ready };
}
