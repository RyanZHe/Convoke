import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { protectHook } from './agent-room-windows.js';

// Never put provider URLs or signing keys into state.json or UI snapshots.
function hookPath(store, id) {
  if (!store.filename || !/^xa_[a-z0-9]{12}$/.test(id)) throw new Error('Webhook storage unavailable.');
  return path.join(path.dirname(store.filename), 'agent-room', id + '.hook');
}

export function clearHook(store, agent) {
  fs.rmSync(hookPath(store, agent.id), { force: true });
}

export async function storeHook(store, agent, hook, current = () => true) {
  const file = hookPath(store, agent.id);
  const credential = agent.tokenSha256;
  const json = JSON.stringify(hook);
  const content = process.platform === 'win32' ? await protectHook(json) : json;
  if (!store.data.externalAgents.includes(agent) || credential !== agent.tokenSha256 || !current()) throw new Error('App disconnected or secret replaced.');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

export async function loadHook(store, agent, signal) {
  const content = fs.readFileSync(hookPath(store, agent.id), 'utf8');
  return JSON.parse(process.platform === 'win32' ? await protectHook(content, true, signal) : content);
}
