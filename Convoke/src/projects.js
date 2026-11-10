import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 'read': the agent can read and search the folder. 'edit': it can also change files and run commands there.
export const PROJECT_ACCESS = Object.freeze(['read', 'edit']);

// Decides whether an existing folder may be attached to a conversation.
// `folder` is an absolute, symlink-resolved directory path; `home` is the user's home directory;
// `access` is 'read' or 'edit'. Return a sentence explaining the refusal, or null to allow it.
export function projectPathProblem(folder, { home, access }) {
  // TODO(human): decide which folders are too broad or too sensitive to hand to an agent.
  return null;
}

// Checks a requested { path, access } and returns the stored form. null detaches the folder.
export function validateProject(input, { home = os.homedir(), realpathImpl = fs.realpathSync.native, statImpl = fs.statSync } = {}) {
  if (input === null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Choose a project folder.');
  const { path: requested, access = 'read' } = input;
  if (!PROJECT_ACCESS.includes(access)) throw new Error('Project access must be read-only or can edit.');
  if (typeof requested !== 'string' || !requested.trim() || requested.length > 1024 || !path.isAbsolute(requested.trim())) throw new Error('Enter the full path of a folder on this computer.');
  let folder;
  try {
    // Resolve links first so the checks below, and the agent, see the real location.
    folder = realpathImpl(requested.trim());
    if (!statImpl(folder).isDirectory()) throw new Error('Not a directory');
  } catch { throw new Error('That folder does not exist or cannot be opened.'); }
  const problem = projectPathProblem(folder, { home, access });
  if (problem) throw new Error(problem);
  return { path: folder, access };
}

export function projectName(project) {
  return String(project?.path || '').split(/[\\/]/).filter(Boolean).at(-1) || String(project?.path || '');
}
