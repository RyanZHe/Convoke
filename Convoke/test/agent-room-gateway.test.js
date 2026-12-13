import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, addMessage } from '../src/core.js';
import { createSpace, spacesRoot } from '../src/spaces.js';
import { createAgent, createAgentRoom } from '../src/agent-room.js';
import { createRoomGateway } from '../src/agent-room-gateway.js';
import { hasPort443 } from '../src/agent-room-funnel.js';
import { publicAddress, publicUrl } from '../src/agent-room-https.js';
import { createApp } from '../src/server.js';
import { remoteInstructions, remoteStatus } from '../public/room-gateway.js';

const host = 'rooms.example.com';
const origin = 'https://' + host;
const client = 'https://chatgpt.com/oauth/client.json';
const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const metadata = { client_id: client, redirect_uris: [redirect], token_endpoint_auth_methods_supported: ['none'] };
const requestPath = agent => '/mcp/room/' + agent.id;
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise(resolve => server.close(resolve));
async function portNumber() {
  const server = http.createServer();
  const port = await listen(server);
  await close(server);
  return port;
}

function httpCall(port, pathname, { method = 'POST', token, body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, agent: false, headers: {
      Host: host, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }), ...headers,
    } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        let data;
        try { data = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, data });
      });
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

function rpc(port, agent, key, method, params = {}) {
  return httpCall(port, requestPath(agent), { token: key, body: { jsonrpc: '2.0', id: 1, method, params } });
}

function stateFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-gateway-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'state.json');
}

test('Connect all is desktop-only, idempotent and isolated from local credentials, other Spaces and the desktop API', async t => {
  const filename = stateFile(t);
  const port = await portNumber();
  const start = () => createApp({ env: { DATA_FILE: filename }, accessToken: 'desktop-only' });
  let server = start();
  let local = await listen(server);
  t.after(async () => { if (server.listening) await close(server); });
  const api = (route, method = 'POST', body, token = 'desktop-only') => httpCall(local, route, {
    method, body, headers: { Host: '127.0.0.1:' + local, 'X-Convoke-Token': token },
  });
  const space = (await api('/api/spaces', 'POST', { name: 'Space A' })).data.space;
  const other = (await api('/api/spaces', 'POST', { name: 'Space B' })).data.space;
  const existing = (await api('/api/spaces/' + space.id + '/agents', 'POST', { app: 'duet' })).data;
  const connect = '/api/spaces/' + space.id + '/agents/connect';
  const config = { mode: 'proxy', port, origin };
  assert.equal((await api(connect)).status, 409);
  assert.equal((await api('/api/room-gateway', 'PUT', config, '')).status, 403);
  for (const invalid of ['http://rooms.example.com', 'https://127.0.0.1', origin + '/path', origin + ':9000', 'https://x:y@rooms.example.com']) {
    assert.equal((await api('/api/room-gateway', 'PUT', { ...config, origin: invalid })).status, 400);
  }
  assert.equal((await api('/api/room-gateway', 'PUT', config)).status, 200);
  const { credentials, state } = (await api(connect)).data;
  assert.equal(state.externalAgents.length, 3);
  assert.equal(new Set(Object.values(credentials).map(item => item.key)).size, 3);
  const [duet, dot, grok] = ['duet', 'dot', 'grok'].map(app => state.externalAgents.find(item => item.app === app));
  assert.equal(duet.id, existing.agent.id);
  assert.deepEqual((await api(connect)).data.credentials, {});
  const otherData = (await api('/api/spaces/' + other.id + '/agents/connect')).data;
  const otherDuet = otherData.state.externalAgents.find(item => item.spaceId === other.id && item.app === 'duet');
  const key = credentials[duet.id].key;
  const localToken = existing.setup.server.env.CONVOKE_ROOM_TOKEN;
  for (const secret of Object.values(credentials)) {
    assert.ok(!JSON.stringify(state).includes(secret.key));
    assert.ok(!fs.readFileSync(filename, 'utf8').includes(secret.key));
  }
  assert.doesNotMatch(JSON.stringify(state.externalAgents), /access|hash|pairing|tokenSha256|replyId/);
  for (const route of ['/api/state', '/api/runtime/stop', '/api/room-gateway', '/mcp/room', '/api/spaces', '/']) {
    assert.equal((await httpCall(port, route, { token: key })).status, 404);
  }
  for (const headers of [{ Host: '127.0.0.1' }, { 'X-Forwarded-Proto': 'http' }, { Origin: 'https://other.example' }]) {
    assert.equal((await httpCall(port, requestPath(duet), { token: key, headers })).status, 403);
  }
  for (const badKey of [localToken, 'desktop-only', credentials[grok.id].key, undefined]) {
    assert.equal((await rpc(port, duet, badKey, 'ping')).status, 401);
  }
  assert.equal((await rpc(port, otherDuet, key, 'tools/list')).status, 401);
  assert.equal((await rpc(port, dot, credentials[dot.id].key, 'initialize')).status, 401);
  assert.equal((await rpc(port, duet, key, 'events/list')).data.error.code, -32601);
  const tools = (await rpc(port, duet, key, 'tools/list')).data.result.tools;
  assert.deepEqual(tools.map(item => item.name), ['room_info', 'room_read', 'room_send']);
  assert.equal((await rpc(port, duet, key, 'tools/call', { name: 'room_wait' })).data.error.code, -32602);
  const info = (await rpc(port, duet, key, 'tools/call', { name: 'room_info' })).text;
  assert.match(info, /Space A/);
  assert.doesNotMatch(info, /Space B/);
  assert.ok((await api('/api/state', 'GET')).data.externalAgents.find(a => a.id === duet.id).remote.checkedAt);
  await close(server);
  server = start();
  local = await listen(server);
  assert.equal((await rpc(port, duet, key, 'ping')).status, 200, 'gateway restored after restart');
  const replacement = (await api('/api/room-agents/' + duet.id + '/remote')).data.credentials[duet.id].key;
  assert.equal((await rpc(port, duet, key, 'ping')).status, 401);
  assert.equal((await rpc(port, duet, replacement, 'ping')).status, 200);
  await api('/api/room-agents/' + duet.id + '/token');
  assert.equal((await rpc(port, duet, replacement, 'ping')).status, 401);
  assert.equal((await rpc(port, grok, credentials[grok.id].key, 'ping')).status, 200);
  await api('/api/spaces/' + space.id, 'DELETE');
  assert.equal((await rpc(port, grok, credentials[grok.id].key, 'ping')).status, 401);
  const stopped = (await api('/api/room-gateway', 'DELETE')).data.state;
  assert.equal(stopped.roomGateway.mode, 'off');
  assert.ok(stopped.externalAgents.every(app => !app.remote));
  await assert.rejects(rpc(port, otherDuet, otherData.credentials[otherDuet.id].key, 'ping'), /ECONNREFUSED/);
});

async function fixture(t, { request, funnel, eventRequest, mode = 'proxy' } = {}) {
  const filename = stateFile(t);
  const store = new Store(filename);
  const port = await portNumber();
  let time = Date.now();
  const now = () => time;
  const room = createAgentRoom({ store, now, eventRequest });
  const gateway = createRoomGateway({ store, room, now, request, funnel });
  t.after(() => { gateway.close(); room.close(); });
  const { space } = createSpace(store.data, spacesRoot({}, filename), { name: 'Room' });
  await gateway.enable({ mode, origin, port });
  const agents = {};
  const keys = {};
  for (const app of ['dot', 'duet', 'grok']) {
    const { agent } = createAgent(store.data, space.id, { app });
    agents[app] = agent;
    keys[app] = gateway.pair(agent).key;
  }
  store.save();
  const call = (app, method, params) => rpc(port, agents[app], keys[app], method, params);
  const tool = async (app, name, args = {}) => (await call(app, 'tools/call', { name, arguments: args })).data.result;
  const post = body => addMessage(store.data, space.conversationId, 'you', body, 'message', { createdAt: new Date(time).toISOString() });
  return { store, port, gateway, room, space, agents, keys, call, post, tool, now, advance: ms => { time += ms; } };
}

const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
async function signIn({ agents, keys, port }) {
  const resource = origin + requestPath(agents.dot);
  const denied = await rpc(port, agents.dot, '', 'initialize');
  assert.match(denied.headers['www-authenticate'], /resource_metadata=/);
  const metadata = await httpCall(port, '/.well-known/oauth-protected-resource' + requestPath(agents.dot), { method: 'GET' });
  assert.equal(metadata.data.resource, resource);
  const issuer = (await httpCall(port, '/.well-known/oauth-authorization-server', { method: 'GET' })).data;
  assert.equal(issuer.issuer, origin);
  const verifier = randomBytes(32).toString('base64url');
  const options = { client_id: client, redirect_uri: redirect, response_type: 'code', resource, state: 'randomstate',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') };
  const auth = '/oauth/authorize?' + new URLSearchParams(options);
  const input = { body: 'pairing=' + keys.dot, headers: { ...form, origin } };
  assert.equal((await httpCall(port, auth, { method: 'GET' })).status, 200);
  assert.equal((await httpCall(port, auth, { ...input, headers: { ...form, origin: 'https://outside.example.org' } })).status, 403);
  for (const invalid of [{ redirect_uri: 'https://invalid.example.com/' }, { client_id: 'other' }, { code_challenge_method: 'plain' }]) {
    assert.equal((await httpCall(port, '/oauth/authorize?' + new URLSearchParams({ ...options, ...invalid }), input)).status, 400);
  }
  const redirectResponse = await httpCall(port, auth, input);
  assert.equal(redirectResponse.status, 303);
  const location = new URL(redirectResponse.headers.location);
  assert.equal(location.origin + location.pathname, redirect);
  assert.equal(location.searchParams.get('iss'), origin);
  assert.equal(location.searchParams.get('state'), options.state);
  assert.equal((await httpCall(port, auth, input)).status, 400, 'only one use of a pairing code');
  const exchange = body => httpCall(port, '/oauth/token', { headers: form, body: new URLSearchParams({ client_id: client, resource, ...body }).toString() });
  const code = { grant_type: 'authorization_code', redirect_uri: redirect, code: location.searchParams.get('code'), code_verifier: verifier };
  assert.equal((await exchange({ ...code, code_verifier: 'a'.repeat(43) })).status, 400);
  const tokens = (await exchange(code)).data;
  assert.ok(tokens.access_token && tokens.refresh_token);
  assert.equal((await exchange(code)).status, 400, 'authorization code cannot be replayed');
  keys.dot = tokens.access_token;
  return { tokens, exchange };
}

test('Dot uses a room-scoped S256 grant, rotating refresh tokens and one-time authorization codes', async t => {
  const f = await fixture(t, { request: async url => { assert.equal(url, client); return { status: 200, json: metadata }; } });
  const { tokens, exchange } = await signIn(f);
  assert.ok((await f.call('dot', 'initialize')).data.result.capabilities.events);
  assert.equal((await f.call('duet', 'initialize')).data.result.capabilities.events, undefined);
  f.advance(3600_001);
  assert.equal((await f.call('dot', 'ping')).status, 401);
  const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  assert.equal((await exchange({ ...refresh, resource: origin + requestPath(f.agents.grok) })).status, 400);
  const next = (await exchange(refresh)).data;
  assert.notEqual(tokens.access_token, next.access_token);
  assert.equal((await exchange(refresh)).status, 400);
  f.keys.dot = next.access_token;
  assert.equal((await f.call('dot', 'ping')).status, 200);
  f.gateway.revoke(f.agents.dot);
  assert.equal((await f.call('dot', 'ping')).status, 401);
  assert.equal((await exchange({ ...refresh, refresh_token: next.refresh_token })).status, 400);
});

test('Dot verifies challenges, signs content-free events, retries safely and stops on unsubscribe or expiry', async t => {
  const deliveries = [];
  let badChallenge = true;
  const eventRequest = async (url, { body, headers }) => {
    const payload = JSON.parse(body);
    deliveries.push({ url, body, headers, payload });
    if (payload.type === 'verification') return { status: 200, json: { challenge: badChallenge ? 'bad' : payload.challenge } };
    return { status: deliveries.filter(item => !item.payload.type).length === 1 ? 503 : 202 };
  };
  const f = await fixture(t, { request: async () => ({ status: 200, json: metadata }), eventRequest });
  await signIn(f);
  const { call, tool, store, agents, room, advance, post } = f;
  const event = (await call('dot', 'events/list')).data.result.events[0];
  assert.equal(event.name, 'room.message.created');
  const url = 'https://chatgpt.com/mcp-events/private-callback';
  const bytes = randomBytes(32);
  const secret = 'whsec_' + bytes.toString('base64');
  const subscription = { name: event.name, arguments: {}, delivery: { mode: 'webhook', url, secret }, ttlMs: 100_000 };
  const subscribe = async (extra = {}) => (await call('dot', 'events/subscribe', { ...subscription, ...extra })).data;
  for (const invalid of [{ arguments: { space: 'different' } }, { name: 'other' }, { ttlMs: -1 },
    { delivery: { ...subscription.delivery, url: 'https://chatgpt.com.evil.example/path' } },
    { delivery: { ...subscription.delivery, secret: 'whsec_MTIz' } }]) {
    assert.equal((await subscribe(invalid)).error.code, -32602);
  }
  assert.equal(deliveries.length, 0);
  assert.equal((await subscribe()).error.code, -32015);
  assert.equal(agents.dot.wakeConfig, undefined);
  badChallenge = false;
  const { result } = await subscribe();
  assert.ok(result.id.startsWith('sub_'));
  assert.equal((await subscribe()).result.id, result.id);
  assert.equal(deliveries.length, 2, 'successful verification cached per subscription');
  const serialized = fs.readFileSync(store.filename, 'utf8') + JSON.stringify(room.publicState());
  assert.ok(!serialized.includes(secret) && !serialized.includes('private-callback'));
  const signature = ({ headers, body }, signingKey = bytes) => 'v1,' + createHmac('sha256', signingKey)
    .update(headers['webhook-id'] + '.' + headers['webhook-timestamp'] + '.' + body).digest('base64');
  assert.equal(deliveries[1].headers['webhook-signature'], signature(deliveries[1]));
  post('@Duet only');
  await room.autoWake.tick();
  assert.equal(deliveries.length, 2);
  post('Do not forward this private message');
  await Promise.all([room.autoWake.tick(), room.autoWake.tick()]);
  assert.equal(deliveries.length, 3);
  const delivery = deliveries.at(-1);
  assert.equal(delivery.headers['webhook-id'], delivery.payload.eventId);
  assert.equal(delivery.headers['X-MCP-Subscription-Id'], result.id);
  assert.equal(delivery.headers['webhook-signature'], signature(delivery));
  assert.deepEqual(delivery.payload.data, { unread: true });
  assert.doesNotMatch(delivery.body, /private|Duet|callback|xa_/);
  assert.equal(room.publicState()[0].waiting, false);
  advance(31_000);
  await room.autoWake.tick();
  assert.equal(deliveries.length, 4);
  assert.equal(deliveries.at(-1).payload.eventId, delivery.payload.eventId);
  assert.notEqual(deliveries.at(-1).headers['webhook-signature'], delivery.headers['webhook-signature']);
  assert.match((await tool('dot', 'room_read', { if_needed: true })).content[0].text, /private message/);
  assert.match((await tool('dot', 'room_read', { if_needed: true })).content[0].text, /No wake/);
  const rotated = randomBytes(32);
  await subscribe({ delivery: { ...subscription.delivery, secret: 'whsec_' + rotated.toString('base64') } });
  post('Second');
  await room.autoWake.tick();
  assert.equal(deliveries.at(-1).payload.type, 'verification', 'wait until the previous reply is finished');
  await tool('dot', 'room_send', { text: 'First reply' });
  await room.autoWake.tick();
  assert.equal(deliveries.at(-1).headers['webhook-signature'], signature(deliveries.at(-1), rotated) + ' ' + signature(deliveries.at(-1)));
  advance(100_001);
  post('Expired');
  const count = deliveries.length;
  await room.autoWake.tick();
  assert.equal(deliveries.length, count);
  const unsub = await call('dot', 'events/unsubscribe', { name: event.name, arguments: {}, delivery: { mode: 'webhook', url } });
  assert.deepEqual(unsub.data.result, {});
  assert.equal(agents.dot.wakeConfig, undefined);
  assert.equal(fs.existsSync(path.join(path.dirname(store.filename), 'agent-room', agents.dot.id + '.hook')), false);
  post('Later');
  await room.autoWake.tick();
  assert.equal(deliveries.length, count);
  await room.autoWake.configure(agents.dot, { method: 'off' });
  assert.match((await subscribe()).error.message, /Enable Dot events/);
  assert.equal(deliveries.length, count, 'a late refresh cannot overrule the host');
});

test('remote turns require a fresh read, deduplicate replies and bound automated handoffs', async t => {
  const f = await fixture(t);
  const { post, tool, store, advance } = f;
  const read = app => tool(app, 'room_read');
  const send = (app, text) => tool(app, 'room_send', { text });
  post('Hello @Duet');
  assert.ok((await send('duet', 'Blind reply')).isError);
  await read('grok');
  assert.ok((await send('grok', 'Not addressed to me')).isError);
  advance(61_000);
  assert.match((await tool('duet', 'room_read', { if_needed: true })).content[0].text, /Hello/);
  const duplicates = await Promise.all([send('duet', '@Grok Bot take it'), send('duet', '@Grok Bot take it')]);
  assert.equal(duplicates.filter(result => result.content[0].text.includes('Already posted')).length, 1);
  assert.ok((await send('duet', 'Another reply')).isError);
  await read('grok');
  assert.ok(!(await send('grok', '@Duet back to you')).isError);
  await read('duet');
  assert.ok(!(await send('duet', '@Grok Bot one more')).isError);
  await read('grok');
  assert.ok((await send('grok', '@Duet enough')).isError);
  assert.equal(store.data.messages.filter(message => message.externalAgent).length, 3);
  post('Please continue');
  await read('grok');
  assert.ok(!(await send('grok', 'Done')).isError);
});

test('gateway checks the proxy instance and never silently claims another Tailscale service', async t => {
  assert.equal(hasPort443({ TCP: { 8443: {} } }), false);
  assert.equal(hasPort443({ Web: { 'host.ts.net:443': {} } }), true);
  assert.equal(hasPort443({ Foreground: { session: { TCP: { 443: {} } } } }), true);
  let response = { status: 200, json: { instance: 'wrong' } };
  const f = await fixture(t, { request: async value => {
    assert.equal(value, origin + '/.well-known/convoke-room');
    return response;
  } });
  await assert.rejects(f.gateway.verify(), /did not reach/);
  response.json = (await httpCall(f.port, '/.well-known/convoke-room', { method: 'GET' })).data;
  await f.gateway.verify();
  assert.ok(f.gateway.status().verifiedAt);
  let instance;
  const g = await fixture(t, { mode: 'funnel', funnel: async options => { instance = options; return origin; } });
  assert.ok(instance.port > 0);
  assert.equal(g.gateway.status().online, true);
  instance.onExit();
  assert.equal(g.gateway.status().online, false);
  assert.match(g.gateway.status().error, /Retrying/);
  await g.gateway.resume();
  assert.equal(instance.expectedOrigin, origin);
  assert.equal(g.gateway.status().online, true);
  g.gateway.disable();
  assert.ok(instance.signal.aborted);
  assert.equal(g.gateway.status().mode, 'off');
});

test('callback addresses and chat instructions keep local addresses and credentials out', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.10.3', '100.100.100.100', '192.168.1.1', '::1',
    '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '2001:db8::1', '2002:7f00:1::1']) assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress('8.8.8.8'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  for (const bad of ['http://chatgpt.com', 'https://127.1', 'https://[::1]/', 'https://a@chatgpt.com/x', 'https://example.org:444']) {
    assert.throws(() => publicUrl(bad));
  }
  for (const app of ['duet', 'dot', 'grok']) {
    const text = remoteInstructions(app, 'xa_000000000000');
    assert.ok(text.length < 1000);
    assert.match(text, /room_info.*room_read.*if_needed.*room_send/);
    assert.doesNotMatch(text, /cvk_|whsec_|Bearer |https:|\.cmd/i);
    const scheduled = remoteInstructions(app, 'xa_000000000000', 'routine');
    assert.match(scheduled, /recurring check.*room_read/);
    assert.doesNotMatch(scheduled, /webhook|subscribe/i);
  }
  assert.throws(() => remoteInstructions('grok', 'untrusted text'));
  assert.match(remoteStatus({ remote: { paired: true } }), /Waiting/);
});

test('remote Grok retries transient responses, ignores other mentions and preserves a verified grant across a restart', async t => {
  const { store, gateway, room, agents, now, post, advance, keys, port } = await fixture(t);
  const grok = agents.grok;
  await room.autoWake.configure(grok, {
    method: 'webhook', remote: true, url: 'https://api.x.ai/routine/example', key: 'test-only',
  });
  await rpc(port, grok, keys.grok, 'tools/call', { name: 'room_info' });
  post('@Dot please check');
  advance(65_000);
  const reopened = new Store(store.filename);
  gateway.close();
  room.close();
  const bodies = [];
  const resumed = createAgentRoom({ store: reopened, now, fetchImpl: async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(null, { status: bodies.length === 1 ? 503 : 200 });
  } });
  const restored = createRoomGateway({ store: reopened, room: resumed, now });
  t.after(() => { restored.close(); resumed.close(); });
  await restored.resume();
  const agent = reopened.data.externalAgents.find(item => item.id === grok.id);
  assert.equal(restored.status().online, true);
  assert.ok(agent.remote.checkedAt);
  await resumed.autoWake.tick();
  assert.equal(bodies.length, 0, 'other mentions stay quiet');
  addMessage(reopened.data, reopened.data.spaces[0].conversationId, 'you', '@Grok Bot your turn', 'message', { createdAt: new Date(now()).toISOString() });
  advance(65_000);
  await resumed.autoWake.tick();
  advance(31_000);
  await resumed.autoWake.tick();
  advance(400_000);
  await resumed.autoWake.tick();
  assert.deepEqual(bodies, [{ event: 'convoke.room.unread' }, { event: 'convoke.room.unread' }]);
  const response = await rpc(port, agent, keys.grok, 'tools/call', { name: 'room_read', arguments: { if_needed: true } });
  assert.match(response.text, /your turn/);
  restored.disable();
  assert.ok(!agent.remote && !agent.wakeConfig);
});

test('a Dot verification racing remote revocation cannot restore the subscription', async t => {
  let start, release;
  const started = new Promise(resolve => { start = resolve; });
  const f = await fixture(t, {
    request: async () => ({ status: 200, json: metadata }),
    eventRequest: async (url, { body }) => {
      start();
      await new Promise(resolve => { release = resolve; });
      return { status: 200, json: { challenge: JSON.parse(body).challenge } };
    },
  });
  await signIn(f);
  const attempt = f.call('dot', 'events/subscribe', {
    name: 'room.message.created', delivery: { mode: 'webhook', url: 'https://chatgpt.com/test/verification', secret: 'whsec_' + randomBytes(32).toString('base64') },
  });
  await started;
  f.gateway.revoke(f.agents.dot);
  release();
  assert.ok((await attempt).data.error);
  assert.ok(!f.agents.dot.remote && !f.agents.dot.wakeConfig);
  assert.equal(fs.existsSync(path.join(path.dirname(f.store.filename), 'agent-room', f.agents.dot.id + '.hook')), false);
});

test('remote Grok webhook dispatches immediately on room.wake(), holds during reply, and debounces by five seconds', async t => {
  const bodies = [];
  let onPush;
  const f = await fixture(t);
  const { store, room, agents, keys, port, advance, now } = f;
  // Rebind a fresh room+gateway with an instrumented fetchImpl and autoWake.start().
  f.gateway.close();
  f.room.close();
  const fastRoom = createAgentRoom({
    store, now,
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      onPush?.();
      return new Response(null, { status: 200 });
    },
  });
  const fastPort = await portNumber();
  const fastGateway = createRoomGateway({ store, room: fastRoom, now });
  t.after(() => { fastGateway.close(); fastRoom.close(); });
  store.data.roomGateway.port = fastPort;
  await fastGateway.resume();
  fastRoom.autoWake.start();
  const grok = agents.grok;
  await fastRoom.autoWake.configure(grok, {
    method: 'webhook', remote: true, url: 'https://api.x.ai/routine/realtime', key: 'test-only',
  });
  const firstPush = new Promise(resolve => { onPush = resolve; });
  addMessage(store.data, f.space.conversationId, 'you', '@Grok Bot immediate ping', 'message', { createdAt: new Date(now()).toISOString() });
  fastRoom.wake();
  await Promise.race([firstPush, new Promise((_, reject) => setTimeout(() => reject(new Error('Expected immediate wake')), 1500))]);
  assert.equal(bodies.length, 1);
  // Reading sets replyId so a message posted mid-reply does not trigger a second webhook yet.
  const read1 = await rpc(fastPort, grok, keys.grok, 'tools/call', { name: 'room_read', arguments: { if_needed: true } });
  assert.match(read1.text, /immediate ping/);
  advance(6_000);
  addMessage(store.data, f.space.conversationId, 'you', '@Grok Bot follow up', 'message', { createdAt: new Date(now()).toISOString() });
  await fastRoom.autoWake.tick();
  assert.equal(bodies.length, 1, 'waits until current reply finishes');
  // Posting the reply clears replyId; a fresh wake fires immediately since >5s passed since first push.
  const send1 = await rpc(fastPort, grok, keys.grok, 'tools/call', { name: 'room_send', arguments: { text: 'Got it' } });
  assert.match(send1.text, /Posted/);
  const secondPush = new Promise(resolve => { onPush = resolve; });
  fastRoom.wake();
  await Promise.race([secondPush, new Promise((_, reject) => setTimeout(() => reject(new Error('Expected follow-up wake')), 1500))]);
  assert.equal(bodies.length, 2);
  // Back-to-back within 5s is debounced until 5s elapse.
  await rpc(fastPort, grok, keys.grok, 'tools/call', { name: 'room_read', arguments: { if_needed: true } });
  await rpc(fastPort, grok, keys.grok, 'tools/call', { name: 'room_send', arguments: { text: 'Follow up done' } });
  advance(3_000);
  addMessage(store.data, f.space.conversationId, 'you', '@Grok Bot third', 'message', { createdAt: new Date(now()).toISOString() });
  await fastRoom.autoWake.tick();
  assert.equal(bodies.length, 2, '5-second debounce blocks rapid consecutive webhooks');
  advance(2_000);
  await fastRoom.autoWake.tick();
  assert.equal(bodies.length, 3);
});
