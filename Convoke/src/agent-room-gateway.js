// A dedicated loopback listener for a TLS-terminating proxy. Never forward requests to the app server.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { CLIENT, REDIRECT, createDotAuthorization, challenge, hasAccess, issueRemote } from './agent-room-oauth.js';
import { publicRequest, publicUrl } from './agent-room-https.js';
import { startRoomFunnel } from './agent-room-funnel.js';
import { findAgent } from './agent-room.js';
import { AGENT_ID_PATTERN } from './agent-network-contract.js';
import { createNetworkAuthorization, networkChallenge, networkResourcePath } from './agent-network-oauth.js';

export const DEFAULT_GATEWAY_PORT = 47831;
const MCP_PATH = /^\/mcp\/room\/(xa_[a-z0-9]{12})$/;
const NETWORK_PATH = new RegExp(`^/mcp/network/(${AGENT_ID_PATTERN.slice(1, -1)})$`);
const unavailable = () => new Error('Enable the room gateway first.');

function settings(input) {
  if (input?.mode === 'funnel') return { mode: 'funnel', port: 0, origin: input.origin || null };
  if (input?.mode !== 'proxy') throw new Error('Choose Tailscale Funnel or an HTTPS proxy.');
  const url = publicUrl(input.origin);
  if (url.href !== url.origin + '/' || /(?:^|\.)(?:local|localhost|internal|home|lan)$/.test(url.hostname)) {
    throw new Error('Enter just the dedicated public HTTPS origin, without a path or query.');
  }
  const port = input.port ?? DEFAULT_GATEWAY_PORT;
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a local port from 1024 to 65535.');
  return { mode: 'proxy', origin: url.origin, port };
}

async function readRequest(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createRoomGateway({ store, room, env, onChange = () => {}, now = Date.now, request = publicRequest, funnel = startRoomFunnel, network = null }) {
  // Verify the pinned public client metadata without sharing any room credentials.
  let clientCheckedUntil = 0;
  async function checkClient() {
    if (now() < clientCheckedUntil) return true;
    const { status, json } = await request(CLIENT, { signal: AbortSignal.timeout(6000) });
    if (status !== 200 || json?.client_id !== CLIENT || !Array.isArray(json.redirect_uris) || !json.redirect_uris.includes(REDIRECT) ||
        !Array.isArray(json.token_endpoint_auth_methods_supported) || !json.token_endpoint_auth_methods_supported.includes('none')) return false;
    clientCheckedUntil = now() + 3600_000;
    return true;
  }
  let networkOAuth = null;
  let networkOAuthService = null;
  function currentNetwork() {
    if (!network) return null;
    if (typeof network === 'function') return network();
    if (typeof network.current === 'function') return network.current();
    return network;
  }
  // Public, unauthenticated paths use only an already-open network (open: false) so internet
  // traffic cannot create the database; owner actions such as pairing may open it.
  function ensureNetwork({ open = true } = {}) {
    if (!network) return null;
    let runtime;
    try {
      if (!open) runtime = currentNetwork();
      else if (typeof network === 'function') runtime = network();
      else if (typeof network.ensure === 'function') runtime = network.ensure();
      else runtime = network;
    } catch {
      return null;
    }
    if (!runtime?.service || !runtime?.mcp) return null;
    if (!networkOAuth || networkOAuthService !== runtime.service) {
      networkOAuth = createNetworkAuthorization({ service: runtime.service, now, checkClient, onChange });
      networkOAuthService = runtime.service;
    }
    return { service: runtime.service, mcp: runtime.mcp, oauth: networkOAuth };
  }
  const hasNetwork = () => Boolean(currentNetwork()?.service);
  const oauth = createDotAuthorization({
    store, onChange, now, checkClient,
    extraScopes: () => hasNetwork() ? ['network'] : [],
  });
  let run = null;
  let retryTimer;
  let failures = 0;
  let error = '';
  let closed = false;

  function status() {
    const config = store.data.roomGateway;
    return {
      mode: config?.mode || 'off', origin: config?.origin || null, port: config?.port || DEFAULT_GATEWAY_PORT,
      online: Boolean(run?.ready), starting: Boolean(run && !run.ready), error,
      verifiedAt: run?.verifiedAt || null,
    };
  }

  async function handle(current, req, res) {
    const { origin, mode } = current;
    const reply = (code, data, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    const forwarded = req.headers['x-forwarded-proto'];
    if (current !== run || !current.ready || req.headers.host !== new URL(origin).host ||
        (mode === 'proxy' ? forwarded !== 'https' : forwarded && forwarded !== 'https') ||
        !req.url.startsWith('/') || req.url.startsWith('//')) return reply(403, { error: 'Forbidden' });
    const url = new URL(req.url, origin);
    if (url.origin !== origin || (req.headers.origin && (url.pathname !== '/oauth/authorize' || req.headers.origin !== origin))) {
      return reply(403, { error: 'Forbidden' });
    }
    if (now() >= current.reset) { current.reset = now() + 60_000; current.count = 0; }
    if (++current.count > 600) return reply(429, { error: 'Too many requests' }, { 'Retry-After': '60' });
    const read = async () => {
      const value = await readRequest(req);
      current.controller.signal.throwIfAborted();
      return value;
    };
    if (req.method === 'GET' && req.url === '/.well-known/convoke-room') return reply(200, { instance: current.instance });
    if (req.method === 'GET' && url.pathname.startsWith('/.well-known/oauth-protected-resource/mcp/network/')) {
      const net = ensureNetwork({ open: false });
      if (net) return net.oauth.authorize({ req, res, url, origin, read, reply });
      return reply(404, { error: 'Not found' });
    }
    if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/oauth/authorize') {
      const resource = url.searchParams.get('resource') || '';
      if (resource.startsWith(origin + '/mcp/network/')) {
        const net = ensureNetwork({ open: false });
        if (net) return net.oauth.authorize({ req, res, url, origin, read, reply });
      }
    }
    if (req.method === 'POST' && url.pathname === '/oauth/token' &&
        req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded' && hasNetwork()) {
      const raw = await read();
      const resource = new URLSearchParams(raw).get('resource') || '';
      const cachedRead = async () => raw;
      if (resource.startsWith(origin + '/mcp/network/')) {
        const net = ensureNetwork({ open: false });
        if (net) return net.oauth.authorize({ req, res, url, origin, read: cachedRead, reply });
        return reply(400, { error: 'invalid_grant' });
      }
      return oauth({ req, res, url, origin, read: cachedRead, reply });
    }
    const networkMatch = NETWORK_PATH.exec(url.pathname);
    if (networkMatch) {
      const net = ensureNetwork({ open: false });
      if (!net) return reply(404, { error: 'Not found' });
      const agentId = networkMatch[1];
      const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const authenticate = () => {
        if (!token) return null;
        try {
          const principal = net.service.authenticate(token);
          if (principal.agentId !== agentId || principal.resource !== networkResourcePath(agentId) || principal.kind === 'local') return null;
          return principal;
        } catch {
          return null;
        }
      };
      let principal = authenticate();
      const challengeHeader = () => net.oauth.eligible(agentId) ? networkChallenge(origin, agentId) : 'Bearer';
      const deny = () => reply(401, { error: 'Network authorization required' }, { 'WWW-Authenticate': challengeHeader() });
      const authorized = () => {
        const next = authenticate();
        if (!next) return false;
        principal = next;
        return true;
      };
      if (!principal) return deny();
      if (req.method !== 'POST') return reply(405, { error: 'POST required' }, { Allow: 'POST' });
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return reply(415, { error: 'Expected JSON' });
      const call = JSON.parse(await read());
      if (!authorized()) return deny();
      if (!call || call.jsonrpc !== '2.0' || typeof call.method !== 'string' || call.method.length > 100 ||
          (call.id !== undefined && !['number', 'string'].includes(typeof call.id))) {
        return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request.' } });
      }
      if (call.id === undefined) return reply(202);
      const controller = new AbortController();
      const abort = () => controller.abort();
      res.once('close', abort);
      const signal = AbortSignal.any([current.controller.signal, controller.signal, AbortSignal.timeout(20_000)]);
      const result = { jsonrpc: '2.0', id: call.id };
      try {
        result.result = await net.mcp.remoteRpc(principal, call, signal);
      } catch (err) {
        result.error = Number.isInteger(err.code) && err.code < 0 ?
          { code: err.code, message: err.message, data: err.data } : { code: -32603, message: 'Network unavailable.' };
      }
      if (!res.destroyed) reply(200, result);
      return;
    }
    const match = MCP_PATH.exec(req.url);
    if (!match) return oauth({ req, res, url, origin, read, reply });
    const agent = findAgent(store.data, match[1]);
    const grant = agent?.remote;
    const authorized = () => grant && findAgent(store.data, match[1])?.remote === grant && hasAccess(agent, req.headers.authorization, now());
    const deny = () => reply(401, { error: 'Room authorization required' }, {
      'WWW-Authenticate': agent?.app === 'dot' && grant ? challenge(origin, agent) : 'Bearer',
    });
    if (!authorized()) return deny();
    if (req.method !== 'POST') return reply(405, { error: 'POST required' }, { Allow: 'POST' });
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return reply(415, { error: 'Expected JSON' });
    const call = JSON.parse(await read());
    if (!authorized()) return deny();
    if (!call || call.jsonrpc !== '2.0' || typeof call.method !== 'string' || call.method.length > 100 ||
        (call.id !== undefined && !['number', 'string'].includes(typeof call.id))) {
      return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request.' } });
    }
    if (call.id === undefined) return reply(202);
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    const signal = AbortSignal.any([current.controller.signal, controller.signal, AbortSignal.timeout(20_000)]);
    const result = { jsonrpc: '2.0', id: call.id };
    try {
      result.result = await room.remoteRpc(agent, call, signal);
    } catch (err) {
      result.error = Number.isInteger(err.code) && err.code < 0 ?
        { code: err.code, message: err.message, data: err.data } : { code: -32603, message: 'Room unavailable.' };
    }
    if (!res.destroyed) reply(200, result);
  }

  function stop() {
    clearTimeout(retryTimer);
    const old = run;
    run = null;
    room.autoWake.setRemoteOnline(false);
    if (!old) return;
    old.controller.abort();
    old.server.close();
    old.server.closeAllConnections();
  }

  function retry(reason) {
    stop();
    error = reason;
    if (closed || !store.data.roomGateway) return;
    retryTimer = setTimeout(() => { void resume(); }, Math.min(300_000, 10_000 * 2 ** failures++));
    retryTimer.unref?.();
    onChange();
  }

  async function start(config) {
    if (run || closed) throw new Error('The room gateway is already starting or running.');
    clearTimeout(retryTimer);
    const current = { ...config, controller: new AbortController(), instance: randomBytes(24).toString('hex'), reset: 0, count: 0 };
    const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 16384 }, (req, res) => {
      handle(current, req, res).catch(() => {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      });
    });
    server.maxConnections = 64;
    server.setTimeout(30000, socket => socket.destroy());
    current.server = server;
    run = current;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, '127.0.0.1', resolve);
      });
      if (config.mode === 'funnel') current.origin = await funnel({
        env, port: server.address().port, expectedOrigin: config.origin, signal: current.controller.signal,
        onExit: () => { if (run === current) retry('Funnel disconnected. Retrying automatically.'); },
      });
      current.controller.signal.throwIfAborted();
      current.ready = true;
      failures = 0;
      error = '';
      room.autoWake.setRemoteOnline(true);
      return current.origin;
    } catch (err) {
      if (run === current) stop();
      if (err.code === 'EADDRINUSE') throw new Error('The room port is already in use. Choose a different local port.');
      throw err;
    }
  }

  async function resume() {
    if (run || closed || !store.data.roomGateway) return;
    try { await start(settings(store.data.roomGateway)); onChange(); }
    catch (err) { if (!run && !closed && store.data.roomGateway) retry(err.message); }
  }

  function revoke(agent) {
    if (agent.wakeConfig?.remote) room.autoWake.forget(agent);
    if (agent.via?.method === 'remote') delete agent.via;
    delete agent.remote;
  }

  function pair(agent, replace = false) {
    if (!run?.ready) throw unavailable();
    if (!['dot', 'duet', 'grok'].includes(agent.app)) throw new Error('Unsupported remote app.');
    if (agent.remote && !replace) return null;
    revoke(agent);
    const credential = issueRemote(agent, now());
    if (agent.app === 'duet' && !agent.wakeConfig) agent.wakeConfig = { method: 'routine', remote: true, enabledAt: now() };
    return credential;
  }

  function pairNetwork(agentId) {
    if (!run?.ready) throw unavailable();
    const net = ensureNetwork();
    if (!net) throw new Error('Agent Network is unavailable.');
    return net.oauth.pair(agentId);
  }

  function revokeNetworkOAuth(agentId) {
    const net = ensureNetwork({ open: false });
    return net ? net.oauth.revoke(agentId) : { revoked: false };
  }

  return {
    status, resume, revoke, pair, pairNetwork, revokeNetworkOAuth,
    async enable(input) {
      if (store.data.roomGateway) throw new Error('Disable the existing gateway before changing its address.');
      const config = settings({ ...input, ...(input?.mode === 'funnel' && { origin: null }) });
      const origin = await start(config);
      store.data.roomGateway = { ...config, origin };
      try { store.save(); } catch (err) { stop(); delete store.data.roomGateway; throw err; }
      onChange();
    },
    async verify() {
      const current = run;
      if (!current?.ready) throw unavailable();
      if (current.mode === 'funnel') throw new Error('Verify Funnel using a room_info call from the connected app.');
      const { status, json } = await request(current.origin + '/.well-known/convoke-room', { signal: AbortSignal.timeout(8000) });
      if (run !== current || status !== 200 || json?.instance !== current.instance) {
        throw new Error('The HTTPS proxy did not reach this room gateway. Check its hostname, port and headers.');
      }
      current.verifiedAt = now();
      onChange();
    },
    disable() {
      stop();
      delete store.data.roomGateway;
      error = '';
      for (const agent of store.data.externalAgents || []) revoke(agent);
      store.save();
      onChange();
    },
    close() { closed = true; stop(); },
  };
}
