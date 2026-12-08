// Multi-repo folders: a project folder that is not itself a Git repository but holds several (a web
// app, an API, shared infrastructure). Convoke shows each child repository's branch, sync state,
// changes, and open pull request, and creates coordinated worktrees: one branch with the same name in
// every selected repository, laid out side by side so the set can be attached as its own folder.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_CHILD_REPOS = 24;
export const MAX_REPO_WORKTREE_SETS = 50;
const SEARCH_DEPTH = 2;
// Folders that hold dependencies or build output, never repositories a person works in.
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'out', 'venv', '__pycache__', 'bower_components']);
const STATUS_TIMEOUT_MS = 15000;
const PR_CACHE_MS = 60000;

async function isRepoRoot(folder, fsImpl) {
  try { await fsImpl.lstat(path.join(folder, '.git')); return true; } catch { return false; }
}

// Child repositories up to two levels down, by their path relative to the folder ("web",
// "services/api"). A folder that is itself a repository is not a multi-repo folder.
export async function discoverChildRepos(folder, { fsImpl = fs.promises } = {}) {
  if (await isRepoRoot(folder, fsImpl)) return { root: true, repos: [] };
  const repos = [];
  let truncated = false;
  async function walk(relative, depth) {
    let entries;
    try { entries = await fsImpl.readdir(path.join(folder, relative), { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      // Symbolic links are skipped so a link cannot pull a repository from elsewhere into the set.
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name.toLowerCase())) continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (await isRepoRoot(path.join(folder, ...child.split('/')), fsImpl)) {
        if (repos.length >= MAX_CHILD_REPOS) { truncated = true; return; }
        repos.push({ name: child, path: path.join(folder, ...child.split('/')) });
      } else if (depth < SEARCH_DEPTH) {
        await walk(child, depth + 1);
      }
    }
  }
  await walk('', 1);
  return { root: false, repos, truncated };
}

// `git status --porcelain=v2 --branch` in one call: branch, upstream, ahead/behind, and changes.
export function parseBranchStatus(output) {
  const status = { branch: null, detached: false, upstream: null, ahead: 0, behind: 0, changed: 0, untracked: 0, conflicted: 0 };
  for (const line of String(output || '').split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const head = line.slice(14).trim();
      status.detached = head === '(detached)';
      status.branch = status.detached ? null : head;
    } else if (line.startsWith('# branch.upstream ')) status.upstream = line.slice(18).trim();
    else if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(line);
      if (match) { status.ahead = Number(match[1]); status.behind = Number(match[2]); }
    } else if (line.startsWith('? ')) status.untracked += 1;
    else if (line.startsWith('u ')) { status.conflicted += 1; status.changed += 1; }
    else if (line.startsWith('1 ') || line.startsWith('2 ')) status.changed += 1;
  }
  return status;
}

export async function repoStatus(repoPath, { execFileImpl = execFileAsync } = {}) {
  const { stdout } = await execFileImpl('git', ['-C', repoPath, 'status', '--porcelain=v2', '--branch'], { windowsHide: true, timeout: STATUS_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return parseBranchStatus(stdout);
}

// The open pull request for a branch, read with the signed-in GitHub CLI. Repositories that are not
// on GitHub, or a missing `gh`, show no badge rather than an error.
export function createPullRequestBadges(runGh, { now = Date.now } = {}) {
  const cache = new Map();
  return async function badge(repoPath, branch) {
    if (!branch || typeof branch !== 'string' || branch.startsWith('-')) return null;
    const key = `${repoPath}\0${branch}`;
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value;
    let value = null;
    try {
      const pr = JSON.parse(await runGh(repoPath, ['pr', 'view', '--json', 'number,state,isDraft,url,title', '--', branch]));
      if (Number.isInteger(pr?.number)) value = { number: pr.number, state: pr.isDraft && pr.state === 'OPEN' ? 'DRAFT' : pr.state, url: /^https:\/\//.test(pr.url) ? pr.url : null, title: String(pr.title || '').slice(0, 200) };
    } catch { value = null; }
    if (cache.size > 200) cache.clear();
    cache.set(key, { value, expires: now() + PR_CACHE_MS });
    return value;
  };
}

export async function multiRepoStatus(folder, { fsImpl, execFileImpl = execFileAsync, pullRequestBadge = null } = {}) {
  const found = await discoverChildRepos(folder, { fsImpl });
  if (found.root || !found.repos.length) return { multi: false, repos: [] };
  const repos = await Promise.all(found.repos.map(async repo => {
    try {
      const status = await repoStatus(repo.path, { execFileImpl });
      const pullRequest = pullRequestBadge ? await pullRequestBadge(repo.path, status.branch) : null;
      return { ...repo, ...status, pullRequest };
    } catch (error) {
      return { ...repo, error: String(error.stderr || error.message || 'Git could not read this repository.').trim().split('\n')[0].slice(0, 300) };
    }
  }));
  return { multi: true, repos, truncated: Boolean(found.truncated) };
}

// Same rules Git applies to branch names, checked before any repository is touched.
export function validWorktreeBranch(name) {
  const branch = typeof name === 'string' ? name.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branch)) return null;
  if (branch.includes('..') || branch.includes('//') || branch.endsWith('/') || branch.endsWith('.') || branch.endsWith('.lock') || branch.split('/').some(part => part.startsWith('.') || part.endsWith('.lock'))) return null;
  return branch;
}

function setSlug(branch) {
  return branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'worktrees';
}

// One branch in each selected repository, checked out side by side under one folder. If any
// repository refuses (the branch exists, a hook fails), the ones already created are removed again.
export async function createRepoWorktrees({ folder, root, branch, repos, execFileImpl = execFileAsync, fsImpl = fs.promises, now = () => new Date() }) {
  const name = validWorktreeBranch(branch);
  if (!name) throw new Error('Enter a branch name such as feature/login, with letters, numbers, ".", "_", "-", or "/".');
  const found = await discoverChildRepos(folder, { fsImpl });
  if (found.root || !found.repos.length) throw new Error('This folder has no child Git repositories.');
  const wanted = Array.isArray(repos) && repos.length ? repos : found.repos.map(repo => repo.name);
  const selected = found.repos.filter(repo => wanted.includes(repo.name));
  if (!selected.length || selected.length !== new Set(wanted).size) throw new Error('Choose repositories from this folder.');
  const id = `rwt_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const setPath = path.join(root, `${setSlug(name)}-${id.slice(4, 10)}`);
  const git = (cwd, args) => execFileImpl('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  const created = [];
  try {
    await fsImpl.mkdir(setPath, { recursive: true });
    for (const repo of selected) {
      const target = path.join(setPath, ...repo.name.split('/'));
      await fsImpl.mkdir(path.dirname(target), { recursive: true });
      const { stdout: base } = await git(repo.path, ['rev-parse', '--verify', 'HEAD']).catch(() => { throw new Error(`${repo.name} has no commits yet.`); });
      try { await git(repo.path, ['worktree', 'add', '-b', name, target, 'HEAD']); }
      catch (error) { throw new Error(`${repo.name}: ${String(error.stderr || error.message).trim().split('\n').pop().replace(/^fatal: /, '')}`); }
      created.push({ name: repo.name, path: target, source: repo.path, base: String(base).trim() });
    }
  } catch (error) {
    for (const repo of created.reverse()) {
      await git(repo.source, ['worktree', 'remove', '--force', repo.path]).catch(() => {});
      await git(repo.source, ['branch', '-D', name]).catch(() => {});
    }
    await fsImpl.rm(setPath, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return { id, source: folder, branch: name, path: setPath, repos: created, createdAt: now().toISOString() };
}

// Removes each worktree but keeps its branch, so committed work stays in the source repository.
// A worktree with uncommitted changes is kept unless `force` is set.
export async function removeRepoWorktrees(set, { force = false, root = null, execFileImpl = execFileAsync, fsImpl = fs.promises } = {}) {
  if (root) {
    const resolvedRoot = path.resolve(root);
    const resolvedSet = path.resolve(set.path);
    const rel = path.relative(resolvedRoot, resolvedSet);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Worktree set path is outside the managed worktrees directory.');
    }
  }
  const git = (cwd, args) => execFileImpl('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  if (!force) {
    const dirty = [];
    for (const repo of set.repos) {
      const status = await repoStatus(repo.path, { execFileImpl }).catch(() => null);
      if (status && (status.changed || status.untracked)) dirty.push(repo.name);
    }
    if (dirty.length) {
      const error = new Error(`Uncommitted changes in ${dirty.join(', ')}. Commit them, or remove the worktrees anyway to discard them.`);
      error.status = 409;
      error.dirty = dirty;
      throw error;
    }
  }
  for (const repo of set.repos) {
    await git(repo.source, ['worktree', 'remove', ...(force ? ['--force'] : []), repo.path]).catch(async () => {
      // Already deleted by hand: prune the stale entry instead.
      await git(repo.source, ['worktree', 'prune']).catch(() => {});
    });
  }
  await fsImpl.rm(set.path, { recursive: true, force: true }).catch(() => {});
}

export function migrateRepoWorktrees(data) {
  data.repoWorktrees = (Array.isArray(data.repoWorktrees) ? data.repoWorktrees : [])
    .filter(set => set && typeof set.id === 'string' && typeof set.source === 'string' && typeof set.path === 'string' && Array.isArray(set.repos))
    .slice(-MAX_REPO_WORKTREE_SETS);
  return data.repoWorktrees;
}

export function publicRepoWorktrees(data) {
  return (data.repoWorktrees || []).map(set => ({ id: set.id, source: set.source, branch: set.branch, path: set.path, repos: set.repos.map(repo => ({ name: repo.name, path: repo.path })), createdAt: set.createdAt }));
}

const MAX_MULTI_DIFF_BYTES = 1024 * 1024;

// Prefixes unified diff paths with `<repoName>/` so a multi-repo diff viewer can show changes across
// sibling repositories in one unified diff without path collisions.
export function prefixRepoDiff(diffText, repoName) {
  if (!diffText) return '';
  const prefix = `${repoName}/`;
  return String(diffText)
    .split('\n')
    .map(line => {
      if (line.startsWith('diff --git a/')) {
        return line.replace(/^diff --git a\/(.+?) b\/(.+)$/, `diff --git a/${prefix}$1 b/${prefix}$2`);
      }
      if (line.startsWith('--- a/')) return `--- a/${prefix}${line.slice(6)}`;
      if (line.startsWith('+++ b/')) return `+++ b/${prefix}${line.slice(6)}`;
      if (line.startsWith('rename from ')) return `rename from ${prefix}${line.slice(12)}`;
      if (line.startsWith('rename to ')) return `rename to ${prefix}${line.slice(10)}`;
      return line;
    })
    .join('\n');
}

// Aggregates working-tree diffs across all child repositories in a multi-repo folder (or one child
// when `repoName` is supplied), returning the same shape as `readGitDiff` plus per-repo metadata.
export async function readMultiRepoDiff(folder, { readGitDiffImpl, fsImpl = fs.promises, repoName = null } = {}) {
  const found = await discoverChildRepos(folder, { fsImpl });
  if (found.root || !found.repos.length) return { repo: false };
  const targets = repoName
    ? found.repos.filter(item => item.name === repoName)
    : found.repos;
  if (repoName && !targets.length) throw Object.assign(new Error('Repository not found in this folder.'), { status: 404 });

  const files = [];
  const diffs = [];
  const repos = [];
  let diffBytes = 0;
  let truncated = Boolean(found.truncated);

  const results = await Promise.all(targets.map(async repo => {
    try {
      const res = await readGitDiffImpl(repo.path);
      return { repo, res };
    } catch (error) {
      return { repo, error: String(error?.message || 'Could not read repository diff.').slice(0, 200) };
    }
  }));

  for (const { repo, res, error } of results) {
    if (error || !res?.repo) {
      repos.push({ name: repo.name, branch: null, files: 0, ...(error ? { error } : {}) });
      continue;
    }
    repos.push({ name: repo.name, branch: res.branch || null, files: (res.files || []).length, truncated: Boolean(res.truncated) });
    if (res.truncated) truncated = true;
    for (const file of res.files || []) {
      files.push({
        ...file,
        repo: repo.name,
        path: `${repo.name}/${file.path}`,
        ...(file.from ? { from: `${repo.name}/${file.from}` } : {}),
      });
    }
    if (res.diff && diffBytes < MAX_MULTI_DIFF_BYTES) {
      const prefixed = prefixRepoDiff(res.diff, repo.name);
      const remaining = MAX_MULTI_DIFF_BYTES - diffBytes;
      if (prefixed.length > remaining) {
        diffs.push(prefixed.slice(0, remaining));
        diffBytes = MAX_MULTI_DIFF_BYTES;
        truncated = true;
      } else {
        diffs.push(prefixed);
        diffBytes += prefixed.length;
      }
    } else if (res.diff) {
      truncated = true;
    }
  }

  const branchLabel = repoName && repos[0]?.branch
    ? `${repoName} (${repos[0].branch})`
    : `${repos.length} repositor${repos.length === 1 ? 'y' : 'ies'}`;
  return {
    repo: true,
    multi: true,
    root: folder,
    branch: branchLabel,
    repos,
    files,
    diff: diffs.join(diffs.length > 1 ? '\n' : ''),
    truncated,
  };
}
