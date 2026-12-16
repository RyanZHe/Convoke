import path from 'node:path';
import { approveProjectAction, isGitMetadataPath } from './projects.js';

function tool(name, description, fields, required = Object.keys(fields)) {
  const properties = Object.fromEntries(Object.entries(fields).map(([key, description]) => [key, { type: 'string', description }]));
  return { type: 'function', name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

// For interactive modes the model's built-in session is read-only. Only these
// client tools can dispatch workspace-write operations, after checking policy.
export const projectTools = [
  tool('project_read', 'Read a project text file or list a directory.', { path: 'Project-relative path, or . for the root.' }),
  tool('project_search', 'Find literal text in project files recursively.', { text: 'Text to find.' }),
  tool('project_edit', 'Create a text file or replace a unique fragment in an existing file.', { path: 'Project-relative file path.', before: 'Exact unique text to replace. Empty for a new file.', after: 'Replacement text.' }),
  tool('project_command', 'Run a shell command in the project after user approval. Use for tests, deletions and moves.', { command: 'Exact shell command.' }),
];

// Run this fixed helper inside the Codex sandbox. All model input is data.
function fileOperation() {
  const fs = require('node:fs');
  const path = require('node:path');
  const [operation, name, before, after] = JSON.parse(process.argv[1]);
  if (operation === 'project_search') {
    if (!name) throw Error('Search text is required.');
    let matches = 0;
    function search(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (matches >= 200) return;
        const filename = path.join(dir, entry.name);
        if (entry.isDirectory() && !['.git', 'node_modules'].includes(entry.name)) search(filename);
        if (!entry.isFile() || fs.statSync(filename).size > 1024 * 1024) continue;
        const content = fs.readFileSync(filename, 'utf8');
        if (content.includes('\0')) continue;
        for (const [i, line] of content.split('\n').entries()) {
          if (!line.includes(name)) continue;
          console.log(filename + ':' + (i + 1) + ': ' + line.slice(0, 500));
          if (++matches >= 200) return;
        }
      }
    }
    search('.');
    return;
  }
  const file = path.resolve(name);
  const root = fs.realpathSync('.');
  const resolved = fs.existsSync(file) ? fs.realpathSync(file) : path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
  const relative = path.relative(root, resolved);
  if (relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) throw Error('Path is outside the project.');
  // The same check as isGitMetadataPath, after links are resolved. This helper runs on its own.
  if (operation === 'project_edit' && relative.split(path.sep).some(part => /^(?:\.git|git~\d+)$/i.test(part.replace(/[. ]+$/, '')))) throw Error('Git metadata cannot be edited.');
  if (operation === 'project_read') {
    if (fs.statSync(file).isDirectory()) console.log(fs.readdirSync(file).join('\n'));
    else if (fs.statSync(file).size <= 4 * 1024 * 1024) process.stdout.write(fs.readFileSync(file));
    else throw Error('File too large. Search for a smaller excerpt.');
  } else if (!before) {
    fs.writeFileSync(file, after, { flag: 'wx' });
  } else {
    const original = fs.readFileSync(file, 'utf8');
    const offset = original.indexOf(before);
    if (offset < 0 || original.indexOf(before, offset + 1) !== -1) throw Error('Expected exactly one match. Read the file again.');
    fs.writeFileSync(file, original.slice(0, offset) + after + original.slice(offset + before.length));
  }
}

export async function runProjectTool({ tool: name, arguments: args }, options, rpc) {
  const reply = (text, success) => ({ contentItems: [{ type: 'inputText', text }], success });
  const spec = projectTools.find(spec => spec.name === name);
  if (!spec || !spec.inputSchema.required.every(key => typeof args?.[key] === 'string')) return reply('Invalid project tool request.', false);
  const edit = name === 'project_edit', shell = name === 'project_command';
  if (edit && isGitMetadataPath(args.path)) return reply('Files in .git cannot be edited with project_edit. Use project_command, which asks the user first.', false);
  if ((edit && options.project.access === 'ask') || shell) {
    const allowed = await approveProjectAction(options.onApproval, shell ? 'Run command' : 'Edit file', shell ? args.command : JSON.stringify(args, null, 2));
    if (!allowed) return reply('User denied this action.', false);
  }
  if (options.signal?.aborted) return reply('Turn cancelled.', false);
  let command;
  if (shell) {
    command = process.platform === 'win32'
      ? [path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-NonInteractive', '-Command', args.command]
      : ['/bin/sh', '-c', args.command];
  } else {
    command = [process.execPath, '--input-type=commonjs', '-e', '(' + fileOperation.toString() + ')()', JSON.stringify([name, args.path ?? args.text, args.before, args.after])];
  }
  const sandboxPolicy = edit || shell ? { type: 'workspaceWrite', writableRoots: [options.cwd], networkAccess: true } : { type: 'readOnly' };
  try {
    const { stdout, stderr, exitCode } = await rpc.request('command/exec', { cwd: options.cwd, command, sandboxPolicy, ...(process.platform !== 'win32' ? { outputBytesCap: 64000 } : {}),
      ...(!shell ? { env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: null } } : {}) });
    return reply([stdout, stderr].filter(Boolean).join('\n') || 'Exit code ' + exitCode, exitCode === 0);
  } catch (error) { return reply(error.message, false); }
}
