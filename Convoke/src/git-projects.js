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

async function gitOutput(execFileImpl, folder, args) {
  try {
    const { stdout } = await execFileImpl('git', ['-C', folder, ...args], { windowsHide: true, timeout: REPO_NAME_TIMEOUT_MS, maxBuffer: 64 * 1024 });
    return String(stdout || '').trim() || null;
  } catch { return null; }
}

// Names the Git repository a folder belongs to: the origin remote's name when there is one
// (so managed clones lose their unique suffix), otherwise the work tree's directory name.
// Returns null when the folder is not inside a Git work tree or Git is unavailable.
export async function repoNameForFolder(folder, { execFileImpl = execFileAsync } = {}) {
  if (!folder || typeof folder !== 'string') return null;
  const top = await gitOutput(execFileImpl, folder, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const origin = await gitOutput(execFileImpl, folder, ['config', '--get', 'remote.origin.url']);
  const name = origin ? repoLeaf(origin) : path.basename(top.replace(/[\/]+$/, ''));
  return name ? name.slice(0, 80) : null;
}
