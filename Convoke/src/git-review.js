import { canEditProject } from './projects.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, realpath, unlink, lstat, open, copyFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { parsePorcelainStatus } from './git-projects.js';

const exec = promisify(execFile);
export async function git(cwd, args, options = {}) {
  const { stdout } = await exec('git', ['--literal-pathspecs', ...args], { cwd, timeout: 60000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...options });
  return stdout.trimEnd();
}
export async function checkRoot(folder) {
  const top = await realpath(await git(folder, ['rev-parse', '--show-toplevel']));
  if (path.relative(top, await realpath(folder))) throw new Error('Attach the repository root to use Git review actions or worktrees.');
}
export async function projectBase(folder) {
  await checkRoot(folder);
  return git(folder, ['rev-parse', '--verify', 'HEAD']);
}
export async function createCandidate(root, project, base, label) {
  await mkdir(root, { recursive: true });
  const id = randomUUID();
  const folder = path.join(root, id);
  const branch = 'convoke/' + label + '-' + id;
  await git(project.path, ['worktree', 'add', '-b', branch, folder, base]);
  return { id, label, path: folder, branch, base, source: project.path };
}
export async function checkCandidate(tree, project) {
  if (tree.source !== project.path || await git(tree.path, ['branch', '--show-current']) !== tree.branch) throw new Error('This candidate is no longer attached to its original project and branch.');
  const common = async folder => realpath(await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (await common(tree.path) !== await common(project.path)) throw new Error('Candidate repository has changed.');
}

// A private index captures tracked and new files without staging in the candidate.
async function withCandidateIndex(tree, useIndex) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'convoke-review-'));
  try {
    const opts = { env: { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') } };
    const index = await git(tree.path, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    await copyFile(index, opts.env.GIT_INDEX_FILE);
    await git(tree.path, ['add', '-A'], opts);
    return await useIndex(opts, temp);
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function candidatePatch(tree, target = null) {
  return withCandidateIndex(tree, async (opts, temp) => {
    const args = ['diff', '--cached', '--no-ext-diff', '--no-textconv', tree.base];
    const patch = path.join(temp, 'candidate.patch');
    await git(tree.path, [...args, ...(target ? ['--binary'] : []), '--output=' + patch], opts);
    if (!target) {
      const handle = await open(patch);
      try {
        const size = (await handle.stat()).size;
        const buffer = Buffer.alloc(Math.min(size, 256 * 1024));
        await handle.read(buffer, 0, buffer.length, 0);
        if (size <= buffer.length) return buffer.toString('utf8');
        const snapshot = await git(tree.path, ['write-tree'], opts);
        return buffer.toString('utf8') + '\n[Preview truncated. Full diff: git diff ' + tree.base + ' ' + snapshot + ']';
      } finally { await handle.close(); }
    }
    await git(target, ['apply', '--index', '--whitespace=nowarn', patch]);
  });
}

async function recoveryBranch(tree) {
  return withCandidateIndex(tree, async opts => {
    const head = await git(tree.path, ['rev-parse', 'HEAD']);
    const workingTree = await git(tree.path, ['write-tree'], opts);
    const headTree = await git(tree.path, ['rev-parse', head + '^{tree}']);
    let commit = head;
    if (workingTree !== headTree) {
      const env = { ...process.env };
      // A generated recovery commit also needs an identity in fresh clones.
      for (const role of ['AUTHOR', 'COMMITTER']) {
        if (!await git(tree.path, ['var', `GIT_${role}_IDENT`]).catch(() => '')) {
          env[`GIT_${role}_NAME`] ||= 'Convoke';
          env[`GIT_${role}_EMAIL`] ||= 'convoke@localhost';
        }
      }
      commit = await git(tree.path, ['commit-tree', workingTree, '-p', head, '-m', 'Recover Convoke candidate changes'], { env });
    }
    const branch = 'convoke/recovery-' + randomUUID();
    await git(tree.path, ['branch', branch, commit]);
    return branch;
  });
}

export async function runGh(cwd, args) {
  const { stdout } = await exec('gh', args, { cwd, windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' } });
  return stdout.trim();
}

async function stagedMessageContext(cwd) {
  const args = ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv'];
  const summary = await git(cwd, [...args, '--stat']);
  if (!summary) throw new Error('Stage changes before generating a commit message.');
  let patch;
  try { patch = await git(cwd, args, { maxBuffer: 64 * 1024 }); }
  catch (error) {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
    patch = error.stdout || '';
  }
  return summary.slice(0, 4000) + '\n\n' + patch.slice(0, 16000);
}

export async function checkReviewBranch(cwd, branch) {
  if (await git(cwd, ['branch', '--show-current']) !== branch) throw new Error(`Check out ${branch} before sending feedback for this pull request.`);
}

// A worktree started from a pull request pushes its local branch to the PR's head branch.
async function pushPullRequest(cwd, branch, pullRequest) {
  const remote = pullRequest.pushUrl || 'origin';
  try {
    await git(cwd, ['push', remote, 'refs/heads/' + branch + ':refs/heads/' + pullRequest.headRef], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch (error) {
    throw new Error('Could not push to ' + pullRequest.headRef + '. ' + (error.stderr?.trim() || error.message));
  }
}

export async function reviewAction(project, tree, { action, file, message, expectedBranch }, { ghImpl = runGh, generateMessage, onPullRequest, pullRequest = null } = {}) {
  if (!canEditProject(project)) throw new Error('Enable edit access for Git actions.');
  await checkRoot(project.path);
  if (tree) await checkCandidate(tree, project);
  const cwd = tree?.path || project.path;
  if (action === 'merge' && tree) {
    if (await git(project.path, ['status', '--porcelain']) || await git(project.path, ['rev-parse', 'HEAD']) !== tree.base) throw new Error('Applying a candidate requires a clean project at its original base revision. Use Save recovery branch to preserve the candidate for later integration.');
    await candidatePatch(tree, project.path);
  } else if (action === 'recover' && tree) {
    return 'Saved candidate changes on ' + await recoveryBranch(tree) + '.';
  } else if (action === 'stage-all') {
    await git(cwd, ['add', '-A']);
    return 'All changes staged.';
  } else if (action === 'commit' || action === 'commit-push' || action === 'push') {
    const publish = action !== 'commit';
    const branch = publish ? await git(cwd, ['branch', '--show-current']) : null;
    if (publish) {
      if (!branch) throw new Error('Check out a branch before pushing.');
      if (expectedBranch && branch !== expectedBranch) throw new Error('The checked-out branch changed. Refresh the diff before pushing.');
      if (!pullRequest) await git(cwd, ['remote', 'get-url', '--push', 'origin']).catch(() => {
        throw new Error('Configure an origin remote before pushing.');
      });
    }
    if (action !== 'push') {
      if (message != null && typeof message !== 'string') throw new Error('Invalid commit message.');
      const text = message?.trim() ? message : await generateMessage(await stagedMessageContext(cwd));
      await git(cwd, ['commit', '-m', text]);
    }
    if (publish && pullRequest) {
      try { await pushPullRequest(cwd, branch, pullRequest); }
      catch (error) {
        if (action === 'push') throw error;
        throw new Error('Commit saved locally. ' + error.message);
      }
      return (action === 'commit-push' ? 'Committed and pushed to ' : 'Pushed to ') + 'pull request #' + pullRequest.number + ' (' + pullRequest.headRef + ').';
    }
    if (publish) {
      const ref = 'refs/heads/' + branch;
      try {
        await git(cwd, ['push', 'origin', ref + ':' + ref], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      } catch (error) {
        if (action === 'push') throw error;
        throw new Error('Commit saved locally. Push failed. Use Push branch to retry. ' + (error.stderr?.trim() || error.message));
      }
      return (action === 'commit-push' ? 'Committed and pushed ' : 'Pushed ') + branch + ' to origin.';
    }
    return 'Staged changes committed.';
  } else if (action === 'pr') {
    const branch = await git(cwd, ['branch', '--show-current']);
    if (!branch) throw new Error('Check out a branch before opening a PR.');
    if (expectedBranch && branch !== expectedBranch) throw new Error('The checked-out branch changed. Refresh the diff before opening a PR.');
    if (await git(cwd, ['status', '--porcelain'])) throw new Error('Commit or clear pending changes before publishing.');
    if (pullRequest) {
      await pushPullRequest(cwd, branch, pullRequest);
      onPullRequest?.({ url: pullRequest.url, branch, head: pullRequest.headRef, pushUrl: pullRequest.pushUrl });
      return pullRequest.url;
    }
    const gh = args => ghImpl(cwd, args);
    const origin = await git(cwd, ['remote', 'get-url', 'origin']);
    // Resolve the destination and validate GitHub access before publishing any commits.
    const repository = origin.replace(/^git@([^:]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://').replace(/\.git$/, '');
    const repo = JSON.parse(await gh(['repo', 'view', '--json', 'defaultBranchRef,url', '--', repository]));
    const base = repo.defaultBranchRef?.name;
    if (!base) throw new Error('The origin repository needs a default branch.');
    const head = branch === base ? 'convoke/review-' + (await git(cwd, ['rev-parse', '--short', 'HEAD'])) : branch;
    const existing = JSON.parse(await gh(['pr', 'list', '--repo', repo.url, '--head', head, '--base', base, '--json', 'url']));
    await git(cwd, ['push', 'origin', 'refs/heads/' + branch + ':refs/heads/' + head]);
    const url = existing.length ? existing[0].url : await gh(['pr', 'create', '--repo', repo.url, '--title', await git(cwd, ['log', '-1', '--format=%s']), '--body', await git(cwd, ['log', '-1', '--format=%b']), '--head', head, '--base', base]);
    onPullRequest?.({ url, branch, head });
    return url;
  } else {
    const files = parsePorcelainStatus(await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']));
    const entry = files.find(item => item.path === file);
    if (!entry) throw new Error('File status changed. Refresh the diff.');
    const paths = [...(entry.from ? [entry.from] : []), file];
    if (action === 'stage') await git(cwd, ['add', '-A', '--', ...paths]);
    else if (action === 'unstage') await git(cwd, ['reset', '--', ...paths]);
    else if (action === 'revert' && entry.index === '?') {
      const absolute = path.resolve(cwd, file);
      if (path.relative(cwd, await realpath(path.dirname(absolute))).startsWith('..') || (await lstat(absolute)).isDirectory()) throw new Error('Cannot remove this path.');
      await unlink(absolute);
    } else if (action === 'revert' && entry.index === 'A') await git(cwd, ['rm', '-f', '--', file]);
    else if (action === 'revert') await git(cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths]);
    else throw new Error('Unknown Git action.');
  }
}
