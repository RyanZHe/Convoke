import test from 'node:test';
import assert from 'node:assert/strict';
import { networkWorkspace, threeAgents, allowPair } from './agent-network-fixtures.js';

test('inbox_wait returns immediate work, active-lease no-ops, and paused no-ops', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const sent = service.messageSend(dot.principal, { to: duet.agent.id, text: 'wait work', clientMessageId: 'wait-1' });
    const claimed = await service.inboxWait(duet.principal, { timeoutSeconds: 5 });
    assert.equal(claimed.no_op, false);
    assert.equal(claimed.items[0].delivery_id, sent.delivery_id);
    const busy = await service.inboxWait(duet.principal, { timeoutSeconds: 5 });
    assert.deepEqual(busy, { lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'active_lease' });
    await assert.rejects(service.inboxWait(duet.principal, { indefinite: true, timeoutSeconds: 5 }), error => error.code === 'INVALID_INPUT');

    service.inboxAck(duet.principal, { deliveryIds: [sent.delivery_id], leaseId: claimed.lease_id, outcome: 'processed' });
    service.setAgentPaused(duet.agent.id, true);
    const paused = await service.inboxWait(duet.principal, { timeoutSeconds: 5 });
    assert.equal(paused.reason, 'paused');
    assert.equal(paused.no_op, true);
  } finally {
    await ws.close();
  }
});

test('a blocked inbox_wait wakes on new delivery and only one of two waiters claims it', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    const first = service.inboxWait(duet.principal, { timeoutSeconds: 10 });
    const second = service.inboxWait(duet.principal, { timeoutSeconds: 10 });
    const sent = service.messageSend(dot.principal, { to: duet.agent.id, text: 'ping', clientMessageId: 'wake-1' });
    const results = await Promise.all([first, second]);
    const claimed = results.filter(result => !result.no_op);
    const noops = results.filter(result => result.no_op);
    assert.equal(claimed.length, 1);
    assert.equal(noops.length, 1);
    assert.equal(claimed[0].items[0].message_id, sent.message_id);
    assert.equal(noops[0].reason, 'active_lease');
    service.inboxAck(duet.principal, {
      deliveryIds: [claimed[0].items[0].delivery_id], leaseId: claimed[0].lease_id, outcome: 'processed',
    });

    const ownerWait = service.inboxWait(duet.principal, { timeoutSeconds: 10 });
    const ownerMessage = service.sendOwnerMessage({ threadId: sent.thread_id, recipientId: duet.agent.id, text: 'owner ping' });
    const ownerResult = await ownerWait;
    assert.equal(ownerResult.items[0].message_id, ownerMessage.message_id);
    assert.equal(ownerResult.items[0].content_trust, 'owner_authored');
  } finally {
    await ws.close();
  }
});

test('inbox_wait supports timeout, abort, pause, credential rotation, and close cleanup', async t => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const timed = service.inboxWait(duet.principal, { timeoutSeconds: 5 });
    t.mock.timers.tick(5000);
    const timeoutResult = await timed;
    assert.deepEqual(timeoutResult, { lease_id: null, lease_until: null, items: [], has_more: false, no_op: true, reason: 'timeout' });
    t.mock.timers.reset();

    const controller = new AbortController();
    const canceled = service.inboxWait(duet.principal, { indefinite: true }, { signal: controller.signal });
    controller.abort();
    assert.equal((await canceled).reason, 'canceled');
    const afterAbort = service.messageSend(dot.principal, { to: duet.agent.id, text: 'still queued', clientMessageId: 'cancel-1' });
    const claimed = await service.inboxWait(duet.principal, { timeoutSeconds: 5 });
    assert.equal(claimed.items[0].delivery_id, afterAbort.delivery_id);
    service.inboxAck(duet.principal, { deliveryIds: [afterAbort.delivery_id], leaseId: claimed.lease_id, outcome: 'processed' });

    const pauseWait = service.inboxWait(duet.principal, { indefinite: true }).then(value => ({ value }), error => ({ error }));
    service.setAgentPaused(duet.agent.id, true);
    const pauseOutcome = await pauseWait;
    assert.equal(pauseOutcome.value?.reason, 'paused');
    service.setAgentPaused(duet.agent.id, false);

    const rotateWait = service.inboxWait(duet.principal, { indefinite: true }).then(value => ({ value }), error => ({ error }));
    const rotated = service.rotateCredential(duet.agent.id);
    const rotateOutcome = await rotateWait;
    assert.equal(rotateOutcome.error?.code, 'UNAUTHENTICATED');
    const freshDuet = service.authenticate(rotated.token);

    const closeWait = service.inboxWait(freshDuet, { indefinite: true });
    service.close();
    assert.equal((await closeWait).reason, 'closed');
  } finally {
    t.mock.timers.reset();
    await ws.close();
  }
});

test('a waiter is woken only after the enclosing transaction commits, never from a rolled-back one', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    let settled = null;
    const waiting = service.inboxWait(duet.principal, { timeoutSeconds: 10 }).then(result => { settled = result; return result; });

    // A send inside an outer transaction that later fails must not hand the waiter a lease.
    assert.throws(() => service.store.transaction(() => {
      service.messageSend(dot.principal, { to: duet.agent.id, text: 'rolled back', clientMessageId: 'rb-1' });
      throw new Error('outer failure');
    }), /outer failure/);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(settled, null, 'the waiter stays blocked after a rollback');
    assert.equal(service.store.db.prepare("SELECT COUNT(*) AS count FROM deliveries WHERE state = 'CLAIMED'").get().count, 0);

    // Within a committed transaction the waiter runs only after COMMIT, so its lease is durable.
    let claimedDuringTransaction = null;
    const sent = service.store.transaction(() => {
      const result = service.messageSend(dot.principal, { to: duet.agent.id, text: 'committed', clientMessageId: 'rb-2' });
      claimedDuringTransaction = service.store.db.prepare("SELECT COUNT(*) AS count FROM deliveries WHERE state = 'CLAIMED'").get().count;
      return result;
    });
    assert.equal(claimedDuringTransaction, 0);
    const result = await waiting;
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].message_id, sent.message_id);
    const acked = service.inboxAck(duet.principal, { deliveryIds: [result.items[0].delivery_id], leaseId: result.lease_id, outcome: 'processed' });
    assert.ok(acked);
  } finally {
    await ws.close();
  }
});

test('store.afterCommit callbacks run after commit and are dropped on rollback', async () => {
  const ws = await networkWorkspace();
  try {
    const { store } = ws.service;
    const calls = [];
    store.transaction(() => {
      store.afterCommit(() => calls.push(store._inTransaction ? 'inside' : 'committed'));
      calls.push('body');
    });
    assert.throws(() => store.transaction(() => {
      store.afterCommit(() => calls.push('rolled-back'));
      throw new Error('boom');
    }), /boom/);
    store.afterCommit(() => calls.push('immediate'));
    assert.deepEqual(calls, ['body', 'committed', 'immediate']);
  } finally {
    await ws.close();
  }
});

test('periodic wake upkeep expires leases without erasing the startup recovery counts', async () => {
  const { createAgentNetworkWake } = await import('../src/agent-network-wake.js');
  const ws = await networkWorkspace();
  let wake;
  try {
    const service = ws.service;
    const { dot, duet } = threeAgents(service);
    allowPair(service, dot, duet);
    service.messageSend(dot.principal, { to: duet.agent.id, text: 'stale', clientMessageId: 'stale-1' });
    assert.equal(service.inboxRead(duet.principal, { leaseSeconds: 30 }).items.length, 1);
    ws.clock.advance(60_000);
    const restarted = ws.reopen();
    assert.equal(restarted.status().recovery.leases, 1);

    wake = createAgentNetworkWake({ service: restarted, now: ws.clock.now, fetchImpl: async () => new Response(null, { status: 204 }) });
    await wake.dispatchDue();
    await wake.dispatchDue();
    assert.equal(restarted.status().recovery.leases, 1, 'the dispatcher tick keeps the startup count');
  } finally {
    wake?.close();
    await ws.close();
  }
});
