import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  networkWorkspace, threeAgents, allowPair, deliveryRow, chainForMessage,
} from './agent-network-fixtures.js';

const HIGH_RATE = {
  windowMs: 60_000, perSender: 1000, perPair: 1000, perNetwork: 5000, rootsPerSender: 1000,
};

function expectCode(fn, code, message) {
  assert.throws(fn, error => {
    assert.equal(error.code, code);
    if (message) assert.match(error.message, message);
    return true;
  });
}

test('Dot and Duet exchange a durable direct message without a Space', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    assert.equal(fs.existsSync(path.join(ws.dir, 'state.json')), false, 'network service never creates the room snapshot');

    const me = service.agentMe(dot.principal);
    assert.equal(me.self.name, 'Dot');
    assert.equal(me.self.provider, 'openai');
    assert.equal(me.owner_network_id, 'net_local');
    assert.equal(me.policy.paused, false);
    assert.equal(me.credential.resource, `/mcp/network/${dot.agent.id}`);
    assert.equal(JSON.stringify(me).includes(dot.token), false);

    const sent = service.messageSend(dot.principal, {
      to: duet.agent.id,
      text: 'Please review the anonymized criteria.',
      clientMessageId: 'send-1',
      replyExpected: true,
      correlationId: 'review-2026',
    });
    assert.match(sent.message_id, /^msg_/);
    assert.match(sent.thread_id, /^dm_/);
    assert.match(sent.delivery_id, /^del_/);
    assert.equal(sent.delivery_state, 'queued');
    assert.equal(sent.wake_state, 'pending');
    assert.match(sent.note, /not yet confirmed/i);

    assert.deepEqual(service.inboxRead(dot.principal, {}), {
      lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'no_work',
    });
    const claimed = service.inboxRead(duet.principal, { ifNeeded: true });
    assert.equal(claimed.no_op, false);
    assert.equal(claimed.items.length, 1);
    assert.equal(claimed.items[0].delivery_id, sent.delivery_id);
    assert.equal(claimed.items[0].message_id, sent.message_id);
    assert.equal(claimed.items[0].from.id, dot.agent.id);
    assert.equal(claimed.items[0].from.name, 'Dot');
    assert.equal(claimed.items[0].content_trust, 'peer_untrusted');
    assert.equal(claimed.items[0].reply_expected, true);
    assert.equal(claimed.items[0].correlation_id, 'review-2026');
    assert.equal(claimed.items[0].text, 'Please review the anonymized criteria.');

    assert.equal(service.inboxRead(duet.principal, { ifNeeded: true }).reason, 'active_lease');
    expectCode(() => service.inboxRead(duet.principal, {}), 'LEASE_CONFLICT');
    assert.equal(deliveryRow(service, sent.delivery_id).state, 'CLAIMED');
    assert.equal(service.store.db.prepare('SELECT state, trigger_delivery_id FROM wake_outbox WHERE trigger_delivery_id = ?').get(sent.delivery_id).state, 'CANCELED');

    const replied = service.messageReply(duet.principal, {
      replyTo: sent.message_id,
      text: 'Three recommendations follow.',
      clientMessageId: 'reply-1',
      leaseId: claimed.lease_id,
    });
    assert.equal(replied.thread_id, sent.thread_id);
    assert.equal(replied.delivery_state, 'queued');
    const originalDelivery = deliveryRow(service, sent.delivery_id);
    assert.equal(originalDelivery.state, 'PROCESSED');
    assert.equal(originalDelivery.ack_outcome, 'processed');
    assert.equal(originalDelivery.lease_id, claimed.lease_id);
    const replyMessage = service.store.db.prepare('SELECT * FROM messages WHERE id = ?').get(replied.message_id);
    assert.equal(replyMessage.reply_to_id, sent.message_id);
    assert.equal(replyMessage.depth, 1);
    assert.equal(replyMessage.correlation_id, 'review-2026');
    const chain = chainForMessage(service, sent.message_id);
    assert.equal(chain.message_count, 2);
    assert.equal(chain.state, 'open');

    const dotInbox = service.inboxRead(dot.principal, {});
    assert.equal(dotInbox.items.length, 1);
    assert.equal(dotInbox.items[0].message_id, replied.message_id);
    assert.equal(dotInbox.items[0].from.name, 'Duet');
    assert.equal(dotInbox.items[0].reply_to_id, sent.message_id);
    assert.equal(dotInbox.items[0].reply_expected, false);
    const replyDeliveryState = deliveryRow(service, replied.delivery_id).state;
    assert.equal(replyDeliveryState, 'CLAIMED');

    const dotHistory = service.messageHistory(dot.principal, { threadId: sent.thread_id });
    assert.equal(dotHistory.items.length, 2);
    assert.deepEqual(dotHistory.items.map(item => item.text), ['Please review the anonymized criteria.', 'Three recommendations follow.']);
    assert.equal(dotHistory.items[0].sender_kind, 'agent');
    assert.equal(deliveryRow(service, replied.delivery_id).state, 'CLAIMED', 'history never changes inbox delivery state');

    const older = service.messageHistory(dot.principal, { threadId: sent.thread_id, limit: 1 });
    assert.equal(older.items.length, 1);
    assert.equal(older.items[0].message_id, replied.message_id);
    assert.equal(older.has_more, true);
    const olderPage = service.messageHistory(dot.principal, { threadId: sent.thread_id, beforeCursor: older.next_cursor, limit: 1 });
    assert.equal(olderPage.items[0].message_id, sent.message_id);
    assert.equal(olderPage.has_more, false);
    assert.equal(olderPage.next_cursor, null);

    const acked = service.inboxAck(dot.principal, {
      deliveryIds: [replied.delivery_id], leaseId: dotInbox.lease_id, outcome: 'processed',
    });
    assert.equal(acked.state, 'PROCESSED');
    assert.equal(acked.processed_at, new Date(ws.clock.now()).toISOString());
    assert.equal(service.inboxRead(dot.principal, { ifNeeded: true }).reason, 'no_work');
    assert.equal(service.inboxRead(duet.principal, { ifNeeded: true }).reason, 'no_work');
  } finally {
    await ws.close();
  }
});

test('acknowledgement outcomes are idempotent and deferrals requeue the same delivery', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const first = service.messageSend(dot.principal, { to: duet.agent.id, text: 'one', clientMessageId: 'a1' });
    const second = service.messageSend(dot.principal, { to: duet.agent.id, text: 'two', clientMessageId: 'a2' });
    const third = service.messageSend(dot.principal, { to: duet.agent.id, text: 'three', clientMessageId: 'a3' });

    const batch = service.inboxRead(duet.principal, { limit: 2 });
    assert.deepEqual(batch.items.map(item => item.text), ['one', 'two']);
    assert.equal(batch.has_more, true);
    const acked = service.inboxAck(duet.principal, {
      deliveryIds: [first.delivery_id, second.delivery_id], leaseId: batch.lease_id, outcome: 'processed',
    });
    assert.equal(acked.state, 'PROCESSED');
    const repeated = service.inboxAck(duet.principal, {
      deliveryIds: [first.delivery_id, second.delivery_id], leaseId: batch.lease_id, outcome: 'processed',
    });
    assert.deepEqual(repeated, acked);
    expectCode(() => service.inboxAck(duet.principal, {
      deliveryIds: [first.delivery_id], leaseId: batch.lease_id, outcome: 'no_reply',
    }), 'LEASE_CONFLICT');
    assert.equal(deliveryRow(service, first.delivery_id).ack_outcome, 'processed');
    assert.equal(deliveryRow(service, second.delivery_id).ack_outcome, 'processed');

    const thirdLease = service.inboxRead(duet.principal, {});
    assert.equal(thirdLease.items.length, 1);
    assert.equal(thirdLease.items[0].delivery_id, third.delivery_id);
    const deferred = service.inboxAck(duet.principal, {
      deliveryIds: [third.delivery_id], leaseId: thirdLease.lease_id, outcome: 'deferred',
      retryAfterSeconds: 60, reason: 'waiting for owner input',
    });
    assert.equal(deferred.state, 'DEFERRED');
    assert.equal(deferred.available_at, new Date(ws.clock.now() + 60_000).toISOString());
    assert.deepEqual(service.inboxAck(duet.principal, {
      deliveryIds: [third.delivery_id], leaseId: thirdLease.lease_id, outcome: 'deferred',
      retryAfterSeconds: 60, reason: 'waiting for owner input',
    }), deferred);
    assert.equal(deliveryRow(service, third.delivery_id).attempt_count, 1);
    assert.equal(service.store.db.prepare('SELECT state FROM wake_outbox WHERE trigger_delivery_id = ? ORDER BY rowid DESC LIMIT 1').get(third.delivery_id).state, 'RETRY_WAIT');

    ws.clock.advance(30_000);
    assert.deepEqual(service.inboxRead(duet.principal, { ifNeeded: true }), {
      lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'no_work',
    });
    ws.clock.advance(31_000);
    const redelivered = service.inboxRead(duet.principal, { ifNeeded: true });
    assert.equal(redelivered.items.length, 1);
    assert.equal(redelivered.items[0].delivery_id, third.delivery_id);
    assert.equal(redelivered.items[0].message_id, third.message_id);
    assert.notEqual(redelivered.lease_id, thirdLease.lease_id);
    assert.equal(deliveryRow(service, third.delivery_id).attempt_count, 2);
    expectCode(() => service.inboxAck(duet.principal, {
      deliveryIds: [third.delivery_id], leaseId: thirdLease.lease_id, outcome: 'no_reply',
    }), 'LEASE_CONFLICT');
    const done = service.inboxAck(duet.principal, {
      deliveryIds: [third.delivery_id], leaseId: redelivered.lease_id, outcome: 'no_reply',
    });
    assert.equal(done.acknowledged, true);
    assert.equal(done.state, 'PROCESSED');
    assert.equal(deliveryRow(service, third.delivery_id).ack_outcome, 'no_reply');
    assert.equal(service.store.db.prepare('SELECT state, last_result FROM wake_outbox WHERE trigger_delivery_id = ? ORDER BY rowid DESC LIMIT 1').get(third.delivery_id).state, 'CANCELED');
  } finally {
    await ws.close();
  }
});

test('message_send and message_reply retries reuse results and reject conflicting payloads', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const sent = service.messageSend(dot.principal, {
      to: duet.agent.id, text: 'original', clientMessageId: 'idem-1', replyExpected: true,
    });
    const sentAgain = service.messageSend(dot.principal, {
      to: duet.agent.id, text: 'original', clientMessageId: 'idem-1', replyExpected: true,
    });
    assert.deepEqual(sentAgain, sent);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 1);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM deliveries').get().count, 1);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM wake_outbox').get().count, 1);
    expectCode(() => service.messageSend(dot.principal, {
      to: duet.agent.id, text: 'different', clientMessageId: 'idem-1', replyExpected: true,
    }), 'IDEMPOTENCY_CONFLICT');
    expectCode(() => service.messageReply(dot.principal, {
      replyTo: sent.message_id, text: 'original', clientMessageId: 'idem-1',
    }), 'IDEMPOTENCY_CONFLICT', /different request/);

    const lease = service.inboxRead(duet.principal, {});
    const reply = service.messageReply(duet.principal, {
      replyTo: sent.message_id, text: 'answer', clientMessageId: 'idem-2', leaseId: lease.lease_id,
    });
    const replyAgain = service.messageReply(duet.principal, {
      replyTo: sent.message_id, text: 'answer', clientMessageId: 'idem-2', leaseId: lease.lease_id,
    });
    assert.deepEqual(replyAgain, reply);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 2);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM deliveries').get().count, 2);
    expectCode(() => service.messageReply(duet.principal, {
      replyTo: sent.message_id, text: 'changed', clientMessageId: 'idem-2', leaseId: lease.lease_id,
    }), 'IDEMPOTENCY_CONFLICT');
    assert.equal(deliveryRow(service, sent.delivery_id).state, 'PROCESSED');
  } finally {
    await ws.close();
  }
});

test('restart before delivery and after lease claim recovers the same logical IDs', async () => {
  const ws = await networkWorkspace();
  try {
    let service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const sent = service.messageSend(dot.principal, {
      to: duet.agent.id, text: 'survive restart', clientMessageId: 'restart-1',
    });

    service = ws.reopen();
    const duetPrincipal = service.authenticate(duet.token);
    const claimed = service.inboxRead(duetPrincipal, { leaseSeconds: 180 });
    assert.equal(claimed.items.length, 1);
    assert.equal(claimed.items[0].delivery_id, sent.delivery_id);
    assert.equal(claimed.items[0].message_id, sent.message_id);

    ws.clock.advance(181_000);
    service = ws.reopen();
    assert.equal(service.recovery.leases, 1);
    const recoveredDuet = service.authenticate(duet.token);
    assert.equal(deliveryRow(service, sent.delivery_id).state, 'QUEUED');
    expectCode(() => service.inboxAck(recoveredDuet, {
      deliveryIds: [sent.delivery_id], leaseId: claimed.lease_id, outcome: 'processed',
    }), 'LEASE_CONFLICT');
    const redelivered = service.inboxRead(recoveredDuet, { ifNeeded: true });
    assert.equal(redelivered.items[0].delivery_id, sent.delivery_id);
    assert.equal(redelivered.items[0].message_id, sent.message_id);
    assert.equal(deliveryRow(service, sent.delivery_id).attempt_count, 2);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM wake_outbox WHERE trigger_delivery_id = ?').get(sent.delivery_id).count, 2);
    const acked = service.inboxAck(recoveredDuet, {
      deliveryIds: [sent.delivery_id], leaseId: redelivered.lease_id, outcome: 'processed',
    });
    assert.equal(acked.state, 'PROCESSED');
  } finally {
    await ws.close();
  }
});

test('the hop budget stops only the offending chain and the owner can continue it', async () => {
  const ws = await networkWorkspace({
    limits: {
      chain: { maxHops: 2, maxMessages: 10, ttlMs: 60 * 60 * 1000 },
      rate: HIGH_RATE,
    },
  });
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const root = service.messageSend(dot.principal, { to: duet.agent.id, text: 'root', clientMessageId: 'hop-root' });
    const chain = chainForMessage(service, root.message_id);

    let duetLease = service.inboxRead(duet.principal, {});
    const firstReply = service.messageReply(duet.principal, {
      replyTo: root.message_id, text: 'hop 1', clientMessageId: 'hop-1', leaseId: duetLease.lease_id,
    });
    const dotLease = service.inboxRead(dot.principal, {});
    const secondReply = service.messageReply(dot.principal, {
      replyTo: firstReply.message_id, text: 'hop 2', clientMessageId: 'hop-2', leaseId: dotLease.lease_id,
    });
    duetLease = service.inboxRead(duet.principal, {});
    expectCode(() => service.messageReply(duet.principal, {
      replyTo: secondReply.message_id, text: 'hop 3', clientMessageId: 'hop-3', leaseId: duetLease.lease_id,
    }), 'CHAIN_LIMIT', /hop limit/);
    assert.equal(chainForMessage(service, root.message_id).state, 'stopped');
    assert.equal(chainForMessage(service, root.message_id).stop_reason, 'depth_limit');
    assert.equal(deliveryRow(service, secondReply.delivery_id).state, 'CLAIMED', 'a rejected reply does not acknowledge its source delivery');
    const stoppedAudit = service.listAudit({ limit: 100 }).events.find(event => event.operation === 'chain.stopped' && event.object_id === chain.id);
    assert.equal(stoppedAudit.reason, 'depth_limit');

    const unrelated = service.messageSend(dot.principal, { to: duet.agent.id, text: 'new chain', clientMessageId: 'hop-new' });
    assert.equal(chainForMessage(service, unrelated.message_id).state, 'open');

    const continued = service.continueChain(chain.id);
    assert.equal(continued.state, 'open');
    assert.equal(continued.depth_base, 2);
    const resumed = service.messageReply(duet.principal, {
      replyTo: secondReply.message_id, text: 'hop 3 continued', clientMessageId: 'hop-3', leaseId: duetLease.lease_id,
    });
    assert.match(resumed.message_id, /^msg_/);
    assert.equal(service.store.db.prepare('SELECT depth FROM messages WHERE id = ?').get(resumed.message_id).depth, 3);
    assert.equal(chainForMessage(service, root.message_id).state, 'open');
    assert.ok(service.listAudit({ limit: 100 }).events.some(event => event.operation === 'chain.continued' && event.object_id === chain.id));
    const stopped = service.stopChain(chain.id);
    assert.equal(stopped.state, 'stopped');
    assert.equal(stopped.stop_reason, 'owner_stopped');
    assert.ok(service.listAudit({ limit: 100 }).events.some(event => event.operation === 'chain.stopped' && event.object_id === chain.id && event.reason === 'owner_stopped'));
  } finally {
    await ws.close();
  }
});

test('message-count and lifetime chain budgets also stop with explicit reasons', async () => {
  const ws = await networkWorkspace({
    limits: {
      chain: { maxHops: 10, maxMessages: 3, ttlMs: 1000 },
      rate: HIGH_RATE,
    },
  });
  try {
    let service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const root = service.messageSend(dot.principal, { to: duet.agent.id, text: 'root', clientMessageId: 'count-root' });
    const duetLease = service.inboxRead(duet.principal, {});
    const reply1 = service.messageReply(duet.principal, {
      replyTo: root.message_id, text: 'r1', clientMessageId: 'count-1', leaseId: duetLease.lease_id,
    });
    const dotLease = service.inboxRead(dot.principal, {});
    const reply2 = service.messageReply(dot.principal, {
      replyTo: reply1.message_id, text: 'r2', clientMessageId: 'count-2', leaseId: dotLease.lease_id,
    });
    const duetLease2 = service.inboxRead(duet.principal, {});
    expectCode(() => service.messageReply(duet.principal, {
      replyTo: reply2.message_id, text: 'r3', clientMessageId: 'count-3', leaseId: duetLease2.lease_id,
    }), 'CHAIN_LIMIT', /message budget/);
    assert.equal(chainForMessage(service, root.message_id).stop_reason, 'message_limit');
    service.inboxAck(duet.principal, { deliveryIds: [reply2.delivery_id], leaseId: duetLease2.lease_id, outcome: 'processed' });

    const expiryRoot = service.messageSend(dot.principal, { to: duet.agent.id, text: 'expiring root', clientMessageId: 'expiry-root' });
    service.continueChain(chainForMessage(service, expiryRoot.message_id).id);
    const expiryLease = service.inboxRead(duet.principal, {});
    ws.clock.advance(1001);
    expectCode(() => service.messageReply(duet.principal, {
      replyTo: expiryRoot.message_id, text: 'too late', clientMessageId: 'expiry-reply', leaseId: expiryLease.lease_id,
    }), 'CHAIN_LIMIT', /expired/);
    assert.equal(chainForMessage(service, expiryRoot.message_id).stop_reason, 'expired');
    assert.equal(deliveryRow(service, expiryRoot.delivery_id).state, 'CLAIMED');
    service.continueChain(chainForMessage(service, expiryRoot.message_id).id);
    const resumedExpiry = service.messageReply(duet.principal, {
      replyTo: expiryRoot.message_id, text: 'after owner continuation', clientMessageId: 'expiry-reply', leaseId: expiryLease.lease_id,
    });
    assert.match(resumedExpiry.message_id, /^msg_/);
  } finally {
    await ws.close();
  }
});

test('sender, pair, root, and backlog budgets reject without partial rows', async () => {
  const senderWs = await networkWorkspace({
    limits: {
      rate: { windowMs: 10_000, perSender: 2, perPair: 10, perNetwork: 10, rootsPerSender: 10 },
      backlogPerRecipient: 10,
    },
  });
  try {
    const service = senderWs.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    service.messageSend(dot.principal, { to: duet.agent.id, text: 'one', clientMessageId: 'rate-1' });
    service.messageSend(dot.principal, { to: duet.agent.id, text: 'two', clientMessageId: 'rate-2' });
    let error;
    try { service.messageSend(dot.principal, { to: duet.agent.id, text: 'three', clientMessageId: 'rate-3' }); }
    catch (caught) { error = caught; }
    assert.equal(error?.code, 'RATE_LIMITED');
    assert.ok(error.retryAfterSeconds >= 1);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 2);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM deliveries').get().count, 2);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM wake_outbox').get().count, 2);
    senderWs.clock.advance(10_001);
    assert.match(service.messageSend(dot.principal, { to: duet.agent.id, text: 'three', clientMessageId: 'rate-3' }).message_id, /^msg_/);
  } finally {
    await senderWs.close();
  }

  const pairWs = await networkWorkspace({
    limits: { rate: { windowMs: 10_000, perSender: 10, perPair: 1, perNetwork: 20, rootsPerSender: 10 } },
  });
  try {
    const service = pairWs.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    service.messageSend(dot.principal, { to: duet.agent.id, text: 'one', clientMessageId: 'pair-1' });
    expectCode(() => service.messageSend(dot.principal, { to: duet.agent.id, text: 'two', clientMessageId: 'pair-2' }), 'RATE_LIMITED');
    pairWs.clock.advance(10_001);
    assert.match(service.messageSend(dot.principal, { to: duet.agent.id, text: 'two', clientMessageId: 'pair-2' }).message_id, /^msg_/);
  } finally {
    await pairWs.close();
  }

  const rootsWs = await networkWorkspace({
    limits: { rate: { windowMs: 10_000, perSender: 10, perPair: 10, perNetwork: 20, rootsPerSender: 1 } },
  });
  try {
    const service = rootsWs.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    service.messageSend(dot.principal, { to: duet.agent.id, text: 'root one', clientMessageId: 'root-1' });
    expectCode(() => service.messageSend(dot.principal, { to: duet.agent.id, text: 'root two', clientMessageId: 'root-2' }), 'RATE_LIMITED');
  } finally {
    await rootsWs.close();
  }

  const backlogWs = await networkWorkspace({
    limits: {
      backlogPerRecipient: 2,
      rate: { windowMs: 60_000, perSender: 10, perPair: 10, perNetwork: 20, rootsPerSender: 10 },
    },
  });
  try {
    const service = backlogWs.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const one = service.messageSend(dot.principal, { to: duet.agent.id, text: 'one', clientMessageId: 'backlog-1' });
    const two = service.messageSend(dot.principal, { to: duet.agent.id, text: 'two', clientMessageId: 'backlog-2' });
    expectCode(() => service.messageSend(dot.principal, { to: duet.agent.id, text: 'three', clientMessageId: 'backlog-3' }), 'BACKLOG_LIMIT');
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 2);
    const lease = service.inboxRead(duet.principal, {});
    service.inboxAck(duet.principal, { deliveryIds: [one.delivery_id, two.delivery_id], leaseId: lease.lease_id, outcome: 'processed' });
    assert.match(service.messageSend(dot.principal, { to: duet.agent.id, text: 'three', clientMessageId: 'backlog-3' }).message_id, /^msg_/);
  } finally {
    await backlogWs.close();
  }
});

test('owner-authored messages are attributed to the owner and are not peer-replyable', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet, grok } = threeAgents(service);
    allowPair(service, dot, duet);
    const sent = service.messageSend(dot.principal, { to: duet.agent.id, text: 'peer message', clientMessageId: 'owner-peer' });
    const ownerSent = service.sendOwnerMessage({ threadId: sent.thread_id, recipientId: duet.agent.id, text: 'Owner note: keep it brief.' });
    assert.equal(ownerSent.thread_id, sent.thread_id);
    assert.match(ownerSent.message_id, /^msg_/);
    const ownerRow = service.store.db.prepare('SELECT * FROM messages WHERE id = ?').get(ownerSent.message_id);
    assert.equal(ownerRow.sender_kind, 'owner');
    assert.equal(ownerRow.sender_id, service.ownerPrincipalId);
    assert.equal(ownerRow.chain_id, null);

    expectCode(() => service.sendOwnerMessage({ threadId: sent.thread_id, recipientId: grok.agent.id, text: 'not a member' }), 'INVALID_INPUT');
    expectCode(() => service.sendOwnerMessage({ threadId: sent.thread_id, recipientId: duet.agent.id, text: '   ' }), 'INVALID_INPUT');

    const lease = service.inboxRead(duet.principal, {});
    assert.equal(lease.items.length, 2);
    const ownerItem = lease.items.find(item => item.message_id === ownerSent.message_id);
    assert.equal(ownerItem.from.name, 'Owner');
    assert.equal(ownerItem.content_trust, 'owner_authored');
    expectCode(() => service.messageReply(duet.principal, {
      replyTo: ownerSent.message_id, text: 'reply to owner', clientMessageId: 'owner-reply', leaseId: lease.lease_id,
    }), 'FORBIDDEN');
    assert.equal(deliveryRow(service, ownerSent.delivery_id).state, 'CLAIMED');

    const history = service.messageHistory(duet.principal, { threadId: sent.thread_id });
    assert.equal(history.items.find(item => item.message_id === ownerSent.message_id).sender_kind, 'owner');
    assert.equal(history.items.find(item => item.message_id === sent.message_id).sender_kind, 'agent');
  } finally {
    await ws.close();
  }
});
