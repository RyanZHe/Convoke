import assert from 'node:assert/strict';
import test from 'node:test';
import { createMobileLan } from '../src/mobile-lan.js';

// Use loopback for transport tests; production enumerates only private LAN interfaces.
const address = '127.0.0.1';
const conversationId = 'room-1';
const interfaces = () => [{ address, netmask: '255.255.255.255' }];

async function fixture(t, options = {}, scope) {
  const sent = [];
  const state = { messages: [] };
  const lan = createMobileLan({
    interfaces,
    snapshot: id => id === conversationId ? state : null,
    send: (id, body) => sent.push({ id, body }),
    ...options,
  });
  t.after(() => lan.stop());
  const { pairingUrl } = await lan.start({ address, conversationId, allowPlaintext: true, scope });
  const url = new URL(pairingUrl);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  function post(path, input, headers = {}) {
    return fetch(url.origin + path, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(input),
    });
  }
  const pair = () => post('/mobile/pair', { token });
  return { lan, sent, state, url, post, pair };
}

test('monitors cannot send or approve, and project control requires TLS', async t => {
  const scope = { mode: 'monitor', projectPath: '/repo' };
  const { post, pair, sent } = await fixture(t, {}, scope);
  const { sessionToken } = await (await pair()).json();
  const headers = { Authorization: 'Bearer ' + sessionToken };
  assert.equal((await post('/mobile/messages', { body: 'not allowed' }, headers)).status, 403);
  assert.equal((await post('/mobile/approval', { id: 'id', optionId: 'allow' }, headers)).status, 403);
  for (const route of ['/mobile/cancel', '/mobile/regenerate', '/mobile/version']) {
    assert.equal((await post(route, {}, headers)).status, 403, route);
  }
  assert.deepEqual(sent, []);
  const plain = createMobileLan({ interfaces, snapshot: () => ({ messages: [] }), send() {}, env: {} });
  await assert.rejects(plain.start({ address, conversationId, scope: { ...scope, mode: 'control' }, allowPlaintext: true }), /require HTTPS/);
});

test('one phone redeems the link, sends text to the shared room and reads its snapshot', async t => {
  const { lan, sent, state, url, post, pair } = await fixture(t);
  assert.equal(url.search, '');
  assert.equal((await fetch(url.origin + '/mobile/state')).status, 401);
  const replies = await Promise.all([pair(), pair()]);
  assert.deepEqual(replies.map(res => res.status).sort(), [200, 401]);
  const { sessionToken } = await replies.find(res => res.ok).json();
  const headers = { Authorization: 'Bearer ' + sessionToken };
  assert.equal(lan.status().pairingUrl, null);
  assert.equal(lan.status().paired, true);
  assert.equal((await fetch(url.origin + '/mobile/state', { headers })).headers.get('cache-control'), 'no-store, no-transform');
  assert.deepEqual(await (await fetch(url.origin + '/mobile/state', { headers })).json(), state);
  assert.equal((await post('/mobile/messages', { body: 'Hello from phone' }, headers)).status, 202);
  assert.deepEqual(sent, [{ id: conversationId, body: 'Hello from phone' }]);
  assert.equal((await post('/mobile/messages', { body: 'No', conversationId: 'other' }, headers)).status, 400);
  assert.equal((await post('/mobile/messages', { body: 'No' }, { ...headers, Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await fetch(url.origin + '/api/state', { headers })).status, 404);
  assert.equal(sent.length, 1);
});

test('SSE publishes initial and updated snapshots and desktop Stop closes the stream', async t => {
  const { lan, state, pair, url } = await fixture(t);
  const { sessionToken } = await (await pair()).json();
  const res = await fetch(url.origin + '/mobile/events', { headers: { Authorization: 'Bearer ' + sessionToken } });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  async function frame() {
    let result = '';
    while (!result.includes('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      result += Buffer.from(chunk.value).toString();
    }
    return result;
  }
  assert.match(await frame(), /event: snapshot\ndata: {"messages":\[\]}/);
  // An unchanged snapshot is not sent again.
  lan.publish();
  state.messages.push('done');
  lan.publish();
  const next = await frame();
  assert.match(next, /"messages":\["done"\]/);
  assert.doesNotMatch(next, /"messages":\[\]/);
  await lan.stop();
  assert.equal(lan.status().active, false);
  assert.match(await frame(), /event: revoked\ndata: \{\}/);
  // Abrupt close and graceful EOF both terminate a revoked stream.
  assert.equal(await reader.read().then(chunk => chunk.done, () => true), true);
});

test('reconnecting beyond MAX_STREAMS evicts the oldest stream instead of blocking reconnects', async t => {
  const { lan, state, pair, url } = await fixture(t);
  const { sessionToken } = await (await pair()).json();
  const headers = { Authorization: 'Bearer ' + sessionToken };
  const readers = [];
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url.origin + '/mobile/events', { headers });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.match(Buffer.from(first.value).toString(), /event: snapshot/);
    readers.push(reader);
  }
  // Oldest stream was evicted; newest stream still receives published snapshots.
  assert.equal(await readers[0].read().then(chunk => chunk.done, () => true), true);
  state.messages.push('after-reconnect');
  lan.publish();
  const next = await readers[3].read();
  assert.match(Buffer.from(next.value).toString(), /after-reconnect/);
  for (const reader of readers) await reader.cancel().catch(() => {});
});

test('starting only binds a selected interface, and sharing ends when the room is withdrawn', async t => {
  let shared = true;
  const { lan } = await fixture(t, { snapshot: () => shared ? { messages: [] } : null });
  await assert.rejects(lan.start({ address, conversationId, allowPlaintext: true }), /Stop mobile sharing/);
  shared = false;
  lan.publish();
  assert.equal(lan.status().active, false);
  await assert.rejects(lan.start({ address: '0.0.0.0', conversationId, allowPlaintext: true }), /private IPv4/);
  await assert.rejects(lan.start({ address, conversationId, allowPlaintext: true }), /conversation/);
});

test('sharing over plain HTTP needs explicit consent when no certificate is configured', async () => {
  const lan = createMobileLan({ interfaces, snapshot: () => ({ messages: [] }), send() {} });
  for (const allowPlaintext of [undefined, false, 'true', 1]) {
    await assert.rejects(lan.start({ address, conversationId, allowPlaintext }), /Confirm unencrypted sharing/);
  }
  assert.equal(lan.status().active, false);
  const tls = createMobileLan({ interfaces, snapshot: () => ({ messages: [] }), send() {}, env: { CONVOKE_MOBILE_TLS_CERT: '' } });
  // With HTTPS requested, the certificate settings are checked instead of asking for consent.
  await assert.rejects(tls.start({ address, conversationId }), /Set both CONVOKE_MOBILE_TLS_CERT/);
});

test('Tailscale Serve transport binds loopback, enables HTTPS without local certs, and cleans up on stop', async t => {
  const serveCalls = [];
  const stopCalls = [];
  let localPort = 0;
  const tailscale = {
    detect: async () => ({ installed: true, running: true, httpsReady: true, dnsName: 'home-pc.tail99.ts.net', port: 8443, host: 'home-pc.tail99.ts.net:8443', origin: 'https://home-pc.tail99.ts.net:8443' }),
    startServe: async ({ localPort: port }) => {
      localPort = port;
      serveCalls.push(port);
      return { dnsName: 'home-pc.tail99.ts.net', port: 8443, host: 'home-pc.tail99.ts.net:8443', origin: 'https://home-pc.tail99.ts.net:8443' };
    },
    stopServe: async ({ httpsPort }) => { stopCalls.push(httpsPort); },
  };
  const approvals = [];
  const lan = createMobileLan({
    interfaces: () => [],
    tailscale,
    snapshot: () => ({ messages: [], projectRun: { agents: [], pending: [] } }),
    send() {},
    approve: (id, approvalId, optionId) => approvals.push({ id, approvalId, optionId }),
    env: {},
  });
  t.after(() => lan.stop());

  // Control mode works over Tailscale HTTPS without local TLS cert env vars or plaintext consent.
  const started = await lan.start({
    address: 'tailscale',
    transport: 'tailscale',
    conversationId,
    scope: { mode: 'control', projectPath: '/repo' },
  });
  assert.equal(started.active, true);
  assert.equal(started.tlsConfigured, true);
  assert.equal(started.transport, 'tailscale');
  assert.equal(started.origin, 'https://home-pc.tail99.ts.net:8443');
  assert.equal(serveCalls.length, 1);
  assert.ok(localPort > 0);

  const token = new URLSearchParams(new URL(started.pairingUrl).hash.slice(1)).get('token');
  const localBase = `http://127.0.0.1:${localPort}`;
  // Simulates Tailscale Serve proxying from loopback to 127.0.0.1:localPort with X-Forwarded-Host + browser Origin.
  const pairRes = await fetch(localBase + '/mobile/pair', {
    method: 'POST',
    headers: {
      Origin: started.origin,
      'X-Forwarded-Host': 'home-pc.tail99.ts.net:8443',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token }),
  });
  assert.equal(pairRes.status, 200);
  const { sessionToken } = await pairRes.json();

  // Mismatched X-Forwarded-Host or Origin is rejected.
  const badForwarded = await fetch(localBase + '/mobile/state', {
    headers: { Authorization: 'Bearer ' + sessionToken, 'X-Forwarded-Host': 'evil.ts.net:8443' },
  });
  assert.equal(badForwarded.status, 403);

  const approveRes = await fetch(localBase + '/mobile/approval', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + sessionToken,
      Origin: started.origin,
      'X-Forwarded-Host': 'home-pc.tail99.ts.net:8443',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ id: 'ap-1', optionId: 'allow' }),
  });
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approvals, [{ id: conversationId, approvalId: 'ap-1', optionId: 'allow' }]);

  await lan.stop();
  assert.deepEqual(stopCalls, [8443]);
});
