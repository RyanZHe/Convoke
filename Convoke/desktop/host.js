// Which runtime the desktop app attaches to: its own background runtime on this computer, or a
// `convoke serve` host that stays on (a VPS, a home server). The choice is stored in the desktop
// profile, outside the runtime's state, with the host's access token (0600).

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isTailscaleAddress } from '../src/headless.js';
import { runtimeRequest } from '../src/runtime-connection.js';

export const HOST_FILE = 'runtime-host.json';

// The token travels with every request, so a remote host must be HTTPS, an SSH tunnel on loopback,
// or a Tailscale address (encrypted by WireGuard).
export function remoteHostUrl(value) {
  const url = URL.parse(String(value || '').trim());
  if (!url || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && (['127.0.0.1', 'localhost', '::1'].includes(host) || isTailscaleAddress(host))) return url.origin;
  return null;
}

const cleanLabel = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 40);

export function validHostConfig(input) {
  if (!input || typeof input !== 'object') return null;
  const url = remoteHostUrl(input.url);
  const token = typeof input.token === 'string' && /^[a-f0-9]{64}$/.test(input.token.trim()) ? input.token.trim() : null;
  return url && token ? { kind: 'remote', url, token, label: cleanLabel(input.label) || new URL(url).hostname } : null;
}

export async function readHostConfig(directory) {
  try {
    return validHostConfig(JSON.parse(await readFile(path.join(directory, HOST_FILE), 'utf8'))) || { kind: 'local' };
  } catch {
    return { kind: 'local' };
  }
}

export async function writeHostConfig(directory, config) {
  const file = path.join(directory, HOST_FILE);
  if (!config) return rm(file, { force: true });
  const temp = `${file}.${process.pid}`;
  await writeFile(temp, JSON.stringify(config), { mode: 0o600 });
  await rename(temp, file);
}

// Confirms the host is a Convoke runtime that accepts this token before the app switches to it.
export async function probeRemoteHost(config, request = runtimeRequest) {
  const health = await request({ url: config.url, token: config.token }, '/api/runtime/health', { timeout: 6000 });
  if (health?.protocol !== 1) throw new Error('That address is not a compatible Convoke runtime.');
  return health;
}
