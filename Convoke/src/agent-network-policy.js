// Agent Network policy: contacts (open between all owner agents by default), directory visibility, rate/backlog budgets,
// and per-chain loop prevention. All checks read current database state inside the caller's transaction.

import {
  NetworkError, assertInput, assertOwnerNetworkId, assertPrefixedId, invalidInput,
  isValidPrefixedId, normalizeInteger, ownerPrincipalId,
} from './agent-network-contract.js';
import { publicAgent } from './agent-network-registry.js';

const CONTACT_FIELDS = Object.freeze({
  discoverable: 'discoverable',
  sendAllowed: 'send_allowed',
  receiveAllowed: 'receive_allowed',
  paused: 'paused',
  muted: 'muted',
  allowLateReplies: 'allow_late_replies',
});

function publicContact(row) {
  if (!row) return null;
  return {
    from: row.sender_id,
    to: row.recipient_id,
    discoverable: Boolean(row.discoverable),
    send_allowed: Boolean(row.send_allowed),
    receive_allowed: Boolean(row.receive_allowed),
    paused: Boolean(row.paused),
    muted: Boolean(row.muted),
    allow_late_replies: Boolean(row.allow_late_replies),
    updated_at: row.updated_at,
  };
}

function directoryEntry(row) {
  return {
    id: row.recipient_id,
    name: row.display_name,
    handle: row.handle,
    provider: row.provider,
    description: row.description ?? null,
    contact_allowed: Boolean(row.send_allowed && row.receive_allowed && !row.paused),
    last_confirmed_at: row.last_seen_at ?? null,
  };
}

export function publicChain(row) {
  if (!row) return null;
  return {
    id: row.id,
    origin_agent_id: row.origin_agent_id,
    root_message_id: row.root_message_id,
    max_hops: row.max_hops,
    max_messages: row.max_messages,
    message_count: row.message_count,
    depth_base: row.depth_base,
    state: row.state,
    stop_reason: row.stop_reason ?? null,
    expires_at: row.expires_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class AgentNetworkPolicy {
  constructor({ store, now = Date.now, newId, ownerNetworkId, limits }) {
    this.store = store;
    this.now = now;
    this.newId = newId;
    this.ownerNetworkId = assertOwnerNetworkId(ownerNetworkId);
    this.limits = limits;
    this.ownerPrincipalId = ownerPrincipalId(this.ownerNetworkId);
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  _agentRow(agentId) {
    return this.store.db.prepare('SELECT * FROM agents WHERE id = ? AND owner_network_id = ?').get(agentId, this.ownerNetworkId) || null;
  }

  _requireAgentRow(agentId) {
    assertPrefixedId('ag', agentId, 'agent ID');
    const row = this._agentRow(agentId);
    if (!row) throw invalidInput('Agent not found.');
    return row;
  }

  _contactRow(fromId, toId) {
    return this.store.db.prepare('SELECT * FROM contacts WHERE sender_id = ? AND recipient_id = ?').get(fromId, toId) || null;
  }

  _visibleRow(senderId, recipientId) {
    return this.store.db.prepare(`
      SELECT c.*, a.id AS recipient_id, a.handle, a.display_name, a.provider, a.description,
             a.status AS agent_status, a.last_seen_at
      FROM contacts c JOIN agents a ON a.id = c.recipient_id
      WHERE c.sender_id = ? AND c.recipient_id = ? AND c.discoverable = 1
        AND a.status <> 'revoked' AND a.owner_network_id = ?
    `).get(senderId, recipientId, this.ownerNetworkId) || null;
  }

  setContact(fromId, toId, patch = {}) {
    assertInput(patch, Object.keys(CONTACT_FIELDS));
    const keys = Object.keys(patch);
    if (!keys.length) throw invalidInput('Choose at least one contact policy field.');
    assertPrefixedId('ag', fromId, 'sender agent ID');
    assertPrefixedId('ag', toId, 'recipient agent ID');
    if (fromId === toId) throw invalidInput('A contact must be a different agent.');
    for (const key of keys) {
      if (typeof patch[key] !== 'boolean') throw invalidInput(`${key} must be true or false.`);
    }
    return this.store.transaction(() => {
      this._requireAgentRow(fromId);
      this._requireAgentRow(toId);
      const at = this._nowIso();
      const existing = this._contactRow(fromId, toId);
      const next = {};
      for (const [key, column] of Object.entries(CONTACT_FIELDS)) {
        const value = patch[key] !== undefined ? patch[key] : Boolean(existing?.[column]);
        next[column] = value ? 1 : 0;
      }
      if (existing) {
        this.store.db.prepare(`
          UPDATE contacts SET discoverable = ?, send_allowed = ?, receive_allowed = ?, paused = ?,
                              muted = ?, allow_late_replies = ?, updated_at = ?
          WHERE sender_id = ? AND recipient_id = ?
        `).run(next.discoverable, next.send_allowed, next.receive_allowed, next.paused,
          next.muted, next.allow_late_replies, at, fromId, toId);
      } else {
        this.store.db.prepare(`
          INSERT INTO contacts (
            sender_id, recipient_id, discoverable, send_allowed, receive_allowed, paused,
            muted, allow_late_replies, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(fromId, toId, next.discoverable, next.send_allowed, next.receive_allowed,
          next.paused, next.muted, next.allow_late_replies, at);
      }
      this.store.audit({
        actorId: this.ownerPrincipalId, operation: existing ? 'contact.updated' : 'contact.created',
        objectType: 'contact', objectId: `${fromId}:${toId}`, reason: `Fields: ${keys.sort().join(', ')}`, at,
      });
      return publicContact(this._contactRow(fromId, toId));
    });
  }

  setMutualContact(agentA, agentB, patch = {}) {
    assertPrefixedId('ag', agentA, 'agent ID');
    assertPrefixedId('ag', agentB, 'agent ID');
    if (agentA === agentB) throw invalidInput('A contact must be a different agent.');
    return this.store.transaction(() => [
      this.setContact(agentA, agentB, patch),
      this.setContact(agentB, agentA, patch),
    ]);
  }

  // Every agent on the owner's network may message every other agent: a new agent gets an open,
  // two-way contact with each existing non-revoked agent. Per-pair settings stay available through
  // the owner contacts API; this only creates the rows a default-deny check needs.
  connectToAll(agentId) {
    assertPrefixedId('ag', agentId, 'agent ID');
    return this.store.transaction(() => {
      this._requireAgentRow(agentId);
      const at = this._nowIso();
      const peers = this.store.db.prepare(`
        SELECT id FROM agents WHERE owner_network_id = ? AND id <> ? AND status <> 'revoked'
      `).all(this.ownerNetworkId, agentId);
      const upsert = this.store.db.prepare(`
        INSERT INTO contacts (sender_id, recipient_id, discoverable, send_allowed, receive_allowed, paused, muted, allow_late_replies, updated_at)
        VALUES (?, ?, 1, 1, 1, 0, 0, 0, ?)
        ON CONFLICT (sender_id, recipient_id) DO UPDATE SET
          discoverable = 1, send_allowed = 1, receive_allowed = 1, updated_at = excluded.updated_at
      `);
      for (const peer of peers) {
        upsert.run(agentId, peer.id, at);
        upsert.run(peer.id, agentId, at);
      }
      if (peers.length) {
        this.store.audit({
          actorId: this.ownerPrincipalId, operation: 'contact.connected_all', objectType: 'agent',
          objectId: agentId, reason: `Peers: ${peers.length}`, at,
        });
      }
      return peers.length;
    });
  }

  removeContact(fromId, toId) {
    assertPrefixedId('ag', fromId, 'sender agent ID');
    assertPrefixedId('ag', toId, 'recipient agent ID');
    return this.store.transaction(() => {
      const at = this._nowIso();
      const result = this.store.db.prepare('DELETE FROM contacts WHERE sender_id = ? AND recipient_id = ?').run(fromId, toId);
      const removed = Number(result.changes) > 0;
      if (removed) {
        this.store.audit({
          actorId: this.ownerPrincipalId, operation: 'contact.removed', objectType: 'contact',
          objectId: `${fromId}:${toId}`, at,
        });
      }
      return { removed };
    });
  }

  getContact(fromId, toId) {
    if (!isValidPrefixedId('ag', fromId) || !isValidPrefixedId('ag', toId)) return null;
    return publicContact(this._contactRow(fromId, toId));
  }

  listContacts() {
    return this.store.db.prepare('SELECT * FROM contacts ORDER BY sender_id ASC, recipient_id ASC').all()
      .map(publicContact);
  }

  listDirectory(senderId, { query = null, limit, cursor = null } = {}) {
    if (cursor !== null && cursor !== undefined) {
      if (!isValidPrefixedId('ag', cursor)) throw invalidInput('Invalid cursor.');
    }
    const rows = this.store.db.prepare(`
      SELECT c.*, a.id AS recipient_id, a.handle, a.display_name, a.provider, a.description,
             a.status AS agent_status, a.last_seen_at
      FROM contacts c JOIN agents a ON a.id = c.recipient_id
      WHERE c.sender_id = ? AND c.discoverable = 1 AND a.status <> 'revoked' AND a.owner_network_id = ?
      ORDER BY a.id ASC
    `).all(senderId, this.ownerNetworkId);
    const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const filtered = rows.filter(row => {
      if (cursor && row.recipient_id <= cursor) return false;
      if (!needle) return true;
      return row.display_name.toLowerCase().includes(needle) || row.handle.toLowerCase().includes(needle);
    });
    const page = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;
    return {
      contacts: page.map(directoryEntry),
      next_cursor: hasMore ? page.at(-1)?.recipient_id ?? null : null,
    };
  }

  contactInfo(senderId, recipientId) {
    assertPrefixedId('ag', recipientId, 'agent ID');
    if (senderId === recipientId) throw new NetworkError('UNKNOWN_OR_DENIED_CONTACT', 'Unknown or unauthorized contact.');
    const row = this._visibleRow(senderId, recipientId);
    if (!row) throw new NetworkError('UNKNOWN_OR_DENIED_CONTACT', 'Unknown or unauthorized contact.');
    return directoryEntry(row);
  }

  assertCanSend(senderId, recipientId) {
    const denied = () => new NetworkError('UNKNOWN_OR_DENIED_CONTACT', 'Unknown or unauthorized contact.');
    if (senderId === recipientId) throw denied();
    const sender = this._agentRow(senderId);
    const recipient = isValidPrefixedId('ag', recipientId) ? this._agentRow(recipientId) : null;
    const contact = recipient ? this._contactRow(senderId, recipientId) : null;
    if (!sender || !recipient || sender.status === 'revoked' || recipient.status === 'revoked' ||
        !contact || !contact.send_allowed || !contact.receive_allowed) throw denied();
    if (sender.status === 'paused' || recipient.status === 'paused' || contact.paused) {
      throw new NetworkError('NETWORK_PAUSED', 'This contact is paused in Convoke Agent Network.');
    }
    return { recipient, contact };
  }

  assertCanReply(senderId, recipientId, { late = false } = {}) {
    const sender = this._agentRow(senderId);
    const recipient = this._agentRow(recipientId);
    const contact = recipient ? this._contactRow(senderId, recipientId) : null;
    if (!sender || !recipient || sender.status === 'revoked' || recipient.status === 'revoked' ||
        !contact || !contact.send_allowed || !contact.receive_allowed) {
      throw new NetworkError('FORBIDDEN', 'Replying to this contact is not allowed.');
    }
    if (sender.status === 'paused' || recipient.status === 'paused' || contact.paused) {
      throw new NetworkError('NETWORK_PAUSED', 'This contact is paused in Convoke Agent Network.');
    }
    if (late && !contact.allow_late_replies) {
      throw new NetworkError('FORBIDDEN', 'Late replies are not enabled for this contact.');
    }
    return { recipient, contact };
  }

  createChain(rootMessageId, originAgentId) {
    const at = this._nowIso();
    const chainId = this.newId('chn');
    const expiresAt = new Date(this.now() + this.limits.chain.ttlMs).toISOString();
    this.store.db.prepare(`
      INSERT INTO chains (
        id, owner_network_id, origin_agent_id, root_message_id, max_hops, max_messages,
        message_count, depth_base, state, stop_reason, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'open', NULL, ?, ?, ?)
    `).run(chainId, this.ownerNetworkId, originAgentId, rootMessageId, this.limits.chain.maxHops,
      this.limits.chain.maxMessages, expiresAt, at, at);
    return publicChain(this._getChainRow(chainId));
  }

  _getChainRow(chainId) {
    return this.store.db.prepare('SELECT * FROM chains WHERE id = ? AND owner_network_id = ?').get(chainId, this.ownerNetworkId) || null;
  }

  _stopChain(row, reason) {
    const at = this._nowIso();
    this.store.db.prepare(`
      UPDATE chains SET state = 'stopped', stop_reason = ?, updated_at = ? WHERE id = ?
    `).run(reason, at, row.id);
    this.store.audit({
      actorId: 'system', operation: 'chain.stopped', objectType: 'chain', objectId: row.id,
      outcome: 'stopped', reason, at,
    });
    return publicChain(this._getChainRow(row.id));
  }

  // Returns { ok: true, chain } or commits a stopped-chain state and returns { ok: false, error }.
  // Callers must not mutate any other state before checking this result.
  checkChainAppend(chainId, nextDepth) {
    const row = this._getChainRow(chainId);
    if (!row) return { ok: false, error: new NetworkError('TEMPORARILY_UNAVAILABLE', 'Message chain unavailable.') };
    if (row.state !== 'open') {
      const reason = row.stop_reason === 'expired'
        ? 'This message chain has expired. Ask the owner to continue it.'
        : 'This message chain reached its budget. Ask the owner to continue it.';
      return { ok: false, error: new NetworkError('CHAIN_LIMIT', reason) };
    }
    if (row.expires_at <= this._nowIso()) {
      this._stopChain(row, 'expired');
      return { ok: false, error: new NetworkError('CHAIN_LIMIT', 'This message chain has expired. Ask the owner to continue it.') };
    }
    if (nextDepth - row.depth_base > row.max_hops) {
      this._stopChain(row, 'depth_limit');
      return { ok: false, error: new NetworkError('CHAIN_LIMIT', 'This message chain reached its hop limit. Ask the owner to continue it.') };
    }
    if (row.message_count + 1 > row.max_messages) {
      this._stopChain(row, 'message_limit');
      return { ok: false, error: new NetworkError('CHAIN_LIMIT', 'This message chain reached its message budget. Ask the owner to continue it.') };
    }
    return { ok: true, chain: publicChain(row) };
  }

  attachChainMessage(chainId) {
    const at = this._nowIso();
    this.store.db.prepare('UPDATE chains SET message_count = message_count + 1, updated_at = ? WHERE id = ?').run(at, chainId);
    return publicChain(this._getChainRow(chainId));
  }

  stopChain(chainId) {
    assertPrefixedId('chn', chainId, 'chain ID');
    return this.store.transaction(() => {
      const row = this._getChainRow(chainId);
      if (!row) throw invalidInput('Chain not found.');
      if (row.state === 'stopped') return publicChain(row);
      const at = this._nowIso();
      this.store.db.prepare(`
        UPDATE chains SET state = 'stopped', stop_reason = 'owner_stopped', updated_at = ? WHERE id = ?
      `).run(at, chainId);
      this.store.audit({
        actorId: this.ownerPrincipalId, operation: 'chain.stopped', objectType: 'chain', objectId: chainId,
        outcome: 'stopped', reason: 'owner_stopped', at,
      });
      return publicChain(this._getChainRow(chainId));
    });
  }

  continueChain(chainId, input = {}) {
    assertInput(input, ['maxMessages', 'maxHops']);
    const extraMessages = normalizeInteger(input.maxMessages, 'maxMessages', {
      min: 1, max: 100, fallback: this.limits.chain.maxMessages,
    });
    const extraHops = normalizeInteger(input.maxHops, 'maxHops', {
      min: 1, max: 50, fallback: this.limits.chain.maxHops,
    });
    assertPrefixedId('chn', chainId, 'chain ID');
    return this.store.transaction(() => {
      const row = this._getChainRow(chainId);
      if (!row) throw invalidInput('Chain not found.');
      const at = this._nowIso();
      const deepest = Number(this.store.db.prepare('SELECT COALESCE(MAX(depth), 0) AS depth FROM messages WHERE chain_id = ?').get(chainId)?.depth || 0);
      const expiresAt = new Date(this.now() + this.limits.chain.ttlMs).toISOString();
      this.store.db.prepare(`
        UPDATE chains SET state = 'open', stop_reason = NULL, depth_base = ?, max_hops = ?,
                          max_messages = message_count + ?, expires_at = ?, updated_at = ?
        WHERE id = ?
      `).run(deepest, extraHops, extraMessages, expiresAt, at, chainId);
      this.store.audit({
        actorId: this.ownerPrincipalId, operation: 'chain.continued', objectType: 'chain', objectId: chainId,
        reason: `Owner continuation: +${extraMessages} messages, +${extraHops} hops`, at,
      });
      return publicChain(this._getChainRow(chainId));
    });
  }

  expireChains() {
    const at = this._nowIso();
    const expired = this.store.db.prepare("SELECT * FROM chains WHERE owner_network_id = ? AND state = 'open' AND expires_at <= ?")
      .all(this.ownerNetworkId, at);
    for (const row of expired) this._stopChain(row, 'expired');
    return expired.length;
  }

  listChains({ state = null, limit = 50 } = {}) {
    if (state !== null && !['open', 'stopped'].includes(state)) throw invalidInput('Chain state must be open or stopped.');
    const rows = state
      ? this.store.db.prepare('SELECT * FROM chains WHERE owner_network_id = ? AND state = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(this.ownerNetworkId, state, limit)
      : this.store.db.prepare('SELECT * FROM chains WHERE owner_network_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(this.ownerNetworkId, limit);
    return rows.map(publicChain);
  }

  stoppedChainCount() {
    return Number(this.store.db.prepare("SELECT COUNT(*) AS count FROM chains WHERE owner_network_id = ? AND state = 'stopped'").get(this.ownerNetworkId).count);
  }

  _rateError(count, oldest, nowMs) {
    const oldestMs = oldest ? Date.parse(oldest) : nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + this.limits.rate.windowMs - nowMs) / 1000));
    return new NetworkError('RATE_LIMITED', 'Rate limit reached. Wait before sending more messages.', { retryAfterSeconds });
  }

  assertMessageBudgets({ senderId, recipientId, isRoot }) {
    const nowMs = this.now();
    const cutoff = new Date(nowMs - this.limits.rate.windowMs).toISOString();
    const sender = this.store.db.prepare(`
      SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM messages
      WHERE owner_network_id = ? AND sender_id = ? AND sender_kind = 'agent' AND created_at > ?
    `).get(this.ownerNetworkId, senderId, cutoff);
    if (Number(sender.count) >= this.limits.rate.perSender) throw this._rateError(Number(sender.count), sender.oldest, nowMs);

    const pair = this.store.db.prepare(`
      SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM messages
      WHERE owner_network_id = ? AND sender_id = ? AND recipient_id = ? AND sender_kind = 'agent' AND created_at > ?
    `).get(this.ownerNetworkId, senderId, recipientId, cutoff);
    if (Number(pair.count) >= this.limits.rate.perPair) throw this._rateError(Number(pair.count), pair.oldest, nowMs);

    const network = this.store.db.prepare(`
      SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM messages
      WHERE owner_network_id = ? AND sender_kind = 'agent' AND created_at > ?
    `).get(this.ownerNetworkId, cutoff);
    if (Number(network.count) >= this.limits.rate.perNetwork) throw this._rateError(Number(network.count), network.oldest, nowMs);

    if (isRoot) {
      const roots = this.store.db.prepare(`
        SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM messages
        WHERE owner_network_id = ? AND sender_id = ? AND sender_kind = 'agent'
          AND reply_to_id IS NULL AND created_at > ?
      `).get(this.ownerNetworkId, senderId, cutoff);
      if (Number(roots.count) >= this.limits.rate.rootsPerSender) throw this._rateError(Number(roots.count), roots.oldest, nowMs);
    }

    const pending = Number(this.store.db.prepare(`
      SELECT COUNT(*) AS count FROM deliveries
      WHERE recipient_id = ? AND state IN ('QUEUED', 'CLAIMED', 'DEFERRED')
    `).get(recipientId).count);
    if (pending >= this.limits.backlogPerRecipient) {
      throw new NetworkError('BACKLOG_LIMIT', 'This recipient has too many pending deliveries. Wait for the inbox to clear.');
    }
  }

  pendingCount(recipientId) {
    return Number(this.store.db.prepare(`
      SELECT COUNT(*) AS count FROM deliveries
      WHERE recipient_id = ? AND state IN ('QUEUED', 'CLAIMED', 'DEFERRED')
    `).get(recipientId).count);
  }
}
