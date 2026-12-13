import { desktopWake } from './agent-room-windows.js';
import { clearHook, loadHook, storeHook } from './agent-room-secrets.js';
import { deliverEvent, manageEvents } from './agent-room-events.js';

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

async function postHook(store, agent, fetchImpl, signal) {
  const saved = await loadHook(store, agent, signal);
  const { url, key } = validateHook(saved.url, saved.key);
  signal.throwIfAborted();
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'convoke.room.unread' }),
  });
  await response.body?.cancel();
  if (response.status === 429 || response.status >= 500) return 'retry';
  return response.status === 200 ? 'accepted' : 'rejected';
}

export const wakeMessages = {
  delivered: 'Dot accepted the event. Waiting for a room check.',
  declined: 'Dot declined the event. Check the subscription in ChatGPT.',
  expired: 'The event subscription ended. Ask Dot to subscribe again.',
  retry: 'Delivery failed temporarily. Convoke will retry.',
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
  const pending = attempt && now - attempt.at < JOIN_WINDOW && ['starting', 'sent', 'accepted', 'delivered'].includes(attempt.result);
  return {
    method: config?.method || 'off', fallback: Boolean(config?.fallback), remote: Boolean(config?.remote),
    desktopAvailable: process.platform === 'win32' && ['dot', 'duet', 'grok'].includes(agent.app),
    status: !config ? null : pending ? 'waking' : 'offline',
    lastAttemptAt: attempt?.at || null,
    detail: config?.method === 'events' && config.expiresAt <= now ? wakeMessages.expired
      : !attempt ? '' : pending && attempt.result === 'starting' ? 'Sending a wake request…'
      : !pending && ['sent', 'accepted', 'delivered'].includes(attempt.result) ? 'No response yet. Check the app or resume manually.'
      : wakeMessages[attempt.result] || wakeMessages.failed,
  };
}

// The host and scheduled app checks share one eligibility test. Polls must not read
// the cursor or update presence unless the checker actually takes the work.
export function createRoomWake({ store, waiting, pending, onStateChange, fetchImpl = fetch, now = Date.now, desktop = desktopWake, eventRequest }) {
  const active = new Map();
  const editing = new Set();
  let remoteOnline = false;
  let timer;
  let closed = false;

  function eligible(agent) {
    const cfg = agent.wakeConfig;
    if (!cfg || closed || editing.has(agent.id) || waiting().has(agent.id)) return null;
    if (cfg.remote && (!agent.remote || !remoteOnline)) return null;
    const events = cfg.method === 'events';
    if (events && (cfg.expiresAt <= now() || !(agent.remote?.refreshUntil > now()))) return null;
    if (events && agent.remote.replyId && agent.replyStartedAt + REPLY_GRACE > now()) return null;
    const messages = pending(agent, cfg.remote).filter(message => !events || Date.parse(message.createdAt) >= cfg.enabledAt);
    const first = messages[0];
    if (!first) return null;
    const due = Math.max(cfg.enabledAt, Date.parse(first.createdAt) || 0, Date.parse(agent.lastSeenAt) || 0) + WAKE_GRACE;
    const readyAt = events ? cfg.enabledAt : Math.max(due, (agent.replyStartedAt || 0) + REPLY_GRACE);
    const last = messages.at(-1);
    return now() >= readyAt ? { id: last.id, createdAt: last.createdAt, readyAt } : null;
  }

  function cancel(agent) {
    active.get(agent.id)?.abort();
    if (agent.wakeConfig) delete agent.wakeConfig.attempt;
  }

  function forget(agent) {
    cancel(agent);
    if (['webhook', 'events'].includes(agent.wakeConfig?.method)) clearHook(store, agent);
    delete agent.wakeConfig;
  }

  async function events(agent, method, params, signal) {
    if (agent.app !== 'dot' || !agent.remote || !remoteOnline || closed || editing.has(agent.id)) throw new Error('Connection unavailable.');
    if (method === 'events/subscribe' && (agent.remote.eventsPaused || (agent.wakeConfig && agent.wakeConfig.method !== 'events'))) {
      throw Object.assign(new Error('Enable Dot events in the Convoke Space before subscribing.'), { code: -32602 });
    }
    editing.add(agent.id);
    try {
      const result = await manageEvents({ store, agent, method, params, now, request: eventRequest, signal,
        cancel: remove => remove ? forget(agent) : cancel(agent) });
      if (method !== 'events/list') { store.save(); onStateChange(); }
      return result;
    } finally { editing.delete(agent.id); }
  }

  async function configure(agent, input) {
    const method = input?.method;
    if (closed || !store.data.externalAgents.includes(agent)) throw new Error('App disconnected.');
    if (!['off', 'webhook', 'routine', 'desktop', 'events'].includes(method)) throw new Error('Choose a wake method.');
    if (method === 'events' && !(agent.app === 'dot' && agent.remote)) throw new Error('Connect Dot remotely before enabling events.');
    if (method === 'webhook' && agent.app !== 'grok') throw new Error('Only Grok Bot supports a webhook.');
    const remote = input.remote === true && ['webhook', 'routine'].includes(method);
    const grant = agent.remote;
    if (remote && !grant) throw new Error('Connect the remote app first.');
    const fallback = ['webhook', 'routine'].includes(method) && input.fallback === true;
    if ((method === 'desktop' || fallback) && !publicWake(agent).desktopAvailable) throw new Error('This app needs a Windows desktop.');
    if (editing.has(agent.id)) throw new Error('Wake settings are being saved.');
    editing.add(agent.id);
    try {
      if (method === 'webhook') {
        if (input.url || input.key || agent.wakeConfig?.method !== 'webhook') {
          await storeHook(store, agent, validateHook(input.url, input.key), () => !remote || grant === agent.remote);
        }
        cancel(agent);
      } else if (method !== 'events' || agent.wakeConfig?.method !== 'events') forget(agent);
      if (agent.app === 'dot' && agent.remote) agent.remote.eventsPaused = method !== 'events';
      if (!['off', 'events'].includes(method)) agent.wakeConfig = { method, fallback, enabledAt: now(), remote };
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
    const retry = previous?.id === work.id && (previous.result === 'retry' ||
      (previous.channel === 'events' && previous.result === 'starting' && now() - previous.at >= 30_000));
    if (retry) {
      if (now() - previous.at < (previous.count || 1) * 30_000) return;
    } else if (previous?.channel === 'webhook' && cfg.fallback && now() - previous.at >= JOIN_WINDOW) {
      channel = 'desktop';
    } else if (previous && (previous.id === work.id || (channel !== 'events' && now() - previous.at < COOLDOWN))) return;

    // Persist the claim before making an external call, including across restarts.
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const attempt = { channel, at: now(), id: work.id, result: 'starting', count: retry ? (previous.count || 1) + 1 : 1 };
    cfg.attempt = attempt;
    cfg.cooldownUntil = now() + (channel === 'events' ? 0 : COOLDOWN);
    active.set(agent.id, controller);
    try {
      store.save();
      onStateChange();
      if (controller.signal.aborted) return;
      attempt.result = channel === 'events'
        ? await deliverEvent({ store, agent, work, config: cfg, request: eventRequest, now, signal })
        : channel === 'webhook' ? await postHook(store, agent, fetchImpl, signal) : await desktop(agent, { signal });
      if (attempt.result === 'expired') cfg.expiresAt = now();
    } catch { attempt.result = channel === 'events' ? 'retry' : 'failed'; }
    finally {
      if (attempt.result === 'retry' && attempt.count >= 3) attempt.result = 'failed';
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
    configure, forget, cancel, tick, events, remoteOnline: () => remoteOnline,
    setRemoteOnline(online) {
      remoteOnline = online;
      if (!online) for (const agent of store.data.externalAgents || []) {
        if (agent.wakeConfig?.remote) active.get(agent.id)?.abort();
      }
    },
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
