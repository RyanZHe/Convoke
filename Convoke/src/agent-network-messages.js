// Direct messages: transactional send/reply, canonical pairwise threads, idempotency,
// durable deliveries, wake intents, thread history, and explicit owner-authored messages.

import {
  NetworkError, canonicalRequestHash, ownerPrincipalId, assertOwnerNetworkId, isValidPrefixedId,
} from './agent-network-contract.js';

function historyItem(row) {
  const owner = row.sender_kind === 'owner';
  return {
    message_id: row.id,
    thread_id: row.thread_id,
    from: { id: row.sender_id, name: owner ? 'Owner' : row.sender_name || 'Agent' },
    sender_kind: row.sender_kind,
    recipient_id: row.recipient_id,
    kind: row.kind,
    text: row.text,
    content_trust: owner ? 'owner_authored' : 'peer_untrusted',
    reply_expected: Boolean(row.reply_expected),
    reply_to_id: row.reply_to_id ?? null,
    correlation_id: row.correlation_id ?? null,
    created_at: row.created_at,
    ...(row.delivery_state !== undefined && {
      delivery_state: row.delivery_state,
      delivery_ack: row.delivery_ack ?? null,
      lease_until: row.lease_until ?? null,
      delivery_attempts: Number(row.delivery_attempts || 0),
    }),
  };
}

export class AgentNetworkMessages {
  constructor({ store, now = Date.now, newId, ownerNetworkId, limits, policy, inbox, outbox }) {
    this.store = store;
    this.now = now;
    this.newId = newId;
    this.ownerNetworkId = assertOwnerNetworkId(ownerNetworkId);
    this.ownerPrincipalId = ownerPrincipalId(this.ownerNetworkId);
    this.limits = limits;
    this.policy = policy;
    this.inbox = inbox;
    this.outbox = outbox;
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  _replay(senderId, clientMessageId, requestHash) {
    const existing = this.store.db.prepare('SELECT * FROM idempotency_keys WHERE sender_id = ? AND key = ?')
      .get(senderId, clientMessageId);
    if (!existing) return null;
    if (existing.request_hash !== requestHash) {
      throw new NetworkError('IDEMPOTENCY_CONFLICT', 'This client_message_id was already used for a different request.');
    }
    return JSON.parse(existing.result_json);
  }

  _remember(senderId, clientMessageId, operation, requestHash, messageId, threadId, result, at) {
    this.store.db.prepare(`
      INSERT INTO idempotency_keys (
        sender_id, key, operation, request_hash, message_id, thread_id, result_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(senderId, clientMessageId, operation, requestHash, messageId, threadId, JSON.stringify(result), at);
  }

  _threadFor(agentA, agentB) {
    const [participantA, participantB] = [agentA, agentB].sort();
    const existing = this.store.db.prepare(`
      SELECT * FROM threads WHERE owner_network_id = ? AND participant_a = ? AND participant_b = ?
    `).get(this.ownerNetworkId, participantA, participantB);
    if (existing) return existing;
    const id = this.newId('dm');
    const at = this._nowIso();
    this.store.db.prepare(`
      INSERT INTO threads (id, type, owner_network_id, participant_a, participant_b, created_at, updated_at)
      VALUES (?, 'direct', ?, ?, ?, ?, ?)
    `).run(id, this.ownerNetworkId, participantA, participantB, at, at);
    const member = this.store.db.prepare('INSERT INTO thread_members (thread_id, principal_id) VALUES (?, ?)');
    member.run(id, participantA);
    member.run(id, participantB);
    return this.store.db.prepare('SELECT * FROM threads WHERE id = ?').get(id);
  }

  _touchThread(threadId, at) {
    this.store.db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(at, threadId);
  }

  _insertMessage({
    id, threadId, senderId, senderKind, recipientId, kind = 'message', text, replyExpected = false,
    replyToId = null, chainId = null, depth = 0, correlationId = null, clientMessageId = null, at,
  }) {
    this.store.db.prepare(`
      INSERT INTO messages (
        id, thread_id, owner_network_id, sender_id, sender_kind, recipient_id, kind, text,
        reply_expected, reply_to_id, chain_id, depth, correlation_id, client_message_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, threadId, this.ownerNetworkId, senderId, senderKind, recipientId, kind, text,
      replyExpected ? 1 : 0, replyToId, chainId, depth, correlationId, clientMessageId, at,
    );
  }

  _insertDelivery({ messageId, recipientId, at }) {
    const deliveryId = this.newId('del');
    const inboxSeq = this.store.nextCounter(`inbox:${recipientId}`);
    this.store.db.prepare(`
      INSERT INTO deliveries (
        id, message_id, recipient_id, inbox_seq, state, lease_id, lease_until, leased_at,
        attempt_count, ack_outcome, available_at, deferred_reason, processed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'QUEUED', NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, ?, ?)
    `).run(deliveryId, messageId, recipientId, inboxSeq, at, at);
    this.outbox.enqueueForDelivery({
      ownerNetworkId: this.ownerNetworkId, agentId: recipientId, deliveryId, inboxSeq, at,
    });
    return { id: deliveryId, inboxSeq };
  }

  _result(messageId, threadId, deliveryId) {
    return {
      message_id: messageId,
      thread_id: threadId,
      delivery_id: deliveryId,
      delivery_state: 'queued',
      wake_state: 'pending',
      note: 'Message saved. Recipient execution is not yet confirmed.',
    };
  }

  send(actor, { to, text, clientMessageId, replyExpected = false, correlationId = null }) {
    const requestHash = canonicalRequestHash({
      operation: 'message_send', to, text, reply_expected: Boolean(replyExpected), correlation_id: correlationId ?? null,
    });
    const replay = this._replay(actor.agentId, clientMessageId, requestHash);
    if (replay) return replay;
    this.policy.assertCanSend(actor.agentId, to);
    this.policy.assertMessageBudgets({ senderId: actor.agentId, recipientId: to, isRoot: true });
    const at = this._nowIso();
    const thread = this._threadFor(actor.agentId, to);
    const messageId = this.newId('msg');
    const chain = this.policy.createChain(messageId, actor.agentId);
    this._insertMessage({
      id: messageId, threadId: thread.id, senderId: actor.agentId, senderKind: 'agent',
      recipientId: to, text, replyExpected, correlationId, clientMessageId, chainId: chain.id, depth: 0, at,
    });
    const delivery = this._insertDelivery({ messageId, recipientId: to, at });
    this._touchThread(thread.id, at);
    const result = this._result(messageId, thread.id, delivery.id);
    this._remember(actor.agentId, clientMessageId, 'message_send', requestHash, messageId, thread.id, result, at);
    this.store.audit({
      actorId: actor.agentId, operation: 'message.sent', objectType: 'message', objectId: messageId, at,
    });
    return result;
  }

  // Returns { result } on success or { error } after committing a chain-limit stop.
  reply(actor, { replyTo, text, clientMessageId, leaseId = null, replyExpected = false }) {
    const requestHash = canonicalRequestHash({
      operation: 'message_reply', reply_to: replyTo, text, lease_id: leaseId ?? null,
      reply_expected: Boolean(replyExpected),
    });
    const replay = this._replay(actor.agentId, clientMessageId, requestHash);
    if (replay) return { result: replay, replay: true };
    const original = this.store.db.prepare('SELECT * FROM messages WHERE id = ? AND owner_network_id = ?')
      .get(replyTo, this.ownerNetworkId);
    if (!original || original.recipient_id !== actor.agentId || original.sender_id === actor.agentId || original.kind !== 'message') {
      throw new NetworkError('THREAD_NOT_ACCESSIBLE', 'Message is not available for reply.');
    }
    const member = this.store.db.prepare('SELECT 1 AS found FROM thread_members WHERE thread_id = ? AND principal_id = ?')
      .get(original.thread_id, actor.agentId);
    if (!member) throw new NetworkError('THREAD_NOT_ACCESSIBLE', 'Message is not available for reply.');
    if (original.sender_kind !== 'agent') {
      throw new NetworkError('FORBIDDEN', 'Replies to owner-authored messages are not available.');
    }
    const destination = original.sender_id;
    const source = this.inbox.validateReplySource(actor.agentId, original.id, leaseId);
    this.policy.assertCanReply(actor.agentId, destination, { late: source.mode === 'late' });
    if (!original.chain_id) throw new NetworkError('TEMPORARILY_UNAVAILABLE', 'Message chain unavailable.');
    const nextDepth = original.depth + 1;
    const chainCheck = this.policy.checkChainAppend(original.chain_id, nextDepth);
    if (!chainCheck.ok) return { error: chainCheck.error };
    this.policy.assertMessageBudgets({ senderId: actor.agentId, recipientId: destination, isRoot: false });
    const at = this._nowIso();
    if (source.mode === 'lease') {
      this.inbox.markProcessedByReply(actor.agentId, source.delivery.id, leaseId);
    }
    const messageId = this.newId('msg');
    this._insertMessage({
      id: messageId, threadId: original.thread_id, senderId: actor.agentId, senderKind: 'agent',
      recipientId: destination, text, replyExpected, replyToId: original.id, chainId: original.chain_id,
      depth: nextDepth, correlationId: original.correlation_id ?? null, clientMessageId, at,
    });
    this.policy.attachChainMessage(original.chain_id);
    const delivery = this._insertDelivery({ messageId, recipientId: destination, at });
    this._touchThread(original.thread_id, at);
    const result = this._result(messageId, original.thread_id, delivery.id);
    this._remember(actor.agentId, clientMessageId, 'message_reply', requestHash, messageId, original.thread_id, result, at);
    this.store.audit({
      actorId: actor.agentId, operation: 'message.replied', objectType: 'message', objectId: messageId,
      reason: `reply_to:${original.id}`, at,
    });
    return { result, recipientId: destination };
  }

  _historyPage(threadId, { beforeCursor = null, limit }, { includeDelivery = false } = {}) {
    const before = beforeCursor === null || beforeCursor === undefined ? null : Number(beforeCursor);
    const columns = includeDelivery
      ? 'm.*, a.display_name AS sender_name, d.state AS delivery_state, d.ack_outcome AS delivery_ack, d.lease_until, d.attempt_count AS delivery_attempts'
      : 'm.*, a.display_name AS sender_name';
    const deliveryJoin = includeDelivery ? 'LEFT JOIN deliveries d ON d.message_id = m.id' : '';
    const rows = before === null
      ? this.store.db.prepare(`
          SELECT ${columns} FROM messages m
          LEFT JOIN agents a ON a.id = m.sender_id ${deliveryJoin}
          WHERE m.thread_id = ? ORDER BY m.sequence DESC LIMIT ?
        `).all(threadId, limit + 1)
      : this.store.db.prepare(`
          SELECT ${columns} FROM messages m
          LEFT JOIN agents a ON a.id = m.sender_id ${deliveryJoin}
          WHERE m.thread_id = ? AND m.sequence < ? ORDER BY m.sequence DESC LIMIT ?
        `).all(threadId, before, limit + 1);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).reverse();
    return {
      thread_id: threadId,
      items: items.map(historyItem),
      has_more: hasMore,
      next_cursor: hasMore ? String(items[0].sequence) : null,
    };
  }

  history(actor, { threadId, beforeCursor = null, limit }) {
    const member = this.store.db.prepare(`
      SELECT 1 AS found FROM thread_members tm JOIN threads t ON t.id = tm.thread_id
      WHERE tm.thread_id = ? AND tm.principal_id = ? AND t.owner_network_id = ?
    `).get(threadId, actor.agentId, this.ownerNetworkId);
    if (!member) throw new NetworkError('THREAD_NOT_ACCESSIBLE', 'Thread not accessible.');
    return this._historyPage(threadId, { beforeCursor, limit });
  }

  historyForOwner(threadId, { beforeCursor = null, limit }) {
    const thread = this.store.db.prepare('SELECT id FROM threads WHERE id = ? AND owner_network_id = ?')
      .get(threadId, this.ownerNetworkId);
    if (!thread) throw new NetworkError('THREAD_NOT_ACCESSIBLE', 'Thread not accessible.');
    return this._historyPage(threadId, { beforeCursor, limit }, { includeDelivery: true });
  }

  _threadCursor(row) {
    return Buffer.from(JSON.stringify([row.updated_at, row.id])).toString('base64url');
  }

  _decodeThreadCursor(cursor) {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' &&
          !Number.isNaN(Date.parse(parsed[0])) && isValidPrefixedId('dm', parsed[1])) {
        return { updatedAt: parsed[0], id: parsed[1] };
      }
    } catch {}
    throw new NetworkError('INVALID_INPUT', 'Invalid cursor.');
  }

  listThreadsForOwner({ limit, cursor = null }) {
    let rows;
    if (cursor === null || cursor === undefined) {
      rows = this.store.db.prepare(`
        SELECT * FROM threads WHERE owner_network_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?
      `).all(this.ownerNetworkId, limit + 1);
    } else {
      const decoded = this._decodeThreadCursor(cursor);
      rows = this.store.db.prepare(`
        SELECT * FROM threads WHERE owner_network_id = ?
          AND (updated_at < ? OR (updated_at = ? AND id < ?))
        ORDER BY updated_at DESC, id DESC LIMIT ?
      `).all(this.ownerNetworkId, decoded.updatedAt, decoded.updatedAt, decoded.id, limit + 1);
    }
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    const lastStmt = this.store.db.prepare(`
      SELECT id, sender_id, sender_kind, text, created_at FROM messages
      WHERE thread_id = ? ORDER BY sequence DESC LIMIT 1
    `);
    const countStmt = this.store.db.prepare('SELECT COUNT(*) AS count FROM messages WHERE thread_id = ?');
    const agentStmt = this.store.db.prepare(`
      SELECT id, display_name, handle, provider FROM agents WHERE id = ? AND owner_network_id = ?
    `);
    const threads = selected.map(row => {
      const participants = [row.participant_a, row.participant_b].map(id => {
        const agent = agentStmt.get(id, this.ownerNetworkId);
        return agent
          ? { id: agent.id, name: agent.display_name, handle: agent.handle.startsWith('~') ? null : agent.handle, provider: agent.provider }
          : { id, name: 'Unknown', handle: null, provider: null };
      });
      const last = lastStmt.get(row.id);
      return {
        id: row.id,
        type: row.type,
        participants,
        created_at: row.created_at,
        updated_at: row.updated_at,
        message_count: Number(countStmt.get(row.id).count),
        last_message: last ? {
          message_id: last.id,
          sender_id: last.sender_id,
          sender_kind: last.sender_kind,
          preview: [...last.text].slice(0, 160).join(''),
          created_at: last.created_at,
        } : null,
      };
    });
    return { threads, next_cursor: hasMore ? this._threadCursor(selected.at(-1)) : null };
  }

  sendOwnerMessage({ threadId, recipientId, text }) {
    return this.store.transaction(() => {
      const thread = this.store.db.prepare('SELECT * FROM threads WHERE id = ? AND owner_network_id = ?')
        .get(threadId, this.ownerNetworkId);
      if (!thread) throw new NetworkError('INVALID_INPUT', 'Thread not found.');
      if (thread.participant_a !== recipientId && thread.participant_b !== recipientId) {
        throw new NetworkError('INVALID_INPUT', 'Recipient is not a member of this thread.');
      }
      const recipient = this.store.db.prepare('SELECT * FROM agents WHERE id = ? AND owner_network_id = ?')
        .get(recipientId, this.ownerNetworkId);
      if (!recipient || recipient.status === 'revoked') throw new NetworkError('INVALID_INPUT', 'Recipient is unavailable.');
      if (this.policy.pendingCount(recipientId) >= this.limits.backlogPerRecipient) {
        throw new NetworkError('BACKLOG_LIMIT', 'This recipient has too many pending deliveries. Wait for the inbox to clear.');
      }
      const at = this._nowIso();
      const messageId = this.newId('msg');
      this._insertMessage({
        id: messageId, threadId, senderId: this.ownerPrincipalId, senderKind: 'owner',
        recipientId, text, replyExpected: false, replyToId: null, chainId: null, depth: 0, at,
      });
      const delivery = this._insertDelivery({ messageId, recipientId, at });
      this._touchThread(threadId, at);
      this.store.audit({
        actorId: this.ownerPrincipalId, operation: 'owner.message_sent', objectType: 'message',
        objectId: messageId, reason: `to:${recipientId}`, at,
      });
      return this._result(messageId, threadId, delivery.id);
    });
  }
}
