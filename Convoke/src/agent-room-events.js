// Dot subscribes through the same authenticated MCP resource that serves its Space tools.
// https://developers.openai.com/plugins/build/mcp-events
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { publicRequest, publicUrl } from './agent-room-https.js';
import { loadHook, storeHook } from './agent-room-secrets.js';

const NAME = 'room.message.created';
const definition = {
  name: NAME, delivery: ['webhook'],
  description: 'New messages need attention in this Convoke Space. Use room_read with if_needed true to claim unread messages.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  payloadSchema: { type: 'object', properties: { unread: { type: 'boolean' } }, required: ['unread'], additionalProperties: false },
};
const hash = text => createHash('sha256').update(text).digest('base64url');
const problem = (message, code = -32602, reason) => Object.assign(new Error(message), { code, ...(reason && { data: { reason } }) });

function callback(value) {
  const url = publicUrl(value);
  if (!/(^|\.)(chatgpt\.com|openai\.com)$/.test(url.hostname) || url.pathname === '/') throw problem('Expected a ChatGPT webhook URL.');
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

function signedRequest(request, hook, id, payload, now, signal) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(now / 1000));
  const sign = key => 'v1,' + createHmac('sha256', signingKey(key)).update(id + '.' + timestamp + '.' + body).digest('base64');
  const signatures = [sign(hook.secret)];
  if (hook.previousUntil > now) signatures.push(sign(hook.previous));
  return request(callback(hook.url), { body, signal, headers: {
    'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp,
    'webhook-signature': signatures.join(' '), 'X-MCP-Subscription-Id': hook.id,
  } });
}

export async function manageEvents({ store, agent, method, params = {}, now, request = publicRequest, signal, cancel }) {
  if (method === 'events/list') return { events: [definition] };
  if (!['events/subscribe', 'events/unsubscribe'].includes(method)) throw problem('Method not found.', -32601);
  const args = params.arguments === undefined ? {} : params.arguments;
  if (params.name !== NAME || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length ||
      params.delivery?.mode !== 'webhook' || params.cursor != null) throw problem('Invalid event or subscription arguments.');
  let url;
  try { url = callback(params.delivery.url); } catch { throw problem('Invalid ChatGPT webhook URL.'); }
  const id = 'sub_' + hash(JSON.stringify([agent.id, agent.spaceId, NAME, {}, url]));
  const previous = agent.wakeConfig;
  const same = previous?.method === 'events' && previous.subscription === id;
  if (method === 'events/unsubscribe') {
    if (same) cancel(true);
    return {};
  }
  const secret = params.delivery.secret;
  signingKey(secret);
  if (params.ttlMs != null && (!Number.isSafeInteger(params.ttlMs) || params.ttlMs < 1)) throw problem('Invalid subscription lifetime.');
  const grant = agent.remote;
  const current = () => !signal.aborted && grant && agent.remote === grant && agent.wakeConfig === previous && grant.accessUntil > now();
  const hook = { url, id, secret };
  if (same) {
    const saved = await loadHook(store, agent, signal);
    if (saved.id !== id || saved.url !== url) throw problem('Subscription needs to be reconnected.');
    if (saved.secret !== secret) Object.assign(hook, { previous: saved.secret, previousUntil: now() + 300_000 });
    else if (saved.previousUntil > now()) Object.assign(hook, { previous: saved.previous, previousUntil: saved.previousUntil });
  }
  let verifiedAt = same && previous.verifiedAt;
  if (!verifiedAt || verifiedAt < now() - 300_000 || hook.previous) {
    const challenge = randomBytes(32).toString('base64url');
    const timeout = AbortSignal.timeout(10_000);
    try {
      const { status, json } = await signedRequest(request, { url, id, secret }, 'verify_' + randomBytes(16).toString('hex'),
        { type: 'verification', challenge }, now(), AbortSignal.any([signal, timeout]));
      if (status < 200 || status >= 300 || typeof json?.challenge !== 'string' ||
          Buffer.byteLength(challenge) !== Buffer.byteLength(json.challenge) ||
          !timingSafeEqual(Buffer.from(challenge), Buffer.from(json.challenge))) throw new Error();
    } catch {
      throw problem('Callback verification failed.', -32015, timeout.aborted ? 'timeout' : 'challenge_failed');
    }
    verifiedAt = now();
  }
  await storeHook(store, agent, hook, current);
  if (!same) cancel(false);
  const expiresAt = now() + Math.min(params.ttlMs ?? 86400_000, 7 * 86400_000);
  agent.wakeConfig = { ...(same ? previous : { method: 'events', enabledAt: now(), remote: true }),
    subscription: id, expiresAt, verifiedAt };
  return { id, refreshBefore: new Date(expiresAt).toISOString(), cursor: null, truncated: false };
}

export async function deliverEvent({ store, agent, work, config, request = publicRequest, now, signal }) {
  const hook = await loadHook(store, agent, signal);
  signal.throwIfAborted();
  if (hook.id !== config.subscription || !agent.remote || config.expiresAt <= now() || agent.remote.refreshUntil <= now()) return 'expired';
  const eventId = 'evt_' + hash(hook.id + ':' + work.id);
  const { status } = await signedRequest(request, hook, eventId,
    { eventId, name: NAME, timestamp: work.createdAt, data: { unread: true }, cursor: null }, now(), signal);
  if (status === 410) return 'expired';
  if (status === 429 || status === 408 || status >= 500) return 'retry';
  return status >= 200 && status < 300 ? 'delivered' : 'declined';
}
