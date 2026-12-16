import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const CLONE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_URL_LENGTH = 2048;
const MAX_BRANCH_LENGTH = 255;

// Clones live beside state.json, the same adjacency pattern as providers/.
export function projectsRoot(env = process.env, dataFile = env.DATA_FILE) {
  const base = dataFile || path.join(os.homedir(), '.convoke', 'state.json');
  return path.join(path.dirname(path.resolve(base)), 'projects');
}

function repoLeaf(url) {
  const trimmed = url.replace(/\.git$/i, '');
  const leaf = trimmed.split(/[/\\:]/).filter(Boolean).at(-1) || 'repo';
  return leaf.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'repo';
}

// Accepts https/http remotes, git@host:path, and ssh://… Remotes. Rejects file: and empty input.
export function normalizeGitUrl(input) {
  if (typeof input !== 'string') throw new Error('Enter a Git repository URL.');
  const url = input.trim();
  if (!url) throw new Error('Enter a Git repository URL.');
  if (url.length > MAX_URL_LENGTH) throw new Error('That Git URL is too long.');
  if (/[\r\n\0]/.test(url)) throw new Error('That Git URL is not valid.');
  if (/^file:/i.test(url)) throw new Error('Local file URLs cannot be cloned as a project folder.');

  if (/^git@[^\s:]+:[^\s]+$/.test(url)) return url;
  if (/^ssh:\/\/[^\s]+$/i.test(url)) return url;

  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Enter a valid Git repository URL (https://… or git@…).'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Use an https, http, git@, or ssh:// Git URL.');
  if (!parsed.hostname) throw new Error('Enter a valid Git repository URL.');
  return parsed.href;
}

export function normalizeGitBranch(input) {
  if (input == null || input === '') return null;
  if (typeof input !== 'string') throw new Error('Branch must be a name.');
  const branch = input.trim();
  if (!branch) return null;
  if (branch.length > MAX_BRANCH_LENGTH) throw new Error('That branch name is too long.');
  // Reject option-like and path-escaping values so they cannot become git flags or odd refs.
  if (branch.startsWith('-') || /[\r\n\0\s\\]/.test(branch) || branch.includes('..')) throw new Error('Enter a valid branch name.');
  return branch;
}

// Shallow-clone a remote into a unique managed directory. Failed clones leave nothing behind.
export async function cloneGitProject({
  url,
  branch,
  root,
  execFileImpl = execFileAsync,
  mkdirImpl = mkdir,
  rmImpl = rm,
  realpathImpl = fs.realpathSync.native,
  timeoutMs = CLONE_TIMEOUT_MS,
} = {}) {
  const remote = normalizeGitUrl(url);
  const ref = normalizeGitBranch(branch);
  if (!root || typeof root !== 'string') throw new Error('Missing project clone directory.');
  await mkdirImpl(root, { recursive: true, mode: 0o700 });
  const target = path.join(root, `${repoLeaf(remote)}-${randomUUID().slice(0, 8)}`);
  await mkdirImpl(target, { recursive: true, mode: 0o700 });
  const args = ['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', remote, target];
  try {
    await execFileImpl('git', args, { cwd: root, windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 });
    return { path: realpathImpl(target), url: remote, ...(ref ? { branch: ref } : {}) };
  } catch (error) {
    await rmImpl(target, { recursive: true, force: true }).catch(() => {});
    if (error?.killed || error?.signal === 'SIGTERM') throw new Error('Cloning the repository timed out.');
    if (error?.code === 'ENOENT') throw new Error('Git is not installed or is not on PATH.');
    const detail = String(error?.stderr || error?.message || '').trim().split(/\r?\n/).filter(Boolean).at(-1);
    throw new Error(detail ? `Could not clone the repository: ${detail}` : 'Could not clone the repository.');
  }
}

const REPO_NAME_TIMEOUT_MS = 5000;
// Convoke runs these reads by itself, for example after each agent turn. A repository's own config
// must not start a filesystem monitor program for them. Filters and other config still apply: an
// agent cannot change .git without approval (see codex-project-tools.js and project-file-tools.js).
const READ_ONLY_GIT = Object.freeze(['-c', 'core.fsmonitor=false']);

async function gitOutput(execFileImpl, folder, args) {
  try {
    const { stdout } = await execFileImpl('git', [...READ_ONLY_GIT, '-C', folder, ...args], { windowsHide: true, timeout: REPO_NAME_TIMEOUT_MS, maxBuffer: 64 * 1024 });
    return String(stdout || '').trim() || null;
  } catch { return null; }
}

export async function gitWorkTreeRoot(folder, { execFileImpl = execFileAsync } = {}) {
  if (!folder || typeof folder !== 'string') return null;
  return gitOutput(execFileImpl, folder, ['rev-parse', '--show-toplevel']);
}

// Names the Git repository a folder belongs to: the origin remote's name when there is one
// (so managed clones lose their unique suffix), otherwise the work tree's directory name.
// Returns null when the folder is not inside a Git work tree or Git is unavailable.
export async function repoNameForFolder(folder, { execFileImpl = execFileAsync } = {}) {
  const top = await gitWorkTreeRoot(folder, { execFileImpl });
  if (!top) return null;
  const origin = await gitOutput(execFileImpl, folder, ['config', '--get', 'remote.origin.url']);
  const name = origin ? repoLeaf(origin) : path.basename(top.replace(/[\/]+$/, ''));
  return name ? name.slice(0, 80) : null;
}

const DIFF_TIMEOUT_MS = 15000;
const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 64 * 1024;
const MAX_UNTRACKED_PREVIEW_FILES = 50;

async function gitRaw(execFileImpl, folder, args, maxBuffer = 4 * MAX_DIFF_BYTES) {
  const { stdout } = await execFileImpl('git', [...READ_ONLY_GIT, '-C', folder, ...args], { windowsHide: true, timeout: DIFF_TIMEOUT_MS, maxBuffer, encoding: 'utf8' });
  return String(stdout || '');
}

// Porcelain v1 -z: "XY path\0" entries; renames and copies carry their original path as the next entry.
export function parsePorcelainStatus(output) {
  const entries = String(output || '').split('\0');
  const files = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = { path: entry.slice(3), index: code[0], worktree: code[1] };
    if (code[0] === 'R' || code[0] === 'C') file.from = entries[++index];
    files.push(file);
  }
  return files;
}

function untrackedPatch(file, content) {
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const body = lines.map(line => `+${line}`).join('\n');
  return `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`;
}

// Working-tree changes against HEAD (staged and unstaged), plus a preview of untracked text files.
// Returns { repo: false } outside a Git work tree. The diff text is capped at MAX_DIFF_BYTES.
export async function readGitDiff(folder, { execFileImpl = execFileAsync, readFileImpl = fs.promises.readFile } = {}) {
  const top = await gitWorkTreeRoot(folder, { execFileImpl });
  if (!top) return { repo: false };
  const branch = await gitOutput(execFileImpl, folder, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const hasHead = Boolean(await gitOutput(execFileImpl, folder, ['rev-parse', '--verify', '--quiet', 'HEAD']));
  let status;
  try { status = await gitRaw(execFileImpl, top, ['status', '--porcelain=v1', '-z', '--untracked-files=all']); }
  catch (error) { throw new Error(`Could not read Git status: ${String(error?.stderr || error?.message || '').trim().split(/\r?\n/).at(-1) || 'unknown error'}`); }
  const files = parsePorcelainStatus(status);
  let diff = '';
  let truncated = false;
  if (files.some(file => file.index !== '?')) {
    try {
      // No HEAD yet (fresh repo): staged files are diffed against the empty tree.
      const base = hasHead ? ['HEAD'] : ['--cached'];
      diff = await gitRaw(execFileImpl, top, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--find-renames', ...base, '--']);
    } catch (error) {
      if (/maxBuffer/i.test(String(error?.message || error?.code))) { diff = String(error.stdout || ''); truncated = true; }
      else throw new Error(`Could not read Git diff: ${String(error?.stderr || error?.message || '').trim().split(/\r?\n/).at(-1) || 'unknown error'}`);
    }
  }
  let previews = 0;
  for (const file of files) {
    if (file.index !== '?' || diff.length >= MAX_DIFF_BYTES) continue;
    if (previews++ >= MAX_UNTRACKED_PREVIEW_FILES) { truncated = true; break; }
    const absolute = path.resolve(top, file.path);
    if (path.relative(top, absolute).startsWith('..')) continue;
    try {
      const stat = await fs.promises.lstat(absolute);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_UNTRACKED_PREVIEW_BYTES) { diff += `diff --git a/${file.path} b/${file.path}\nBinary or large file not shown\n`; continue; }
      const buffer = await readFileImpl(absolute);
      if (buffer.length > MAX_UNTRACKED_PREVIEW_BYTES || buffer.includes(0)) { diff += `diff --git a/${file.path} b/${file.path}\nnew file mode 100644\nBinary or large file not shown\n`; continue; }
      diff += untrackedPatch(file.path, buffer.toString('utf8'));
    } catch { /* The file vanished or is unreadable; it still appears in the file list. */ }
  }
  if (diff.length > MAX_DIFF_BYTES) { diff = diff.slice(0, MAX_DIFF_BYTES); truncated = true; }
  const branchName = hasHead ? (branch === 'HEAD' ? null : branch) : await gitOutput(execFileImpl, folder, ['symbolic-ref', '--short', 'HEAD']);
  return { repo: true, root: top, branch: branchName, files, diff, truncated };
}
