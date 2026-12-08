// WSL 2 on Windows: list installed distros, attach folders inside them, and open terminals (and Linux
// CLI agents) in the distro instead of in Windows PowerShell. A WSL folder is attached by its Windows
// path, \\wsl.localhost\<distro>\home\me\repo, so file access and validation work unchanged; Convoke
// recognizes that path and runs shells and Git inside the distro.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { REMOTE_AGENTS, shellQuote } from './remote-machines.js';

const execFileAsync = promisify(execFile);
const DISTRO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Docker Desktop's distros run its engine; they are not places to keep projects.
const INTERNAL_DISTROS = new Set(['docker-desktop', 'docker-desktop-data']);

export const validDistro = name => typeof name === 'string' && DISTRO.test(name);

// `wsl.exe -l` writes UTF-16LE on most Windows builds; newer builds honor WSL_UTF8=1.
export function decodeWslOutput(output) {
  if (typeof output === 'string') return output.replace(/\0/g, '').replace(/^\uFEFF/, '');
  const buffer = Buffer.from(output || []);
  const nulls = buffer.subarray(0, 200).filter(byte => byte === 0).length;
  const text = nulls > 4 ? buffer.toString('utf16le') : buffer.toString('utf8');
  return text.replace(/\0/g, '').replace(/^\uFEFF/, '');
}

export function parseWslDistros(text) {
  const names = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const name = line.trim();
    if (!validDistro(name) || INTERNAL_DISTROS.has(name.toLowerCase()) || names.includes(name)) continue;
    names.push(name);
  }
  return names;
}

export async function listWslDistros({ platform = process.platform, execFileImpl = execFileAsync, env = process.env } = {}) {
  if (platform !== 'win32') return { available: false, distros: [], reason: 'WSL is available on Windows only.' };
  try {
    const { stdout } = await execFileImpl('wsl.exe', ['-l', '-q'], { encoding: 'buffer', windowsHide: true, timeout: 8000, env: { ...env, WSL_UTF8: '1' } });
    const distros = parseWslDistros(decodeWslOutput(stdout));
    return distros.length ? { available: true, distros } : { available: false, distros: [], reason: 'No WSL distributions are installed. Run `wsl --install` to add one.' };
  } catch (error) {
    // wsl.exe exits with an error when it has no distributions or the feature is off.
    const reason = error.code === 'ENOENT' ? 'WSL is not installed on this computer.'
      : error.killed ? 'WSL did not respond. Open a WSL terminal once, then try again.'
        : 'No WSL distributions are installed, or WSL is turned off. Run `wsl --install` to set it up.';
    return { available: false, distros: [], reason };
  }
}

export function validWslLinuxPath(value) {
  if (typeof value !== 'string') return false;
  if (!value.startsWith('/') || /[\0\r\n]/.test(value)) return false;
  return !value.split('/').some(part => part === '..');
}

// \\wsl.localhost\Ubuntu\home\me\repo or \\wsl$\Ubuntu\home\me\repo → { distro, linuxPath }.
export function parseWslPath(windowsPath) {
  const raw = String(windowsPath || '');
  if (/[\0\r\n]/.test(raw)) return null;
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)((?:\\[^\\]*)*)$/i.exec(raw);
  if (!match || !validDistro(match[1])) return null;
  const linuxPath = (match[2] || '').replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  if (!validWslLinuxPath(linuxPath)) return null;
  return { distro: match[1], linuxPath };
}

export function wslWindowsPath(distro, linuxPath) {
  if (!validDistro(distro)) throw new Error('Choose an installed WSL distribution.');
  const clean = String(linuxPath || '').trim();
  if (!validWslLinuxPath(clean)) throw new Error('Enter an absolute Linux path, such as /home/me/project.');
  return `\\\\wsl.localhost\\${distro}${clean.replace(/\/+$/, '').replace(/\//g, '\\')}`;
}

// The terminal a WSL project opens: a login shell in the distro at the folder, or an agent CLI there
// that leaves a shell behind when it exits.
export function wslTerminalLaunch({ distro, linuxPath, agent, prompt } = {}) {
  if (!validDistro(distro)) throw new Error('Choose an installed WSL distribution.');
  if (!validWslLinuxPath(linuxPath)) throw new Error('Enter an absolute Linux path, such as /home/me/project.');
  const base = ['-d', distro, '--cd', linuxPath];
  if (!agent) return { file: 'wsl.exe', args: base, title: `WSL · ${distro}` };
  if (!Object.hasOwn(REMOTE_AGENTS, agent)) throw new Error('Choose a supported agent.');
  if (typeof prompt === 'string' && prompt.trimStart().startsWith('-')) throw new Error('Start the agent task with a description so it cannot be interpreted as a CLI option.');
  const task = typeof prompt === 'string' && prompt.trim() ? ` ${shellQuote(prompt.trim().slice(0, 20000))}` : '';
  const command = `${REMOTE_AGENTS[agent].command}${task}; exec "\${SHELL:-bash}" -l`;
  return { file: 'wsl.exe', args: [...base, '--', 'bash', '-lc', command], title: `${REMOTE_AGENTS[agent].name} · ${distro}` };
}

// Git inside the distro sees Linux paths and file modes; Git for Windows on \\wsl.localhost does not.
export async function wslGitRoot({ distro, linuxPath }, { execFileImpl = execFileAsync } = {}) {
  if (!validDistro(distro) || !validWslLinuxPath(linuxPath)) return null;
  try {
    const { stdout } = await execFileImpl('wsl.exe', ['-d', distro, '--cd', linuxPath, '--', 'git', 'rev-parse', '--show-toplevel'], { windowsHide: true, timeout: 15000 });
    const root = String(stdout).trim();
    return validWslLinuxPath(root) ? root : null;
  } catch {
    return null;
  }
}
