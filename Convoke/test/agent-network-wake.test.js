import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentNetworkService } from '../src/agent-network-service.js';
import { createAgentNetworkWake, NETWORK_EVENT_NAME } from '../src/agent-network-wake.js';
import { createAgentNetworkMcp, JsonRpcError } from '../src/agent-network-mcp.js';
import { allowPair } from './agent-network-fixtures.js';

const withoutDesktop = ({ desktop, ...rest }) => rest;

const CALLBACK_URL = 'https://chatgpt.com/mcp-events/private-callback';
const WEBHOOK_URL = 'https://api.grok.com/hooks/wake-1';

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-wake-'));
  const stateFile = path.join(dir, 'state.json');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  return {
    dir, stateFile,
    now: () => nowMs,
    advance(ms) { nowMs += ms; },
  };
}

function setupService(ws) {
  const service = new AgentNetworkService({ stateFilename: ws.stateFile, now: ws.now });
  const dot = service.createAgent({ provider: 'openai', name: 'Dot' });
  const duet = service.createAgent({ provider: 'anthropic', name: 'Duet' });
  const grok = service.createAgent({ provider: 'xai', name: 'Grok Bot' });
  allowPair(service, dot, duet);
  allowPair(service, dot, grok);
  return { service, dot, duet, grok };
}

function makeEventTransport() {
  const calls = [];
  const statuses = [];
  let defaultStatus = 202;
  const request = async (url, { body, headers = {} }) => {
    const payload = JSON.parse(body);
    calls.push({ url, payload, headers, body });
    if (payload.type === 'verification') return { status: 200, json: { challenge: payload.challenge } };
    return { status: statuses.length ? statuses.shift() : defaultStatus, json: {} };
  };
  return {
    calls, request,
    setStatuses(...values) { statuses.splice(0, statuses.length, ...values); },
    setDefault(status) { defaultStatus = status; },
  };
}

function eventParams(secret, extra = {}) {
  return {
    name: NETWORK_EVENT_NAME, arguments: {},
    delivery: { mode: 'webhook', url: CALLBACK_URL, secret },
    ttlMs: 86_400_000, ...extra,
  };
}

async function prepareDotEvents(ws, service, dot, transport, options = {}) {
  const wake = createAgentNetworkWake({
    service, now: ws.now, request: transport.request,
    fetchImpl: async () => { throw new Error('unexpected webhook fetch'); },
    random: () => 0.5, retryDelaysMs: [1000, 2000], ...options,
  });
  const mcp = createAgentNetworkMcp({ service, wake });
  const remote = service.issueGrant(dot.agent.id, { kind: 'remote' });
  const principal = service.authenticate(remote.token);
  const secretBytes = randomBytes(32);
  const secret = 'whsec_' + secretBytes.toString('base64');
  const params = eventParams(secret);
  const subscription = await mcp.remoteRpc(principal, { jsonrpc: '2.0', id: 1, method: 'events/subscribe', params });
  return { wake, mcp, principal, secret, secretBytes, params, subscription };
}

test('Dot network events are signed, content-free, coalesced, and unsubscribe cleanly', async () => {
  const ws = makeWorkspace();
  const { service, dot, duet } = setupService(ws);
  const transport = makeEventTransport();
  let prepared;
  try {
    prepared = await prepareDotEvents(ws, service, dot, transport);
    const { wake, mcp, principal, secret, secretBytes, params, subscription } = prepared;
    assert.match(subscription.id, /^sub_/);
    assert.equal(subscription.cursor, null);
    assert.equal(transport.calls.length, 1);
    assert.equal(transport.calls[0].payload.type, 'verification');
    assert.equal(wake.wakeStatus(dot.agent.id).method, 'events');
    assert.equal(wake.wakeStatus(dot.agent.id).configured, true);
    const auditText = JSON.stringify(service.listAudit({ limit: 100 }));
    assert.equal(auditText.includes(secret), false);
    assert.equal(auditText.includes(CALLBACK_URL), false);
    const secretFile = path.join(ws.dir, 'agent-network', `${dot.agent.id}.events.hook`);
    assert.equal(fs.existsSync(secretFile), true);
    if (process.platform !== 'win32') assert.equal(fs.readFileSync(secretFile, 'utf8').includes(secret), true);

    const remoteInit = await mcp.remoteRpc(principal, { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} });
    assert.deepEqual(remoteInit.capabilities.events, {});
    const localInit = await mcp.rpc(service.authenticate(dot.token), { jsonrpc: '2.0', id: 3, method: 'initialize', params: {} });
    assert.equal(localInit.capabilities.events, undefined);
    const events = await mcp.remoteRpc(principal, { jsonrpc: '2.0', id: 4, method: 'events/list', params: {} });
    assert.equal(events.events[0].name, NETWORK_EVENT_NAME);
    await assert.rejects(mcp.remoteRpc(principal, {
      jsonrpc: '2.0', id: 5, method: 'events/subscribe', params: eventParams(secret, { name: 'wrong.event' }),
    }), error => error instanceof JsonRpcError && error.code === -32602);
    await assert.rejects(mcp.remoteRpc(principal, {
      jsonrpc: '2.0', id: 6, method: 'events/subscribe', params: eventParams('not-a-secret'),
    }), error => error instanceof JsonRpcError && error.code === -32602);
    await assert.rejects(mcp.remoteRpc(principal, {
      jsonrpc: '2.0', id: 7, method: 'events/subscribe',
      params: eventParams(secret, { delivery: { mode: 'webhook', url: 'https://chatgpt.com.evil.example/hook', secret } }),
    }), error => error instanceof JsonRpcError && error.code === -32602);

    const refreshed = await mcp.remoteRpc(principal, { jsonrpc: '2.0', id: 8, method: 'events/subscribe', params });
    assert.equal(refreshed.id, subscription.id);
    assert.equal(transport.calls.length, 1, 'same verified subscription and secret do not re-verify');

    transport.calls.length = 0;
    const duetPrincipal = service.authenticate(duet.token);
    for (let index = 1; index <= 3; index++) {
      service.messageSend(duetPrincipal, {
        to: dot.agent.id, text: `TOP SECRET BODY ${index}`, clientMessageId: `coalesce-${index}`,
      });
    }
    const results = await wake.dispatchDue();
    assert.equal(results.length, 1);
    const outcome = results[0];
    assert.equal(outcome.channel, 'events');
    assert.equal(outcome.state, 'ACCEPTED');
    assert.equal(outcome.attempt, 1);
    assert.equal(outcome.coalesced, 2);
    assert.equal(outcome.fromInboxSeq, 1);
    assert.equal(outcome.toInboxSeq, 3);
    assert.match(outcome.eventId, /^evt_/);
    assert.equal(transport.calls.length, 1);
    const delivery = transport.calls[0];
    assert.equal(delivery.url, CALLBACK_URL);
    assert.equal(delivery.payload.name, NETWORK_EVENT_NAME);
    assert.equal(delivery.payload.eventId, outcome.eventId);
    assert.deepEqual(delivery.payload.data, { unread: true });
    assert.equal(delivery.body.includes('TOP SECRET'), false);
    assert.equal(delivery.body.includes('Duet'), false);
    assert.equal(delivery.headers['webhook-id'], outcome.eventId);
    assert.equal(delivery.headers['X-MCP-Subscription-Id'], subscription.id);
    const signed = `${delivery.headers['webhook-id']}.${delivery.headers['webhook-timestamp']}.${delivery.body}`;
    const expected = 'v1,' + createHmac('sha256', secretBytes).update(signed).digest('base64');
    assert.ok(delivery.headers['webhook-signature'].split(' ').includes(expected));

    const rows = service.store.db.prepare('SELECT * FROM wake_outbox WHERE agent_id = ? ORDER BY from_inbox_seq ASC').all(dot.agent.id);
    assert.deepEqual(rows.map(row => row.state), ['ACCEPTED', 'COALESCED', 'COALESCED']);
    const accepted = rows.find(row => row.state === 'ACCEPTED');
    assert.equal(accepted.id, outcome.wakeId);
    assert.equal(accepted.from_inbox_seq, 1);
    assert.equal(accepted.to_inbox_seq, 3);
    assert.equal(accepted.attempt_count, 1);
    assert.equal(accepted.last_result, 'accepted');
    assert.equal(accepted.event_id, outcome.eventId);
    assert.ok(rows.filter(row => row.state === 'COALESCED').every(row => row.last_result === `coalesced_into:${accepted.id}`));

    service.messageSend(duetPrincipal, { to: dot.agent.id, text: 'after accepted', clientMessageId: 'coalesce-4' });
    transport.calls.length = 0;
    const unsubscribed = await mcp.remoteRpc(principal, { jsonrpc: '2.0', id: 9, method: 'events/unsubscribe', params });
    assert.deepEqual(unsubscribed, {});
    assert.equal(fs.existsSync(secretFile), false);
    assert.equal(wake.wakeStatus(dot.agent.id).method, 'off');
    const fourth = service.store.db.prepare('SELECT state, last_result FROM wake_outbox WHERE agent_id = ? AND from_inbox_seq = 4').get(dot.agent.id);
    assert.deepEqual({ state: fourth.state, last_result: fourth.last_result }, { state: 'CANCELED', last_result: 'unsubscribed' });
    await wake.dispatchDue();
    assert.equal(transport.calls.length, 0);
  } finally {
    prepared?.mcp.close();
    prepared?.wake.close();
    service.close();
    fs.rmSync(ws.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('wake outbox retries with backoff and jitter, stops at the limit, and can be manually rearmed', async () => {
  const ws = makeWorkspace();
  const { service, dot, duet } = setupService(ws);
  const transport = makeEventTransport();
  let prepared;
  try {
    prepared = await prepareDotEvents(ws, service, dot, transport);
    const { wake } = prepared;
    const duetPrincipal = service.authenticate(duet.token);
    transport.calls.length = 0;
    transport.setStatuses(503, 202);

    const first = service.messageSend(duetPrincipal, { to: dot.agent.id, text: 'first', clientMessageId: 'retry-1' });
    const retrying = await wake.dispatchDue();
    assert.equal(retrying[0].state, 'RETRY_WAIT');
    assert.equal(retrying[0].attempt, 1);
    assert.equal(transport.calls.length, 1);
    const firstEventId = retrying[0].eventId;
    let row = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(first.delivery_id);
    assert.equal(row.state, 'RETRY_WAIT');
    assert.equal(row.attempt_count, 1);
    assert.equal(row.retry_after, new Date(ws.now() + 1000).toISOString());
    assert.equal(row.last_result, 'http_503');

    ws.advance(999);
    assert.deepEqual(await wake.dispatchDue(), []);
    assert.equal(transport.calls.length, 1);
    ws.advance(1);
    const accepted = await wake.dispatchDue();
    assert.equal(accepted[0].state, 'ACCEPTED');
    assert.equal(accepted[0].attempt, 2);
    assert.equal(accepted[0].eventId, firstEventId);
    assert.equal(transport.calls.length, 2);
    assert.equal(transport.calls[0].payload.eventId, transport.calls[1].payload.eventId);
    row = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(first.delivery_id);
    assert.equal(row.state, 'ACCEPTED');
    assert.equal(row.attempt_count, 2);
    assert.equal(row.last_result, 'accepted');

    transport.setStatuses(503, 503, 503);
    const second = service.messageSend(duetPrincipal, { to: dot.agent.id, text: 'second', clientMessageId: 'retry-2' });
    const callsBefore = transport.calls.length;
    const firstFail = await wake.dispatchDue();
    assert.equal(firstFail[0].state, 'RETRY_WAIT');
    ws.advance(1000);
    const secondFail = await wake.dispatchDue();
    assert.equal(secondFail[0].state, 'RETRY_WAIT');
    assert.equal(secondFail[0].attempt, 2);
    ws.advance(2000);
    const exhausted = await wake.dispatchDue();
    assert.equal(exhausted[0].state, 'FAILED');
    assert.equal(exhausted[0].attempt, 3);
    assert.equal(exhausted[0].detail, 'retry_limit');
    assert.equal(transport.calls.length - callsBefore, 3);
    const secondEventIds = transport.calls.slice(callsBefore).map(call => call.headers['webhook-id']);
    assert.equal(new Set(secondEventIds).size, 1);
    row = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(second.delivery_id);
    assert.equal(row.state, 'FAILED');
    assert.equal(row.last_result, 'retry_limit');
    assert.equal(row.retry_after, null);
    const attention = service.attention();
    assert.ok(attention.failed_wakes.some(wakeRow => wakeRow.id === row.id && wakeRow.last_result === 'retry_limit'));

    transport.setDefault(202);
    transport.setStatuses();
    const callsBeforeManual = transport.calls.length;
    const manual = await wake.wakeNow(dot.agent.id);
    assert.equal(manual.queued, true);
    assert.equal(manual.wake.state, 'ACCEPTED');
    assert.ok(transport.calls.length > callsBeforeManual);
    assert.equal(service.attention().failed_wakes.some(wakeRow => wakeRow.id === row.id), false);
  } finally {
    prepared?.mcp.close();
    prepared?.wake.close();
    service.close();
    fs.rmSync(ws.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Grok webhook wake validates settings, sends only a content-free signal, and honors pause/mute/revoke prechecks', async () => {
  const ws = makeWorkspace();
  const { service, dot, grok } = setupService(ws);
  const remoteGrok = service.issueGrant(grok.agent.id, { kind: 'remote' });
  const calls = [];
  const statuses = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: options.body });
    return { status: statuses.length ? statuses.shift() : 200, body: null };
  };
  let wake;
  try {
    wake = createAgentNetworkWake({
      service, now: ws.now, fetchImpl, random: () => 0.5, retryDelaysMs: [1000, 2000],
      request: async () => { throw new Error('unexpected event request'); },
    });
    await assert.rejects(wake.configureWebhook(dot.agent.id, { url: WEBHOOK_URL, key: 'k' }), error => error.code === 'INVALID_INPUT' && /Grok/.test(error.message));
    for (const bad of [
      { url: 'http://api.grok.com/hooks/1', key: 'k' },
      { url: 'https://evil.example/hooks/1', key: 'k' },
      { url: 'https://api.grok.com/', key: 'k' },
      { url: 'https://api.grok.com:8443/hooks/1', key: 'k' },
      { url: 'https://user:pass@api.grok.com/hooks/1', key: 'k' },
      { url: WEBHOOK_URL, key: 'bad key\n' },
    ]) {
      await assert.rejects(wake.configureWebhook(grok.agent.id, bad), error => error.code === 'INVALID_INPUT');
    }
    const configured = await wake.configureWebhook(grok.agent.id, { url: WEBHOOK_URL, key: 'Bearer grok-secret-key' });
    assert.deepEqual(configured, { agent_id: grok.agent.id, method: 'webhook', configured: true });
    assert.deepEqual(withoutDesktop(wake.wakeStatus(grok.agent.id)), { method: 'webhook', configured: true });
    const auditText = JSON.stringify(service.listAudit({ limit: 100 }));
    assert.equal(auditText.includes('grok-secret-key'), false);
    const secretFile = path.join(ws.dir, 'agent-network', `${grok.agent.id}.webhook.hook`);
    assert.equal(fs.existsSync(secretFile), true);

    const dotPrincipal = service.authenticate(dot.token);
    const sendMessage = (text, id) => service.messageSend(dotPrincipal, { to: grok.agent.id, text, clientMessageId: id });

    sendMessage('PRIVATE GROK BODY', 'webhook-1');
    const firstResult = await wake.dispatchDue();
    assert.equal(firstResult[0].state, 'ACCEPTED');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, WEBHOOK_URL);
    assert.equal(calls[0].options.headers.Authorization, 'Bearer grok-secret-key');
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].body, JSON.stringify({ event: 'convoke.network.unread' }));
    assert.equal(calls[0].body.includes('PRIVATE GROK'), false);
    assert.match(calls[0].options.headers['X-Convoke-Event-Id'], /^evt_/);
    const acceptedFirstRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE state = ?').get('ACCEPTED');
    assert.ok(acceptedFirstRow);

    statuses.push(500, 200);
    const second = sendMessage('retry webhook', 'webhook-2');
    const retry = await wake.dispatchDue();
    assert.equal(retry[0].state, 'RETRY_WAIT');
    ws.advance(1000);
    const accepted = await wake.dispatchDue();
    assert.equal(accepted[0].state, 'ACCEPTED');
    assert.equal(accepted[0].attempt, 2);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].options.headers['X-Convoke-Event-Id'], calls[2].options.headers['X-Convoke-Event-Id']);
    const secondRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(second.delivery_id);
    assert.equal(secondRow.state, 'ACCEPTED');

    const third = sendMessage('remove webhook', 'webhook-3');
    const removed = wake.removeWebhook(grok.agent.id);
    assert.deepEqual(removed, { agent_id: grok.agent.id, method: 'off', configured: false });
    assert.equal(fs.existsSync(secretFile), false);
    assert.equal((await wake.dispatchDue())[0].state, 'UNAVAILABLE');
    const thirdRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(third.delivery_id);
    assert.equal(thirdRow.state, 'UNAVAILABLE');
    assert.equal(thirdRow.last_result, 'no_channel');
    assert.equal(calls.length, 3);
    await wake.configureWebhook(grok.agent.id, { url: WEBHOOK_URL, key: 'grok-secret-key' });
    const rearmed = await wake.dispatchDue();
    assert.equal(rearmed[0].state, 'ACCEPTED');
    assert.equal(calls.length, 4);

    const pausedMessage = sendMessage('while paused', 'webhook-4');
    service.setAgentPaused(grok.agent.id, true);
    assert.deepEqual(await wake.dispatchDue(), []);
    assert.equal(calls.length, 4);
    let pausedRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(pausedMessage.delivery_id);
    assert.equal(pausedRow.state, 'PENDING');
    service.setAgentPaused(grok.agent.id, false);
    assert.equal((await wake.dispatchDue())[0].state, 'ACCEPTED');

    service.setContact(dot.agent.id, grok.agent.id, { muted: true });
    const mutedMessage = sendMessage('while muted', 'webhook-5');
    assert.deepEqual(await wake.dispatchDue(), []);
    assert.equal(calls.length, 5);
    let mutedRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(mutedMessage.delivery_id);
    assert.equal(mutedRow.state, 'PENDING');
    service.setContact(dot.agent.id, grok.agent.id, { muted: false });
    assert.equal((await wake.dispatchDue())[0].state, 'ACCEPTED');

    const deniedMessage = sendMessage('removed contact', 'webhook-6');
    service.removeContact(dot.agent.id, grok.agent.id);
    await wake.dispatchDue();
    const deniedRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(deniedMessage.delivery_id);
    assert.equal(deniedRow.state, 'CANCELED');
    assert.equal(deniedRow.last_result, 'permission_denied');
    assert.equal(calls.length, 6);
    allowPair(service, dot, grok);

    // A webhook only tells Grok to check its inbox, so its local launcher credential is enough.
    service.revokeGrant(grok.agent.id, remoteGrok.grant.id);
    const localOnlyMessage = sendMessage('local launcher only', 'webhook-7');
    assert.equal((await wake.dispatchDue())[0].state, 'ACCEPTED');
    assert.equal(calls.length, 7);
    assert.equal(service.store.db.prepare('SELECT state FROM wake_outbox WHERE trigger_delivery_id = ?').get(localOnlyMessage.delivery_id).state, 'ACCEPTED');

    const revokedMessage = sendMessage('revoked credential', 'webhook-8');
    service.revokeGrant(grok.agent.id, grok.grant.id);
    await wake.dispatchDue();
    const revokedRow = service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(revokedMessage.delivery_id);
    assert.equal(revokedRow.state, 'CANCELED');
    assert.equal(revokedRow.last_result, 'credential_revoked');
    assert.equal(calls.length, 7);
  } finally {
    wake?.close();
    service.close();
    fs.rmSync(ws.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('wake recovers interrupted attempts and persists pending outbox and callback secrets across restart', async () => {
  const ws = makeWorkspace();
  let first;
  let initialWake;
  let recoveryWake;
  let restartedService;
  let restartedWake;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { status: 200, body: null };
  };
  try {
    first = setupService(ws);
    const dotToken = first.dot.token;
    const dotId = first.dot.agent.id;
    const remoteGrok = first.service.issueGrant(first.grok.agent.id, { kind: 'remote' });
    assert.ok(remoteGrok);
    initialWake = createAgentNetworkWake({
      service: first.service, now: ws.now, fetchImpl, random: () => 0.5,
      retryDelaysMs: [1000, 2000], request: async () => { throw new Error('unused'); },
    });
    await initialWake.configureWebhook(first.grok.agent.id, { url: WEBHOOK_URL, key: 'persisted-key' });
    const dotPrincipal = first.service.authenticate(dotToken);
    const interrupted = first.service.messageSend(dotPrincipal, {
      to: first.grok.agent.id, text: 'interrupted attempt', clientMessageId: 'recover-1',
    });
    first.service.store.db.prepare(`
      UPDATE wake_outbox SET state = 'ATTEMPTED', attempt_count = 1, channel = 'webhook', event_id = 'evt_interrupted', updated_at = ?
      WHERE trigger_delivery_id = ?
    `).run(new Date(ws.now()).toISOString(), interrupted.delivery_id);
    initialWake.close();
    initialWake = null;
    recoveryWake = createAgentNetworkWake({
      service: first.service, now: ws.now, fetchImpl, random: () => 0.5,
      retryDelaysMs: [1000, 2000], request: async () => { throw new Error('unused'); },
    });
    let row = first.service.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(interrupted.delivery_id);
    assert.equal(row.state, 'RETRY_WAIT');
    assert.equal(row.last_result, 'interrupted');
    assert.equal(row.retry_after, new Date(ws.now()).toISOString());
    const recovered = await recoveryWake.dispatchDue();
    assert.equal(recovered[0].state, 'ACCEPTED');
    assert.equal(recovered[0].attempt, 2);
    assert.equal(recovered[0].eventId, 'evt_interrupted');
    assert.equal(calls.at(-1).options.headers['X-Convoke-Event-Id'], 'evt_interrupted');

    const pending = first.service.messageSend(dotPrincipal, {
      to: first.grok.agent.id, text: 'persist across restart', clientMessageId: 'recover-2',
    });
    recoveryWake.close();
    recoveryWake = null;
    first.service.close();
    first = null;
    ws.advance(500);

    restartedService = new AgentNetworkService({ stateFilename: ws.stateFile, now: ws.now });
    restartedWake = createAgentNetworkWake({
      service: restartedService, now: ws.now, fetchImpl, random: () => 0.5,
      retryDelaysMs: [1000, 2000], request: async () => { throw new Error('unused'); },
    });
    const restartedDot = restartedService.authenticate(dotToken);
    assert.equal(restartedService.agentMe(restartedDot).self.id, dotId);
    const pendingResults = await restartedWake.dispatchDue();
    assert.equal(pendingResults.some(result => result.state === 'ACCEPTED'), true);
    row = restartedService.store.db.prepare('SELECT * FROM wake_outbox WHERE trigger_delivery_id = ?').get(pending.delivery_id);
    assert.equal(row.state, 'ACCEPTED');
    const lastCall = calls.at(-1);
    assert.equal(lastCall.url, WEBHOOK_URL);
    assert.equal(lastCall.options.headers.Authorization, 'Bearer persisted-key');
    assert.equal(lastCall.options.body.includes('persist across restart'), false);
  } finally {
    initialWake?.close();
    recoveryWake?.close();
    restartedWake?.close();
    first?.service.close();
    restartedService?.close();
    fs.rmSync(ws.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('desktop wake types a content-free note into the marked chat, retries when busy, and keeps the reason when it gives up', async () => {
  const ws = makeWorkspace();
  const { service, dot, duet } = setupService(ws);
  const calls = [];
  const results = [];
  const desktop = async payload => { calls.push(payload); return results.length ? results.shift() : 'sent'; };
  let wake;
  try {
    const offWindows = createAgentNetworkWake({ service, now: ws.now, desktop, platform: 'linux' });
    assert.equal(offWindows.wakeStatus(duet.agent.id).desktop.available, false);
    assert.throws(() => offWindows.configureDesktop(duet.agent.id, { enabled: true }), /Windows/);
    offWindows.close();

    wake = createAgentNetworkWake({ service, now: ws.now, desktop, platform: 'win32', random: () => 0.5, retryDelaysMs: [1000, 2000] });
    const other = service.createAgent({ provider: 'other', name: 'Other' });
    assert.throws(() => wake.configureDesktop(other.agent.id, { enabled: true }), /ChatGPT, Claude, and Grok/);
    assert.throws(() => wake.configureDesktop(duet.agent.id, { enabled: 'yes' }), /true or false/);
    const before = wake.wakeStatus(duet.agent.id);
    assert.equal(before.method, 'off');
    assert.deepEqual({ ...before.desktop, enabled_at: null }, { available: true, enabled: false, app: 'duet', app_name: 'Claude', enabled_at: null, last_setup_at: null });

    // Without a channel the wake is unavailable; turning desktop wake on re-arms it.
    const dotPrincipal = service.authenticate(dot.token);
    service.messageSend(dotPrincipal, { to: duet.agent.id, text: 'PRIVATE DUET BODY', clientMessageId: 'desk-1' });
    assert.equal((await wake.dispatchDue())[0].state, 'UNAVAILABLE');
    assert.equal(calls.length, 0);
    assert.equal(wake.configureDesktop(duet.agent.id, { enabled: true }).method, 'desktop');
    const sent = await wake.dispatchDue();
    assert.equal(sent[0].channel, 'desktop');
    assert.equal(sent[0].state, 'ACCEPTED');
    assert.equal(calls.length, 1);
    const marker = `Convoke-Network-${duet.agent.id}`;
    assert.equal(calls[0].app, 'duet');
    assert.equal(calls[0].marker, marker);
    assert.equal(calls[0].mode, 'wake');
    assert.ok(calls[0].text.startsWith(marker));
    assert.match(calls[0].text, /inbox_read/);
    assert.equal(calls[0].text.includes('PRIVATE'), false, 'the note never carries message text');

    // A busy composer is retried; a missing chat keeps its reason after the last try.
    results.push('busy', 'sent');
    service.messageSend(dotPrincipal, { to: duet.agent.id, text: 'second', clientMessageId: 'desk-2' });
    assert.equal((await wake.dispatchDue())[0].state, 'RETRY_WAIT');
    ws.advance(1000);
    assert.equal((await wake.dispatchDue())[0].state, 'ACCEPTED');

    results.push('window', 'window', 'window');
    service.messageSend(dotPrincipal, { to: duet.agent.id, text: 'third', clientMessageId: 'desk-3' });
    assert.equal((await wake.dispatchDue())[0].detail, 'desktop_window');
    ws.advance(1000);
    await wake.dispatchDue();
    ws.advance(2000);
    const gaveUp = await wake.dispatchDue();
    assert.equal(gaveUp[0].state, 'FAILED');
    assert.equal(gaveUp[0].detail, 'desktop_window');

    // Setup marks the chat with the agent's instructions and re-arms the failed wake.
    await assert.rejects(wake.desktopSetup(duet.agent.id, 'no marker here'), /marker/);
    results.push('sent', 'sent');
    const setup = await wake.desktopSetup(duet.agent.id, `${marker} — You are Duet.`);
    assert.equal(setup.result, 'sent');
    assert.ok(setup.wake.desktop.last_setup_at);
    assert.equal(calls.at(-1).mode, 'join');
    assert.equal(calls.at(-1).manual, true);
    assert.equal((await wake.dispatchDue())[0].state, 'ACCEPTED', 'the failed wake is retried after setup');

    results.push('window');
    assert.deepEqual(await wake.desktopTest(duet.agent.id), { result: 'window' });
    assert.equal(calls.at(-1).probe, true);

    // Turning it off stops desktop wakes; removal clears the setting.
    assert.equal(wake.configureDesktop(duet.agent.id, { enabled: false }).method, 'off');
    service.messageSend(dotPrincipal, { to: duet.agent.id, text: 'fourth', clientMessageId: 'desk-4' });
    const callsBefore = calls.length;
    assert.equal((await wake.dispatchDue())[0].state, 'UNAVAILABLE');
    assert.equal(calls.length, callsBefore);
    wake.configureDesktop(duet.agent.id, { enabled: true });
    wake.clearDesktop(duet.agent.id);
    assert.equal(wake.wakeStatus(duet.agent.id).desktop.enabled, false);
    const auditText = JSON.stringify(service.listAudit({ limit: 100 }));
    assert.match(auditText, /wake\.desktop_enabled/);
    assert.match(auditText, /wake\.desktop_setup/);
    assert.equal(auditText.includes('PRIVATE'), false);
  } finally {
    wake?.close();
    service.close();
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});
