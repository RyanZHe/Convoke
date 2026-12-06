import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { approveProjectAction, canEditProject } from './projects.js';

const MAX_TEXT = 1024 * 1024;
const PROJECT_TOOLS = {
  project_list: ['List a project directory. Use . for the root.', ['path']],
  project_read: ['Read a UTF-8 project file. Supply offset to continue a long result.', ['path']],
  project_edit: ['Replace exactly one occurrence of before with after in a project text file. Use an empty before to create a new file.', ['path', 'before', 'after']],
  project_mkdir: ['Create a project directory. Its parent must exist.', ['path']],
};
export const PROJECT_TOOL_SERVER = 'convoke_project';
export const isProjectToolName = name => Object.hasOwn(PROJECT_TOOLS, name);
export const PROJECT_TOOL_INSTRUCTIONS = 'Use the project tools to list directories and read or edit text files as permitted. Pass project-relative paths. Shell commands are unavailable through this connection.';

function projectEntry(root, input, canCreate) {
  const parts = input === '.' ? [] : input.split(/[\\/]/);
  if (parts.some(part => !part || part === '.' || part === '..' || /^\.git$/i.test(part) || /[:\x00-\x1f]|[. ]$/u.test(part) || (process.platform === 'win32' && /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part)))) {
    throw new Error('Use a project-relative path without links or Git metadata.');
  }
  if (!fs.lstatSync(root).isDirectory() || path.relative(root, fs.realpathSync.native(root))) throw new Error('Project folder moved.');
  let filename = root, stat;
  for (const [index, part] of parts.entries()) {
    filename = path.join(filename, part);
    stat = fs.lstatSync(filename, { throwIfNoEntry: false });
    if (!stat && canCreate && index === parts.length - 1) break;
    if (!stat || stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1) || (!stat.isDirectory() && !stat.isFile())) throw new Error('Path is unavailable or is a link or special file.');
    if (path.relative(filename, fs.realpathSync.native(filename))) throw new Error('Use the canonical project path.');
    if (index < parts.length - 1 && !stat.isDirectory()) throw new Error('Parent is not a directory.');
  }
  return { filename, stat: parts.length ? stat : fs.lstatSync(root) };
}

function readText(filename, stat) {
  if (!stat?.isFile() || stat.size > MAX_TEXT) throw new Error('Expected a text file of at most 1 MiB.');
  const buffer = fs.readFileSync(filename);
  if (buffer.includes(0)) throw new Error('Expected a UTF-8 text file.');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
}

/** Reads a UTF-8 text file (at most 1 MiB) inside a project, refusing links, special files, and Git metadata. */
export function readProjectText(root, relativePath) {
  const { filename, stat } = projectEntry(root, relativePath, false);
  return readText(filename, stat);
}

export function createProjectFileTools(project, { onApproval, onChange, signal } = {}) {
  const edit = canEditProject(project);
  return Object.fromEntries(Object.entries(PROJECT_TOOLS).filter(([name]) => edit || name === 'project_list' || name === 'project_read').map(([name, [description, required]]) => {
    const properties = Object.fromEntries(required.map(key => [key, { type: 'string' }]));
    if (name === 'project_read') properties.offset = { type: 'integer', minimum: 0 };
    return [name, { description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, async execute(args) {
      const response = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });
      try {
        if (!required.every(key => typeof args?.[key] === 'string') || args.path.length > 1024) throw new Error('Invalid project tool arguments.');
        const writing = name === 'project_edit' || name === 'project_mkdir';
        if (writing && args.path === '.') throw new Error('Choose a file or a subdirectory.');
        signal?.throwIfAborted();
        if (writing && project.access === 'ask') {
          const allowed = await approveProjectAction(onApproval, name === 'project_edit' ? 'Edit project file' : 'Create project directory', JSON.stringify(args).slice(0, 4000));
          if (!allowed) throw new Error('User denied this action.');
        }
        signal?.throwIfAborted();
        const { filename, stat } = projectEntry(project.path, args.path, writing);
        if (name === 'project_list') {
          if (!stat.isDirectory()) throw new Error('Expected a directory.');
          const entries = fs.readdirSync(filename, { withFileTypes: true }).filter(entry => !/^\.git$/i.test(entry.name));
          return response(JSON.stringify(entries.slice(0, 1000).map(entry => entry.name + (entry.isDirectory() ? '/' : ''))) + (entries.length > 1000 ? '\nListing truncated.' : ''));
        }
        if (name === 'project_read') {
          const offset = args.offset ?? 0;
          if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid read offset.');
          const content = readText(filename, stat);
          const end = offset + 24_000;
          return response(content.slice(offset, end) + (end < content.length ? `\nContinue at offset ${end}.` : ''));
        }
        if (name === 'project_mkdir') {
          fs.mkdirSync(filename);
          return response(`Created directory ${args.path}.`);
        }
        let content = args.after;
        if (args.before) {
          const original = readText(filename, stat);
          const offset = original.indexOf(args.before);
          if (offset < 0 || original.indexOf(args.before, offset + 1) !== -1) throw new Error('Expected exactly one match. Read the file again.');
          content = original.slice(0, offset) + args.after + original.slice(offset + args.before.length);
        } else if (stat && (!stat.isFile() || stat.size)) throw new Error('File already exists. Supply the existing text to replace.');
        if (Buffer.byteLength(content) > MAX_TEXT || content.includes('\0')) throw new Error('Expected UTF-8 text of at most 1 MiB.');
        const temp = path.join(path.dirname(filename), `.convoke-${randomUUID()}.tmp`);
        try {
          fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
          if (stat) {
            fs.chmodSync(temp, stat.mode & 0o777);
            fs.renameSync(temp, filename);
          } else fs.linkSync(temp, filename);
        } finally { fs.rmSync(temp, { force: true }); }
        onChange?.(args.path.replaceAll('\\', '/'));
        return response(`Saved ${args.path}.`);
      } catch (error) { return response(error.message, true); }
    } }];
  }));
}
