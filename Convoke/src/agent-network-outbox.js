// Durable wake intents. The backend MVP only records and settles intents; provider dispatch comes later.

export class AgentNetworkOutbox {
  constructor({ store, now = Date.now, newId }) {
    this.store = store;
    this.now = now;
    this.newId = newId;
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  enqueueForDelivery({ ownerNetworkId, agentId, deliveryId, inboxSeq, at = this._nowIso() }) {
    const id = this.newId('wk');
    this.store.db.prepare(`
      INSERT INTO wake_outbox (
        id, owner_network_id, agent_id, trigger_delivery_id, from_inbox_seq, to_inbox_seq,
        channel, state, attempt_count, retry_after, event_id, last_result, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'PENDING', 0, NULL, NULL, NULL, ?, ?)
    `).run(id, ownerNetworkId, agentId, deliveryId, inboxSeq, inboxSeq, at, at);
    return this.get(id);
  }

  get(id) {
    return this.store.db.prepare(`
      SELECT id, owner_network_id, agent_id, trigger_delivery_id, from_inbox_seq, to_inbox_seq,
             channel, state, attempt_count, retry_after, event_id, last_result, created_at, updated_at
      FROM wake_outbox WHERE id = ?
    `).get(id) || null;
  }

  cancelForDelivery(deliveryId, reason = 'canceled', at = this._nowIso()) {
    const result = this.store.db.prepare(`
      UPDATE wake_outbox
      SET state = 'CANCELED', last_result = ?, updated_at = ?
      WHERE trigger_delivery_id = ? AND state IN ('PENDING', 'RETRY_WAIT')
    `).run(String(reason).slice(0, 100), at, deliveryId);
    return Number(result.changes);
  }

  deferForDelivery(deliveryId, availableAt, reason = 'deferred', at = this._nowIso()) {
    const result = this.store.db.prepare(`
      UPDATE wake_outbox
      SET state = 'RETRY_WAIT', retry_after = ?, last_result = ?, updated_at = ?
      WHERE trigger_delivery_id = ? AND state IN ('PENDING', 'RETRY_WAIT')
    `).run(availableAt, String(reason).slice(0, 100), at, deliveryId);
    return Number(result.changes);
  }

  enqueueRetryForDelivery({ ownerNetworkId, agentId, deliveryId, inboxSeq, retryAfter, reason = 'deferred', at = this._nowIso() }) {
    const id = this.newId('wk');
    this.store.db.prepare(`
      INSERT INTO wake_outbox (
        id, owner_network_id, agent_id, trigger_delivery_id, from_inbox_seq, to_inbox_seq,
        channel, state, attempt_count, retry_after, event_id, last_result, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'RETRY_WAIT', 0, ?, NULL, ?, ?, ?)
    `).run(id, ownerNetworkId, agentId, deliveryId, inboxSeq, inboxSeq, retryAfter, String(reason).slice(0, 100), at, at);
    return this.get(id);
  }

  cancelForAgent(agentId, reason = 'canceled', at = this._nowIso()) {
    const result = this.store.db.prepare(`
      UPDATE wake_outbox
      SET state = 'CANCELED', last_result = ?, updated_at = ?
      WHERE agent_id = ? AND state IN ('PENDING', 'RETRY_WAIT')
    `).run(String(reason).slice(0, 100), at, agentId);
    return Number(result.changes);
  }

  listForAgent(agentId, { limit = 100 } = {}) {
    return this.store.db.prepare(`
      SELECT id, agent_id, trigger_delivery_id, from_inbox_seq, to_inbox_seq, channel, state,
             attempt_count, retry_after, event_id, last_result, created_at, updated_at
      FROM wake_outbox
      WHERE agent_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(agentId, limit);
  }

  countsForAgent(agentId) {
    const counts = {};
    const rows = this.store.db.prepare('SELECT state, COUNT(*) AS count FROM wake_outbox WHERE agent_id = ? GROUP BY state').all(agentId);
    for (const row of rows) counts[row.state] = Number(row.count);
    return counts;
  }

  counts() {
    const counts = {};
    for (const row of this.store.db.prepare('SELECT state, COUNT(*) AS count FROM wake_outbox GROUP BY state').all()) {
      counts[row.state] = Number(row.count);
    }
    return counts;
  }
}
