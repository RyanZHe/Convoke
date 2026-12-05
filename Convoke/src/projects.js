import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// read and edit are retained for projects saved by earlier versions.
const PROJECT_ACCESS = Object.freeze(['ask', 'auto', 'approve-all', 'read', 'edit']);

export function canEditProject(project) {
  return ['ask', 'auto', 'approve-all', 'edit'].includes(project?.access);
}

export function needsProjectApproval(project) {
  return ['ask', 'auto'].includes(project?.access);
}

export async function approveProjectAction(onApproval, title, detail) {
  const decision = await onApproval?.({ kind: 'tool', title, detail, options: [
    { optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' },
  ] });
  return decision === 'allow';
}

// Folders under the home directory that hold keys, tokens, or cloud credentials.
const CREDENTIAL_FOLDERS = Object.freeze([
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store',
  '.config/gcloud', '.config/gh', 'Library/Keychains',
]);
const POSIX_SYSTEM_FOLDERS = Object.freeze(['/bin', '/boot', '/dev', '/etc', '/proc', '/sbin', '/sys', '/System', '/private/etc', '/usr/bin', '/usr/sbin']);

function systemFolders(platform, env) {
  if (platform !== 'win32') return POSIX_SYSTEM_FOLDERS;
  return [env.SystemRoot || env.windir || 'C:\\Windows'];
}

// Decides whether an existing folder may be attached to a conversation.
// `folder` is an absolute, symlink-resolved directory path; `home` is the user's home directory.
// Returns a sentence explaining a refusal, or null to allow it.
export function projectPathProblem(folder, { home, platform = process.platform, env = process.env }) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const fold = value => {
    const resolved = paths.resolve(value);
    return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved;
  };
  const target = fold(folder);
  const within = (child, parent) => {
    const relative = paths.relative(parent, child);
    return relative === '' || (!relative.startsWith('..') && !paths.isAbsolute(relative));
  };
  if (paths.parse(target).root === target) return 'Choose a project folder, not the root of a drive.';
  const homeFolder = home ? fold(home) : null;
  if (homeFolder && within(homeFolder, target)) {
    return 'That folder contains your whole home folder. Choose a specific project folder inside it.';
  }
  if (homeFolder) {
    for (const name of CREDENTIAL_FOLDERS) {
      const credentials = fold(paths.join(homeFolder, ...name.split('/')));
      if (within(target, credentials) || within(credentials, target)) {
        return `That folder holds or contains private keys or credentials (~/${name}). Choose a project folder outside it.`;
      }
    }
  }
  for (const system of systemFolders(platform, env)) {
    const systemFolder = fold(system);
    if (within(target, systemFolder) || within(systemFolder, target)) return 'That is an operating system folder. Choose a project folder of your own.';
  }
  return null;
}

// Checks a requested { path, access } and returns the stored form. null detaches the folder.
export function validateProject(input, { home = os.homedir(), realpathImpl = fs.realpathSync.native, statImpl = fs.statSync } = {}) {
  if (input === null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Choose a project folder.');
  const { path: requested, access = 'auto' } = input;
  if (!PROJECT_ACCESS.includes(access)) throw new Error('Choose Ask, Auto, or Approve all for project permissions.');
  if (typeof requested !== 'string' || !requested.trim() || requested.length > 1024 || !path.isAbsolute(requested.trim())) throw new Error('Enter the full path of a folder on this computer.');
  let folder;
  try {
    // Resolve links first so the checks below, and the agent, see the real location.
    folder = realpathImpl(requested.trim());
    if (!statImpl(folder).isDirectory()) throw new Error('Not a directory');
  } catch { throw new Error('That folder does not exist or cannot be opened.'); }
  let realHome = home;
  try { realHome = home && realpathImpl(home); } catch { /* compare against the path as given */ }
  const problem = projectPathProblem(folder, { home: realHome });
  if (problem) throw new Error(problem);
  return { path: folder, access };
}

export function projectName(project) {
  return String(project?.path || '').split(/[\\/]/).filter(Boolean).at(-1) || String(project?.path || '');
}
