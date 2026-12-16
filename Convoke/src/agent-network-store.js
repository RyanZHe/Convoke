// SQLite system of record for Agent Network direct messages. Separate from the room JSON snapshot.
// One authoritative service owns this connection; all mutations run in short BEGIN IMMEDIATE transactions.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NETWORK_DB_FILE } from './agent-network-contract.js';

export const AGENT_NETWORK_SCHEMA_VERSION = 8;

export function agentNetworkDbPath(stateFilename) {
  return path.join(path.dirname(path.resolve(stateFilename)), NETWORK_DB_FILE);
}

const SCHEMA_V1 = `
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  owner_network_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  handle TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked')),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT,
  UNIQUE (owner_network_id, handle)
);
CREATE INDEX idx_agents_owner_status ON agents(owner_network_id, status);

CREATE TABLE agent_grants (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  owner_network_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('local', 'remote', 'bearer')),
  scopes TEXT NOT NULL,
  credential_hash TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  revoked_reason TEXT
);
CREATE INDEX idx_agent_grants_agent ON agent_grants(agent_id, revoked_at);

CREATE TABLE contacts (
  sender_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  discoverable INTEGER NOT NULL DEFAULT 0 CHECK (discoverable IN (0, 1)),
  send_allowed INTEGER NOT NULL DEFAULT 0 CHECK (send_allowed IN (0, 1)),
  receive_allowed INTEGER NOT NULL DEFAULT 0 CHECK (receive_allowed IN (0, 1)),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
  allow_late_replies INTEGER NOT NULL DEFAULT 0 CHECK (allow_late_replies IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (sender_id, recipient_id),
  CHECK (sender_id <> recipient_id)
);

CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'direct' CHECK (type IN ('direct')),
  owner_network_id TEXT NOT NULL,
  participant_a TEXT NOT NULL REFERENCES agents(id),
  participant_b TEXT NOT NULL REFERENCES agents(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (participant_a < participant_b),
  UNIQUE (owner_network_id, participant_a, participant_b)
);

CREATE TABLE thread_members (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES agents(id),
  PRIMARY KEY (thread_id, principal_id)
);

CREATE TABLE counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE chains (
  id TEXT PRIMARY KEY,
  owner_network_id TEXT NOT NULL,
  origin_agent_id TEXT NOT NULL REFERENCES agents(id),
  root_message_id TEXT NOT NULL REFERENCES messages(id) DEFERRABLE INITIALLY DEFERRED,
  max_hops INTEGER NOT NULL,
  max_messages INTEGER NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  depth_base INTEGER NOT NULL DEFAULT 0 CHECK (depth_base >= 0),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'stopped')),
  stop_reason TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_chains_state_expiry ON chains(state, expires_at);

CREATE TABLE messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  owner_network_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_kind TEXT NOT NULL CHECK (sender_kind IN ('agent', 'owner')),
  recipient_id TEXT NOT NULL REFERENCES agents(id),
  kind TEXT NOT NULL DEFAULT 'message',
  text TEXT NOT NULL,
  reply_expected INTEGER NOT NULL DEFAULT 0 CHECK (reply_expected IN (0, 1)),
  reply_to_id TEXT REFERENCES messages(id),
  chain_id TEXT REFERENCES chains(id),
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0),
  correlation_id TEXT,
  client_message_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_messages_thread_sequence ON messages(thread_id, sequence);
CREATE INDEX idx_messages_sender_created ON messages(sender_id, sender_kind, created_at);
CREATE INDEX idx_messages_pair_created ON messages(sender_id, recipient_id, created_at);
CREATE INDEX idx_messages_network_created ON messages(owner_network_id, created_at);
CREATE INDEX idx_messages_chain ON messages(chain_id);
CREATE UNIQUE INDEX idx_messages_sender_client ON messages(sender_id, client_message_id) WHERE client_message_id IS NOT NULL;

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES agents(id),
  inbox_seq INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'CLAIMED', 'PROCESSED', 'DEFERRED', 'BLOCKED', 'CANCELED')),
  lease_id TEXT,
  lease_until TEXT,
  leased_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  ack_outcome TEXT CHECK (ack_outcome IS NULL OR ack_outcome IN ('processed', 'no_reply', 'deferred')),
  available_at TEXT,
  deferred_reason TEXT,
  processed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (message_id, recipient_id),
  UNIQUE (recipient_id, inbox_seq)
);
CREATE INDEX idx_deliveries_inbox ON deliveries(recipient_id, state, inbox_seq);
CREATE INDEX idx_deliveries_lease ON deliveries(recipient_id, lease_id);

CREATE TABLE wake_outbox (
  id TEXT PRIMARY KEY,
  owner_network_id TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  trigger_delivery_id TEXT REFERENCES deliveries(id) ON DELETE SET NULL,
  from_inbox_seq INTEGER NOT NULL,
  to_inbox_seq INTEGER NOT NULL,
  channel TEXT,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'ATTEMPTED', 'ACCEPTED', 'RETRY_WAIT', 'FAILED', 'UNAVAILABLE', 'COALESCED', 'CANCELED')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  retry_after TEXT,
  event_id TEXT,
  last_result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_wake_outbox_agent ON wake_outbox(agent_id, state, created_at);
CREATE INDEX idx_wake_outbox_delivery ON wake_outbox(trigger_delivery_id, state);

CREATE TABLE idempotency_keys (
  sender_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (sender_id, key)
);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT,
  trace_id TEXT
);
CREATE INDEX idx_audit_created ON audit_events(created_at, id);
`;

const SCHEMA_V2 = `
CREATE TABLE network_oauth (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  owner_network_id TEXT NOT NULL,
  grant_id TEXT REFERENCES agent_grants(id) ON DELETE SET NULL,
  scope TEXT,
  pairing_hash TEXT,
  pairing_until TEXT,
  code_hash TEXT,
  code_pkce TEXT,
  code_scope TEXT,
  code_until TEXT,
  refresh_hash TEXT,
  refresh_until TEXT,
  updated_at TEXT NOT NULL
);
`;

const SCHEMA_V3 = `
CREATE TABLE network_event_subscriptions (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  owner_network_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  event_name TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const SCHEMA_V4 = `
CREATE TABLE network_legacy_links (
  owner_network_id TEXT NOT NULL,
  room_agent_id TEXT NOT NULL,
  network_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (owner_network_id, room_agent_id)
);
CREATE INDEX idx_network_legacy_network_agent ON network_legacy_links(network_agent_id);
`;

// Grants issued for a local connector (an MCP config entry or a launcher file) record which
// connector holds them, so removing or replacing that connector revokes exactly its credential.
const SCHEMA_V5 = `
ALTER TABLE agent_grants ADD COLUMN connector TEXT;
CREATE INDEX idx_agent_grants_connector ON agent_grants(agent_id, connector, revoked_at);
`;

// Contacts are no longer configured in the UI: every pair of non-revoked agents on the same
// network may discover and message each other. New agents get open contacts when created; this
// opens the pairs that existed before. Pause, mute, and late-reply settings are kept as they were.
const SCHEMA_V6 = `
INSERT INTO contacts (sender_id, recipient_id, discoverable, send_allowed, receive_allowed, paused, muted, allow_late_replies, updated_at)
SELECT a.id, b.id, 1, 1, 1, 0, 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM agents a JOIN agents b ON a.owner_network_id = b.owner_network_id AND a.id <> b.id
WHERE a.status <> 'revoked' AND b.status <> 'revoked'
ON CONFLICT (sender_id, recipient_id) DO UPDATE SET
  discoverable = 1, send_allowed = 1, receive_allowed = 1, updated_at = excluded.updated_at
WHERE discoverable = 0 OR send_allowed = 0 OR receive_allowed = 0;
`;

// Revoked agents give up their handle so a new agent can take it (see revokedHandle).
const SCHEMA_V7 = `
UPDATE agents SET handle = '~removed-' || substr(id, 4)
WHERE status = 'revoked' AND handle NOT LIKE '~removed-%';
`;

// Desktop wake: Convoke types a short note into the agent's marked chat in its Windows app.
const SCHEMA_V8 = `
CREATE TABLE network_desktop_wake (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  owner_network_id TEXT NOT NULL,
  app TEXT NOT NULL CHECK (app IN ('dot', 'duet', 'grok')),
  enabled_at TEXT NOT NULL,
  last_setup_at TEXT
);
`;

export const AGENT_NETWORK_MIGRATIONS = Object.freeze([
  Object.freeze({ version: 1, sql: SCHEMA_V1 }),
  Object.freeze({ version: 2, sql: SCHEMA_V2 }),
  Object.freeze({ version: 3, sql: SCHEMA_V3 }),
  Object.freeze({ version: 4, sql: SCHEMA_V4 }),
  Object.freeze({ version: 5, sql: SCHEMA_V5 }),
  Object.freeze({ version: 6, sql: SCHEMA_V6 }),
  Object.freeze({ version: 7, sql: SCHEMA_V7 }),
  Object.freeze({ version: 8, sql: SCHEMA_V8 }),
]);

function normalizeAuditReason(reason) {
  if (reason === undefined || reason === null) return null;
  const text = String(reason).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 300) : null;
}

export class AgentNetworkStore {
  constructor(filename, { migrations = AGENT_NETWORK_MIGRATIONS } = {}) {
    if (typeof filename !== 'string' || !filename.trim()) throw new TypeError('Agent Network database filename is required.');
    this.filename = filename === ':memory:' ? filename : path.resolve(filename);
    if (this.filename !== ':memory:') fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.filename);
    this._inTransaction = false;
    this._closed = false;
    try {
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.exec('PRAGMA foreign_keys = ON');
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = FULL');
      this._migrate(migrations);
    } catch (error) {
      try { this.db.close(); } catch {}
      this._closed = true;
      throw error;
    }
  }

  _migrate(migrations) {
    const ordered = [...migrations].sort((a, b) => a.version - b.version);
    for (let index = 0; index < ordered.length; index++) {
      const migration = ordered[index];
      if (!Number.isInteger(migration.version) || migration.version < 1 || migration.version !== index + 1 || typeof migration.sql !== 'string') {
        throw new TypeError('Agent Network migrations must be contiguous, positive integer versions.');
      }
    }
    const target = ordered.at(-1)?.version || 0;
    const row = this.db.prepare('PRAGMA user_version').get();
    const current = Number(row?.user_version || 0);
    if (current > target) {
      const error = new Error('The Agent Network database was created by a newer version of Convoke. It was left unchanged.');
      error.code = 'SCHEMA_NEWER';
      error.schemaVersion = current;
      error.supportedVersion = target;
      throw error;
    }
    for (const migration of ordered) {
      if (migration.version <= current) continue;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(migration.sql);
        this.db.exec(`PRAGMA user_version = ${migration.version}`);
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    }
  }

  get schemaVersion() {
    this._assertOpen();
    return Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
  }

  _assertOpen() {
    if (this._closed) throw new Error('Agent Network store is closed.');
  }

  transaction(fn) {
    this._assertOpen();
    if (typeof fn !== 'function') throw new TypeError('Transaction callback must be a function.');
    if (this._inTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this._inTransaction = true;
    this._afterCommit = [];
    let result;
    try {
      result = fn();
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      this._inTransaction = false;
      this._afterCommit = [];
      throw error;
    }
    this._inTransaction = false;
    const callbacks = this._afterCommit;
    this._afterCommit = [];
    for (const callback of callbacks) {
      try { callback(); } catch {}
    }
    return result;
  }

  // Runs fn once the current transaction has committed (or now, outside one). Rolled-back
  // transactions drop their callbacks, so listeners never observe uncommitted state.
  afterCommit(fn) {
    if (this._inTransaction) this._afterCommit.push(fn);
    else fn();
  }

  nextCounter(name) {
    this.db.prepare('INSERT INTO counters (name, value) VALUES (?, 0) ON CONFLICT(name) DO NOTHING').run(name);
    this.db.prepare('UPDATE counters SET value = value + 1 WHERE name = ?').run(name);
    return Number(this.db.prepare('SELECT value FROM counters WHERE name = ?').get(name).value);
  }

  audit({ actorId, operation, objectType, objectId, outcome = 'accepted', reason = null, traceId = null, at = new Date().toISOString() }) {
    this.db.prepare(`
      INSERT INTO audit_events (created_at, actor_id, operation, object_type, object_id, outcome, reason, trace_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(at),
      String(actorId),
      String(operation).slice(0, 100),
      String(objectType).slice(0, 60),
      String(objectId).slice(0, 200),
      String(outcome).slice(0, 40),
      normalizeAuditReason(reason),
      traceId === null || traceId === undefined ? null : String(traceId).slice(0, 100),
    );
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this.db.close();
  }
}
