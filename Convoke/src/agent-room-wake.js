import { desktopWake } from './agent-room-windows.js';
import { clearHook, loadHook, storeHook } from './agent-room-secrets.js';
import { deliverEvent, manageEvents } from './agent-room-events.js';

export const WAKE_GRACE = 60_000;
export const DESKTOP_WAKE_GRACE = 10_000;
const COOLDOWN = 5 * 60_000;
const DESKTOP_COOLDOWN = 30_000;
const REMOTE_WEBHOOK_COOLDOWN = 5_000;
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
export function createRoomWake({ store, waiting, pending, isLive = () => true, onStateChange, fetchImpl = fetch, now = Date.now, desktop = desktopWake, eventRequest }) {
  const active = new Map();
  const editing = new Set();
  let remoteOnline = false;
  let timer;
  let soonTimer;
  let resumeTimer;
  let started = false;
  let closed = false;

  function cooldownFor(cfg, channel) {
    if (channel === 'events') return 0;
    if (channel === 'webhook' && cfg.remote) return REMOTE_WEBHOOK_COOLDOWN;
    if (channel === 'desktop' && cfg.method === 'desktop') return DESKTOP_COOLDOWN;
    return COOLDOWN;
  }

  function readiness(agent) {
    const cfg = agent.wakeConfig;
    if (!cfg || closed || editing.has(agent.id) || waiting().has(agent.id)) return null;
    if (cfg.remote && (!agent.remote || !remoteOnline)) return null;
    const events = cfg.method === 'events';
    const remoteWebhook = cfg.method === 'webhook' && Boolean(cfg.remote);
    const realtime = events || remoteWebhook;
    if (events && (cfg.expiresAt <= now() || !(agent.remote?.refreshUntil > now()))) return null;
    if (realtime && agent.remote?.replyId && agent.replyStartedAt + REPLY_GRACE > now()) return null;
    const messages = pending(agent, cfg.remote).filter(message => !realtime || Date.parse(message.createdAt) >= cfg.enabledAt);
    const first = messages[0];
    if (!first) return null;
    const grace = cfg.method === 'desktop' ? DESKTOP_WAKE_GRACE : WAKE_GRACE;
    const due = Math.max(cfg.enabledAt, Date.parse(first.createdAt) || 0, Date.parse(agent.lastSeenAt) || 0) + grace;
    const readyAt = realtime ? cfg.enabledAt : Math.max(due, (agent.replyStartedAt || 0) + REPLY_GRACE);
    const last = messages.at(-1);
    return { id: last.id, createdAt: last.createdAt, readyAt };
  }

  function eligible(agent) {
    const work = readiness(agent);
    return work && now() >= work.readyAt ? work : null;
  }

  function scheduleSoon(delayMs = 0) {
    if (!started || closed) return;
    clearTimeout(soonTimer);
    soonTimer = setTimeout(() => {
      soonTimer = null;
      void tick().catch(() => {});
    }, Math.max(0, Math.min(10_000, delayMs)));
    soonTimer.unref?.();
  }

  function scheduleUpcoming() {
    if (!started || closed || soonTimer) return;
    let soonest = Infinity;
    const current = now();
    for (const agent of store.data.externalAgents || []) {
      const cfg = agent.wakeConfig;
      if (!cfg || active.has(agent.id)) continue;
      if (cfg.method === 'routine' && !cfg.fallback) continue;
      const work = readiness(agent);
      if (!work) continue;
      let target = work.readyAt;
      if (!cfg.attempt && cfg.cooldownUntil > target) target = cfg.cooldownUntil;
      const previous = cfg.attempt;
      if (previous && previous.id === work.id) continue;
      if (previous && previous.id !== work.id) {
        const cd = cooldownFor(cfg, cfg.method);
        if (cd > 0) target = Math.max(target, previous.at + cd);
      }
      const delta = target - current;
      if (delta > 0 && delta <= 10_000 && delta < soonest) soonest = delta;
    }
    if (Number.isFinite(soonest)) scheduleSoon(soonest + 25);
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
      ((previous.channel === 'events' || (previous.channel === 'webhook' && cfg.remote)) && previous.result === 'starting' && now() - previous.at >= 30_000));
    if (retry) {
      if (now() - previous.at < (previous.count || 1) * 30_000) return;
    } else if (previous?.channel === 'webhook' && cfg.fallback && now() - previous.at >= JOIN_WINDOW) {
      channel = 'desktop';
    } else if (previous) {
      const cd = cooldownFor(cfg, channel);
      if (previous.id === work.id || (cd > 0 && now() - previous.at < cd)) return;
    }

    // Persist the claim before making an external call, including across restarts.
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const attempt = { channel, at: now(), id: work.id, result: 'starting', count: retry ? (previous.count || 1) + 1 : 1 };
    cfg.attempt = attempt;
    cfg.cooldownUntil = now() + cooldownFor(cfg, channel);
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
    scheduleUpcoming();
  }

  async function resumeDesktop() {
    if (closed) return;
    for (const agent of store.data.externalAgents || []) {
      const cfg = agent.wakeConfig;
      if (!cfg || cfg.method !== 'desktop' || closed) continue;
      if (active.has(agent.id) || editing.has(agent.id) || waiting().has(agent.id) || !isLive(agent)) continue;
      if (cfg.cooldownUntil > now()) continue;
      if (agent.replyStartedAt && agent.replyStartedAt + REPLY_GRACE > now()) continue;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      active.set(agent.id, controller);
      try {
        const result = await desktop(agent, { mode: 'resume', signal });
        if (result === 'sent' && !closed && agent.wakeConfig === cfg) {
          cfg.cooldownUntil = now() + DESKTOP_COOLDOWN;
          cfg.attempt = { channel: 'desktop', at: now(), id: 'resume:' + now(), result: 'sent', count: 1 };
          store.save();
          onStateChange();
        }
      } catch {}
      finally { active.delete(agent.id); }
    }
  }

  return {
    configure, forget, cancel, tick, resumeDesktop, events, remoteOnline: () => remoteOnline,
    nudge() { scheduleSoon(0); },
    setRemoteOnline(online) {
      remoteOnline = online;
      if (!online) for (const agent of store.data.externalAgents || []) {
        if (agent.wakeConfig?.remote) active.get(agent.id)?.abort();
      }
    },
    canCheck: agent => Boolean(eligible(agent)),
    start() {
      started = true;
      if (!timer) timer = setInterval(() => { void tick().catch(() => {}); }, 10000);
      timer.unref?.();
      if (!resumeTimer) {
        resumeTimer = setTimeout(() => { resumeTimer = null; void resumeDesktop().catch(() => {}); }, 3000);
        resumeTimer.unref?.();
      }
    },
    close() {
      closed = true;
      started = false;
      clearInterval(timer);
      clearTimeout(soonTimer);
      clearTimeout(resumeTimer);
      for (const controller of active.values()) controller.abort();
    },
  };
}
