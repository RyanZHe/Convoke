// Recipient inbox: ordered claims, one active lease per identity, bounded acknowledgements,
// deferred retries, and lease-expiry recovery.

import { NetworkError } from './agent-network-contract.js';

function inboxItem(row) {
  const owner = row.sender_kind === 'owner';
  return {
    delivery_id: row.delivery_id,
    message_id: row.message_id,
    thread_id: row.thread_id,
    from: { id: row.sender_id, name: owner ? 'Owner' : row.sender_name || 'Agent' },
    recipient_id: row.recipient_id,
    kind: row.kind,
    text: row.text,
    content_trust: owner ? 'owner_authored' : 'peer_untrusted',
    reply_expected: Boolean(row.reply_expected),
    reply_to_id: row.reply_to_id ?? null,
    correlation_id: row.correlation_id ?? null,
    created_at: row.created_at,
  };
}

const DELIVERY_SELECT = `
  SELECT d.id AS delivery_id, d.message_id, d.recipient_id, d.inbox_seq, d.state, d.lease_id,
         d.lease_until, d.leased_at, d.attempt_count, d.ack_outcome, d.available_at,
         d.deferred_reason, d.processed_at, d.created_at AS delivery_created_at, d.updated_at AS delivery_updated_at,
         m.thread_id, m.sender_id, m.sender_kind, m.kind, m.text, m.reply_expected, m.reply_to_id,
         m.correlation_id, m.created_at, a.display_name AS sender_name
  FROM deliveries d
  JOIN messages m ON m.id = d.message_id
  LEFT JOIN agents a ON a.id = m.sender_id
`;

export class AgentNetworkInbox {
  constructor({ store, now = Date.now, newId, ownerNetworkId, limits, outbox }) {
    this.store = store;
    this.now = now;
    this.newId = newId;
    this.ownerNetworkId = ownerNetworkId;
    this.limits = limits;
    this.outbox = outbox;
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  // Expire CLAIMED deliveries whose lease ended. Requeues the same delivery ID and records a fresh wake intent.
  expireLeases({ recipientId = null } = {}) {
    const at = this._nowIso();
    const stale = recipientId
      ? this.store.db.prepare(`
          SELECT id, message_id, recipient_id, inbox_seq, lease_id, lease_until
          FROM deliveries
          WHERE recipient_id = ? AND state = 'CLAIMED' AND lease_until IS NOT NULL AND lease_until <= ?
        `).all(recipientId, at)
      : this.store.db.prepare(`
          SELECT id, message_id, recipient_id, inbox_seq, lease_id, lease_until
          FROM deliveries
          WHERE state = 'CLAIMED' AND lease_until IS NOT NULL AND lease_until <= ?
        `).all(at);
    for (const row of stale) {
      this.store.db.prepare(`
        UPDATE deliveries
        SET state = 'QUEUED', lease_id = NULL, lease_until = NULL, leased_at = NULL,
            ack_outcome = NULL, available_at = NULL, updated_at = ?
        WHERE id = ? AND state = 'CLAIMED'
      `).run(at, row.id);
      this.outbox.cancelForDelivery(row.id, 'lease_expired', at);
      this.outbox.enqueueForDelivery({
        ownerNetworkId: this.ownerNetworkId,
        agentId: row.recipient_id,
        deliveryId: row.id,
        inboxSeq: Number(row.inbox_seq),
        at,
      });
      this.store.audit({
        actorId: 'system', operation: 'inbox.lease_expired', objectType: 'delivery', objectId: row.id,
        outcome: 'requeued', reason: 'lease_expired', at,
      });
    }
    return stale.length;
  }

  read(agentId, { limit, ifNeeded, leaseSeconds }) {
    const at = this._nowIso();
    const nowMs = this.now();
    this.expireLeases({ recipientId: agentId });
    const active = this.store.db.prepare(`
      SELECT lease_id, lease_until FROM deliveries
      WHERE recipient_id = ? AND state = 'CLAIMED' AND lease_until > ?
      ORDER BY inbox_seq ASC LIMIT 1
    `).get(agentId, at);
    if (active) {
      if (ifNeeded) {
        return { lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'active_lease' };
      }
      throw new NetworkError('LEASE_CONFLICT', 'Another inbox lease is active for this agent. Finish it or wait for it to expire.');
    }
    const rows = this.store.db.prepare(`
      ${DELIVERY_SELECT}
      WHERE d.recipient_id = ?
        AND (d.state = 'QUEUED' OR (d.state = 'DEFERRED' AND d.available_at IS NOT NULL AND d.available_at <= ?))
      ORDER BY d.inbox_seq ASC
      LIMIT ?
    `).all(agentId, at, limit + 1);
    if (!rows.length) {
      return { lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'no_work' };
    }
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    const leaseId = this.newId('lse');
    const leaseUntil = new Date(nowMs + leaseSeconds * 1000).toISOString();
    const claim = this.store.db.prepare(`
      UPDATE deliveries
      SET state = 'CLAIMED', lease_id = ?, lease_until = ?, leased_at = ?, attempt_count = attempt_count + 1,
          ack_outcome = NULL, available_at = NULL, deferred_reason = NULL, processed_at = NULL, updated_at = ?
      WHERE id = ? AND (state = 'QUEUED' OR (state = 'DEFERRED' AND available_at IS NOT NULL AND available_at <= ?))
    `);
    for (const row of selected) {
      const result = claim.run(leaseId, leaseUntil, at, at, row.delivery_id, at);
      if (Number(result.changes) !== 1) throw new NetworkError('TEMPORARILY_UNAVAILABLE', 'Inbox changed while claiming. Try again.');
      this.outbox.cancelForDelivery(row.delivery_id, 'claimed', at);
    }
    this.store.audit({
      actorId: agentId, operation: 'inbox.claimed', objectType: 'lease', objectId: leaseId,
      reason: `${selected.length} delivery(s)`, at,
    });
    return {
      lease_id: leaseId,
      lease_until: leaseUntil,
      items: selected.map(inboxItem),
      has_more: hasMore,
      no_op: false,
    };
  }

  _deliveryFor(recipientId, deliveryId) {
    return this.store.db.prepare(`
      SELECT d.*, m.sender_id, m.sender_kind, m.thread_id, m.reply_to_id
      FROM deliveries d JOIN messages m ON m.id = d.message_id
      WHERE d.id = ? AND d.recipient_id = ?
    `).get(deliveryId, recipientId) || null;
  }

  ack(agentId, { deliveryIds, leaseId, outcome, retryAfterSeconds, reason }) {
    const at = this._nowIso();
    const nowMs = this.now();
    this.expireLeases({ recipientId: agentId });
    const rows = deliveryIds.map(id => this._deliveryFor(agentId, id));
    if (rows.some(row => !row)) throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');

    const terminal = outcome === 'deferred' ? 'DEFERRED' : 'PROCESSED';
    const alreadyDone = rows.every(row => row.state === terminal && row.lease_id === leaseId && row.ack_outcome === outcome);
    if (alreadyDone) {
      return outcome === 'deferred'
        ? { acknowledged: true, lease_id: leaseId, outcome, state: 'DEFERRED', delivery_ids: [...deliveryIds], available_at: rows[0].available_at, processed_at: null }
        : { acknowledged: true, lease_id: leaseId, outcome, state: 'PROCESSED', delivery_ids: [...deliveryIds], processed_at: rows[0].processed_at };
    }
    if (rows.some(row => row.state !== 'CLAIMED' || row.lease_id !== leaseId || !row.lease_until || row.lease_until <= at)) {
      throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');
    }

    if (outcome === 'deferred') {
      const availableAt = new Date(nowMs + retryAfterSeconds * 1000).toISOString();
      const update = this.store.db.prepare(`
        UPDATE deliveries
        SET state = 'DEFERRED', lease_until = NULL, ack_outcome = 'deferred', available_at = ?,
            deferred_reason = ?, processed_at = NULL, updated_at = ?
        WHERE id = ? AND state = 'CLAIMED' AND lease_id = ?
      `);
      for (const row of rows) {
        if (Number(update.run(availableAt, reason ?? null, at, row.id, leaseId).changes) !== 1) {
          throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');
        }
        const updated = this.outbox.deferForDelivery(row.id, availableAt, 'deferred', at);
        if (!updated) {
          this.outbox.enqueueRetryForDelivery({
            ownerNetworkId: this.ownerNetworkId, agentId, deliveryId: row.id,
            inboxSeq: Number(row.inbox_seq), retryAfter: availableAt, reason: 'deferred', at,
          });
        }
      }
      this.store.audit({
        actorId: agentId, operation: 'inbox.acknowledged', objectType: 'lease', objectId: leaseId,
        reason: reason ? `deferred: ${reason}` : 'deferred', at,
      });
      return {
        acknowledged: true, lease_id: leaseId, outcome, state: 'DEFERRED', delivery_ids: [...deliveryIds],
        available_at: availableAt, processed_at: null,
      };
    }

    const update = this.store.db.prepare(`
      UPDATE deliveries
      SET state = 'PROCESSED', lease_until = NULL, ack_outcome = ?, available_at = NULL,
          deferred_reason = NULL, processed_at = ?, updated_at = ?
      WHERE id = ? AND state = 'CLAIMED' AND lease_id = ?
    `);
    for (const row of rows) {
      if (Number(update.run(outcome, at, at, row.id, leaseId).changes) !== 1) {
        throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');
      }
      this.outbox.cancelForDelivery(row.id, outcome, at);
    }
    this.store.audit({
      actorId: agentId, operation: 'inbox.acknowledged', objectType: 'lease', objectId: leaseId,
      reason: reason ? `${outcome}: ${reason}` : outcome, at,
    });
    return {
      acknowledged: true, lease_id: leaseId, outcome, state: 'PROCESSED', delivery_ids: [...deliveryIds],
      processed_at: at,
    };
  }

  // Validate how a reply may settle its source delivery without changing anything yet.
  validateReplySource(agentId, messageId, leaseId = null) {
    const at = this._nowIso();
    this.expireLeases({ recipientId: agentId });
    const delivery = this.store.db.prepare(`
      SELECT * FROM deliveries WHERE message_id = ? AND recipient_id = ?
    `).get(messageId, agentId);
    if (!delivery) throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');
    if (leaseId) {
      if (delivery.state !== 'CLAIMED' || delivery.lease_id !== leaseId || !delivery.lease_until || delivery.lease_until <= at) {
        throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');
      }
      return { mode: 'lease', delivery };
    }
    if (delivery.state === 'PROCESSED') return { mode: 'late', delivery };
    if (delivery.state === 'CLAIMED') {
      throw new NetworkError('LEASE_CONFLICT', 'Provide the active lease_id to reply to this delivery.');
    }
    throw new NetworkError('LEASE_CONFLICT', 'Read and claim this delivery before replying.');
  }

  markProcessedByReply(agentId, deliveryId, leaseId) {
    const at = this._nowIso();
    const result = this.store.db.prepare(`
      UPDATE deliveries
      SET state = 'PROCESSED', lease_until = NULL, ack_outcome = 'processed', available_at = NULL,
          deferred_reason = NULL, processed_at = ?, updated_at = ?
      WHERE id = ? AND recipient_id = ? AND state = 'CLAIMED' AND lease_id = ? AND lease_until > ?
    `).run(at, at, deliveryId, agentId, leaseId, at);
    if (Number(result.changes) !== 1) throw new NetworkError('LEASE_CONFLICT', 'Delivery lease is invalid or expired.');
    this.outbox.cancelForDelivery(deliveryId, 'processed', at);
    this.store.audit({
      actorId: agentId, operation: 'inbox.acknowledged', objectType: 'delivery', objectId: deliveryId,
      reason: 'processed_by_reply', at,
    });
  }
}
