// Private callback secrets for Agent Network wake adapters. Stored beside the network database
// in a separate directory and protected with the platform user's DPAPI on Windows.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { protectHook } from './agent-room-windows.js';

export const NETWORK_SECRET_KINDS = Object.freeze(['events', 'webhook']);
const AGENT_ID_RE = /^ag_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const cache = new Map();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function secretPath(service, agentId, kind) {
  if (!AGENT_ID_RE.test(String(agentId || ''))) throw new Error('Network secret storage unavailable.');
  if (!NETWORK_SECRET_KINDS.includes(kind)) throw new Error('Network secret storage unavailable.');
  const filename = service?.store?.filename;
  if (!filename || filename === ':memory:') throw new Error('Network secret storage unavailable.');
  return path.join(path.dirname(path.resolve(filename)), 'agent-network', `${agentId}.${kind}.hook`);
}

export function networkSecretExists(service, agentId, kind) {
  try {
    return fs.existsSync(secretPath(service, agentId, kind));
  } catch {
    return false;
  }
}

export function clearNetworkSecret(service, agentId, kind) {
  try {
    const file = secretPath(service, agentId, kind);
    cache.delete(file);
    fs.rmSync(file, { force: true });
  } catch {}
}

export async function storeNetworkSecret(service, agentId, kind, value, current = () => true) {
  const file = secretPath(service, agentId, kind);
  if (!current()) throw new Error('Connection unavailable.');
  const json = JSON.stringify(value);
  const content = process.platform === 'win32' ? await protectHook(json) : json;
  if (!current()) throw new Error('Connection unavailable.');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
    const stat = fs.statSync(file);
    cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value: clone(value) });
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export async function loadNetworkSecret(service, agentId, kind, signal) {
  const file = secretPath(service, agentId, kind);
  const stat = fs.statSync(file);
  const cached = cache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return clone(cached.value);
  const content = fs.readFileSync(file, 'utf8');
  const text = process.platform === 'win32' ? await protectHook(content, true, signal) : content;
  const value = JSON.parse(text);
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value: clone(value) });
  return clone(value);
}
