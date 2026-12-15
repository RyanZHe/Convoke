import { createHash } from 'node:crypto';
import path from 'node:path';
import { lstat, open, realpath } from 'node:fs/promises';
import { canEditProject } from './projects.js';
import { checkCandidate, checkRoot, createCandidate, git, runGh } from './git-review.js';
import { pullRequestLocation } from './pull-requests.js';

const CONFIG_FILE = 'convoke.json';
const SCRIPT_PHASES = ['setup', 'dev', 'test', 'cleanup'];

async function scriptsAt(folder, commit) {
  let output;
  try {
    output = await git(folder, ['show', commit + ':' + CONFIG_FILE], { maxBuffer: 64 * 1024 });
  } catch (error) {
    if (error.code === 128 && /does not exist|exists on disk, but not in/i.test(error.stderr || '')) return {};
    throw error;
  }
  let config;
  try { config = JSON.parse(output); }
  catch { throw new Error('convoke.json must contain valid JSON.'); }
  const scripts = config?.scripts ?? {};
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) throw new Error('convoke.json scripts must be an object.');
  return Object.fromEntries(SCRIPT_PHASES.filter(phase => Object.hasOwn(scripts, phase)).map(phase => {
    const command = scripts[phase];
    if (typeof command !== 'string' || !command.trim() || command.length > 4000 || command.includes('\0')) {
      throw new Error(`convoke.json scripts.${phase} must be a shell command under 4,000 characters.`);
    }
    return [phase, command.trim()];
  }));
}

// A pull request is named by its number (#12 or 12) or its GitHub URL.
export function pullRequestSelector(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const number = text.match(/^#?([1-9]\d{0,9})$/);
  if (number) return number[1];
  try { return pullRequestLocation(text).url.href; }
  catch { throw new Error('Enter a pull request number or its GitHub URL.'); }
}

// Fetches the PR head into the project's object store and describes where pushes go.
async function resolvePullRequest(project, value, gh) {
  const selector = pullRequestSelector(value);
  let pr;
  try {
    pr = JSON.parse(await gh(project.path, ['pr', 'view', '--json', 'number,url,title,state,headRefName,headRefOid,baseRefName,isCrossRepository,headRepository,headRepositoryOwner', '--', selector]));
  } catch (error) {
    throw new Error('GitHub could not find this pull request for the project. ' + String(error.stderr || error.message || '').trim().slice(0, 300));
  }
  const location = pullRequestLocation(pr.url);
  if (pr.state !== 'OPEN') throw new Error('Pull request #' + pr.number + ' is ' + String(pr.state).toLowerCase() + '.');
  if (!/^[0-9a-f]{40}$/i.test(pr.headRefOid || '') || typeof pr.headRefName !== 'string' || !pr.headRefName || pr.headRefName.startsWith('-')) throw new Error('GitHub returned an incomplete pull request.');
  await git(project.path, ['fetch', '--no-tags', 'origin', 'refs/pull/' + pr.number + '/head'], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).catch(error => {
    throw new Error('Could not fetch pull request #' + pr.number + ' from origin. ' + String(error.stderr || error.message || '').trim().slice(0, 300));
  });
  await git(project.path, ['cat-file', '-e', pr.headRefOid + '^{commit}']).catch(() => {
    throw new Error('Origin does not have the pull request head ' + pr.headRefOid.slice(0, 8) + '. Check that origin is the pull request repository.');
  });
  const owner = pr.headRepositoryOwner?.login;
  const name = pr.headRepository?.name;
  const pushUrl = pr.isCrossRepository && owner && name ? 'https://' + location.url.host + '/' + owner + '/' + name + '.git' : '';
  return {
    number: pr.number, url: location.url.href, title: String(pr.title || '').slice(0, 300),
    headRef: pr.headRefName, headSha: pr.headRefOid, baseRef: pr.baseRefName || '',
    crossRepository: Boolean(pr.isCrossRepository), ...(pushUrl ? { pushUrl } : {}),
  };
}

export async function inspectAskWorkspace(project, requestedRef, { pullRequest, gh = runGh } = {}) {
  if (!project) throw new Error('Attach a local Git repository first.');
  await checkRoot(project.path);
  const refs = await git(project.path, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)', 'refs/heads', 'refs/remotes']);
  const branches = refs.split('\n').filter(Boolean).flatMap(line => {
    const [ref, commit, symbolic] = line.split('\t');
    return symbolic ? [] : [{ ref, commit, label: ref.replace(/^refs\/(heads|remotes)\//, '') }];
  });
  const head = await git(project.path, ['rev-parse', '--verify', 'HEAD']);
  const currentRef = await git(project.path, ['symbolic-ref', '-q', 'HEAD']).catch(() => '');
  const defaultRef = currentRef || 'HEAD';
  const listed = [...branches, { ref: 'HEAD', commit: head, label: 'Current commit' }];
  if (pullRequest !== undefined && pullRequest !== null && pullRequest !== '') {
    const pr = await resolvePullRequest(project, pullRequest, gh);
    const scripts = await scriptsAt(project.path, pr.headSha);
    return {
      branches: listed, ref: defaultRef, commit: pr.headSha, scripts, pullRequest: pr,
      fingerprint: createHash('sha256').update(JSON.stringify(['pr', pr.url, pr.headSha, pr.headRef, scripts])).digest('hex'),
    };
  }
  const ref = requestedRef ?? defaultRef;
  const commit = ref === 'HEAD' ? head : branches.find(branch => branch.ref === ref)?.commit;
  if (!commit) throw new Error('Choose a listed base branch.');
  const scripts = await scriptsAt(project.path, commit);
  return {
    branches: listed,
    ref, commit, scripts,
    fingerprint: createHash('sha256').update(JSON.stringify([ref, commit, scripts])).digest('hex'),
  };
}

export async function createAskWorkspace(root, project, selection, { gh = runGh } = {}) {
  if (!canEditProject(project)) throw new Error('Enable project edits to create a worktree.');
  const fromPullRequest = selection && typeof selection === 'object' && typeof selection.pullRequest === 'string' && selection.pullRequest.trim();
  if (!selection || typeof selection !== 'object' || (!fromPullRequest && typeof selection.ref !== 'string')) throw new Error('Choose a base branch or pull request.');
  const info = await inspectAskWorkspace(project, fromPullRequest ? undefined : selection.ref, { pullRequest: fromPullRequest || undefined, gh });
  if (selection.fingerprint !== info.fingerprint) throw new Error(fromPullRequest ? 'The pull request or its actions changed. Review the workspace options again.' : 'The base branch or its actions changed. Review the workspace options again.');
  const tree = await createCandidate(root, project, info.commit, 'ask');
  return {
    ...tree, baseRef: info.pullRequest ? 'refs/pull/' + info.pullRequest.number + '/head' : info.ref, scripts: info.scripts,
    ...(info.pullRequest ? { pullRequest: info.pullRequest } : {}),
    enabledScripts: selection.enableScripts === true,
    ...(selection.enableScripts === true && info.scripts.setup ? { setupStatus: 'pending' } : {}),
  };
}

export async function validateAskWorkspace(room) {
  const tree = room.askWorkspace;
  if (!tree || room.project?.path !== tree.path) throw new Error('This Ask worktree is unavailable.');
  await checkCandidate(tree, { path: tree.source });
  return tree;
}

const within = (root, file) => {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

export async function listWorkspaceFiles(folder) {
  const output = await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const files = [...new Set(output.split('\0').filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { files: files.slice(0, 5000), truncated: files.length > 5000 };
}

export async function readWorkspaceFile(folder, requested) {
  if (typeof requested !== 'string' || !requested || path.isAbsolute(requested) ||
      requested.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')) {
    throw new Error('Choose a file in the workspace.');
  }
  const tracked = await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', requested]);
  if (!tracked.split('\0').includes(requested)) throw new Error('This file is unavailable in the workspace.');
  const root = await realpath(folder);
  const requestedPath = path.resolve(root, requested);
  const file = await realpath(requestedPath);
  if (!within(root, file) || path.relative(requestedPath, file) || !(await lstat(file)).isFile()) throw new Error('Only regular workspace files can be previewed.');
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error('Only regular text files up to 256 KB can be previewed.');
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0) || bytesRead > 256 * 1024) throw new Error('Only text files up to 256 KB can be previewed.');
    return { path: requested, content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } finally { await handle.close(); }
}
