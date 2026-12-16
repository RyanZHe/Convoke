// Agent Network wake machinery: durable outbox dispatch, coalescing/retry/backoff, Dot MCP events,
// Grok webhook delivery, and Windows desktop wake. Wake payloads never include message content.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { NetworkError, invalidInput, isPlainObject } from './agent-network-contract.js';
import { publicRequest, publicUrl } from './agent-room-https.js';
import { desktopNudge, networkMarker } from './agent-room-windows.js';
import {
  clearNetworkSecret, loadNetworkSecret, networkSecretExists, storeNetworkSecret,
} from './agent-network-secrets.js';

export const NETWORK_EVENT_NAME = 'network.message.created';
const EVENT_DEFINITION = Object.freeze({
  name: NETWORK_EVENT_NAME,
  delivery: ['webhook'],
  description: 'New messages need attention in Convoke Agent Network. Use inbox_read with if_needed true to claim unread messages.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  payloadSchema: {
    type: 'object', properties: { unread: { type: 'boolean' } }, required: ['unread'], additionalProperties: false,
  },
});
const DEFAULT_RETRY_DELAYS = Object.freeze([15_000, 60_000, 300_000]);
const MAX_COALESCE_ROWS = 100;
const CALLBACK_HOSTS = /(^|\.)(chatgpt\.com|openai\.com)$/;
const WEBHOOK_HOSTS = /(^|\.)(grok\.com|grokbot\.com|x\.ai|cursor\.com|cursor\.sh)$/;
const hash = text => createHash('sha256').update(text).digest('base64url');
const DESKTOP_APP_BY_PROVIDER = Object.freeze({ openai: 'dot', anthropic: 'duet', xai: 'grok' });
export const DESKTOP_APP_NAMES = Object.freeze({ dot: 'ChatGPT', duet: 'Claude', grok: 'Grok' });

export function desktopAppFor(agent) {
  return DESKTOP_APP_BY_PROVIDER[agent?.provider] || null;
}

// What Convoke types into the agent's marked chat. It names no sender and carries no message text.
export function desktopWakeText(agentId) {
  return `${networkMarker(agentId)} - New Convoke Agent Network messages are waiting. Call inbox_read with if_needed set to true (or run the launcher check command), handle them, then stop.`;
}

const DESKTOP_RESULTS = Object.freeze({
  sent: { outcome: 'accepted', detail: 'desktop_sent' },
  busy: { outcome: 'retry', detail: 'desktop_busy' },
  window: { outcome: 'retry', detail: 'desktop_window' },
  composer: { outcome: 'rejected', detail: 'desktop_composer' },
});
const iso = ms => new Date(ms).toISOString();

function problem(message, code = -32602, reason) {
  return Object.assign(new Error(message), { code, ...(reason && { data: { reason } }) });
}

function callbackUrl(value) {
  const url = publicUrl(value);
  if (!CALLBACK_HOSTS.test(url.hostname) || url.pathname === '/') throw new Error('Expected a ChatGPT webhook URL.');
  return url.href;
}

function signingKey(secret) {
  if (typeof secret !== 'string' || !/^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(secret)) throw problem('Invalid signing key.');
  const bytes = Buffer.from(secret.slice(6), 'base64');
  if (bytes.length < 24 || bytes.length > 64 || bytes.toString('base64').replace(/=+$/, '') !== secret.slice(6).replace(/=+$/, '')) {
    throw problem('Invalid signing key.');
  }
  return bytes;
}

function signedRequest({ request, hook, id, payload, nowMs, signal }) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(nowMs / 1000));
  const sign = secret => 'v1,' + createHmac('sha256', signingKey(secret)).update(id + '.' + timestamp + '.' + body).digest('base64');
  const signatures = [sign(hook.secret)];
  if (hook.previous && hook.previousUntil > nowMs) signatures.push(sign(hook.previous));
  return request(callbackUrl(hook.url), {
    body, signal, headers: {
      'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp,
      'webhook-signature': signatures.join(' '), 'X-MCP-Subscription-Id': hook.id,
    },
  });
}

function validateWebhook(url, key) {
  const target = typeof url === 'string' && url.length <= 2048 && URL.parse(url);
  if (!target || target.protocol !== 'https:' || target.username || target.password || target.port || target.hash ||
      target.pathname === '/' || !WEBHOOK_HOSTS.test(target.hostname)) {
    throw new Error('Enter the HTTPS webhook URL from the Grok Bot routine.');
  }
  const token = typeof key === 'string' && key.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i, '');
  if (!token || !/^[\x21-\x7e]{1,4096}$/.test(token)) throw new Error('Enter the webhook key from Grok Bot.');
  return { url: target.href, key: token };
}

function publicWakeRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    agent_id: row.agent_id,
    trigger_delivery_id: row.trigger_delivery_id ?? null,
    from_inbox_seq: Number(row.from_inbox_seq),
    to_inbox_seq: Number(row.to_inbox_seq),
    channel: row.channel ?? null,
    state: row.state,
    attempt_count: Number(row.attempt_count),
    retry_after: row.retry_after ?? null,
    event_id: row.event_id ?? null,
    last_result: row.last_result ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createAgentNetworkWake({
  service, now = Date.now, fetchImpl = fetch, request = publicRequest, random = Math.random,
  retryDelaysMs = DEFAULT_RETRY_DELAYS, maxAttempts, tickMs = 5000, dispatchTimeoutMs = 15_000,
  desktop = desktopNudge, platform = process.platform,
} = {}) {
  if (!service?.store) throw new TypeError('Agent Network wake requires the Agent Network service.');
  if (!Array.isArray(retryDelaysMs) || !retryDelaysMs.length || retryDelaysMs.some(delay => !Number.isSafeInteger(delay) || delay < 1)) {
    throw new TypeError('retryDelaysMs must contain positive integers.');
  }
  const retryDelays = [...retryDelaysMs];
  const maxTries = maxAttempts === undefined ? retryDelays.length + 1 : maxAttempts;
  if (!Number.isSafeInteger(maxTries) || maxTries < 1) throw new TypeError('maxAttempts must be a positive integer.');
  if (!Number.isSafeInteger(tickMs) || tickMs < 1) throw new TypeError('tickMs must be a positive integer.');
  const ownerNetworkId = service.ownerNetworkId;
  const db = () => service.store.db;
  const atIso = () => iso(now());
  const randomFactor = () => {
    const value = Number(random());
    return 0.8 + 0.4 * (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5);
  };

  let closed = false;
  let started = false;
  let tickTimer = null;
  let nudgeTimer = null;
  const controllers = new Set();
  const processingAgents = new Set();

  function audit(actorId, operation, objectType, objectId, outcome, reason, at = atIso()) {
    service.store.audit({ actorId, operation, objectType, objectId, outcome, reason, at });
  }

  function eventRow(agentId) {
    return db().prepare('SELECT * FROM network_event_subscriptions WHERE agent_id = ? AND owner_network_id = ?')
      .get(agentId, ownerNetworkId) || null;
  }

  function desktopRow(agentId) {
    return db().prepare('SELECT * FROM network_desktop_wake WHERE agent_id = ? AND owner_network_id = ?')
      .get(agentId, ownerNetworkId) || null;
  }

  function desktopInfo(agent) {
    const app = desktopAppFor(agent);
    const row = desktopRow(agent.id);
    return {
      available: platform === 'win32' && Boolean(app),
      enabled: Boolean(row) && platform === 'win32' && Boolean(app),
      app,
      app_name: app ? DESKTOP_APP_NAMES[app] : null,
      enabled_at: row?.enabled_at ?? null,
      last_setup_at: row?.last_setup_at ?? null,
    };
  }

  function supportsEvents(principal) {
    if (!principal || typeof principal !== 'object' || principal.kind === 'local') return false;
    let agent;
    try { agent = service.getAgent(principal.agentId); } catch { return false; }
    return Boolean(agent && agent.provider === 'openai' && agent.status !== 'revoked');
  }

  function requireEventsPrincipal(principal) {
    let actor;
    try {
      actor = service.registry.requirePrincipal(principal, { allowPaused: false });
    } catch (error) {
      throw problem(error?.message || 'Connection unavailable.', -32000);
    }
    if (!supportsEvents(actor)) throw problem('Method not found.', -32601);
    return actor;
  }

  function cancelQueuedForAgent(agentId, reason, at = atIso()) {
    const count = Number(db().prepare(`
      SELECT COUNT(*) AS count FROM wake_outbox
      WHERE agent_id = ? AND state IN ('PENDING', 'RETRY_WAIT')
    `).get(agentId).count);
    if (!count) return 0;
    service.store.transaction(() => {
      db().prepare(`
        UPDATE wake_outbox
        SET state = 'CANCELED', last_result = ?, retry_after = NULL, updated_at = ?
        WHERE agent_id = ? AND state IN ('PENDING', 'RETRY_WAIT')
      `).run(reason, at, agentId);
      audit('system', 'wake.canceled', 'agent', agentId, 'canceled', reason, at);
    });
    return count;
  }

  function dropEventSubscription(agentId, reason = 'credential_revoked') {
    const row = eventRow(agentId);
    const file = networkSecretExists(service, agentId, 'events');
    if (!row && !file) return;
    service.store.transaction(() => {
      db().prepare('DELETE FROM network_event_subscriptions WHERE agent_id = ? AND owner_network_id = ?')
        .run(agentId, ownerNetworkId);
      audit('system', 'wake.events_cleared', 'agent', agentId, 'rejected', reason, atIso());
    });
    clearNetworkSecret(service, agentId, 'events');
  }

  function rearmNoChannel(agentId) {
    const at = atIso();
    service.store.transaction(() => {
      const result = db().prepare(`
        UPDATE wake_outbox
        SET state = 'PENDING', attempt_count = 0, retry_after = NULL, last_result = NULL, updated_at = ?
        WHERE agent_id = ? AND (
          state = 'UNAVAILABLE'
          OR (state = 'FAILED' AND last_result IN ('subscription_expired', 'subscription_unavailable', 'webhook_unavailable', 'webhook_invalid', 'retry_limit', 'desktop_window', 'desktop_busy', 'desktop_failed', 'desktop_composer'))
        )
      `).run(at, agentId);
      if (Number(result.changes) > 0) {
        audit('system', 'wake.rearmed', 'agent', agentId, 'accepted', `${Number(result.changes)} wake(s)`, at);
      }
    });
  }

  async function handleEvents(principal, method, params = {}, signal) {
    const actor = requireEventsPrincipal(principal);
    if (method === 'events/list') return { events: [EVENT_DEFINITION] };
    if (!['events/subscribe', 'events/unsubscribe'].includes(method)) throw problem('Method not found.', -32601);
    const args = params?.arguments === undefined ? {} : params.arguments;
    if (params?.name !== NETWORK_EVENT_NAME || !isPlainObject(args) || Object.keys(args).length ||
        params.delivery?.mode !== 'webhook' || params.cursor != null) {
      throw problem('Invalid event or subscription arguments.');
    }
    let url;
    try { url = callbackUrl(params.delivery.url); } catch { throw problem('Invalid ChatGPT webhook URL.'); }
    const id = 'sub_' + hash(JSON.stringify([actor.agentId, NETWORK_EVENT_NAME, {}, url]));
    const previous = eventRow(actor.agentId);
    const same = previous?.subscription_id === id && previous?.event_name === NETWORK_EVENT_NAME;
    if (method === 'events/unsubscribe') {
      if (same) {
        const at = atIso();
        service.store.transaction(() => {
          db().prepare('DELETE FROM network_event_subscriptions WHERE agent_id = ? AND owner_network_id = ?')
            .run(actor.agentId, ownerNetworkId);
          cancelQueuedForAgent(actor.agentId, 'unsubscribed', at);
          audit(actor.agentId, 'wake.events_unsubscribed', 'agent', actor.agentId, 'accepted', null, at);
        });
        clearNetworkSecret(service, actor.agentId, 'events');
        nudge();
      }
      return {};
    }
    const secret = params.delivery.secret;
    signingKey(secret);
    if (params.ttlMs != null && (!Number.isSafeInteger(params.ttlMs) || params.ttlMs < 1)) {
      throw problem('Invalid subscription lifetime.');
    }
    if (signal?.aborted) throw signal.reason || new Error('Aborted.');
    const atMs = now();
    let saved = null;
    if (same) {
      try { saved = await loadNetworkSecret(service, actor.agentId, 'events', signal); } catch {}
    }
    const reusable = Boolean(same && saved && saved.id === id && saved.url === url);
    const hook = { url, id, secret };
    let verifiedAt = reusable && previous?.verified_at ? Date.parse(previous.verified_at) : null;
    if (reusable) {
      if (saved.secret !== secret) {
        Object.assign(hook, { previous: saved.secret, previousUntil: atMs + 300_000 });
      } else if (saved.previous && saved.previousUntil > atMs) {
        Object.assign(hook, { previous: saved.previous, previousUntil: saved.previousUntil });
      }
    }
    const expiresAtMs = atMs + Math.min(params.ttlMs ?? 86400_000, 7 * 86400_000);
    const needsVerify = !reusable || !verifiedAt || !Number.isFinite(verifiedAt) || verifiedAt < atMs - 300_000 || Boolean(hook.previous);
    if (needsVerify) {
      const challenge = randomBytes(32).toString('base64url');
      const timeout = AbortSignal.timeout(10_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const { status, json } = await signedRequest({
          request, hook, id: 'verify_' + randomBytes(16).toString('hex'),
          payload: { type: 'verification', challenge }, nowMs: atMs, signal: combined,
        });
        if (status < 200 || status >= 300 || typeof json?.challenge !== 'string' ||
            Buffer.byteLength(challenge) !== Buffer.byteLength(json.challenge) ||
            !timingSafeEqual(Buffer.from(challenge), Buffer.from(json.challenge))) throw new Error();
      } catch (error) {
        if (signal?.aborted) throw error;
        throw problem('Callback verification failed.', -32015, timeout.aborted ? 'timeout' : 'challenge_failed');
      }
      verifiedAt = atMs;
    }
    try {
      const currentActor = service.registry.requirePrincipal(principal, { allowPaused: false });
      if (!supportsEvents(currentActor)) throw new Error();
    } catch {
      throw problem('Connection unavailable.', -32000);
    }
    const current = () => {
      try {
        const active = service.registry.requirePrincipal(principal, { allowPaused: false });
        return supportsEvents(active);
      } catch {
        return false;
      }
    };
    try {
      await storeNetworkSecret(service, actor.agentId, 'events', hook, current);
    } catch {
      throw problem('Connection unavailable.', -32000);
    }
    const storedAt = atIso();
    service.store.transaction(() => {
      const verified = verifiedAt ? iso(verifiedAt) : null;
      db().prepare(`
        INSERT INTO network_event_subscriptions (
          agent_id, owner_network_id, subscription_id, event_name, expires_at, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET
          subscription_id = excluded.subscription_id, event_name = excluded.event_name,
          expires_at = excluded.expires_at, verified_at = excluded.verified_at, updated_at = excluded.updated_at
      `).run(actor.agentId, ownerNetworkId, id, NETWORK_EVENT_NAME, iso(expiresAtMs), verified, storedAt, storedAt);
      audit(actor.agentId, 'wake.events_subscribed', 'agent', actor.agentId, 'accepted',
        reusable ? 'refreshed' : 'subscribed', storedAt);
    });
    rearmNoChannel(actor.agentId);
    nudge();
    return { id, refreshBefore: iso(expiresAtMs), cursor: null, truncated: false };
  }

  async function configureWebhook(agentId, input = {}) {
    if (!isPlainObject(input)) throw invalidInput('Input must be an object.');
    for (const key of Object.keys(input)) {
      if (!['url', 'key'].includes(key)) throw invalidInput(`Unknown field: ${key.length > 64 ? '(long field name)' : key}.`);
    }
    let agent;
    try { agent = service.getAgent(agentId); } catch { agent = null; }
    if (!agent || agent.status === 'revoked') throw invalidInput('Agent not found.');
    if (agent.provider !== 'xai') throw invalidInput('Network webhook wake is available for Grok (xai) identities.');
    let hook;
    try { hook = validateWebhook(input.url, input.key); } catch (error) { throw invalidInput(error.message); }
    try {
      await storeNetworkSecret(service, agentId, 'webhook', hook, () => {
        const current = service.getAgent(agentId);
        return Boolean(current && current.status !== 'revoked');
      });
    } catch {
      throw invalidInput('Webhook settings could not be saved.');
    }
    const at = atIso();
    service.store.transaction(() => {
      audit(service.ownerPrincipalId, 'wake.webhook_configured', 'agent', agentId, 'accepted', null, at);
    });
    rearmNoChannel(agentId);
    nudge();
    return { agent_id: agentId, method: 'webhook', configured: true };
  }

  function removeWebhook(agentId) {
    let agent;
    try { agent = service.getAgent(agentId); } catch { agent = null; }
    if (!agent || agent.status === 'revoked') throw invalidInput('Agent not found.');
    clearNetworkSecret(service, agentId, 'webhook');
    const at = atIso();
    service.store.transaction(() => {
      audit(service.ownerPrincipalId, 'wake.webhook_removed', 'agent', agentId, 'accepted', null, at);
    });
    nudge();
    return { agent_id: agentId, method: 'off', configured: false };
  }

  // The method shown is the one dispatch uses first: Dot events, then a Grok webhook, then
  // desktop wake. `desktop` always describes the desktop option.
  function wakeStatus(agentId) {
    let agent;
    try { agent = service.getAgent(agentId); } catch { agent = null; }
    if (!agent) throw invalidInput('Agent not found.');
    const at = atIso();
    const desktop = desktopInfo(agent);
    const row = eventRow(agentId);
    if (row && row.expires_at > at && networkSecretExists(service, agentId, 'events')) {
      return {
        method: 'events', configured: true, subscription_id: row.subscription_id,
        expires_at: row.expires_at, verified_at: row.verified_at, desktop,
      };
    }
    if (networkSecretExists(service, agentId, 'webhook')) return { method: 'webhook', configured: true, desktop };
    if (desktop.enabled) return { method: 'desktop', configured: true, desktop };
    if (row) return { method: 'events', configured: false, expired: row.expires_at <= at, expires_at: row.expires_at, desktop };
    return { method: 'off', configured: false, desktop };
  }

  function requireDesktopAgent(agentId) {
    let agent;
    try { agent = service.getAgent(agentId); } catch { agent = null; }
    if (!agent || agent.status === 'revoked') throw invalidInput('Agent not found.');
    const app = desktopAppFor(agent);
    if (!app) throw invalidInput('Desktop wake works with ChatGPT, Claude, and Grok agents.');
    if (platform !== 'win32') throw invalidInput('Desktop wake needs Convoke running on Windows.');
    return { agent, app };
  }

  function configureDesktop(agentId, { enabled } = {}) {
    if (typeof enabled !== 'boolean') throw invalidInput('enabled must be true or false.');
    const { app } = requireDesktopAgent(agentId);
    const at = atIso();
    service.store.transaction(() => {
      if (enabled) {
        db().prepare(`
          INSERT INTO network_desktop_wake (agent_id, owner_network_id, app, enabled_at, last_setup_at)
          VALUES (?, ?, ?, ?, NULL)
          ON CONFLICT (agent_id) DO UPDATE SET app = excluded.app
        `).run(agentId, ownerNetworkId, app, at);
      } else {
        db().prepare('DELETE FROM network_desktop_wake WHERE agent_id = ? AND owner_network_id = ?').run(agentId, ownerNetworkId);
      }
      audit(service.ownerPrincipalId, enabled ? 'wake.desktop_enabled' : 'wake.desktop_disabled', 'agent', agentId, 'accepted', app, at);
    });
    if (enabled) rearmNoChannel(agentId);
    nudge();
    return wakeStatus(agentId);
  }

  function clearDesktop(agentId) {
    db().prepare('DELETE FROM network_desktop_wake WHERE agent_id = ? AND owner_network_id = ?').run(agentId, ownerNetworkId);
  }

  // Sends the agent's instructions, which start with its marker, into the one open app window.
  // That chat becomes the agent's marked chat; later wakes only ever type into it.
  async function desktopSetup(agentId, instructions, { signal } = {}) {
    const { app } = requireDesktopAgent(agentId);
    const marker = networkMarker(agentId);
    if (typeof instructions !== 'string' || !instructions.includes(marker)) throw invalidInput('Setup instructions must include the chat marker.');
    let result;
    try {
      result = await desktop({ app, marker, mode: 'join', manual: true, text: instructions, signal });
    } catch {
      result = 'failed';
    }
    const at = atIso();
    if (result === 'sent') {
      service.store.transaction(() => {
        db().prepare(`
          INSERT INTO network_desktop_wake (agent_id, owner_network_id, app, enabled_at, last_setup_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (agent_id) DO UPDATE SET app = excluded.app, last_setup_at = excluded.last_setup_at
        `).run(agentId, ownerNetworkId, app, at, at);
        audit(service.ownerPrincipalId, 'wake.desktop_setup', 'agent', agentId, 'accepted', app, at);
      });
      rearmNoChannel(agentId);
      nudge();
    } else {
      service.store.transaction(() => {
        audit(service.ownerPrincipalId, 'wake.desktop_setup', 'agent', agentId, 'rejected', `desktop_${result}`, at);
      });
    }
    return { result, wake: wakeStatus(agentId) };
  }

  // Looks for the marked chat without typing anything.
  async function desktopTest(agentId, { signal } = {}) {
    const { app } = requireDesktopAgent(agentId);
    let result;
    try {
      result = await desktop({ app, marker: networkMarker(agentId), mode: 'wake', probe: true, manual: true, signal });
    } catch {
      result = 'failed';
    }
    return { result };
  }

  // Dot network events arrive over the remote MCP resource, so they need a remote credential.
  // A Grok webhook only signals the agent to check its inbox, which works with any active
  // credential, including the local launcher's.
  function hasUsableCredential(agentId, at, { remoteOnly }) {
    if (!remoteOnly) {
      const any = db().prepare(`
        SELECT 1 AS found FROM agent_grants
        WHERE agent_id = ? AND owner_network_id = ? AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ?) LIMIT 1
      `).get(agentId, ownerNetworkId, at);
      if (any) return true;
    }
    const oauth = db().prepare(`
      SELECT o.refresh_until, o.grant_id, g.revoked_at FROM network_oauth o
      LEFT JOIN agent_grants g ON g.id = o.grant_id
      WHERE o.agent_id = ? AND o.owner_network_id = ?
    `).get(agentId, ownerNetworkId);
    if (oauth && oauth.grant_id && !oauth.revoked_at && oauth.refresh_until && oauth.refresh_until > at) return true;
    return Boolean(db().prepare(`
      SELECT 1 AS found FROM agent_grants
      WHERE agent_id = ? AND owner_network_id = ? AND kind IN ('remote', 'bearer')
        AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) LIMIT 1
    `).get(agentId, ownerNetworkId, at));
  }

  function resolveChannel(agent, at) {
    const row = eventRow(agent.id);
    let eventProblem = null;
    if (row && agent.provider === 'openai') {
      if (row.expires_at <= at) eventProblem = { channel: null, terminalState: 'FAILED', detail: 'subscription_expired' };
      else if (!networkSecretExists(service, agent.id, 'events')) eventProblem = { channel: null, terminalState: 'UNAVAILABLE', detail: 'subscription_unavailable' };
      else return { channel: 'events' };
    }
    if (networkSecretExists(service, agent.id, 'webhook')) return { channel: 'webhook' };
    // Desktop wake also covers a Dot whose event subscription lapsed.
    if (desktopInfo(agent).enabled) return { channel: 'desktop' };
    return eventProblem || { channel: null, terminalState: 'UNAVAILABLE', detail: 'no_channel' };
  }

  function classifyRange(agentId, fromSeq, toSeq, at) {
    const rows = db().prepare(`
      SELECT d.state, d.available_at, m.sender_id, m.sender_kind
      FROM deliveries d JOIN messages m ON m.id = d.message_id
      WHERE d.recipient_id = ? AND d.inbox_seq BETWEEN ? AND ?
        AND d.state IN ('QUEUED', 'DEFERRED', 'CLAIMED')
      ORDER BY d.inbox_seq ASC
    `).all(agentId, fromSeq, toSeq);
    if (!rows.length) return { status: 'processed' };
    const contactStmt = db().prepare(`
      SELECT send_allowed, receive_allowed, paused, muted FROM contacts WHERE sender_id = ? AND recipient_id = ?
    `);
    let eligible = false;
    let deferredUntil = null;
    let paused = false;
    let muted = false;
    let denied = false;
    let pending = false;
    for (const row of rows) {
      if (row.state === 'CLAIMED') continue;
      if (row.state === 'DEFERRED') {
        if (!row.available_at) continue;
        if (row.available_at > at) {
          if (!deferredUntil || row.available_at < deferredUntil) deferredUntil = row.available_at;
          continue;
        }
      }
      pending = true;
      if (row.sender_kind === 'owner') { eligible = true; continue; }
      const contact = contactStmt.get(row.sender_id, agentId);
      if (!contact || !contact.send_allowed || !contact.receive_allowed) { denied = true; continue; }
      if (contact.paused) { paused = true; continue; }
      if (contact.muted) { muted = true; continue; }
      eligible = true;
    }
    if (eligible) return { status: 'eligible' };
    if (deferredUntil) return { status: 'deferred', deferUntil: deferredUntil };
    if (paused) return { status: 'paused' };
    if (muted) return { status: 'muted' };
    if (denied) return { status: 'permission_denied' };
    if (!pending && rows.some(row => row.state === 'CLAIMED')) return { status: 'claimed' };
    return { status: 'processed' };
  }

  function cancelRow(rowId, reason, at) {
    db().prepare(`
      UPDATE wake_outbox SET state = 'CANCELED', last_result = ?, retry_after = NULL, updated_at = ?
      WHERE id = ? AND state IN ('PENDING', 'RETRY_WAIT')
    `).run(reason, at, rowId);
    audit('system', 'wake.canceled', 'wake', rowId, 'canceled', reason, at);
  }

  function deferRow(rowId, retryAfter, at) {
    db().prepare(`
      UPDATE wake_outbox SET state = 'RETRY_WAIT', retry_after = ?, last_result = 'deferred', updated_at = ?
      WHERE id = ? AND state IN ('PENDING', 'RETRY_WAIT')
    `).run(retryAfter, at, rowId);
  }

  async function deliverEventWake(agentId, wake, signal) {
    const row = eventRow(agentId);
    if (!row || row.event_name !== NETWORK_EVENT_NAME) return { outcome: 'unavailable', detail: 'subscription_missing' };
    const at = atIso();
    if (row.expires_at <= at) return { outcome: 'expired', detail: 'subscription_expired' };
    let hook;
    try { hook = await loadNetworkSecret(service, agentId, 'events', signal); } catch { return { outcome: 'unavailable', detail: 'subscription_unavailable' }; }
    if (!hook || hook.id !== row.subscription_id) return { outcome: 'unavailable', detail: 'subscription_invalid' };
    try { callbackUrl(hook.url); } catch { return { outcome: 'unavailable', detail: 'subscription_invalid' }; }
    const payload = {
      eventId: wake.eventId,
      name: NETWORK_EVENT_NAME,
      timestamp: at,
      data: { unread: true },
      cursor: null,
    };
    const { status } = await signedRequest({ request, hook, id: wake.eventId, payload, nowMs: now(), signal });
    if (status === 410) return { outcome: 'expired', detail: 'subscription_expired' };
    if (status === 429 || status === 408 || status >= 500) return { outcome: 'retry', detail: `http_${status}` };
    if (status >= 200 && status < 300) return { outcome: 'accepted', detail: 'accepted' };
    return { outcome: 'rejected', detail: `http_${status}` };
  }

  async function deliverWebhookWake(agentId, wake, signal) {
    let hook;
    try { hook = await loadNetworkSecret(service, agentId, 'webhook', signal); } catch { return { outcome: 'unavailable', detail: 'webhook_unavailable' }; }
    let validated;
    try { validated = validateWebhook(hook?.url, hook?.key); } catch { return { outcome: 'unavailable', detail: 'webhook_invalid' }; }
    const response = await fetchImpl(validated.url, {
      method: 'POST', redirect: 'error', signal,
      headers: {
        Authorization: 'Bearer ' + validated.key,
        'Content-Type': 'application/json',
        'X-Convoke-Event-Id': wake.eventId,
      },
      body: JSON.stringify({ event: 'convoke.network.unread' }),
    });
    try { await response.body?.cancel?.(); } catch {}
    if (response.status === 429 || response.status >= 500) return { outcome: 'retry', detail: `http_${response.status}` };
    if (response.status >= 200 && response.status < 300) return { outcome: 'accepted', detail: 'accepted' };
    return { outcome: 'rejected', detail: `http_${response.status}` };
  }

  async function deliverDesktopWake(agent, signal) {
    const app = desktopAppFor(agent);
    if (!app || platform !== 'win32') return { outcome: 'unavailable', detail: 'desktop_unavailable' };
    const result = await desktop({ app, marker: networkMarker(agent.id), mode: 'wake', text: desktopWakeText(agent.id), signal });
    return DESKTOP_RESULTS[result] || { outcome: 'retry', detail: 'desktop_failed' };
  }

  async function attemptGroup(agent, rows, at) {
    const agentId = agent.id;
    const eligible = [];
    for (const row of rows) {
      const classification = classifyRange(agentId, Number(row.from_inbox_seq), Number(row.to_inbox_seq), at);
      if (classification.status === 'eligible') eligible.push(row);
      else if (classification.status === 'processed') cancelRow(row.id, 'processed', at);
      else if (classification.status === 'permission_denied') cancelRow(row.id, 'permission_denied', at);
      else if (classification.status === 'deferred') deferRow(row.id, classification.deferUntil, at);
      // paused, muted, and active-lease rows stay pending for a later check.
    }
    if (!eligible.length || closed) return null;
    const channelInfo = resolveChannel(agent, at);
    if (!channelInfo.channel) {
      service.store.transaction(() => {
        const update = db().prepare(`
          UPDATE wake_outbox SET state = ?, last_result = ?, retry_after = NULL, updated_at = ?
          WHERE id = ? AND state IN ('PENDING', 'RETRY_WAIT')
        `);
        for (const row of eligible) update.run(channelInfo.terminalState, channelInfo.detail, at, row.id);
        audit('system', channelInfo.terminalState === 'FAILED' ? 'wake.failed' : 'wake.unavailable', 'wake',
          eligible[0].id, channelInfo.terminalState === 'FAILED' ? 'failed' : 'unavailable', channelInfo.detail, at);
      });
      return {
        agentId,
        wakeId: eligible[0].id,
        outcome: channelInfo.terminalState === 'FAILED' ? 'expired' : 'unavailable',
        state: channelInfo.terminalState,
        detail: channelInfo.detail,
        coalesced: eligible.length - 1,
      };
    }
    eligible.sort((a, b) => Number(a.from_inbox_seq) - Number(b.from_inbox_seq) || String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
    const canonical = eligible[0];
    const minSeq = Math.min(...eligible.map(row => Number(row.from_inbox_seq)));
    const maxSeq = Math.max(...eligible.map(row => Number(row.to_inbox_seq)));
    const attempt = Number(canonical.attempt_count) + 1;
    if (attempt > maxTries) {
      service.store.transaction(() => {
        const update = db().prepare(`
          UPDATE wake_outbox SET state = 'FAILED', last_result = 'retry_limit', retry_after = NULL, updated_at = ?
          WHERE id = ? AND state IN ('PENDING', 'RETRY_WAIT')
        `);
        for (const row of eligible) update.run(at, row.id);
        audit('system', 'wake.failed', 'wake', canonical.id, 'failed', 'retry_limit', at);
      });
      return { agentId, wakeId: canonical.id, outcome: 'failed', state: 'FAILED', detail: 'retry_limit', coalesced: eligible.length - 1 };
    }
    const eventId = canonical.event_id || ('evt_' + createHash('sha256').update(`${agentId}:${canonical.id}`).digest('base64url').slice(0, 32));
    const claimed = service.store.transaction(() => {
      for (const row of eligible.slice(1)) {
        const changed = db().prepare(`
          UPDATE wake_outbox SET state = 'COALESCED', last_result = ?, retry_after = NULL, updated_at = ?
          WHERE id = ? AND state IN ('PENDING', 'RETRY_WAIT')
        `).run(`coalesced_into:${canonical.id}`, at, row.id);
        if (Number(changed.changes) !== 1) throw new Error('Wake changed while claiming.');
      }
      const changed = db().prepare(`
        UPDATE wake_outbox
        SET from_inbox_seq = ?, to_inbox_seq = ?, channel = ?, state = 'ATTEMPTED', attempt_count = ?,
            retry_after = NULL, event_id = ?, last_result = NULL, updated_at = ?
        WHERE id = ? AND state IN ('PENDING', 'RETRY_WAIT')
      `).run(minSeq, maxSeq, channelInfo.channel, attempt, eventId, at, canonical.id);
      if (Number(changed.changes) !== 1) throw new Error('Wake changed while claiming.');
      audit('system', 'wake.attempted', 'wake', canonical.id, 'attempted',
        `${channelInfo.channel} range ${minSeq}-${maxSeq}`, at);
      return true;
    });
    if (!claimed) return null;

    const controller = new AbortController();
    controllers.add(controller);
    const timeout = AbortSignal.timeout(dispatchTimeoutMs);
    const signal = AbortSignal.any([controller.signal, timeout]);
    let result;
    try {
      result = channelInfo.channel === 'events'
        ? await deliverEventWake(agentId, { eventId, id: canonical.id, minSeq, maxSeq }, signal)
        : channelInfo.channel === 'desktop'
          ? await deliverDesktopWake(agent, signal)
          : await deliverWebhookWake(agentId, { eventId, id: canonical.id, minSeq, maxSeq }, signal);
    } catch {
      if (closed) return { agentId, wakeId: canonical.id, outcome: 'closed', state: 'ATTEMPTED', detail: 'closed', coalesced: eligible.length - 1 };
      result = { outcome: 'retry', detail: signal.aborted ? 'timeout' : 'network_error' };
    } finally {
      controllers.delete(controller);
    }
    if (closed) {
      return { agentId, wakeId: canonical.id, outcome: 'closed', state: 'ATTEMPTED', detail: 'closed', coalesced: eligible.length - 1 };
    }
    const doneMs = now();
    const doneAt = iso(doneMs);
    let state;
    let lastResult;
    let retryAfter = null;
    if (result.outcome === 'accepted') {
      state = 'ACCEPTED'; lastResult = result.detail || 'accepted';
    } else if (result.outcome === 'retry') {
      if (attempt >= maxTries) {
        // Desktop wake keeps its reason (chat not found, composer busy) so the owner knows what to fix.
        state = 'FAILED'; lastResult = String(result.detail || '').startsWith('desktop_') ? result.detail : 'retry_limit';
      } else {
        const delay = retryDelays[Math.min(attempt - 1, retryDelays.length - 1)];
        retryAfter = iso(doneMs + Math.round(delay * randomFactor()));
        state = 'RETRY_WAIT'; lastResult = result.detail || 'retry';
      }
    } else if (result.outcome === 'expired') {
      state = 'FAILED'; lastResult = result.detail || 'subscription_expired';
    } else if (result.outcome === 'rejected') {
      state = 'FAILED'; lastResult = result.detail || 'rejected';
    } else {
      state = 'UNAVAILABLE'; lastResult = result.detail || 'unavailable';
    }
    service.store.transaction(() => {
      db().prepare(`
        UPDATE wake_outbox SET state = ?, last_result = ?, retry_after = ?, updated_at = ?
        WHERE id = ? AND state = 'ATTEMPTED'
      `).run(state, lastResult, retryAfter, doneAt, canonical.id);
      const operation = state === 'ACCEPTED' ? 'wake.accepted'
        : state === 'RETRY_WAIT' ? 'wake.retry_scheduled'
          : state === 'FAILED' ? 'wake.failed' : 'wake.unavailable';
      audit('system', operation, 'wake', canonical.id, state.toLowerCase(), lastResult, doneAt);
    });
    return {
      agentId, wakeId: canonical.id, channel: channelInfo.channel, attempt,
      outcome: result.outcome, state, detail: lastResult, retryAfter,
      eventId, fromInboxSeq: minSeq, toInboxSeq: maxSeq,
      coalesced: eligible.length - 1,
    };
  }

  async function processAgent(agentId, at) {
    const agent = service.getAgent(agentId);
    if (!agent || agent.status === 'revoked') {
      cancelQueuedForAgent(agentId, 'agent_revoked', at);
      return [];
    }
    if (agent.status === 'paused') return [];
    if (!hasUsableCredential(agentId, at, { remoteOnly: Boolean(eventRow(agentId)) })) {
      cancelQueuedForAgent(agentId, 'credential_revoked', at);
      dropEventSubscription(agentId, 'credential_revoked');
      return [];
    }
    const pending = Number(db().prepare(`
      SELECT COUNT(*) AS count FROM deliveries
      WHERE recipient_id = ? AND state IN ('QUEUED', 'CLAIMED', 'DEFERRED')
    `).get(agentId).count);
    if (!pending) {
      cancelQueuedForAgent(agentId, 'processed', at);
      return [];
    }
    const activeLease = db().prepare(`
      SELECT 1 AS found FROM deliveries
      WHERE recipient_id = ? AND state = 'CLAIMED' AND lease_until > ? LIMIT 1
    `).get(agentId, at);
    if (activeLease) return [];
    if (service.waiterCount(agentId) > 0) return [];
    const due = db().prepare(`
      SELECT * FROM wake_outbox
      WHERE agent_id = ? AND (state = 'PENDING' OR (state = 'RETRY_WAIT' AND (retry_after IS NULL OR retry_after <= ?)))
      ORDER BY from_inbox_seq ASC, created_at ASC, id ASC
    `).all(agentId, at);
    if (!due.length) return [];
    const groups = new Map();
    for (const row of due) {
      const key = Number(row.attempt_count);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const results = [];
    for (const group of groups.values()) {
      const batch = group.slice(0, MAX_COALESCE_ROWS);
      const result = await attemptGroup(agent, batch, at);
      if (result) results.push(result);
      if (group.length > MAX_COALESCE_ROWS) nudge();
    }
    return results;
  }

  async function dispatchDue({ agentId = null } = {}) {
    if (closed) return [];
    if (!agentId) {
      try { service.expireStale(); } catch { return []; }
    }
    const at = atIso();
    let agentIds;
    if (agentId) {
      agentIds = [agentId];
    } else {
      agentIds = db().prepare(`
        SELECT DISTINCT agent_id FROM wake_outbox
        WHERE state = 'PENDING' OR (state = 'RETRY_WAIT' AND (retry_after IS NULL OR retry_after <= ?))
      `).all(at).map(row => row.agent_id);
    }
    const results = [];
    for (const id of agentIds) {
      if (closed) break;
      if (processingAgents.has(id)) continue;
      processingAgents.add(id);
      try {
        results.push(...await processAgent(id, at));
      } catch {
        // A transient database or configuration error leaves rows for the next tick.
      } finally {
        processingAgents.delete(id);
      }
    }
    return results;
  }

  async function wakeNow(agentId) {
    let agent;
    try { agent = service.getAgent(agentId); } catch { agent = null; }
    if (!agent || agent.status === 'revoked') throw invalidInput('Agent not found.');
    if (agent.status === 'paused') throw new NetworkError('NETWORK_PAUSED', 'This agent is paused in Convoke Agent Network.');
    const at = atIso();
    const activeLease = db().prepare(`
      SELECT 1 AS found FROM deliveries WHERE recipient_id = ? AND state = 'CLAIMED' AND lease_until > ? LIMIT 1
    `).get(agentId, at);
    if (activeLease) return { queued: false, reason: 'active_lease' };
    if (service.waiterCount(agentId) > 0) return { queued: false, reason: 'local_listener' };
    const pending = db().prepare(`
      SELECT id, inbox_seq FROM deliveries
      WHERE recipient_id = ? AND (state = 'QUEUED' OR (state = 'DEFERRED' AND available_at IS NOT NULL AND available_at <= ?))
      ORDER BY inbox_seq ASC
    `).all(agentId, at);
    if (!pending.length) return { queued: false, reason: 'no_pending_work' };
    service.store.transaction(() => {
      const updated = db().prepare(`
        UPDATE wake_outbox
        SET state = 'PENDING', attempt_count = 0, retry_after = NULL, last_result = 'manual_wake', updated_at = ?
        WHERE agent_id = ? AND state IN ('PENDING', 'RETRY_WAIT', 'FAILED', 'UNAVAILABLE')
          AND EXISTS (
            SELECT 1 FROM deliveries d
            WHERE d.recipient_id = wake_outbox.agent_id
              AND d.inbox_seq BETWEEN wake_outbox.from_inbox_seq AND wake_outbox.to_inbox_seq
              AND (d.state = 'QUEUED' OR (d.state = 'DEFERRED' AND d.available_at IS NOT NULL AND d.available_at <= ?))
          )
      `).run(at, agentId, at);
      if (Number(updated.changes) === 0) {
        db().prepare(`
          INSERT INTO wake_outbox (
            id, owner_network_id, agent_id, trigger_delivery_id, from_inbox_seq, to_inbox_seq,
            channel, state, attempt_count, retry_after, event_id, last_result, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'PENDING', 0, NULL, NULL, 'manual_wake', ?, ?)
        `).run(service.newId('wk'), ownerNetworkId, agentId, pending.at(-1).id,
          Number(pending[0].inbox_seq), Number(pending.at(-1).inbox_seq), at, at);
      }
      audit(service.ownerPrincipalId, 'wake.manual', 'agent', agentId, 'accepted', `${pending.length} pending delivery(s)`, at);
    });
    await dispatchDue({ agentId });
    const latest = db().prepare(`
      SELECT * FROM wake_outbox WHERE agent_id = ? AND state <> 'COALESCED'
      ORDER BY updated_at DESC, id DESC LIMIT 1
    `).get(agentId);
    return { queued: true, wake: publicWakeRow(latest) };
  }

  function recover() {
    const rows = db().prepare("SELECT id, attempt_count FROM wake_outbox WHERE state = 'ATTEMPTED'").all();
    if (!rows.length) return 0;
    const at = atIso();
    service.store.transaction(() => {
      for (const row of rows) {
        if (Number(row.attempt_count) >= maxTries) {
          db().prepare("UPDATE wake_outbox SET state = 'FAILED', last_result = 'interrupted', retry_after = NULL, updated_at = ? WHERE id = ?")
            .run(at, row.id);
        } else {
          db().prepare("UPDATE wake_outbox SET state = 'RETRY_WAIT', last_result = 'interrupted', retry_after = ?, updated_at = ? WHERE id = ?")
            .run(at, at, row.id);
        }
      }
      audit('system', 'wake.recovered', 'outbox', 'wake_outbox', 'accepted', `${rows.length} interrupted attempt(s)`, at);
    });
    return rows.length;
  }

  function nudge() {
    if (!started || closed || nudgeTimer) return;
    nudgeTimer = setTimeout(() => {
      nudgeTimer = null;
      if (!closed) void dispatchDue().catch(() => {});
    }, 0);
    nudgeTimer.unref?.();
  }

  function start() {
    if (started || closed) return;
    started = true;
    tickTimer = setInterval(() => { if (!closed) void dispatchDue().catch(() => {}); }, tickMs);
    tickTimer.unref?.();
    nudge();
  }

  function close() {
    if (closed) return;
    closed = true;
    started = false;
    clearInterval(tickTimer);
    clearTimeout(nudgeTimer);
    tickTimer = null;
    nudgeTimer = null;
    unsubscribeDelivery?.();
    for (const controller of controllers) controller.abort();
    controllers.clear();
  }

  recover();
  const unsubscribeDelivery = service.onDelivery(() => nudge());

  return {
    supportsEvents,
    handleEvents,
    configureWebhook,
    removeWebhook,
    wakeStatus,
    configureDesktop,
    clearDesktop,
    desktopSetup,
    desktopTest,
    dispatchDue,
    wakeNow,
    recover,
    nudge,
    start,
    close,
  };
}
