// Agent Network service facade. Pure synchronous domain operations over one SQLite connection;
// transport and HTTP layers authenticate owners separately and call these methods.

import { randomUUID } from 'node:crypto';
import {
  DEFAULT_NETWORK_LIMITS, DEFAULT_OWNER_NETWORK_ID, NETWORK_SCOPES, NetworkError,
  assertInput, assertOwnerNetworkId, assertPrefixedId, invalidInput, isValidPrefixedId,
  mergeNetworkLimits, normalizeBoolean, normalizeClientId, normalizeCorrelationId,
  normalizeDisplayText, normalizeInteger, normalizeMessageText, normalizeReason,
  ownerPrincipalId,
} from './agent-network-contract.js';
import { AgentNetworkStore, agentNetworkDbPath } from './agent-network-store.js';
import { AgentNetworkRegistry } from './agent-network-registry.js';
import { AgentNetworkPolicy, publicChain } from './agent-network-policy.js';
import { AgentNetworkOutbox } from './agent-network-outbox.js';
import { AgentNetworkInbox } from './agent-network-inbox.js';
import { AgentNetworkMessages } from './agent-network-messages.js';

export { agentNetworkDbPath };
export { DEFAULT_NETWORK_LIMITS };

const defaultNewId = prefix => `${prefix}_${randomUUID()}`;

export class AgentNetworkService {
  constructor({
    filename, stateFilename = null, now = Date.now, newId = defaultNewId,
    ownerNetworkId = DEFAULT_OWNER_NETWORK_ID, limits = {}, migrations, autoRecover = true,
  } = {}) {
    const dbFile = filename ?? (stateFilename ? agentNetworkDbPath(stateFilename) : null);
    if (!dbFile) throw new TypeError('Provide an Agent Network database filename or stateFilename.');
    this.ownerNetworkId = assertOwnerNetworkId(ownerNetworkId);
    this.ownerPrincipalId = ownerPrincipalId(this.ownerNetworkId);
    this.limits = mergeNetworkLimits(limits);
    this.now = now;
    this.newId = newId;
    this.closed = false;
    this.recovery = { leases: 0, chains: 0 };
    this._waiters = new Map();
    this._deliveryListeners = new Set();
    try {
      this.store = new AgentNetworkStore(dbFile, { migrations });
      this.registry = new AgentNetworkRegistry({
        store: this.store, now, newId, ownerNetworkId: this.ownerNetworkId, limits: this.limits,
      });
      this.policy = new AgentNetworkPolicy({
        store: this.store, now, newId, ownerNetworkId: this.ownerNetworkId, limits: this.limits,
      });
      this.outbox = new AgentNetworkOutbox({ store: this.store, now, newId });
      this.inbox = new AgentNetworkInbox({
        store: this.store, now, newId, ownerNetworkId: this.ownerNetworkId,
        limits: this.limits, outbox: this.outbox,
      });
      this.messages = new AgentNetworkMessages({
        store: this.store, now, newId, ownerNetworkId: this.ownerNetworkId,
        limits: this.limits, policy: this.policy, inbox: this.inbox, outbox: this.outbox,
      });
      if (autoRecover) this.recover();
    } catch (error) {
      try { this.store?.close(); } catch {}
      this.closed = true;
      throw error;
    }
  }

  _assertOpen() {
    if (this.closed) throw new Error('Agent Network service is closed.');
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  _input(input, allowed) {
    const value = input === undefined ? {} : input;
    assertInput(value, allowed);
    return value;
  }

  _withAgent(principal, { scope = null, allowPaused = false }, fn) {
    this._assertOpen();
    return this.store.transaction(() => {
      const actor = this.registry.requirePrincipal(principal, { scope, allowPaused });
      const result = fn(actor);
      this.registry.touchAgent(actor.agentId, this._nowIso());
      return result;
    });
  }

  recover() {
    this._assertOpen();
    const result = this.store.transaction(() => ({
      leases: this.inbox.expireLeases(),
      chains: this.policy.expireChains(),
    }));
    this.recovery = result;
    return result;
  }

  // Periodic upkeep: the same expiry as recover(), without replacing the startup recovery counts
  // that status() reports.
  expireStale() {
    this._assertOpen();
    return this.store.transaction(() => ({
      leases: this.inbox.expireLeases(),
      chains: this.policy.expireChains(),
    }));
  }

  _noOp(reason) {
    return { lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason };
  }

  // Waiters and delivery listeners claim and dispatch in their own transactions, so they must
  // only run after the caller's transaction (if any) has committed.
  _nudgeWaiters(agentId) {
    this.store.afterCommit(() => {
      if (this.closed) return;
      const waiters = [...(this._waiters.get(agentId) || [])];
      for (const waiter of waiters) waiter.check();
    });
  }

  onDelivery(listener) {
    if (typeof listener !== 'function') throw new TypeError('Delivery listener must be a function.');
    this._deliveryListeners.add(listener);
    return () => this._deliveryListeners.delete(listener);
  }

  _notifyDelivery(agentId) {
    this.store.afterCommit(() => {
      for (const listener of this._deliveryListeners) {
        try { listener(agentId); } catch {}
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this._deliveryListeners.clear();
    for (const waiters of this._waiters.values()) {
      for (const waiter of [...waiters]) waiter.finishResolve(this._noOp('closed'));
    }
    this._waiters.clear();
    this.store.close();
  }

  authenticate(token) {
    this._assertOpen();
    return this.registry.authenticate(token);
  }

  // ── Agent-facing operations ────────────────────────────────────────────────────────────────

  agentMe(principal) {
    this._assertOpen();
    return this.store.transaction(() => {
      const actor = this.registry.requirePrincipal(principal, { allowPaused: true });
      const at = this._nowIso();
      const pending = this.policy.pendingCount(actor.agentId);
      const active = this.store.db.prepare(`
        SELECT lease_id, lease_until FROM deliveries
        WHERE recipient_id = ? AND state = 'CLAIMED' AND lease_until > ?
        ORDER BY inbox_seq ASC LIMIT 1
      `).get(actor.agentId, at);
      const stopped = Number(this.store.db.prepare(`
        SELECT COUNT(*) AS count FROM chains WHERE owner_network_id = ? AND state = 'stopped'
      `).get(this.ownerNetworkId).count);
      this.registry.touchAgent(actor.agentId, at);
      return {
        self: {
          id: actor.agent.id,
          name: actor.agent.name,
          handle: actor.agent.handle,
          provider: actor.agent.provider,
          description: actor.agent.description,
        },
        owner_network_id: this.ownerNetworkId,
        credential: { resource: actor.resource, kind: actor.kind, scopes: [...actor.scopes] },
        status: actor.status,
        policy: { paused: actor.status === 'paused' },
        counts: { pending, active_lease: Boolean(active), stopped_chains: stopped },
      };
    });
  }

  agentList(principal, input) {
    const raw = this._input(input, ['query', 'limit', 'cursor']);
    const query = raw.query === undefined ? null : normalizeDisplayText(raw.query, 'query', { maxChars: 100 });
    const limit = normalizeInteger(raw.limit, 'limit', {
      min: 1, max: this.limits.maxPageSize, fallback: this.limits.defaultDirectoryLimit,
    });
    let cursor = null;
    if (raw.cursor !== undefined) {
      if (!isValidPrefixedId('ag', raw.cursor)) throw invalidInput('Invalid cursor.');
      cursor = raw.cursor;
    }
    return this._withAgent(principal, { scope: NETWORK_SCOPES.DIRECTORY_READ, allowPaused: true }, actor =>
      this.policy.listDirectory(actor.agentId, { query, limit, cursor }));
  }

  agentInfo(principal, input) {
    const raw = this._input(input, ['agentId']);
    const agentId = assertPrefixedId('ag', raw.agentId, 'agent ID');
    return this._withAgent(principal, { scope: NETWORK_SCOPES.DIRECTORY_READ, allowPaused: true }, actor => {
      if (agentId === actor.agentId) {
        return {
          agent: {
            id: actor.agent.id,
            name: actor.agent.name,
            handle: actor.agent.handle,
            provider: actor.agent.provider,
            description: actor.agent.description,
            contact_allowed: false,
            last_confirmed_at: actor.agent.last_seen_at ?? null,
          },
        };
      }
      return { agent: this.policy.contactInfo(actor.agentId, agentId) };
    });
  }

  messageSend(principal, input) {
    const raw = this._input(input, ['to', 'text', 'clientMessageId', 'replyExpected', 'correlationId']);
    const args = {
      to: assertPrefixedId('ag', raw.to, 'recipient agent ID'),
      text: normalizeMessageText(raw.text, { maxChars: this.limits.maxMessageChars }),
      clientMessageId: normalizeClientId(raw.clientMessageId, 'clientMessageId'),
      replyExpected: normalizeBoolean(raw.replyExpected, 'replyExpected', false),
      correlationId: normalizeCorrelationId(raw.correlationId),
    };
    const result = this._withAgent(principal, { scope: NETWORK_SCOPES.MESSAGE_SEND }, actor =>
      this.messages.send(actor, args));
    this._nudgeWaiters(args.to);
    this._notifyDelivery(args.to);
    return result;
  }

  messageReply(principal, input) {
    const raw = this._input(input, ['replyTo', 'text', 'clientMessageId', 'leaseId', 'replyExpected']);
    let leaseId = null;
    if (raw.leaseId !== undefined && raw.leaseId !== null) leaseId = assertPrefixedId('lse', raw.leaseId, 'lease ID');
    const args = {
      replyTo: assertPrefixedId('msg', raw.replyTo, 'message ID'),
      text: normalizeMessageText(raw.text, { maxChars: this.limits.maxMessageChars }),
      clientMessageId: normalizeClientId(raw.clientMessageId, 'clientMessageId'),
      leaseId,
      replyExpected: normalizeBoolean(raw.replyExpected, 'replyExpected', false),
    };
    const outcome = this.store.transaction(() => {
      this._assertOpen();
      const actor = this.registry.requirePrincipal(principal, { scope: NETWORK_SCOPES.MESSAGE_REPLY });
      const result = this.messages.reply(actor, args);
      if (result.error) return result;
      this.registry.touchAgent(actor.agentId, this._nowIso());
      return result;
    });
    if (outcome.error) throw outcome.error;
    if (outcome.recipientId) {
      this._nudgeWaiters(outcome.recipientId);
      this._notifyDelivery(outcome.recipientId);
    }
    return outcome.result;
  }

  _tryWaitClaim(principal) {
    return this.store.transaction(() => {
      this._assertOpen();
      const actor = this.registry.requirePrincipal(principal, { scope: NETWORK_SCOPES.INBOX_READ, allowPaused: true });
      if (actor.paused) {
        this.registry.touchAgent(actor.agentId, this._nowIso());
        return { done: true, result: this._noOp('paused') };
      }
      const result = this.inbox.read(actor.agentId, {
        limit: this.limits.defaultInboxLimit,
        ifNeeded: true,
        leaseSeconds: this.limits.defaultLeaseSeconds,
      });
      if (!result.no_op || result.reason !== 'no_work') {
        this.registry.touchAgent(actor.agentId, this._nowIso());
        return { done: true, result };
      }
      return { done: false, agentId: actor.agentId };
    });
  }

  async inboxWait(principal, input, { signal } = {}) {
    const raw = this._input(input, ['timeoutSeconds', 'indefinite']);
    const indefinite = normalizeBoolean(raw.indefinite, 'indefinite', false);
    let timeoutSeconds = null;
    if (indefinite) {
      if (raw.timeoutSeconds !== undefined) throw invalidInput('Omit timeoutSeconds for an indefinite wait.');
    } else {
      timeoutSeconds = normalizeInteger(raw.timeoutSeconds, 'timeoutSeconds', {
        min: this.limits.minWaitSeconds, max: this.limits.maxWaitSeconds, fallback: this.limits.defaultWaitSeconds,
      });
    }
    const first = this._tryWaitClaim(principal);
    if (first.done) return first.result;
    return new Promise((resolve, reject) => {
      const waiter = {
        agentId: first.agentId, principal, settled: false, timer: null, abort: null,
      };
      const settle = (callback, value) => {
        if (waiter.settled) return;
        waiter.settled = true;
        if (waiter.timer) clearTimeout(waiter.timer);
        if (waiter.abort) signal?.removeEventListener('abort', waiter.abort);
        const set = this._waiters.get(waiter.agentId);
        if (set) {
          set.delete(waiter);
          if (!set.size) this._waiters.delete(waiter.agentId);
        }
        callback(value);
      };
      waiter.finishResolve = value => settle(resolve, value);
      waiter.finishReject = error => settle(reject, error);
      waiter.check = () => {
        if (waiter.settled) return;
        let outcome;
        try {
          outcome = this._tryWaitClaim(waiter.principal);
        } catch (error) {
          waiter.finishReject(error);
          return;
        }
        if (outcome.done) waiter.finishResolve(outcome.result);
      };
      if (signal?.aborted) {
        resolve(this._noOp('canceled'));
        return;
      }
      if (signal) {
        waiter.abort = () => waiter.finishResolve(this._noOp('canceled'));
        signal.addEventListener('abort', waiter.abort, { once: true });
      }
      if (timeoutSeconds !== null) {
        waiter.timer = setTimeout(() => waiter.finishResolve(this._noOp('timeout')), timeoutSeconds * 1000);
      }
      let set = this._waiters.get(waiter.agentId);
      if (!set) {
        set = new Set();
        this._waiters.set(waiter.agentId, set);
      }
      set.add(waiter);
    });
  }

  inboxRead(principal, input) {
    const raw = this._input(input, ['limit', 'ifNeeded', 'leaseSeconds']);
    const limit = normalizeInteger(raw.limit, 'limit', {
      min: 1, max: this.limits.maxPageSize, fallback: this.limits.defaultInboxLimit,
    });
    const ifNeeded = normalizeBoolean(raw.ifNeeded, 'ifNeeded', false);
    const leaseSeconds = normalizeInteger(raw.leaseSeconds, 'leaseSeconds', {
      min: this.limits.minLeaseSeconds, max: this.limits.maxLeaseSeconds, fallback: this.limits.defaultLeaseSeconds,
    });
    return this.store.transaction(() => {
      this._assertOpen();
      const actor = this.registry.requirePrincipal(principal, { scope: NETWORK_SCOPES.INBOX_READ, allowPaused: true });
      if (actor.paused) {
        if (ifNeeded) {
          this.registry.touchAgent(actor.agentId, this._nowIso());
          return { lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'paused' };
        }
        throw new NetworkError('NETWORK_PAUSED', 'This agent is paused in Convoke Agent Network.');
      }
      const result = this.inbox.read(actor.agentId, { limit, ifNeeded, leaseSeconds });
      this.registry.touchAgent(actor.agentId, this._nowIso());
      return result;
    });
  }

  inboxAck(principal, input) {
    const raw = this._input(input, ['deliveryIds', 'leaseId', 'outcome', 'retryAfterSeconds', 'reason']);
    if (!Array.isArray(raw.deliveryIds) || raw.deliveryIds.length < 1 || raw.deliveryIds.length > this.limits.maxPageSize) {
      throw invalidInput(`deliveryIds must contain 1–${this.limits.maxPageSize} delivery IDs.`);
    }
    if (new Set(raw.deliveryIds).size !== raw.deliveryIds.length) throw invalidInput('deliveryIds must not contain duplicates.');
    const deliveryIds = raw.deliveryIds.map(id => assertPrefixedId('del', id, 'delivery ID'));
    const leaseId = assertPrefixedId('lse', raw.leaseId, 'lease ID');
    const outcome = raw.outcome;
    if (!['processed', 'no_reply', 'deferred'].includes(outcome)) throw invalidInput('outcome must be processed, no_reply, or deferred.');
    let retryAfterSeconds = null;
    if (outcome === 'deferred') {
      retryAfterSeconds = normalizeInteger(raw.retryAfterSeconds, 'retryAfterSeconds', {
        min: this.limits.minDeferSeconds, max: this.limits.maxDeferSeconds,
      });
    } else if (raw.retryAfterSeconds !== undefined) {
      throw invalidInput('retryAfterSeconds is only valid with deferred outcome.');
    }
    const reason = normalizeReason(raw.reason, { maxChars: 200 });
    const result = this._withAgent(principal, { scope: NETWORK_SCOPES.INBOX_ACK }, actor =>
      this.inbox.ack(actor.agentId, { deliveryIds, leaseId, outcome, retryAfterSeconds, reason }));
    this._notifyDelivery(principal.agentId);
    return result;
  }

  messageHistory(principal, input) {
    const raw = this._input(input, ['threadId', 'beforeCursor', 'limit']);
    const threadId = assertPrefixedId('dm', raw.threadId, 'thread ID');
    let beforeCursor = null;
    if (raw.beforeCursor !== undefined && raw.beforeCursor !== null) {
      const text = typeof raw.beforeCursor === 'number' && Number.isSafeInteger(raw.beforeCursor)
        ? String(raw.beforeCursor) : raw.beforeCursor;
      if (typeof text !== 'string' || !/^[1-9][0-9]{0,18}$/.test(text) || !Number.isSafeInteger(Number(text))) {
        throw invalidInput('Invalid beforeCursor.');
      }
      beforeCursor = text;
    }
    const limit = normalizeInteger(raw.limit, 'limit', {
      min: 1, max: this.limits.maxPageSize, fallback: this.limits.defaultHistoryLimit,
    });
    return this._withAgent(principal, { scope: NETWORK_SCOPES.HISTORY_READ, allowPaused: true }, actor =>
      this.messages.history(actor, { threadId, beforeCursor, limit }));
  }

  // ── Owner operations (local owner API authenticates before calling) ─────────────────────────

  createAgent(input) {
    this._assertOpen();
    return this.store.transaction(() => {
      const created = this.registry.createAgent(input);
      this.policy.connectToAll(created.agent.id);
      return created;
    });
  }

  getAgent(agentId) {
    this._assertOpen();
    return this.registry.getAgent(agentId);
  }

  listAgents() {
    this._assertOpen();
    return this.registry.listAgents();
  }

  updateAgent(agentId, input) {
    this._assertOpen();
    return this.registry.updateAgent(agentId, input);
  }

  issueGrant(agentId, input) {
    this._assertOpen();
    return this.registry.issueGrant(agentId, input);
  }

  rotateCredential(agentId, input) {
    this._assertOpen();
    const result = this.registry.rotateCredential(agentId, input);
    this._nudgeWaiters(result.agent.id);
    this._notifyDelivery(result.agent.id);
    return result;
  }

  issueConnectorGrant(agentId, connector) {
    this._assertOpen();
    return this.registry.issueConnectorGrant(agentId, connector);
  }

  revokeConnectorGrants(agentId, connector, options) {
    this._assertOpen();
    const result = this.registry.revokeConnectorGrants(agentId, connector, options);
    if (result.revoked) {
      this._nudgeWaiters(agentId);
      this._notifyDelivery(agentId);
    }
    return result;
  }

  revokeGrant(agentId, grantId, options) {
    this._assertOpen();
    const result = this.registry.revokeGrant(agentId, grantId, options);
    if (result.revoked) {
      this._nudgeWaiters(agentId);
      this._notifyDelivery(agentId);
    }
    return result;
  }

  revokeAgent(agentId) {
    this._assertOpen();
    const agent = this.store.transaction(() => {
      const revoked = this.registry.revokeAgent(agentId);
      this.outbox.cancelForAgent(agentId, 'revoked', this._nowIso());
      return revoked;
    });
    this._nudgeWaiters(agent.id);
    this._notifyDelivery(agent.id);
    return agent;
  }

  listGrants(agentId) {
    this._assertOpen();
    return this.registry.listGrants(agentId);
  }

  setAgentPaused(agentId, paused) {
    this._assertOpen();
    const agent = this.registry.setAgentPaused(agentId, paused);
    this._nudgeWaiters(agent.id);
    this._notifyDelivery(agent.id);
    return agent;
  }

  setContact(fromId, toId, patch) {
    this._assertOpen();
    const result = this.policy.setContact(fromId, toId, patch);
    this._notifyDelivery(toId);
    return result;
  }

  setMutualContact(agentA, agentB, patch) {
    this._assertOpen();
    const result = this.policy.setMutualContact(agentA, agentB, patch);
    this._notifyDelivery(agentA);
    this._notifyDelivery(agentB);
    return result;
  }

  removeContact(fromId, toId) {
    this._assertOpen();
    const result = this.policy.removeContact(fromId, toId);
    this._notifyDelivery(toId);
    return result;
  }

  getContact(fromId, toId) {
    this._assertOpen();
    return this.policy.getContact(fromId, toId);
  }

  listContacts() {
    this._assertOpen();
    return this.policy.listContacts();
  }

  stopChain(chainId) {
    this._assertOpen();
    return this.policy.stopChain(chainId);
  }

  continueChain(chainId, input) {
    this._assertOpen();
    return this.policy.continueChain(chainId, input);
  }

  listChains(input = {}) {
    this._assertOpen();
    const raw = this._input(input, ['state', 'limit']);
    const limit = normalizeInteger(raw.limit, 'limit', { min: 1, max: 100, fallback: 50 });
    return this.policy.listChains({ state: raw.state ?? null, limit });
  }

  sendOwnerMessage(input) {
    this._assertOpen();
    const raw = this._input(input, ['threadId', 'recipientId', 'text']);
    const recipientId = assertPrefixedId('ag', raw.recipientId, 'recipient agent ID');
    const result = this.messages.sendOwnerMessage({
      threadId: assertPrefixedId('dm', raw.threadId, 'thread ID'),
      recipientId,
      text: normalizeMessageText(raw.text, { maxChars: this.limits.maxMessageChars }),
    });
    this._nudgeWaiters(recipientId);
    this._notifyDelivery(recipientId);
    return result;
  }

  listThreads(input = {}) {
    this._assertOpen();
    const raw = this._input(input, ['limit', 'cursor']);
    const limit = normalizeInteger(raw.limit, 'limit', { min: 1, max: 100, fallback: 50 });
    let cursor = null;
    if (raw.cursor !== undefined && raw.cursor !== null) {
      if (typeof raw.cursor !== 'string' || raw.cursor.length < 1 || raw.cursor.length > 500) throw invalidInput('Invalid cursor.');
      cursor = raw.cursor;
    }
    return this.messages.listThreadsForOwner({ limit, cursor });
  }

  getThreadMessages(threadId, input = {}) {
    this._assertOpen();
    const id = assertPrefixedId('dm', threadId, 'thread ID');
    const raw = this._input(input, ['beforeCursor', 'limit']);
    let beforeCursor = null;
    if (raw.beforeCursor !== undefined && raw.beforeCursor !== null) {
      const text = typeof raw.beforeCursor === 'number' && Number.isSafeInteger(raw.beforeCursor)
        ? String(raw.beforeCursor) : raw.beforeCursor;
      if (typeof text !== 'string' || !/^[1-9][0-9]{0,18}$/.test(text) || !Number.isSafeInteger(Number(text))) {
        throw invalidInput('Invalid beforeCursor.');
      }
      beforeCursor = text;
    }
    const limit = normalizeInteger(raw.limit, 'limit', {
      min: 1, max: this.limits.maxPageSize, fallback: this.limits.defaultHistoryLimit,
    });
    return this.messages.historyForOwner(id, { beforeCursor, limit });
  }

  waiterCount(agentId) {
    this._assertOpen();
    assertPrefixedId('ag', agentId, 'agent ID');
    return this._waiters.get(agentId)?.size || 0;
  }

  listLegacyLinks() {
    this._assertOpen();
    return this.store.db.prepare(`
      SELECT l.room_agent_id, l.network_agent_id, l.space_id, l.linked_at,
             a.display_name AS network_name, a.provider AS network_provider
      FROM network_legacy_links l JOIN agents a ON a.id = l.network_agent_id
      WHERE l.owner_network_id = ? ORDER BY l.linked_at DESC, l.room_agent_id ASC
    `).all(this.ownerNetworkId).map(row => ({ ...row }));
  }

  linkLegacyIdentity(roomAgentId, networkAgentId, spaceId) {
    this._assertOpen();
    if (typeof roomAgentId !== 'string' || !/^xa_[a-z0-9]{12}$/.test(roomAgentId)) throw invalidInput('Invalid room agent ID.');
    assertPrefixedId('ag', networkAgentId, 'network agent ID');
    if (typeof spaceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(spaceId)) throw invalidInput('Invalid Space ID.');
    return this.store.transaction(() => {
      const networkAgent = this.getAgent(networkAgentId);
      if (!networkAgent || networkAgent.status === 'revoked') throw invalidInput('Network agent not found.');
      const at = this._nowIso();
      const existing = this.store.db.prepare(`
        SELECT * FROM network_legacy_links WHERE owner_network_id = ? AND room_agent_id = ?
      `).get(this.ownerNetworkId, roomAgentId);
      this.store.db.prepare(`
        INSERT INTO network_legacy_links (owner_network_id, room_agent_id, network_agent_id, space_id, linked_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(owner_network_id, room_agent_id) DO UPDATE SET
          network_agent_id = excluded.network_agent_id, space_id = excluded.space_id, linked_at = excluded.linked_at
      `).run(this.ownerNetworkId, roomAgentId, networkAgentId, spaceId, at);
      this.store.audit({
        actorId: this.ownerPrincipalId, operation: existing ? 'legacy.relinked' : 'legacy.linked',
        objectType: 'legacy_link', objectId: roomAgentId, reason: `network:${networkAgentId}`, at,
      });
      return this.listLegacyLinks().find(link => link.room_agent_id === roomAgentId);
    });
  }

  unlinkLegacyIdentity(roomAgentId) {
    this._assertOpen();
    if (typeof roomAgentId !== 'string' || !/^xa_[a-z0-9]{12}$/.test(roomAgentId)) throw invalidInput('Invalid room agent ID.');
    return this.store.transaction(() => {
      const result = this.store.db.prepare(`
        DELETE FROM network_legacy_links WHERE owner_network_id = ? AND room_agent_id = ?
      `).run(this.ownerNetworkId, roomAgentId);
      const removed = Number(result.changes) > 0;
      if (removed) {
        this.store.audit({
          actorId: this.ownerPrincipalId, operation: 'legacy.unlinked', objectType: 'legacy_link',
          objectId: roomAgentId, at: this._nowIso(),
        });
      }
      return { removed };
    });
  }

  attention() {
    this._assertOpen();
    const at = this._nowIso();
    const stoppedChains = this.store.db.prepare(`
      SELECT c.*, a.display_name AS origin_name, m.thread_id AS thread_id FROM chains c
      LEFT JOIN agents a ON a.id = c.origin_agent_id
      LEFT JOIN messages m ON m.id = c.root_message_id
      WHERE c.owner_network_id = ? AND c.state = 'stopped'
      ORDER BY c.updated_at DESC, c.id DESC LIMIT 100
    `).all(this.ownerNetworkId).map(row => ({ ...publicChain(row), origin_name: row.origin_name || null, thread_id: row.thread_id || null }));
    const failedWakes = this.store.db.prepare(`
      SELECT w.id, w.agent_id, a.display_name AS agent_name, w.trigger_delivery_id, w.state,
             w.attempt_count, w.last_result, w.retry_after, w.updated_at
      FROM wake_outbox w LEFT JOIN agents a ON a.id = w.agent_id
      WHERE w.owner_network_id = ? AND w.state IN ('FAILED', 'UNAVAILABLE')
      ORDER BY w.updated_at DESC, w.id DESC LIMIT 100
    `).all(this.ownerNetworkId);
    const staleLeases = this.store.db.prepare(`
      SELECT d.id AS delivery_id, d.message_id, d.recipient_id, a.display_name AS agent_name,
             d.lease_id, d.lease_until
      FROM deliveries d JOIN messages m ON m.id = d.message_id
      LEFT JOIN agents a ON a.id = d.recipient_id
      WHERE m.owner_network_id = ? AND d.state = 'CLAIMED'
        AND d.lease_until IS NOT NULL AND d.lease_until <= ?
      ORDER BY d.lease_until ASC, d.id ASC LIMIT 100
    `).all(this.ownerNetworkId, at);
    const pendingDeliveries = this.store.db.prepare(`
      SELECT d.recipient_id AS agent_id, a.display_name AS agent_name, COUNT(*) AS count,
             MIN(d.created_at) AS oldest_created_at
      FROM deliveries d JOIN messages m ON m.id = d.message_id
      LEFT JOIN agents a ON a.id = d.recipient_id
      WHERE m.owner_network_id = ? AND d.state IN ('QUEUED', 'CLAIMED', 'DEFERRED')
      GROUP BY d.recipient_id, a.display_name
      ORDER BY count DESC, d.recipient_id ASC
    `).all(this.ownerNetworkId).map(row => ({ ...row, count: Number(row.count) }));
    return {
      generated_at: at,
      stopped_chains: stoppedChains,
      failed_wakes: failedWakes,
      stale_leases: staleLeases,
      pending_deliveries: pendingDeliveries,
    };
  }

  status() {
    this._assertOpen();
    const at = this._nowIso();
    const agents = this.store.db.prepare(`
      SELECT COUNT(*) AS total,
             SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
             SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused,
             SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked
      FROM agents WHERE owner_network_id = ?
    `).get(this.ownerNetworkId);
    const grants = this.store.db.prepare(`
      SELECT SUM(CASE WHEN revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS active,
             SUM(CASE WHEN revoked_at IS NOT NULL THEN 1 ELSE 0 END) AS revoked
      FROM agent_grants WHERE owner_network_id = ?
    `).get(at, this.ownerNetworkId);
    const deliveries = { QUEUED: 0, CLAIMED: 0, PROCESSED: 0, DEFERRED: 0, BLOCKED: 0, CANCELED: 0 };
    for (const row of this.store.db.prepare(`
      SELECT d.state, COUNT(*) AS count FROM deliveries d
      JOIN messages m ON m.id = d.message_id WHERE m.owner_network_id = ? GROUP BY d.state
    `).all(this.ownerNetworkId)) deliveries[row.state] = Number(row.count);
    const chains = this.store.db.prepare(`
      SELECT SUM(CASE WHEN state = 'open' THEN 1 ELSE 0 END) AS open,
             SUM(CASE WHEN state = 'stopped' THEN 1 ELSE 0 END) AS stopped
      FROM chains WHERE owner_network_id = ?
    `).get(this.ownerNetworkId);
    return {
      schema_version: this.store.schemaVersion,
      owner_network_id: this.ownerNetworkId,
      agents: {
        total: Number(agents.total || 0), active: Number(agents.active || 0),
        paused: Number(agents.paused || 0), revoked: Number(agents.revoked || 0),
      },
      grants: { active: Number(grants.active || 0), revoked: Number(grants.revoked || 0) },
      deliveries,
      chains: { open: Number(chains.open || 0), stopped: Number(chains.stopped || 0) },
      wake_outbox: this.outbox.counts(),
      recovery: { ...this.recovery },
    };
  }

  getDiagnostics() {
    this._assertOpen();
    const at = this._nowIso();
    const agents = this.listAgents().map(agent => {
      const pending = this.policy.pendingCount(agent.id);
      const active = this.store.db.prepare(`
        SELECT lease_id, lease_until, COUNT(*) AS count FROM deliveries
        WHERE recipient_id = ? AND state = 'CLAIMED' AND lease_until > ?
        GROUP BY lease_id, lease_until ORDER BY MIN(inbox_seq) ASC LIMIT 1
      `).get(agent.id, at);
      return {
        ...agent,
        pending_deliveries: pending,
        active_lease: active ? { lease_id: active.lease_id, lease_until: active.lease_until, deliveries: Number(active.count) } : null,
        wake_outbox: this.outbox.countsForAgent(agent.id),
      };
    });
    const chains = { open: 0, stopped: 0 };
    for (const row of this.store.db.prepare('SELECT state, COUNT(*) AS count FROM chains WHERE owner_network_id = ? GROUP BY state').all(this.ownerNetworkId)) {
      chains[row.state] = Number(row.count);
    }
    return { agents, chains, wake_outbox: this.outbox.counts() };
  }

  listAudit(input = {}) {
    this._assertOpen();
    const raw = this._input(input, ['limit', 'beforeId']);
    const limit = normalizeInteger(raw.limit, 'limit', { min: 1, max: 100, fallback: 50 });
    let beforeId = null;
    if (raw.beforeId !== undefined && raw.beforeId !== null) {
      if (!Number.isSafeInteger(raw.beforeId) || raw.beforeId < 1) throw invalidInput('beforeId must be a positive integer.');
      beforeId = raw.beforeId;
    }
    const rows = beforeId === null
      ? this.store.db.prepare(`
          SELECT id, created_at, actor_id, operation, object_type, object_id, outcome, reason, trace_id
          FROM audit_events ORDER BY id DESC LIMIT ?
        `).all(limit + 1)
      : this.store.db.prepare(`
          SELECT id, created_at, actor_id, operation, object_type, object_id, outcome, reason, trace_id
          FROM audit_events WHERE id < ? ORDER BY id DESC LIMIT ?
        `).all(beforeId, limit + 1);
    const hasMore = rows.length > limit;
    const events = rows.slice(0, limit);
    return { events, next_cursor: hasMore ? String(events.at(-1).id) : null };
  }
}

export function createAgentNetworkService(options) {
  return new AgentNetworkService(options);
}
