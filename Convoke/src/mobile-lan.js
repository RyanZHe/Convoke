import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createTailscaleController } from './tailscale.js';

const PAIR_LIFETIME = 10 * 60_000;
const SESSION_LIFETIME = 12 * 60 * 60_000;
const MAX_STREAMS = 3;
const assets = new Map([
  ['/mobile', ['mobile.html', 'text/html']],
  ['/mobile.js', ['mobile.js', 'text/javascript']],
  ['/mobile.css', ['mobile.css', 'text/css']],
]);

function privateInterfaces() {
  return Object.values(networkInterfaces()).flat().filter(entry => {
    if (!entry || entry.internal || !isIPv4(entry.address) || !isIPv4(entry.netmask)) return false;
    const [first, second] = entry.address.split('.').map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  });
}

export function lanAddresses() {
  return [...new Set(privateInterfaces().map(entry => entry.address))];
}

function onSubnet(peer, { address, netmask }) {
  if (!peer || !isIPv4(peer)) return false;
  const local = address.split('.').map(Number);
  const mask = netmask.split('.').map(Number);
  return peer.split('.').every((part, i) => (Number(part) & mask[i]) === (local[i] & mask[i]));
}

function isLoopback(peer) {
  return peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
}

function forwardedHostMatches(header, expected) {
  if (header === undefined) return true;
  if (typeof header !== 'string') return false;
  const first = header.split(',')[0].trim().toLowerCase();
  return first === expected.toLowerCase();
}

function matchesToken(value, expected) {
  if (!expected || typeof value !== 'string' || value.length !== expected.length) return false;
  const bytes = Buffer.from(value);
  const secret = Buffer.from(expected);
  return bytes.length === secret.length && timingSafeEqual(bytes, secret);
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function fail(statusCode) {
  throw Object.assign(new Error('Mobile request failed'), { statusCode });
}

const errors = new Map([
  [400, 'Invalid request.'], [401, 'Pair this phone again.'], [403, 'Access denied.'],
  [404, 'Unavailable.'], [409, 'The chat is busy or unavailable for this request.'],
  [413, 'Message is too large.'], [415, 'JSON is required.'], [429, 'Too many requests.'],
]);

async function readJson(req, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(415);
  if (Number(req.headers['content-length']) > limit) fail(413);
  const chunks = [];
  let size = 0;
  // Keep the socket open long enough to send an error for a chunked, oversized request.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) fail(413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* invalid JSON */ }
  fail(400);
}

export function createMobileLan({ snapshot, send, approve, createConversation, tailscale: tailscaleImpl, interfaces = privateInterfaces, env = process.env }) {
  let current = null;
  const tailscale = tailscaleImpl || createTailscaleController({ env });
  const tlsConfigured = () => env.CONVOKE_MOBILE_TLS_CERT !== undefined || env.CONVOKE_MOBILE_TLS_KEY !== undefined;

  function status() {
    const run = current;
    const active = !!run?.origin;
    return {
      active,
      tlsConfigured: active ? run.tls : tlsConfigured(),
      transport: active ? run.transport : null,
      multi: active ? Boolean(run.multi) : false,
      paired: active && !!run.session,
      address: active ? (run.transport === 'tailscale' ? 'tailscale' : run.nic.address) : null,
      origin: active ? run.origin : null,
      conversationId: active ? run.conversationId : null,
      ...(active && run.scope ? { mode: run.scope.mode } : active && run.multi ? { mode: 'multi' } : {}),
      pairingUrl: active && run.pair && Date.now() < run.deadline ? `${run.origin}/mobile#token=${run.pair}` : null,
      expiresAt: active ? new Date(run.deadline).toISOString() : null,
    };
  }

  async function stop() {
    const run = current;
    if (!run) return;
    current = null;
    run.pair = run.session = null;
    clearTimeout(run.expiry);
    clearInterval(run.heartbeat);
    for (const stream of [...run.streams]) {
      try {
        if (stream.writableNeedDrain) stream.destroy();
        else stream.end('event: revoked\ndata: {}\n\n');
      } catch { stream.destroy(); }
    }
    run.streams.clear();
    try { await run.ready; } catch { /* ignore start failure */ }
    const cleanup = [];
    if (run.tailscalePort) {
      cleanup.push(tailscale.stopServe({ httpsPort: run.tailscalePort }));
    }
    if (run.server?.listening) {
      cleanup.push((async () => {
        const closed = new Promise(resolve => run.server.close(resolve));
        const forceClose = setTimeout(() => run.server.closeAllConnections(), 100);
        forceClose.unref();
        await closed;
        clearTimeout(forceClose);
      })());
    }
    await Promise.all(cleanup);
  }

  function expireAfter(run, lifetime) {
    clearTimeout(run.expiry);
    run.deadline = Date.now() + lifetime;
    run.expiry = setTimeout(() => { if (current === run) void stop(); }, lifetime);
    run.expiry.unref();
  }

  function sharedState(run, conversationId = run.conversationId) {
    if (run !== current || Date.now() >= run.deadline) fail(401);
    const data = snapshot(conversationId, run.scope, { multi: run.multi });
    if (data == null) {
      void stop();
      fail(403);
    }
    return data;
  }

  function publish() {
    const run = current;
    if (!run?.origin) return;
    if (run.multi) {
      if (!run.streams.size) {
        try { sharedState(run, run.conversationId); }
        catch { if (run === current) void stop(); }
        return;
      }
      for (const stream of [...run.streams]) {
        const roomId = run.streamRooms.get(stream) ?? run.conversationId;
        let data;
        try { data = sharedState(run, roomId); }
        catch { if (run === current) void stop(); return; }
        const frame = `event: snapshot\ndata: ${JSON.stringify(data)}\n\n`;
        try {
          if (stream.writableNeedDrain) run.stale.add(stream);
          else stream.write(frame);
        } catch {
          run.streams.delete(stream);
          stream.destroy();
        }
      }
      return;
    }
    let data;
    try { data = sharedState(run); }
    catch { if (run === current) void stop(); return; }
    if (!run.streams.size) return;
    const frame = `event: snapshot\ndata: ${JSON.stringify(data)}\n\n`;
    for (const stream of [...run.streams]) {
      // A slow connection receives one fresh snapshot when it catches up.
      try {
        if (stream.writableNeedDrain) run.stale.add(stream);
        else stream.write(frame);
      } catch {
        run.streams.delete(stream);
        stream.destroy();
      }
    }
  }

  function requestAllowed(run, req) {
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : '';
    if (run.transport === 'tailscale') {
      if (!isLoopback(req.socket.remoteAddress)) return false;
      if (hostHeader !== run.host.toLowerCase() && hostHeader !== run.localHost) return false;
      if (!forwardedHostMatches(req.headers['x-forwarded-host'], run.host)) return false;
      return true;
    }
    return hostHeader === run.host.toLowerCase() && onSubnet(req.socket.remoteAddress, run.nic);
  }

  async function handle(run, req, res) {
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (run !== current || !run.origin || Date.now() >= run.deadline) fail(401);
    if (!requestAllowed(run, req)) fail(403);
    if ((req.method === 'POST' || req.headers.origin !== undefined) && req.headers.origin !== run.origin) fail(403);
    let parsedUrl;
    try { parsedUrl = new URL(req.url, run.origin); }
    catch { fail(400); }
    const pathname = parsedUrl.pathname;
    const asset = req.method === 'GET' && !parsedUrl.search && assets.get(pathname);
    if (asset) {
      const body = await readFile(new URL(`../public/${asset[0]}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${asset[1]}; charset=utf-8` });
      res.end(body);
      return;
    }
    if (req.method === 'POST' && pathname === '/mobile/pair') {
      const input = await readJson(req, 512);
      if (run !== current || Date.now() >= run.deadline || !matchesToken(input.token, run.pair)) fail(401);
      sharedState(run);
      run.pair = null;
      run.session = randomBytes(32).toString('base64url');
      expireAfter(run, SESSION_LIFETIME);
      return json(res, 200, { sessionToken: run.session });
    }
    if (!matchesToken(req.headers.authorization, run.session && `Bearer ${run.session}`)) fail(401);
    const requestedRoom = run.multi ? (parsedUrl.searchParams.get('conversationId') || run.conversationId) : run.conversationId;
    const data = sharedState(run, requestedRoom);
    if (req.method === 'GET' && pathname === '/mobile/state') return json(res, 200, data);
    if (req.method === 'GET' && pathname === '/mobile/events') {
      while (run.streams.size >= MAX_STREAMS) {
        const [oldest] = run.streams;
        run.streams.delete(oldest);
        oldest.destroy();
      }
      res.socket?.setNoDelay?.(true);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      run.streams.add(res);
      if (run.multi) run.streamRooms.set(res, requestedRoom);
      const drop = () => run.streams.delete(res);
      res.on('close', drop);
      res.on('error', drop);
      res.on('drain', () => {
        if (run !== current || !run.stale.delete(res)) return;
        try {
          const roomId = run.multi ? (run.streamRooms.get(res) ?? run.conversationId) : run.conversationId;
          res.write(`event: snapshot\ndata: ${JSON.stringify(sharedState(run, roomId))}\n\n`);
        } catch { drop(); res.destroy(); }
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(data)}\n\n`);
      return;
    }
    if (req.method === 'POST' && pathname === '/mobile/conversations') {
      if (!run.multi || typeof createConversation !== 'function') fail(404);
      const input = await readJson(req, 1024);
      const keys = Object.keys(input);
      if (keys.some(key => key !== 'title')) fail(400);
      if (input.title !== undefined && (typeof input.title !== 'string' || input.title.trim().length > 80)) fail(400);
      const isActive = () => current === run && !!run.session && Date.now() < run.deadline;
      const created = await createConversation(input.title?.trim() || '', isActive);
      run.conversationId = created.id;
      return json(res, 201, { conversationId: created.id, title: created.title });
    }
    if (req.method === 'POST' && pathname === '/mobile/messages') {
      if (run.scope?.mode === 'monitor') fail(403);
      const input = await readJson(req, 128 * 1024);
      const keys = Object.keys(input);
      if (run.multi) {
        if (keys.some(key => key !== 'body' && key !== 'conversationId')) fail(400);
        if (input.conversationId !== undefined && (typeof input.conversationId !== 'string' || !input.conversationId.trim() || input.conversationId.length > 120)) fail(400);
      } else if (keys.length !== 1) {
        fail(400);
      }
      if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > 20_000) fail(400);
      const targetId = run.multi ? (input.conversationId?.trim() || run.conversationId) : run.conversationId;
      sharedState(run, targetId);
      if (run.sending) fail(409);
      run.sending = true;
      const isActive = () => current === run && !!run.session && Date.now() < run.deadline;
      let sent;
      try { sent = await send(targetId, input.body.trim(), isActive, run.scope, { multi: run.multi }); }
      finally { run.sending = false; }
      if (run.multi && sent?.conversationId) run.conversationId = sent.conversationId;
      return json(res, 202, { ok: true, ...(sent?.conversationId ? { conversationId: sent.conversationId } : {}) });
    }
    if (req.method === 'POST' && pathname === '/mobile/approval') {
      if (run.scope?.mode !== 'control' || !run.tls) fail(403);
      const { id, optionId } = await readJson(req, 4096);
      if (typeof id !== 'string' || typeof optionId !== 'string') fail(400);
      sharedState(run);
      await approve(run.conversationId, id, optionId, run.scope);
      return json(res, 200, { ok: true });
    }
    fail(404);
  }

  async function start({ address, conversationId = null, allowPlaintext = false, scope, transport, multi = false }) {
    if (current) throw new Error('Stop mobile sharing before starting it again.');
    const useTailscale = transport === 'tailscale' || address === 'tailscale';
    if (multi && scope) throw new Error('Multi-chat mode is only available for Ask chats.');
    const nic = useTailscale ? null : interfaces().find(entry => entry.address === address);
    if (!useTailscale && !nic) throw new Error('Choose a private IPv4 address on this PC.');
    if (!multi && (!conversationId || snapshot(conversationId, scope, { multi: false }) == null)) throw new Error('Choose a conversation to share.');
    if (multi && snapshot(conversationId, scope, { multi: true }) == null) throw new Error('Phone chat sharing is unavailable.');
    const tls = useTailscale || tlsConfigured();
    // Plain HTTP exposes the chat and session token to anyone watching the network, so it needs explicit consent.
    if (!tls && scope?.mode === 'control') throw new Error('Project replies and approvals require HTTPS phone sharing.');
    if (!tls && allowPlaintext !== true) throw new Error('Confirm unencrypted sharing, or use Tailscale HTTPS / set CONVOKE_MOBILE_TLS_CERT and CONVOKE_MOBILE_TLS_KEY.');
    const run = {
      nic,
      transport: useTailscale ? 'tailscale' : 'lan',
      multi: Boolean(multi),
      conversationId: conversationId || null,
      tls,
      scope,
      streams: new Set(),
      streamRooms: new WeakMap(),
      stale: new WeakSet(),
      pair: randomBytes(32).toString('base64url'),
    };
    current = run;
    const handler = (req, res) => {
      handle(run, req, res).catch(error => {
        if (res.headersSent || res.destroyed) { res.destroy(); return; }
        const code = errors.has(error.statusCode) ? error.statusCode : 500;
        if (code === 413) res.setHeader('Connection', 'close');
        json(res, code, { error: errors.get(code) || 'The PC could not complete the request.' });
      });
    };
    run.ready = (async () => {
      const options = { headersTimeout: 10_000, requestTimeout: 20_000, maxHeaderSize: 8 * 1024 };
      if (useTailscale) {
        run.server = createServer(options, handler);
      } else if (run.tls) {
        if (!env.CONVOKE_MOBILE_TLS_CERT || !env.CONVOKE_MOBILE_TLS_KEY) throw new Error('Set both CONVOKE_MOBILE_TLS_CERT and CONVOKE_MOBILE_TLS_KEY to use HTTPS.');
        try {
          const [cert, key] = await Promise.all([readFile(env.CONVOKE_MOBILE_TLS_CERT), readFile(env.CONVOKE_MOBILE_TLS_KEY)]);
          run.server = createTlsServer({ ...options, cert, key, minVersion: 'TLSv1.2' }, handler);
        } catch { throw new Error('Could not load the mobile TLS certificate and matching private key.'); }
      } else {
        run.server = createServer(options, handler);
      }
      if (current !== run) throw new Error('Mobile sharing was stopped.');
      run.server.maxConnections = 24;
      const bindHost = useTailscale ? '127.0.0.1' : address;
      await new Promise((resolve, reject) => {
        run.server.once('error', reject);
        run.server.listen(0, bindHost, resolve);
      });
      if (current !== run) {
        run.server.close();
        throw new Error('Mobile sharing was stopped.');
      }
      const localPort = run.server.address().port;
      run.localHost = `${bindHost}:${localPort}`;
      if (useTailscale) {
        const served = await tailscale.startServe({ localPort });
        run.tailscalePort = served.port;
        if (current !== run) {
          await tailscale.stopServe({ httpsPort: served.port });
          run.server.close();
          throw new Error('Mobile sharing was stopped.');
        }
        run.host = served.host;
        run.origin = served.origin;
      } else {
        run.host = `${address}:${localPort}`;
        run.origin = `${run.tls ? 'https' : 'http'}://${run.host}`;
      }
    })();
    try { await run.ready; }
    catch (error) {
      if (current === run) current = null;
      if (run.server?.listening) run.server.close();
      throw error;
    }
    if (current !== run) throw new Error('Mobile sharing was stopped.');
    expireAfter(run, PAIR_LIFETIME);
    run.heartbeat = setInterval(() => {
      for (const stream of [...run.streams]) {
        try {
          if (stream.writableNeedDrain) stream.destroy();
          else stream.write(': ping\n\n');
        } catch {
          run.streams.delete(stream);
          stream.destroy();
        }
      }
    }, 20_000);
    run.heartbeat.unref();
    return status();
  }

  return { start, stop, status, publish, tailscaleStatus: opts => tailscale.detect(opts) };
}
