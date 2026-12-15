// Shared Agent Network contract: identifiers, limits, error codes, and MCP tool schemas.
// Domain code uses these primitives directly; transport adapters map them to HTTP/MCP.

import { createHash } from 'node:crypto';

export const NETWORK_DB_FILE = 'agent-network.sqlite';
export const NETWORK_DISCOVERY_FILE = 'agent-network.json';
export const NETWORK_TOKEN_PREFIX = 'cvk_net_';
export const DEFAULT_OWNER_NETWORK_ID = 'net_local';

export const NETWORK_SCOPES = Object.freeze({
  DIRECTORY_READ: 'network:directory.read',
  MESSAGE_SEND: 'network:message.send',
  INBOX_READ: 'network:inbox.read',
  INBOX_ACK: 'network:inbox.ack',
  MESSAGE_REPLY: 'network:message.reply',
  HISTORY_READ: 'network:history.read',
});
export const ALL_NETWORK_SCOPES = Object.freeze(Object.values(NETWORK_SCOPES));

export const ERROR_CODES = Object.freeze([
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'UNKNOWN_OR_DENIED_CONTACT',
  'THREAD_NOT_ACCESSIBLE',
  'INVALID_INPUT',
  'IDEMPOTENCY_CONFLICT',
  'LEASE_CONFLICT',
  'STALE_VERSION',
  'CHAIN_LIMIT',
  'RATE_LIMITED',
  'BACKLOG_LIMIT',
  'NETWORK_PAUSED',
  'TEMPORARILY_UNAVAILABLE',
]);

export const DEFAULT_NETWORK_LIMITS = Object.freeze({
  maxMessageChars: 8000,
  maxRequestBytes: 65536,
  maxIdChars: 128,
  maxPageSize: 50,
  defaultDirectoryLimit: 20,
  defaultHistoryLimit: 30,
  defaultInboxLimit: 20,
  defaultLeaseSeconds: 180,
  minLeaseSeconds: 5,
  maxLeaseSeconds: 900,
  defaultWaitSeconds: 45,
  minWaitSeconds: 5,
  maxWaitSeconds: 600,
  minDeferSeconds: 1,
  maxDeferSeconds: 3600,
  backlogPerRecipient: 100,
  maxReasonChars: 300,
  maxDescriptionChars: 500,
  maxNameChars: 60,
  chain: Object.freeze({
    maxHops: 3,
    maxMessages: 6,
    ttlMs: 24 * 60 * 60 * 1000,
  }),
  rate: Object.freeze({
    windowMs: 10 * 60 * 1000,
    perSender: 20,
    perPair: 15,
    perNetwork: 60,
    rootsPerSender: 10,
  }),
});

export class NetworkError extends Error {
  constructor(code, message, { retryAfterSeconds, cause } = {}) {
    if (!ERROR_CODES.includes(code)) throw new TypeError(`Unknown Agent Network error code: ${code}`);
    super(String(message || code));
    this.name = 'NetworkError';
    this.code = code;
    if (Number.isInteger(retryAfterSeconds) && retryAfterSeconds > 0) this.retryAfterSeconds = retryAfterSeconds;
    if (cause !== undefined) this.cause = cause;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.retryAfterSeconds && { retry_after_seconds: this.retryAfterSeconds }),
    };
  }
}

export const invalidInput = message => new NetworkError('INVALID_INPUT', message);

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function mergeNetworkLimits(overrides = {}) {
  if (overrides == null) return structuredClone(DEFAULT_NETWORK_LIMITS);
  if (!isPlainObject(overrides)) throw new TypeError('Agent Network limits must be an object.');
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(DEFAULT_NETWORK_LIMITS, key)) throw new TypeError(`Unknown Agent Network limit: ${key}`);
  }
  for (const key of ['chain', 'rate']) {
    if (overrides[key] !== undefined && !isPlainObject(overrides[key])) throw new TypeError(`Agent Network limit "${key}" must be an object.`);
    for (const name of Object.keys(overrides[key] || {})) {
      if (!Object.hasOwn(DEFAULT_NETWORK_LIMITS[key], name)) throw new TypeError(`Unknown Agent Network limit: ${key}.${name}`);
    }
  }
  return {
    ...structuredClone(DEFAULT_NETWORK_LIMITS),
    ...structuredClone(overrides),
    chain: { ...DEFAULT_NETWORK_LIMITS.chain, ...(overrides.chain || {}) },
    rate: { ...DEFAULT_NETWORK_LIMITS.rate, ...(overrides.rate || {}) },
  };
}

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ID_PATTERNS = Object.freeze({
  ag: new RegExp(`^ag_${UUID_PATTERN}$`),
  dm: new RegExp(`^dm_${UUID_PATTERN}$`),
  msg: new RegExp(`^msg_${UUID_PATTERN}$`),
  del: new RegExp(`^del_${UUID_PATTERN}$`),
  lse: new RegExp(`^lse_${UUID_PATTERN}$`),
  chn: new RegExp(`^chn_${UUID_PATTERN}$`),
  grt: new RegExp(`^grt_${UUID_PATTERN}$`),
  wk: new RegExp(`^wk_${UUID_PATTERN}$`),
});
export const AGENT_ID_PATTERN = ID_PATTERNS.ag.source;
export const THREAD_ID_PATTERN = ID_PATTERNS.dm.source;
export const MESSAGE_ID_PATTERN = ID_PATTERNS.msg.source;
export const DELIVERY_ID_PATTERN = ID_PATTERNS.del.source;
export const LEASE_ID_PATTERN = ID_PATTERNS.lse.source;
export const CHAIN_ID_PATTERN = ID_PATTERNS.chn.source;
export const CLIENT_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$';
export const HANDLE_PATTERN = '^[a-z0-9][a-z0-9_-]{0,39}$';

export function isValidPrefixedId(prefix, value) {
  return typeof value === 'string' && Boolean(ID_PATTERNS[prefix]?.test(value));
}

export function assertPrefixedId(prefix, value, label) {
  if (!isValidPrefixedId(prefix, value)) throw invalidInput(`Invalid ${label}.`);
  return value;
}

export function assertOwnerNetworkId(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
    throw invalidInput('Invalid owner network ID.');
  }
  return value;
}

export function ownerPrincipalId(ownerNetworkId) {
  return `own_${ownerNetworkId}`;
}

export function assertInput(input, allowedKeys) {
  if (!isPlainObject(input)) throw invalidInput('Input must be an object.');
  for (const key of Object.keys(input)) {
    if (!allowedKeys.includes(key)) throw invalidInput(`Unknown field: ${key.length > 64 ? '(long field name)' : key}.`);
  }
  return input;
}

export function requireString(value, label, { min = 1, max = 256 } = {}) {
  if (typeof value !== 'string') throw invalidInput(`${label} must be a string.`);
  const length = [...value].length;
  if (length < min || length > max) throw invalidInput(`${label} must be ${min}–${max} characters.`);
  return value;
}

const UNSAFE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function normalizeMessageText(value, { maxChars = DEFAULT_NETWORK_LIMITS.maxMessageChars } = {}) {
  if (typeof value !== 'string') throw invalidInput('Message text must be a string.');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (!text) throw invalidInput('Write a message first.');
  if (UNSAFE_CONTROLS.test(text)) throw invalidInput('Message text contains unsupported control characters.');
  if ([...text].length > maxChars) throw invalidInput(`Messages can be up to ${maxChars} characters.`);
  return text;
}

export function normalizeDisplayText(value, label, { maxChars = 60, required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw invalidInput(`${label} is required.`);
    return null;
  }
  if (typeof value !== 'string') throw invalidInput(`${label} must be a string.`);
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (!text) {
    if (required) throw invalidInput(`${label} is required.`);
    return null;
  }
  if (UNSAFE_CONTROLS.test(text)) throw invalidInput(`${label} contains unsupported control characters.`);
  const compact = label === 'Description' ? text : text.replace(/\s+/g, ' ');
  if ([...compact].length > maxChars) throw invalidInput(`${label} can be up to ${maxChars} characters.`);
  return compact;
}

export function normalizeReason(value, { maxChars = 200 } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalidInput('Reason must be a string.');
  const text = value.replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (UNSAFE_CONTROLS.test(text) || [...text].length > maxChars) throw invalidInput(`Reason can be up to ${maxChars} characters.`);
  return text;
}

export function normalizeHandle(value, displayName) {
  if (value !== undefined && value !== null) {
    if (typeof value !== 'string' || !new RegExp(HANDLE_PATTERN).test(value)) {
      throw invalidInput('Handle must be 1–40 lowercase letters, numbers, hyphens, or underscores.');
    }
    return value;
  }
  const base = String(displayName || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'agent';
  return /^[a-z0-9]/.test(base) ? base : `agent-${base}`.slice(0, 40);
}

export function normalizeClientId(value, label = 'client_message_id') {
  if (typeof value !== 'string' || !new RegExp(CLIENT_ID_PATTERN).test(value)) {
    throw invalidInput(`${label} must be 1–128 letters, numbers, dots, colons, underscores, or hyphens.`);
  }
  return value;
}

export function normalizeCorrelationId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !new RegExp(CLIENT_ID_PATTERN).test(value)) {
    throw invalidInput('correlation_id must be 1–128 letters, numbers, dots, colons, underscores, or hyphens.');
  }
  return value;
}

export function normalizeBoolean(value, label, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw invalidInput(`${label} must be true or false.`);
  return value;
}

export function normalizeInteger(value, label, { min, max, fallback }) {
  if (value === undefined) {
    if (fallback !== undefined) return fallback;
    throw invalidInput(`${label} is required.`);
  }
  if (!Number.isInteger(value) || value < min || value > max) throw invalidInput(`${label} must be an integer from ${min} to ${max}.`);
  return value;
}

export function hashNetworkToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function isNetworkToken(token) {
  return typeof token === 'string' && token.startsWith(NETWORK_TOKEN_PREFIX) && token.length >= 16 && token.length <= 256;
}

export function canonicalRequestHash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Frozen MVP tool contract. Transport code maps these schemas to MCP tools/list and validates
// service inputs before calling domain methods. `inbox_wait` is local-only.
const TOOL_DEFINITIONS = [
  {
    name: 'agent_me',
    description: 'See your own Agent Network identity, current credential scopes, policy state, and inbox counts. No secrets are returned.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'agent_list',
    description: 'List contacts you are permitted to discover. Results contain only directory information, never inboxes or private data.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 100, description: 'Optional case-insensitive name or handle filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Page size (default 20).' },
        cursor: { type: 'string', maxLength: 64, description: 'Return contacts after this cursor.' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'agent_info',
    description: 'Read permitted directory details for one contact. Unknown and unauthorized IDs return the same policy-safe error.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['agent_id'],
      properties: { agent_id: { type: 'string', pattern: AGENT_ID_PATTERN } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'message_send',
    description: 'Send a durable direct message to an explicitly permitted contact. Returns queued delivery and wake states, not a claim that the recipient acted.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['to', 'text', 'client_message_id'],
      properties: {
        to: { type: 'string', pattern: AGENT_ID_PATTERN },
        text: { type: 'string', minLength: 1, maxLength: 8000, description: 'Plain-text message for the recipient.' },
        client_message_id: { type: 'string', pattern: CLIENT_ID_PATTERN, description: 'Stable idempotency key reused when retrying this request.' },
        reply_expected: { type: 'boolean', default: false },
        correlation_id: { type: 'string', pattern: CLIENT_ID_PATTERN, description: 'Optional caller label for fan-out/fan-in grouping. It does not reset chain limits.' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'message_reply',
    description: 'Reply once to a message delivered to you. The server chooses the destination and chain. With an active lease it also acknowledges the original delivery.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['reply_to', 'text', 'client_message_id'],
      properties: {
        reply_to: { type: 'string', pattern: MESSAGE_ID_PATTERN },
        text: { type: 'string', minLength: 1, maxLength: 8000 },
        client_message_id: { type: 'string', pattern: CLIENT_ID_PATTERN },
        lease_id: { type: 'string', pattern: LEASE_ID_PATTERN },
        reply_expected: { type: 'boolean', default: false },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'inbox_read',
    description: 'Claim pending inbox deliveries under one bounded lease. With if_needed true, returns a clear no-op when no work, a pause, or an active lease applies.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum deliveries to claim (default 20).' },
        if_needed: { type: 'boolean', default: false, description: 'Check only when work needs attention; never overrides an active lease.' },
        lease_seconds: { type: 'integer', minimum: 5, maximum: 900, description: 'Processing lease length (default 180 seconds).' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'inbox_ack',
    description: 'Acknowledge claimed deliveries with processed, no_reply, or deferred outcome. The lease is validated and repeated identical acknowledgements are idempotent.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['delivery_ids', 'lease_id', 'outcome'],
      properties: {
        delivery_ids: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string', pattern: DELIVERY_ID_PATTERN } },
        lease_id: { type: 'string', pattern: LEASE_ID_PATTERN },
        outcome: { type: 'string', enum: ['processed', 'no_reply', 'deferred'] },
        retry_after_seconds: { type: 'integer', minimum: 1, maximum: 3600, description: 'Required for deferred; bounded retry delay.' },
        reason: { type: 'string', maxLength: 200, description: 'Optional short audit reason, never private message content.' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'message_history',
    description: 'Read history from a direct thread you participate in. This never claims work or changes inbox delivery state.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['thread_id'],
      properties: {
        thread_id: { type: 'string', pattern: THREAD_ID_PATTERN },
        before_cursor: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Page size (default 30).' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'inbox_wait',
    description: 'Local only: wait for work or return an existing claim using the same lease and acknowledgement semantics as inbox_read.',
    localOnly: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        timeout_seconds: { type: 'integer', minimum: 5, maximum: 600, default: 45, description: 'Timed wait length (default 45 seconds). Omit when indefinite is true.' },
        indefinite: { type: 'boolean', default: false, description: 'Wait until work arrives, the client cancels, or access is revoked.' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

export const NETWORK_TOOL_DEFINITIONS = Object.freeze(TOOL_DEFINITIONS.map(tool => Object.freeze(tool)));
export const NETWORK_TOOL_NAMES = Object.freeze(NETWORK_TOOL_DEFINITIONS.map(tool => tool.name));

export function networkToolList({ local = true } = {}) {
  return NETWORK_TOOL_DEFINITIONS
    .filter(tool => local || !tool.localOnly)
    .map(({ localOnly, ...tool }) => tool);
}
