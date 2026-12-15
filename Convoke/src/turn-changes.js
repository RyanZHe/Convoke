import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { git } from './git-review.js';

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const diffLimit = 256 * 1024;
const revision = value => typeof value === 'string' && objectId.test(value);
const reflog = folder => git(folder, ['reflog', '-32', '--format=%H%x09%gs']).then(output => output.split('\n')).catch(() => []);

async function snapshotContext(folder, objects) {
  const common = await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  await mkdir(objects, { recursive: true, mode: 0o700 });
  return { env: { ...process.env, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(common, 'objects') } };
}

export async function captureWorkspace(folder, objects) {
  const options = await snapshotContext(folder, objects);
  const temp = await mkdtemp(path.join(os.tmpdir(), 'convoke-turn-index-'));
  try {
    const index = await git(folder, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const temporaryIndex = path.join(temp, 'index');
    await copyFile(index, temporaryIndex).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const snapshotOptions = { env: { ...options.env, GIT_INDEX_FILE: temporaryIndex } };
    const head = await git(folder, ['rev-parse', '--verify', 'HEAD']).catch(() => null);
    const indexTree = await git(folder, ['write-tree'], snapshotOptions).catch(() => null);
    await git(folder, ['-c', 'core.hooksPath=' + temp, 'add', '-A', '--', '.'], snapshotOptions);
    const workTree = await git(folder, ['write-tree'], snapshotOptions);
    return { head, indexTree, workTree, headLog: (await reflog(folder))[0] || null };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function recentWorkspaceCommits(folder) {
  const output = await git(folder, ['log', '-100', '--format=%H%x09%s']).catch(() => '');
  return output.split('\n').filter(Boolean).map(line => {
    const split = line.indexOf('\t');
    return { id: line.slice(0, split), label: line.slice(split + 1) };
  });
}

export async function turnImports(folder, before, after) {
  if (!before.headLog || before.head === after.head) return [];
  const entries = await reflog(folder);
  const marker = entries.indexOf(before.headLog);
  if (marker < 1) return [];
  return entries.slice(0, marker).flatMap((entry, index) => {
    const [head, reason] = entry.split('\t');
    const previous = entries[index + 1]?.split('\t')[0];
    if (!revision(head) || !revision(previous) || head === previous) return [];
    const merge = /^(?:pull|merge)\b.*(?:fast-forward|merge made)/i.test(reason || '');
    const rebase = /^(?:pull|rebase)\b.*\(start\): checkout/.test(reason || '') &&
      entries.slice(0, index).some(item => /\t(?:pull|rebase)\b.*\(finish\):/.test(item));
    return merge || rebase ? [{ before: previous, after: head }] : [];
  });
}

async function changedPaths(folder, before, after, options) {
  const output = await git(folder, ['diff', '--name-only', '-z', '--no-ext-diff', '--no-renames', before, after, '--'], options);
  return new Set(output.split('\0').filter(Boolean));
}

async function importedOnly(folder, turn, options) {
  // Exclude a path only when no other change to it occurred at either side of
  // the history update. Keep mixed changes and conflict resolutions reviewable.
  if (turn.imports?.length !== 1) return new Set();
  const imported = turn.imports[0];
  if (!revision(imported.before) || !revision(imported.after)) return new Set();
  const [paths, earlier, later] = await Promise.all([
    changedPaths(folder, imported.before, imported.after, options),
    changedPaths(folder, turn.before.workTree, imported.before, options),
    changedPaths(folder, imported.after, turn.after.workTree, options),
  ]);
  return new Set([...paths].filter(file => !earlier.has(file) && !later.has(file)));
}

async function changes(folder, args, options = {}, excluded = new Set()) {
  const common = ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const changed = await git(folder, [...common, '--name-status', '-z', ...args, '--'], options);
  const fields = changed.split('\0');
  const files = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    files.push({ path: fields[index + 1], index: fields[index][0], worktree: ' ' });
  }
  let diff;
  try { diff = await git(folder, [...common, ...args, '--'], { ...options, maxBuffer: 4 * diffLimit }); }
  catch (error) {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
    diff = String(error.stdout || '');
  }
  if (excluded.size) {
    diff = diff.split(/^(?=diff --git )/m).filter((_, index) => !excluded.has(files[index]?.path)).join('');
  }
  const visible = files.filter(file => !excluded.has(file.path));
  return { files: visible.slice(0, 2000), diff: diff.slice(0, diffLimit), truncated: diff.length > diffLimit || visible.length > 2000 };
}

export async function workspaceRevisionDiff(folder, source, { commit, base, turn, objects } = {}) {
  if (source === 'turn' && revision(turn?.before?.workTree) && revision(turn?.after?.workTree)) {
    const options = await snapshotContext(folder, objects);
    const excluded = await importedOnly(folder, turn, options).catch(() => new Set());
    return changes(folder, [turn.before.workTree, turn.after.workTree], options, excluded);
  }
  if (source === 'branch' && revision(base)) {
    const fork = await git(folder, ['merge-base', base, 'HEAD']);
    const current = await captureWorkspace(folder, objects);
    return changes(folder, [fork, current.workTree], await snapshotContext(folder, objects));
  }
  if (source === 'commit' && revision(commit)) {
    const parent = await git(folder, ['rev-parse', '--verify', commit + '^']).catch(() => null);
    if (parent) return changes(folder, [parent, commit]);
    const format = await git(folder, ['rev-parse', '--show-object-format']);
    return changes(folder, [createHash(format).update('tree 0\0').digest('hex'), commit]);
  }
  throw new Error('Choose an available turn, branch base, or commit.');
}

export async function restoreWorkspace(folder, objects, checkpoint) {
  if (!revision(checkpoint?.workTree) || !revision(checkpoint?.indexTree)) throw new Error('A complete checkpoint is required to restore files.');
  const options = await snapshotContext(folder, objects);
  const current = await captureWorkspace(folder, objects);
  if (!current.indexTree) throw new Error('Resolve current Git conflicts before restoring a checkpoint.');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'convoke-rewind-'));
  const patch = path.join(temp, 'restore.patch');
  try {
    if (current.workTree !== checkpoint.workTree) {
      await git(folder, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames',
        '--output=' + patch, current.workTree, checkpoint.workTree, '--'], options);
      await git(folder, ['apply', '--check', '--whitespace=nowarn', patch], options);
      await git(folder, ['apply', '--whitespace=nowarn', patch], options);
    }
    try { await git(folder, ['read-tree', checkpoint.indexTree], options); }
    catch (error) {
      if (current.workTree !== checkpoint.workTree) await git(folder, ['apply', '-R', '--whitespace=nowarn', patch], options);
      throw error;
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
}
