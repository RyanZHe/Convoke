import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { desktopWake, protectHook } from './agent-room-windows.js';

export const WAKE_GRACE = 60_000;
const COOLDOWN = 5 * 60_000;
const JOIN_WINDOW = 2 * 60_000;
const ROUTINE_WINDOW = 12 * 60_000;
const REPLY_GRACE = 3 * 60_000;

function validateHook(url, key) {
  const target = typeof url === 'string' && url.length <= 2048 && URL.parse(url);
  if (!target || target.protocol !== 'https:' || target.username || target.password || target.port || target.hash ||
      target.pathname === '/' || !/(^|\.)(grok\.com|grokbot\.com|x\.ai|cursor\.com|cursor\.sh)$/.test(target.hostname)) {
    throw new Error('Enter the HTTPS webhook URL from the Grok Bot routine.');
  }
  const token = typeof key === 'string' && key.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i, '');
  if (!token || !/^[\x21-\x7e]{1,4096}$/.test(token)) throw new Error('Enter the webhook key from Grok Bot.');
  return { url: target.href, key: token };
}

// The hook never enters state.json, the renderer snapshot or a starter prompt.
function hookPath(store, id) {
  if (!store.filename || !/^xa_[a-z0-9]{12}$/.test(id)) throw new Error('Webhook storage unavailable.');
  return path.join(path.dirname(store.filename), 'agent-room', id + '.hook');
}

async function storeHook(store, agent, hook) {
  const file = hookPath(store, agent.id);
  const credential = agent.tokenSha256;
  const json = JSON.stringify(hook);
  const content = process.platform === 'win32' ? await protectHook(json) : json;
  if (!store.data.externalAgents.includes(agent) || credential !== agent.tokenSha256) throw new Error('App disconnected or secret replaced.');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

async function postHook(store, agent, fetchImpl, signal) {
  const content = fs.readFileSync(hookPath(store, agent.id), 'utf8');
  const saved = JSON.parse(process.platform === 'win32' ? await protectHook(content, true, signal) : content);
  const { url, key } = validateHook(saved.url, saved.key);
  signal.throwIfAborted();
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'convoke.room.unread' }),
  });
  await response.body?.cancel();
  return response.status === 200 ? 'accepted' : 'rejected';
}

export const wakeMessages = {
  accepted: 'Grok accepted the wake request. Waiting for the app to join.',
  rejected: 'Grok declined the request. Check the routine, URL and key.',
  ready: 'Found one marked chat with an empty composer. No message sent.',
  window: 'Keep exactly one marked conversation visible in the desktop app.',
  composer: 'Windows could not identify an accessible composer or Send button.',
  busy: 'The composer is focused or contains a draft. It was left alone.',
  sent: 'Windows invoked Send. Waiting for the app to join.',
  failed: 'Wake attempt failed. Check the connection and app setup.',
};

export function publicWake(agent, now = Date.now()) {
  const config = agent.wakeConfig;
  const attempt = config?.attempt;
  const pending = attempt && now - attempt.at < JOIN_WINDOW && ['starting', 'sent', 'accepted'].includes(attempt.result);
  return {
    method: config?.method || 'off', fallback: Boolean(config?.fallback),
    desktopAvailable: process.platform === 'win32' && ['dot', 'duet', 'grok'].includes(agent.app),
    status: !config ? null : pending ? 'waking' : 'offline',
    lastAttemptAt: attempt?.at || null,
    detail: !attempt ? '' : pending && attempt.result === 'starting' ? 'Sending a wake request…'
      : !pending && ['starting', 'sent', 'accepted'].includes(attempt.result) ? 'No response yet. Check the app or resume manually.'
      : wakeMessages[attempt.result] || wakeMessages.failed,
  };
}

// The host and scheduled app checks share one eligibility test. Polls must not read
// the cursor or update presence unless the checker actually takes the work.
export function createRoomWake({ store, waiting, pending, onStateChange, fetchImpl = fetch, now = Date.now, desktop = desktopWake }) {
  const active = new Map();
  const editing = new Set();
  let timer;
  let closed = false;

  function eligible(agent) {
    const cfg = agent.wakeConfig;
    if (!cfg || closed || editing.has(agent.id) || waiting().has(agent.id)) return null;
    const messages = pending(agent);
    const first = messages[0];
    if (!first) return null;
    const due = Math.max(cfg.enabledAt, Date.parse(first.createdAt) || 0, Date.parse(agent.lastSeenAt) || 0) + WAKE_GRACE;
    const readyAt = Math.max(due, (agent.replyStartedAt || 0) + REPLY_GRACE);
    return now() >= readyAt ? { id: messages.at(-1).id, readyAt } : null;
  }

  function cancel(agent) {
    active.get(agent.id)?.abort();
    if (agent.wakeConfig) delete agent.wakeConfig.attempt;
  }

  function forget(agent) {
    cancel(agent);
    if (agent.wakeConfig?.method === 'webhook') fs.rmSync(hookPath(store, agent.id), { force: true });
    delete agent.wakeConfig;
  }

  async function configure(agent, input) {
    const method = input?.method;
    if (closed || !store.data.externalAgents.includes(agent)) throw new Error('App disconnected.');
    if (!['off', 'webhook', 'routine', 'desktop'].includes(method)) throw new Error('Choose a wake method.');
    if (method === 'webhook' && agent.app !== 'grok') throw new Error('Only Grok Bot supports a webhook.');
    const fallback = ['webhook', 'routine'].includes(method) && input.fallback === true;
    if ((method === 'desktop' || fallback) && !publicWake(agent).desktopAvailable) throw new Error('This app needs a Windows desktop.');
    if (editing.has(agent.id)) throw new Error('Wake settings are being saved.');
    editing.add(agent.id);
    try {
      if (method === 'webhook') {
        if (input.url || input.key || agent.wakeConfig?.method !== 'webhook') {
          await storeHook(store, agent, validateHook(input.url, input.key));
        }
        cancel(agent);
      } else forget(agent);
      if (method !== 'off') agent.wakeConfig = { method, fallback, enabledAt: now() };
      store.save();
      onStateChange();
    } finally { editing.delete(agent.id); }
  }

  async function check(agent) {
    const cfg = agent.wakeConfig;
    if (!cfg || closed || active.has(agent.id)) return;
    const work = eligible(agent);
    if (!work) return;
    const previous = cfg.attempt;
    let channel = cfg.method;
    if (channel === 'routine') {
      if (!cfg.fallback || now() - work.readyAt < ROUTINE_WINDOW) return;
      channel = 'desktop';
    }
    if (previous?.channel === 'webhook' && cfg.fallback && now() - previous.at >= JOIN_WINDOW) {
      channel = 'desktop';
    } else if (previous && (previous.id === work.id || now() - previous.at < COOLDOWN)) return;

    // Persist the claim before making an external call, including across restarts.
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const attempt = { channel, at: now(), id: work.id, result: 'starting' };
    cfg.attempt = attempt;
    cfg.cooldownUntil = now() + COOLDOWN;
    active.set(agent.id, controller);
    try {
      store.save();
      onStateChange();
      if (controller.signal.aborted) return;
      attempt.result = channel === 'webhook' ? await postHook(store, agent, fetchImpl, signal) : await desktop(agent, { signal });
    } catch { attempt.result = 'failed'; }
    finally {
      active.delete(agent.id);
      if (!closed && cfg.attempt === attempt) { store.save(); onStateChange(); }
    }
  }

  async function tick() {
    for (const agent of store.data.externalAgents || []) {
      if (!agent.wakeConfig || closed) continue;
      const cfg = agent.wakeConfig;
      if (!cfg.attempt && cfg.cooldownUntil > now()) continue;
      const before = cfg.attempt;
      await check(agent);
      if (before && before === cfg.attempt && !before.expired && now() - before.at >= JOIN_WINDOW) {
        before.expired = true;
        onStateChange();
      }
    }
  }

  return {
    configure, forget, cancel, tick,
    canCheck: agent => Boolean(eligible(agent)),
    start() {
      if (!timer) timer = setInterval(() => { void tick().catch(() => {}); }, 10000);
      timer.unref?.();
    },
    close() {
      closed = true;
      clearInterval(timer);
      for (const controller of active.values()) controller.abort();
    },
  };
}
