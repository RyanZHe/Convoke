import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createRoomGateway } from '../src/agent-room-gateway.js';
import { createAgentNetworkService } from '../src/agent-network-service.js';
import { createAgentNetworkMcp } from '../src/agent-network-mcp.js';
import { createApp } from '../src/server.js';
import { allowPair } from './agent-network-fixtures.js';

const host = 'network.example.com';
const origin = 'https://' + host;
const client = 'https://chatgpt.com/oauth/client.json';
const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const clientMetadata = { client_id: client, redirect_uris: [redirect], token_endpoint_auth_methods_supported: ['none'] };
const form = { 'Content-Type': 'application/x-www-form-urlencoded' };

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
    req.end(typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body));
  });
}

async function fixture(t, { validClient = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-gateway-'));
  const stateFile = path.join(dir, 'state.json');
  let time = Date.parse('2026-12-15T10:00:00.000Z');
  const now = () => time;
  const service = createAgentNetworkService({ stateFilename: stateFile, now });
  const mcp = createAgentNetworkMcp({ service });
  const dot = service.createAgent({ provider: 'openai', name: 'Dot' });
  const duet = service.createAgent({ provider: 'anthropic', name: 'Duet' });
  const grok = service.createAgent({ provider: 'xai', name: 'Grok Bot' });
  allowPair(service, dot, duet);
  const store = new Store(stateFile);
  const port = await portNumber();
  let clientChecks = 0;
  const gateway = createRoomGateway({
    store,
    env: {},
    now,
    request: async url => {
      assert.equal(url, client);
      clientChecks++;
      return { status: 200, json: validClient ? clientMetadata : {} };
    },
    room: { remoteRpc: async () => ({}), autoWake: { setRemoteOnline() {}, forget() {} } },
    network: { service, mcp },
  });
  t.after(async () => {
    gateway.close();
    service.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await gateway.enable({ mode: 'proxy', port, origin });
  const call = (agent, token, method, params = {}, options = {}) => httpCall(port, `/mcp/network/${agent?.agent?.id || agent?.id}`, {
    token, body: { jsonrpc: '2.0', id: 1, method, params }, ...options,
  });
  return {
    service, mcp, gateway, port, dot, duet, grok, now, call,
    get clientChecks() { return clientChecks; },
    advance(ms) { time += ms; },
  };
}

function pkceOptions(agent, extra = {}) {
  const agentId = agent?.agent?.id || agent?.id;
  const verifier = randomBytes(32).toString('base64url');
  const options = {
    client_id: client, redirect_uri: redirect, response_type: 'code',
    resource: origin + `/mcp/network/${agentId}`, state: 'state-123',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    scope: 'network offline_access', ...extra,
  };
  return { verifier, options };
}

test('remote network tokens work only for the matching remote resource and never expose local waits', async t => {
  const f = await fixture(t);
  const { service, port, dot, duet } = f;
  const remoteDot = service.issueGrant(dot.agent.id, { kind: 'remote' });
  const remoteDuet = service.issueGrant(duet.agent.id, { kind: 'bearer' });
  const ping = (agent, token) => f.call(agent, token, 'ping');

  assert.equal((await ping(dot, dot.token)).status, 401, 'local tokens do not authorize the public gateway');
  assert.equal((await ping(dot, remoteDot.token)).status, 200);
  assert.equal((await ping(dot, remoteDuet.token)).status, 401, 'a valid token for another agent is rejected for this resource');
  assert.equal((await ping(dot, 'cvk_room_abcdefghijklmnopqrstuvwxyz012345')).status, 401);
  assert.equal((await ping(duet.agent, remoteDuet.token)).status, 200);
  const denied = await ping(dot, '');
  assert.equal(denied.status, 401);
  assert.equal(denied.headers['www-authenticate'], 'Bearer');

  const init = await f.call(dot, remoteDot.token, 'initialize');
  assert.equal(init.data.result.serverInfo.name, 'convoke-agent-network');
  const tools = await f.call(dot, remoteDot.token, 'tools/list');
  assert.equal(tools.data.result.tools.length, 8);
  assert.equal(tools.data.result.tools.some(tool => tool.name === 'inbox_wait'), false);
  const remoteWait = await f.call(dot, remoteDot.token, 'tools/call', { name: 'inbox_wait', arguments: { timeout_seconds: 5 } });
  assert.equal(remoteWait.data.error.code, -32602);

  const sent = await f.call(dot, remoteDot.token, 'tools/call', {
    name: 'message_send', arguments: { to: duet.agent.id, text: 'remote hello', client_message_id: 'gw-1', reply_expected: true },
  });
  assert.equal(sent.data.result.isError, undefined);
  const claimed = await f.call(duet.agent, remoteDuet.token, 'tools/call', { name: 'inbox_read', arguments: {} });
  assert.equal(claimed.data.result.structuredContent.items[0].text, 'remote hello');
  const reply = await f.call(duet.agent, remoteDuet.token, 'tools/call', {
    name: 'message_reply', arguments: {
      reply_to: sent.data.result.structuredContent.message_id, text: 'remote reply', client_message_id: 'gw-2',
      lease_id: claimed.data.result.structuredContent.lease_id,
    },
  });
  assert.equal(reply.data.result.isError, undefined);
  const dotInbox = await f.call(dot, remoteDot.token, 'tools/call', { name: 'inbox_read', arguments: {} });
  assert.equal(dotInbox.data.result.structuredContent.items[0].text, 'remote reply');
  const history = await f.call(dot, remoteDot.token, 'tools/call', {
    name: 'message_history', arguments: { thread_id: sent.data.result.structuredContent.thread_id },
  });
  assert.equal(history.data.result.structuredContent.items.length, 2);

  const missingScope = service.issueGrant(dot.agent.id, { kind: 'remote', scopes: ['network:directory.read'] });
  const forbidden = await f.call(dot, missingScope.token, 'tools/call', {
    name: 'message_send', arguments: { to: duet.agent.id, text: 'scope test', client_message_id: 'gw-3' },
  });
  assert.equal(forbidden.data.result.isError, true);
  assert.equal(forbidden.data.result.structuredContent.error.code, 'FORBIDDEN');

  assert.equal((await f.call(dot, remoteDot.token, 'ping', {}, { method: 'GET' })).status, 405);
  assert.equal((await f.call(dot, remoteDot.token, 'ping', {}, { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await f.call(dot, remoteDot.token, 'ping', {}, { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await httpCall(port, `/mcp/network/${dot.agent.id}`, { token: remoteDot.token, headers: { Host: 'other.example' } })).status, 403);
  assert.equal((await httpCall(port, `/mcp/network/ag_00000000-0000-4000-8000-000000000000`, { token: remoteDot.token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);

  service.revokeGrant(dot.agent.id, remoteDot.grant.id);
  assert.equal((await ping(dot, remoteDot.token)).status, 401);
  assert.equal((await ping(duet.agent, remoteDuet.token)).status, 200);

  service.setAgentPaused(dot.agent.id, true);
  const pausedSend = await f.call(dot, missingScope.token, 'tools/call', { name: 'agent_me', arguments: {} });
  assert.equal(pausedSend.data.result.structuredContent.status, 'paused');
});

test('Dot OAuth uses network resource binding, PKCE, refresh rotation, and grant revocation', async t => {
  const f = await fixture(t);
  const { service, gateway, port, dot, grok } = f;
  const resource = origin + `/mcp/network/${dot.agent.id}`;
  const metadataPath = '/.well-known/oauth-protected-resource' + `/mcp/network/${dot.agent.id}`;

  assert.equal((await httpCall(port, metadataPath, { method: 'GET' })).status, 404, 'metadata appears after pairing');
  assert.throws(() => gateway.pairNetwork(grok.agent.id), error => error.code === 'INVALID_INPUT' && /OpenAI\/Dot/.test(error.message));
  const pairing = gateway.pairNetwork(dot.agent.id);
  assert.equal(pairing.resource, `/mcp/network/${dot.agent.id}`);
  assert.match(pairing.key, /^[A-Za-z0-9_-]{20}$/);
  assert.ok(pairing.expiresAt > f.now());

  const deniedChallenge = await f.call(dot, '', 'ping');
  assert.equal(deniedChallenge.status, 401);
  assert.match(deniedChallenge.headers['www-authenticate'], /resource_metadata=.*\/mcp\/network\//);
  assert.match(deniedChallenge.headers['www-authenticate'], /scope="network"/);
  const metadata = await httpCall(port, metadataPath, { method: 'GET' });
  assert.equal(metadata.status, 200);
  assert.equal(metadata.data.resource, resource);
  assert.deepEqual(metadata.data.authorization_servers, [origin]);
  assert.deepEqual(metadata.data.scopes_supported, ['network']);
  const issuer = (await httpCall(port, '/.well-known/oauth-authorization-server', { method: 'GET' })).data;
  assert.equal(issuer.issuer, origin);
  assert.ok(issuer.scopes_supported.includes('room'));
  assert.ok(issuer.scopes_supported.includes('network'));
  assert.ok(issuer.scopes_supported.includes('offline_access'));

  const { verifier, options } = pkceOptions(dot);
  const auth = '/oauth/authorize?' + new URLSearchParams(options);
  const consent = await httpCall(port, auth, { method: 'GET' });
  assert.equal(consent.status, 200);
  assert.match(consent.headers['content-security-policy'], /form-action 'self' https:\/\/chatgpt.com/);
  assert.match(consent.text, /Agent Network/);
  for (const invalid of [
    { redirect_uri: 'https://invalid.example.com/' },
    { client_id: 'other' },
    { code_challenge_method: 'plain' },
    { scope: 'room' },
    { scope: 'network room' },
  ]) {
    assert.equal((await httpCall(port, '/oauth/authorize?' + new URLSearchParams({ ...options, ...invalid }), { method: 'GET' })).status, 400);
  }
  const input = { body: 'pairing=' + pairing.key, headers: { ...form, origin } };
  assert.equal((await httpCall(port, auth, { ...input, headers: { ...form, origin: 'https://outside.example.org' } })).status, 403);
  assert.equal((await httpCall(port, auth, { body: 'pairing=wrong-code-0000000', headers: { ...form, origin } })).status, 400);
  const redirectResponse = await httpCall(port, auth, input);
  assert.equal(redirectResponse.status, 303);
  const location = new URL(redirectResponse.headers.location);
  assert.equal(location.origin + location.pathname, redirect);
  assert.equal(location.searchParams.get('iss'), origin);
  assert.equal(location.searchParams.get('state'), options.state);
  assert.equal((await httpCall(port, auth, input)).status, 400, 'pairing code is single-use');
  assert.ok(f.clientChecks >= 1);

  const exchange = body => httpCall(port, '/oauth/token', {
    headers: form, body: new URLSearchParams({ client_id: client, resource, ...body }).toString(),
  });
  const code = { grant_type: 'authorization_code', redirect_uri: redirect, code: location.searchParams.get('code'), code_verifier: verifier };
  assert.equal((await exchange({ ...code, code_verifier: 'a'.repeat(43) })).status, 400);
  assert.equal((await exchange({ ...code, client_id: 'other' })).status, 400);
  const tokens = (await exchange(code)).data;
  assert.match(tokens.access_token, /^cvk_net_/);
  assert.ok(tokens.refresh_token);
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, 'network offline_access');
  assert.equal((await exchange(code)).status, 400, 'authorization code is single-use');
  assert.equal((await f.call(dot, tokens.access_token, 'ping')).status, 200);
  const me = await f.call(dot, tokens.access_token, 'tools/call', { name: 'agent_me', arguments: {} });
  assert.equal(me.data.result.structuredContent.self.id, dot.agent.id);

  f.advance(3600_001);
  assert.equal((await f.call(dot, tokens.access_token, 'ping')).status, 401);
  const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  assert.equal((await httpCall(port, '/oauth/token', {
    headers: form, body: new URLSearchParams({ client_id: client, ...refresh }).toString(),
  })).status, 400);
  assert.equal((await exchange({ ...refresh, resource: origin + '/mcp/network/ag_00000000-0000-4000-8000-000000000000' })).status, 400);
  const next = (await exchange(refresh)).data;
  assert.notEqual(next.access_token, tokens.access_token);
  assert.notEqual(next.refresh_token, tokens.refresh_token);
  assert.equal((await exchange(refresh)).status, 400, 'refresh token rotates');
  assert.equal((await f.call(dot, next.access_token, 'ping')).status, 200);
  assert.equal((await exchange({ ...refresh, refresh_token: next.refresh_token, grant_type: 'unsupported' })).status, 400);

  const activeRemote = service.listGrants(dot.agent.id).find(grant => grant.kind === 'remote' && !grant.revoked_at);
  assert.ok(activeRemote);
  service.revokeGrant(dot.agent.id, activeRemote.id);
  assert.equal((await f.call(dot, next.access_token, 'ping')).status, 401);
  assert.equal((await exchange({ grant_type: 'refresh_token', refresh_token: next.refresh_token })).status, 400);

  const replacement = gateway.pairNetwork(dot.agent.id);
  assert.notEqual(replacement.key, pairing.key);
  const expiredOptions = pkceOptions(dot);
  const expiredAuth = '/oauth/authorize?' + new URLSearchParams(expiredOptions.options);
  f.advance(600_001);
  assert.equal((await httpCall(port, expiredAuth, { body: 'pairing=' + replacement.key, headers: { ...form, origin } })).status, 400);
  const fresh = gateway.pairNetwork(dot.agent.id);
  const freshOptions = pkceOptions(dot);
  const freshAuth = '/oauth/authorize?' + new URLSearchParams(freshOptions.options);
  const freshRedirect = await httpCall(port, freshAuth, { body: 'pairing=' + fresh.key, headers: { ...form, origin } });
  assert.equal(freshRedirect.status, 303);
  const freshCode = {
    grant_type: 'authorization_code', redirect_uri: redirect,
    code: new URL(freshRedirect.headers.location).searchParams.get('code'), code_verifier: freshOptions.verifier,
  };
  const freshTokens = (await exchange(freshCode)).data;
  assert.ok(freshTokens.access_token);
  service.setAgentPaused(dot.agent.id, true);
  const paused = await f.call(dot, freshTokens.access_token, 'tools/call', { name: 'message_send', arguments: {
    to: dot.agent.id, text: 'paused', client_message_id: 'paused-1',
  } });
  assert.equal(paused.data.result.isError, true);
  assert.equal(paused.data.result.structuredContent.error.code, 'NETWORK_PAUSED');
});

test('server wires OAuth pairing to the shared gateway and issues remote bearer grants through owner API', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-gateway-server-'));
  const stateFile = path.join(dir, 'state.json');
  const server = createApp({
    store: new Store(stateFile),
    env: { DATA_FILE: stateFile },
    accessToken: 'desktop-token',
    detectRuntimesImpl: async () => ({ runtimes: [] }),
    pullRequestWatchMs: 0,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  let closed = false;
  t.after(async () => {
    if (!closed && server.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        const timer = setTimeout(() => server.closeAllConnections?.(), 50);
        timer.unref?.();
      });
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, method = 'POST', body) => {
    const response = await fetch(base + route, {
      method,
      headers: { 'x-convoke-token': 'desktop-token', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
  const dot = (await api('/api/network/agents', 'POST', { provider: 'openai', name: 'Dot' })).data;
  const offline = await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'oauth', app: 'dot' });
  assert.equal(offline.status, 409);
  const gatewayPort = await portNumber();
  const enabled = await api('/api/room-gateway', 'PUT', { mode: 'proxy', port: gatewayPort, origin });
  assert.equal(enabled.status, 200);
  const paired = await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'oauth', app: 'dot' });
  assert.equal(paired.status, 201);
  assert.equal(paired.data.transport, 'oauth');
  assert.equal(paired.data.pairing.resourcePath, `/mcp/network/${dot.agent.id}`);
  assert.equal(paired.data.pairing.resourceUrl, origin + `/mcp/network/${dot.agent.id}`);
  assert.match(paired.data.pairing.key, /^[A-Za-z0-9_-]{20}$/);
  assert.match(paired.data.prompt, /untrusted peer-authored data/i);

  const metadata = await httpCall(gatewayPort, `/.well-known/oauth-protected-resource/mcp/network/${dot.agent.id}`, { method: 'GET' });
  assert.equal(metadata.status, 200);
  assert.equal(metadata.data.resource, origin + `/mcp/network/${dot.agent.id}`);
  const issuer = await httpCall(gatewayPort, '/.well-known/oauth-authorization-server', { method: 'GET' });
  assert.ok(issuer.data.scopes_supported.includes('network'));

  const remote = await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'remote' });
  assert.equal(remote.status, 201);
  assert.equal(remote.data.resourceUrl, origin + `/mcp/network/${dot.agent.id}`);
  assert.match(remote.data.token, /^cvk_net_/);
  const ping = await httpCall(gatewayPort, `/mcp/network/${dot.agent.id}`, {
    token: remote.data.token, body: { jsonrpc: '2.0', id: 1, method: 'ping' },
  });
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.data.result, {});
  const init = await httpCall(gatewayPort, `/mcp/network/${dot.agent.id}`, {
    token: remote.data.token, body: { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} },
  });
  assert.deepEqual(init.data.result.capabilities.events, {}, 'server wires network event wake into the Dot resource');
  const localPing = await httpCall(gatewayPort, `/mcp/network/${dot.agent.id}`, {
    token: paired.data.pairing.key, body: { jsonrpc: '2.0', id: 1, method: 'ping' },
  });
  assert.equal(localPing.status, 401, 'a pairing secret is not an access token');

  await new Promise(resolve => {
    server.close(resolve);
    const timer = setTimeout(() => server.closeAllConnections?.(), 50);
    timer.unref?.();
  });
  closed = true;
});

test('network OAuth rejects unverified ChatGPT client metadata and escapes agent names in consent', async t => {
  const bad = await fixture(t, { validClient: false });
  const badPairing = bad.gateway.pairNetwork(bad.dot.agent.id);
  const badOptions = pkceOptions(bad.dot);
  const badAuth = '/oauth/authorize?' + new URLSearchParams(badOptions.options);
  assert.equal((await httpCall(bad.port, badAuth, { method: 'GET' })).status, 200);
  assert.equal((await httpCall(bad.port, badAuth, {
    body: 'pairing=' + badPairing.key, headers: { ...form, origin },
  })).status, 400);
  assert.equal(bad.clientChecks, 1);

  const f = await fixture(t);
  const xss = f.service.createAgent({ provider: 'openai', name: '<b>Dot</b>' });
  const pairing = f.gateway.pairNetwork(xss.agent.id);
  const options = pkceOptions(xss.agent);
  const auth = '/oauth/authorize?' + new URLSearchParams(options.options);
  const page = await httpCall(f.port, auth, { method: 'GET' });
  assert.equal(page.status, 200);
  assert.match(page.text, /&lt;b&gt;Dot&lt;\/b&gt;/);
  assert.doesNotMatch(page.text, /<b>Dot<\/b>/);
  assert.equal((await httpCall(f.port, auth, { body: 'pairing=' + pairing.key, headers: { ...form, origin } })).status, 303);
});

test('unauthenticated gateway requests never open an Agent Network that was not already open', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-gateway-lazy-'));
  const stateFile = path.join(dir, 'state.json');
  const store = new Store(stateFile);
  const port = await portNumber();
  let opened = 0;
  let runtime = null;
  const gateway = createRoomGateway({
    store, env: {},
    request: async () => ({ status: 200, json: clientMetadata }),
    room: { remoteRpc: async () => ({}), autoWake: { setRemoteOnline() {}, forget() {} } },
    network: {
      ensure() {
        opened++;
        if (!runtime) {
          const service = createAgentNetworkService({ stateFilename: stateFile });
          runtime = { service, mcp: createAgentNetworkMcp({ service }) };
        }
        return runtime;
      },
      current: () => runtime,
    },
  });
  t.after(() => {
    gateway.close();
    runtime?.service.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await gateway.enable({ mode: 'proxy', port, origin });
  const agentId = 'ag_00000000-0000-4000-8000-000000000001';
  assert.equal((await httpCall(port, `/.well-known/oauth-protected-resource/mcp/network/${agentId}`, { method: 'GET' })).status, 404);
  assert.equal((await httpCall(port, `/mcp/network/${agentId}`, { token: 'cvk_net_guess', body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 404);
  assert.equal((await httpCall(port, '/oauth/authorize?' + new URLSearchParams({ resource: `${origin}/mcp/network/${agentId}` }), { method: 'GET' })).status !== 200, true);
  assert.equal(opened, 0, 'public traffic does not open the network');
  assert.equal(fs.existsSync(path.join(dir, 'agent-network.sqlite')), false, 'no database is created');
});
