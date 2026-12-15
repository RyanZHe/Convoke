import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { runRemote, shellQuote, validateRemotePath } from './remote-machines.js';

// Moving a chat's work to another machine: the remote clones the repository from origin, then gets
// the commits origin does not have (as a Git bundle) and the uncommitted changes (as a binary patch),
// so it ends on the same branch with the same files. The local copy is left as it was.
const exec = promisify(execFile);
const MAX_BUNDLE = 64 * 1024 * 1024;
const MAX_PATCH = 32 * 1024 * 1024;
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[\w./-]{1,200}$/;

async function git(cwd, args, options = {}) {
  const { stdout } = await exec('git', args, { cwd, timeout: 120000, windowsHide: true, maxBuffer: MAX_PATCH + 1024 * 1024, encoding: 'buffer', ...options });
  return stdout;
}

// A remote URL the other machine can clone itself. Local paths and file URLs only exist here.
export function cloneableOrigin(url) {
  const value = String(url || '').trim();
  if (!value || value.length > 1000 || /[\r\n\0]/.test(value)) return null;
  if (/^(https?|ssh|git):\/\//i.test(value)) return URL.parse(value) ? value : null;
  return /^[\w.-]+@[\w.-]+:[^\s]+$/.test(value) ? value : null;
}

// What the move will carry, read from the local repository without changing it.
export async function prepareMove(cwd, { gitImpl = git } = {}) {
  const read = async args => (await gitImpl(cwd, args)).toString('utf8').trim();
  let originUrl;
  try { originUrl = await read(['remote', 'get-url', 'origin']); }
  catch { throw new Error('This repository has no origin remote. Push it somewhere the other machine can clone, then try again.'); }
  const origin = cloneableOrigin(originUrl);
  if (!origin) throw new Error('The origin remote is a local path. Use a remote the other machine can clone, such as GitHub.');
  const head = await read(['rev-parse', '--verify', 'HEAD']);
  const branch = await read(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
  const ahead = Number(await read(['rev-list', '--count', 'HEAD', '--not', '--remotes=origin'])) || 0;
  let bundle = null;
  const temp = await mkdtemp(path.join(os.tmpdir(), 'convoke-move-'));
  try {
    if (ahead > 0) {
      const file = path.join(temp, 'move.bundle');
      await gitImpl(cwd, ['bundle', 'create', file, 'HEAD', '--not', '--remotes=origin']);
      bundle = await readFile(file);
      if (bundle.length > MAX_BUNDLE) throw new Error('The unpushed commits are larger than 64 MB. Push them first, then move the chat.');
    }
    // A private index shows tracked edits and new files together, without staging anything here.
    const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') };
    const index = (await gitImpl(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).toString('utf8').trim();
    await copyFile(index, env.GIT_INDEX_FILE).catch(() => {});
    await gitImpl(cwd, ['add', '-A'], { env });
    const patch = await gitImpl(cwd, ['diff', '--cached', '--binary', '--full-index', 'HEAD'], { env });
    if (patch.length > MAX_PATCH) throw new Error('The uncommitted changes are larger than 32 MB. Commit or remove large files first.');
    const files = (await gitImpl(cwd, ['diff', '--cached', '--name-only', 'HEAD'], { env })).toString('utf8').split('\n').filter(Boolean).length;
    return { origin, head, branch: BRANCH.test(branch) ? branch : '', ahead, bundle, patch: patch.length ? patch : null, files };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

// The target folder as a shell word: home-relative paths expand on the remote.
export function remotePathWord(folder) {
  if (folder === '~') return '"$HOME"';
  if (folder.startsWith('~/')) return `"$HOME"/${shellQuote(folder.slice(2))}`;
  return shellQuote(folder);
}

// Runs on the remote after the bundle and patch are uploaded to `dir`. Exit codes 3–5 are refusals.
export function moveScript({ folder, origin, head, branch, dir, bundle, patch }) {
  const target = remotePathWord(folder);
  const quoted = shellQuote(dir);
  return [
    'set -e',
    `dir=${quoted}`,
    `trap 'rm -rf "$dir"' EXIT`,
    `target=${target}`,
    'command -v git >/dev/null 2>&1 || { echo "Git is not installed on that machine." >&2; exit 5; }',
    'if [ -e "$target/.git" ]; then',
    '  cd "$target"',
    `  [ "$(git remote get-url origin 2>/dev/null)" = ${shellQuote(origin)} ] || { echo "That folder is a different repository." >&2; exit 3; }`,
    '  [ -z "$(git status --porcelain)" ] || { echo "That folder has uncommitted changes." >&2; exit 4; }',
    '  git fetch --quiet origin',
    'elif [ -e "$target" ] && [ -n "$(ls -A "$target" 2>/dev/null)" ]; then',
    '  echo "That folder is not empty and is not this repository." >&2; exit 3',
    'else',
    '  mkdir -p "$(dirname "$target")"',
    `  git clone --quiet ${shellQuote(origin)} "$target"`,
    '  cd "$target"',
    'fi',
    ...(bundle ? ['git fetch --quiet "$dir/move.bundle" HEAD'] : []),
    `git cat-file -e ${shellQuote(head + '^{commit}')} 2>/dev/null || { echo "The machine could not get commit ${head.slice(0, 12)}. Push it, or check that the machine can fetch from origin." >&2; exit 4; }`,
    branch ? `git checkout --quiet -B ${shellQuote(branch)} ${shellQuote(head)}` : `git checkout --quiet --detach ${shellQuote(head)}`,
    ...(patch ? ['git apply --whitespace=nowarn "$dir/move.patch"'] : []),
    'pwd',
  ].join('\n');
}

export async function moveToMachine({ cwd, machine, folder, env, runImpl, gitImpl, onProgress = () => {} }) {
  const target = validateRemotePath(folder);
  onProgress('Reading the repository…');
  const plan = await prepareMove(cwd, gitImpl ? { gitImpl } : {});
  const remote = (script, options = {}) => runRemote(machine, script, { env, runImpl, timeoutMs: 120000, ...options });
  const made = await remote('mktemp -d 2>/dev/null || mktemp -d -t convoke-move', { timeoutMs: 30000 });
  const dir = String(made.stdout || '').trim().split('\n').at(-1);
  if (made.code !== 0 || !dir.startsWith('/')) throw new Error(String(made.stderr || 'Could not prepare the remote machine.').trim().slice(0, 300));
  const upload = async (name, data) => {
    const result = await remote(`cat > ${shellQuote(dir + '/' + name)}`, { input: data, timeoutMs: 600000 });
    if (result.code !== 0) throw new Error(`Could not upload the ${name === 'move.bundle' ? 'commits' : 'changes'}: ${String(result.stderr || '').trim().slice(0, 300)}`);
  };
  try {
    onProgress('Uploading…');
    if (plan.bundle) await upload('move.bundle', plan.bundle);
    if (plan.patch) await upload('move.patch', plan.patch);
    onProgress('Setting up the folder on the machine…');
    const result = await remote(moveScript({ folder: target, origin: plan.origin, head: plan.head, branch: plan.branch, dir, bundle: Boolean(plan.bundle), patch: Boolean(plan.patch) }), { timeoutMs: 900000 });
    if (result.code !== 0) throw new Error(String(result.stderr || result.stdout || 'The move failed on the remote machine.').trim().split('\n').filter(Boolean).at(-1)?.slice(0, 300) || 'The move failed.');
    const remotePath = String(result.stdout || '').trim().split('\n').at(-1) || target;
    return { ...plan, path: remotePath.startsWith('/') ? remotePath : target, bundle: undefined, patch: undefined, hasBundle: Boolean(plan.bundle), hasPatch: Boolean(plan.patch) };
  } catch (error) {
    await remote(`rm -rf ${shellQuote(dir)}`, { timeoutMs: 20000 }).catch(() => {});
    throw error;
  }
}

export function moveSummary(machineName, result) {
  const parts = [`${result.branch ? `branch ${result.branch}` : 'a detached HEAD'} at ${result.head.slice(0, 7)}`];
  if (result.ahead) parts.push(`${result.ahead} unpushed commit${result.ahead === 1 ? '' : 's'}`);
  if (result.hasPatch) parts.push(`uncommitted changes in ${result.files} file${result.files === 1 ? '' : 's'}`);
  return `Moved this chat to ${machineName} at ${result.path}: ${parts.join(', ')}. Terminals and agent CLIs from this chat now open there; chat replies still run on this computer, and its copy of the repository is unchanged.`;
}
