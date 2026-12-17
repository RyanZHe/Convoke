// Team mode: people the host invites join shared conversations from a browser on the local
// network. Each person keeps a durable identity (a named member with a long-lived sign-in);
// they read shared rooms, post under their own name and, where the host allows it, ask the
// room's agents. Approvals, settings, and everything else stay with the host.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { activeMessages } from '../public/response-versions.js';

export const TEAM_ROLES = Object.freeze(['viewer', 'member']);
export const ROOM_ACCESS = Object.freeze(['read', 'chat', 'agents']);
const INVITE_LIFETIME = 24 * 60 * 60_000;
const MAX_MEMBERS = 50;
const MAX_INVITES = 50;
const MAX_STREAMS = 60;
const MAX_STREAMS_PER_MEMBER = 3;
const MAX_VISIBLE_MESSAGES = 120;
const MAX_TRANSCRIPT_CHARS = 256_000;
const MAX_MESSAGE = 20_000;
const POSTS_PER_MINUTE = 20;
const assets = new Map([
  ['/team', ['team.html', 'text/html']],
  ['/team.js', ['team.js', 'text/javascript']],
  ['/team.css', ['team.css', 'text/css']],
  ['/theme.js', ['theme.js', 'text/javascript']],
  ['/themes.css', ['themes.css', 'text/css']],
]);
const errors = new Map([
  [400, 'Invalid request.'], [401, 'Sign in again with a new invite link from the host.'], [403, 'You do not have access to that.'],
  [404, 'Unavailable.'], [409, 'The room is busy. Try again when the agents finish.'], [413, 'Message is too large.'],
  [415, 'JSON is required.'], [429, 'Too many messages. Wait a moment and try again.'],
]);

function privateInterfaces() {
  return Object.values(networkInterfaces()).flat().filter(entry => {
    if (!entry || entry.internal || !isIPv4(entry.address) || !isIPv4(entry.netmask)) return false;
    const [first, second] = entry.address.split('.').map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  });
}

function onSubnet(peer, { address, netmask }) {
  const ip = String(peer || '').replace(/^::ffff:/, '');
  if (!isIPv4(ip)) return false;
  const local = address.split('.').map(Number);
  const mask = netmask.split('.').map(Number);
  return ip.split('.').every((part, i) => (Number(part) & mask[i]) === (local[i] & mask[i]));
}

export const hashSecret = value => createHash('sha256').update(String(value)).digest('base64url');

function sameHash(value, expected) {
  if (typeof value !== 'string' || typeof expected !== 'string' || value.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

const fail = (statusCode, message) => { throw Object.assign(new Error(message || errors.get(statusCode) || 'Request failed'), { statusCode, public: Boolean(message) }); };

export function teamData(data) {
  if (!data.team || typeof data.team !== 'object') data.team = {};
  const team = data.team;
  if (!Array.isArray(team.members)) team.members = [];
  if (!Array.isArray(team.invites)) team.invites = [];
  return team;
}

export function cleanName(value, label = 'name') {
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim() : '';
  if (!text || text.length > 40) throw new Error(`Enter a ${label} of 1–40 characters.`);
  return text;
}

export function teamRole(value) {
  if (!TEAM_ROLES.includes(value)) throw new Error('Choose Viewer or Member.');
  return value;
}

export function roomAccess(value) {
  if (value === null) return null;
  if (!ROOM_ACCESS.includes(value)) throw new Error('Choose read, chat, or agents access.');
  return value;
}

// A personal provider plan is for its owner. Members may direct the host's agents only after the host
// confirms that the provider accounts in use allow other people's requests (an organization arrangement,
// or separate credentials and billing). Convoke cannot infer that: an API key alone does not prove it.
export const SHARED_AGENT_USE_REQUIRED = 'Members can ask agents only after you confirm, in Settings → Team, that your provider accounts allow requests from other people.';
export function sharedAgentUse(data) {
  return typeof data?.team?.sharedAgentUse?.confirmedAt === 'string';
}
export function setSharedAgentUse(data, allowed, now = Date.now()) {
  if (typeof allowed !== 'boolean') throw new Error('Choose whether members may ask agents.');
  const team = teamData(data);
  if (allowed) team.sharedAgentUse = { confirmedAt: new Date(now).toISOString() };
  else delete team.sharedAgentUse;
  return allowed;
}

function pruneInvites(team, now = Date.now()) {
  team.invites = team.invites.filter(invite => Date.parse(invite.expiresAt) > now);
}

// A one-time invite. The code is shown once and only its hash is stored. An invite for an
// existing member signs that same identity in on a new browser.
export function createInvite(data, { name, role, memberId } = {}, now = Date.now(), tls = false) {
  const team = teamData(data);
  pruneInvites(team, now);
  if (team.invites.length >= MAX_INVITES) throw new Error('Too many open invites. Cancel some first.');
  let invite;
  if (memberId !== undefined) {
    const member = team.members.find(item => item.id === memberId);
    if (!member) throw new Error('Team member not found.');
    invite = { id: randomUUID(), memberId: member.id, name: member.name, role: member.role };
  } else {
    if (team.members.length >= MAX_MEMBERS) throw new Error(`A team can have up to ${MAX_MEMBERS} members.`);
    invite = { id: randomUUID(), name: cleanName(name), role: teamRole(role) };
  }
  const code = randomBytes(24).toString('base64url');
  Object.assign(invite, { codeHash: credentialHash(code, tls), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + INVITE_LIFETIME).toISOString() });
  team.invites.push(invite);
  return { invite: publicInvite(invite), code };
}

function credentialHash(secret, tls) {
  return hashSecret((tls ? 'https:' : 'http:') + secret);
}

export function redeemInvite(data, code, name, now = Date.now(), tls = false) {
  const team = teamData(data);
  pruneInvites(team, now);
  const hash = typeof code === 'string' && code.length <= 64 ? credentialHash(code, tls) : '';
  const invite = team.invites.find(item => sameHash(hash, item.codeHash));
  if (!invite) return null;
  team.invites = team.invites.filter(item => item !== invite);
  const token = randomBytes(32).toString('base64url');
  let member = invite.memberId && team.members.find(item => item.id === invite.memberId);
  if (member) member.tokenHash = credentialHash(token, tls);
  else {
    if (team.members.length >= MAX_MEMBERS) return null;
    let chosen = invite.name;
    try { if (name !== undefined && name !== '') chosen = cleanName(name); } catch { /* Keep the invited name. */ }
    member = { id: randomUUID(), name: chosen, role: invite.role, tokenHash: credentialHash(token, tls), createdAt: new Date(now).toISOString() };
    team.members.push(member);
  }
  member.lastSeenAt = new Date(now).toISOString();
  return { member, token };
}

export function memberForToken(data, token, tls = false) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const hash = credentialHash(token, tls);
  return teamData(data).members.find(member => sameHash(hash, member.tokenHash)) || null;
}

export const publicInvite = ({ id, name, role, memberId, createdAt, expiresAt }) => ({ id, name, role, ...(memberId ? { memberId } : {}), createdAt, expiresAt });
export const publicMember = (member, online = false) => ({ id: member.id, name: member.name, role: member.role, createdAt: member.createdAt, lastSeenAt: member.lastSeenAt || null, online });

// A room shared with named members (a Space with members) is visible only to them.
const roomVisible = (room, member) => !member || !Array.isArray(room.team.memberIds) || room.team.memberIds.includes(member.id);

export function teamRoom(data, id, member = null) {
  const room = data.conversations.find(item => item.id === id);
  return room && !room.archivedAt && ROOM_ACCESS.includes(room.team?.access) && roomVisible(room, member) ? room : null;
}

export function teamRooms(data, member = null) {
  return data.conversations.filter(room => !room.archivedAt && ROOM_ACCESS.includes(room.team?.access) && roomVisible(room, member));
}

const AGENT_NAMES = { fusion: 'Synthesis', system: 'Convoke' };

function author(message, team, hostName) {
  if (message.senderId === 'you') {
    if (message.member) {
      const member = team.members.find(item => item.id === message.member.id);
      return { kind: 'member', id: message.member.id, name: member?.name || message.member.name || 'Former member' };
    }
    return { kind: 'host', name: hostName };
  }
  if (message.senderId === 'system' || message.kind === 'info') return { kind: 'system', name: 'Convoke' };
  return { kind: 'agent', name: message.runtimeName || AGENT_NAMES[message.senderId] || String(message.senderId || 'Agent').replace(/^local:/, '') };
}

// What one shared room shows a member: its visible messages, who wrote them, and live agent output.
export function teamRoomSnapshot(data, room, { operation, busy = false, hostName = 'Host', tls = false } = {}) {
  const team = teamData(data);
  const history = activeMessages(data.messages.filter(item => item.conversationId === room.id));
  const messages = [];
  let remaining = MAX_TRANSCRIPT_CHARS;
  for (let index = history.length - 1; index >= 0 && messages.length < MAX_VISIBLE_MESSAGES; index--) {
    const item = history[index];
    if (!['message', 'error', 'info'].includes(item.kind)) continue;
    const text = item.kind === 'error' ? 'The reply could not be completed.' : String(item.body || '').slice(0, MAX_MESSAGE);
    if (!text) continue;
    if (text.length > remaining) break;
    remaining -= text.length;
    messages.push({ id: item.id, author: author(item, team, hostName), text, kind: item.kind, createdAt: item.createdAt, ...(item.member && item.requestOptions ? { asked: true } : {}) });
  }
  const agents = (operation?.agents || []).map(agent => ({
    name: agent.runtimeName || agent.runtimeId || 'Agent',
    status: agent.approvals?.length ? 'Waiting for the host to approve' : agent.status || 'Working',
    live: (agent.activity?.entries || []).filter(entry => entry.kind === 'text' && typeof entry.text === 'string').map(entry => entry.text).join('\n\n').slice(-16_000),
  }));
  // Agents can read files on the host, so members direct them only over HTTPS, and only once the host
  // has confirmed that its provider accounts allow other people's requests.
  const askBlocked = room.team.access !== 'agents' ? null
    : !sharedAgentUse(data) ? 'The host has not allowed team members to ask agents.'
      : !tls ? 'Asking agents needs HTTPS team sharing.' : null;
  return {
    id: room.id, title: room.title, access: room.team.access, busy,
    project: room.project?.path ? path.basename(room.project.path) : room.remote?.path ? path.posix.basename(room.remote.path) : null,
    canAsk: room.team.access === 'agents' && !askBlocked,
    ...(askBlocked ? { askBlocked } : {}),
    agents, messages: messages.reverse(),
  };
}

async function readJson(req, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(415);
  if (Number(req.headers['content-length']) > limit) fail(413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) fail(413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* invalid JSON */ }
  fail(400);
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

// The LAN server members connect to. `getData`/`save` reach the host's store; `roomState`
// reports a room's running operation; `post` adds a member's message and may start agents.
export function createTeamServer({ getData, save, roomState, post, onChange = () => {}, interfaces = privateInterfaces, env = process.env, now = Date.now }) {
  let current = null;
  const certPaths = () => ({ cert: env.CONVOKE_TEAM_TLS_CERT || env.CONVOKE_MOBILE_TLS_CERT, key: env.CONVOKE_TEAM_TLS_KEY || env.CONVOKE_MOBILE_TLS_KEY });
  const tlsConfigured = () => { const { cert, key } = certPaths(); return Boolean(cert || key); };

  const online = () => new Set(current ? [...current.streams.values()].map(stream => stream.member.id) : []);

  function status() {
    const run = current;
    const active = Boolean(run?.origin);
    return { active, tls: active ? run.tls : tlsConfigured(), address: active ? run.nic.address : null, url: active ? `${run.origin}/team` : null, online: [...online()] };
  }

  function hostName() {
    return teamData(getData()).hostName || 'Host';
  }

  function snapshot(member, roomId) {
    const data = getData();
    const rooms = teamRooms(data, member);
    const room = roomId ? teamRoom(data, roomId, member) : null;
    const present = online();
    return {
      me: { id: member.id, name: member.name, role: member.role },
      host: hostName(),
      members: teamData(data).members.map(item => ({ id: item.id, name: item.name, online: present.has(item.id) })),
      rooms: rooms.map(item => ({ id: item.id, title: item.title, access: item.team.access, busy: roomState(item.id).busy, ...(item.spaceId ? { space: true } : {}) })),
      room: room ? teamRoomSnapshot(data, room, { ...roomState(room.id), hostName: hostName(), tls: current?.tls }) : null,
    };
  }

  function writeFrame(stream, frame) {
    try {
      if (stream.res.writableNeedDrain) stream.stale = true;
      else stream.res.write(frame);
    } catch { dropStream(stream); }
  }

  function dropStream(stream) {
    const run = current;
    if (!run?.streams.delete(stream.res)) return;
    try { stream.res.destroy(); } catch { /* already closed */ }
    publishSoon();
  }

  let publishTimer = null;
  function publishSoon() {
    if (publishTimer) return;
    publishTimer = setTimeout(() => { publishTimer = null; publish(); onChange(); }, 50);
    publishTimer.unref?.();
  }

  function publish() {
    const run = current;
    if (!run?.origin || !run.streams.size) return;
    const data = getData();
    for (const stream of [...run.streams.values()]) {
      const member = teamData(data).members.find(item => item.id === stream.member.id);
      if (!member || member.tokenHash !== stream.tokenHash) { endStream(stream, 'revoked'); continue; }
      stream.member = member;
      writeFrame(stream, `event: snapshot\ndata: ${JSON.stringify(snapshot(member, stream.roomId))}\n\n`);
    }
  }

  function endStream(stream, event) {
    current?.streams.delete(stream.res);
    try { stream.res.end(`event: ${event}\ndata: {}\n\n`); } catch { stream.res.destroy(); }
  }

  // Sign a member out everywhere: their open streams end and their token stops working.
  function disconnectMember(memberId) {
    if (!current) return;
    for (const stream of [...current.streams.values()]) if (stream.member.id === memberId) endStream(stream, 'revoked');
    publishSoon();
  }

  function authenticate(req, run) {
    if (run !== current) fail(401);
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    const member = memberForToken(getData(), token, run.tls);
    if (!member) fail(401);
    return member;
  }

  function touch(member) {
    const stamp = new Date(now()).toISOString();
    // Write at most once a minute.
    if (!member.lastSeenAt || Date.parse(stamp) - Date.parse(member.lastSeenAt) > 60_000) { member.lastSeenAt = stamp; save(); }
  }

  async function handle(run, req, res) {
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (run !== current || !run.origin) fail(404);
    if (req.headers.host !== run.host || !onSubnet(req.socket.remoteAddress, run.nic)) fail(403);
    if ((req.method === 'POST' || req.headers.origin !== undefined) && req.headers.origin !== run.origin) fail(403);
    const url = new URL(req.url, run.origin);
    const asset = req.method === 'GET' && assets.get(url.pathname);
    if (asset) {
      const body = await readFile(new URL(`../public/${asset[0]}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${asset[1]}; charset=utf-8` });
      return res.end(body);
    }
    if (req.method === 'POST' && url.pathname === '/team/join') {
      const input = await readJson(req, 1024);
      if (Object.keys(input).some(key => !['code', 'name'].includes(key))) fail(400);
      if (run !== current) fail(401);
      const joined = redeemInvite(getData(), input.code, input.name, now(), run.tls);
      if (!joined) fail(401, 'This invite link is no longer valid. Ask the host for a new one.');
      save();
      disconnectMember(joined.member.id);
      onChange();
      return json(res, 200, { token: joined.token, member: { id: joined.member.id, name: joined.member.name, role: joined.member.role } });
    }
    const member = authenticate(req, run);
    touch(member);
    const roomId = url.searchParams.get('room') || null;
    if (roomId !== null && (roomId.length > 100 || !teamRoom(getData(), roomId, member))) fail(404);
    if (req.method === 'GET' && url.pathname === '/team/state') return json(res, 200, snapshot(member, roomId));
    if (req.method === 'GET' && url.pathname === '/team/events') {
      if (run.streams.size >= MAX_STREAMS) fail(429);
      const mine = [...run.streams.values()].filter(stream => stream.member.id === member.id);
      if (mine.length >= MAX_STREAMS_PER_MEMBER) { const oldest = mine[0]; run.streams.delete(oldest.res); oldest.res.destroy(); }
      res.socket?.setNoDelay?.(true);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
      const stream = { res, member, tokenHash: member.tokenHash, roomId, stale: false };
      run.streams.set(res, stream);
      const drop = () => { if (run.streams.delete(res)) publishSoon(); };
      res.on('close', drop);
      res.on('error', drop);
      res.on('drain', () => {
        if (!stream.stale || current !== run) return;
        stream.stale = false;
        writeFrame(stream, `event: snapshot\ndata: ${JSON.stringify(snapshot(stream.member, stream.roomId))}\n\n`);
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot(member, roomId))}\n\n`);
      publishSoon();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/team/messages') {
      const input = await readJson(req, 128 * 1024);
      authenticate(req, run);
      if (Object.keys(input).some(key => !['roomId', 'body', 'ask'].includes(key))) fail(400);
      const { roomId: target, body, ask = false } = input;
      if (typeof target !== 'string' || typeof body !== 'string' || !body.trim() || body.length > MAX_MESSAGE || typeof ask !== 'boolean') fail(400);
      const room = teamRoom(getData(), target, member);
      if (!room) fail(404);
      if (member.role !== 'member' || room.team.access === 'read') fail(403, 'You can read this room but not post in it.');
      if (ask && room.team.access !== 'agents') fail(403, 'Only the host can ask agents in this room.');
      if (ask && !sharedAgentUse(getData())) fail(403, 'The host has not allowed team members to ask agents.');
      if (ask && !run.tls) fail(403, 'Asking agents needs HTTPS team sharing.');
      const recent = (run.posts.get(member.id) || []).filter(time => now() - time < 60_000);
      if (recent.length >= POSTS_PER_MINUTE) fail(429);
      run.posts.set(member.id, [...recent, now()]);
      if (run.sending.has(member.id)) fail(409, 'Your previous message is still being sent.');
      run.sending.add(member.id);
      try { await post({ member, room, body: body.trim(), ask }); }
      finally { run.sending.delete(member.id); }
      return json(res, 202, { ok: true });
    }
    fail(404);
  }

  async function listen(run, server, address, port) {
    await new Promise((resolve, reject) => {
      const failed = error => { server.off('listening', ok); reject(error); };
      const ok = () => { server.off('error', failed); resolve(); };
      server.once('error', failed);
      server.once('listening', ok);
      server.listen(port, address);
    });
  }

  async function start({ address, allowPlaintext = false }) {
    if (current) throw new Error('Stop team sharing before starting it again.');
    const nic = interfaces().find(entry => entry.address === address);
    if (!nic) throw new Error('Choose a private IPv4 address on this PC.');
    const tls = tlsConfigured();
    if (!tls && allowPlaintext !== true) throw new Error('Confirm unencrypted sharing, or set CONVOKE_TEAM_TLS_CERT and CONVOKE_TEAM_TLS_KEY to use HTTPS.');
    const run = { nic, tls, streams: new Map(), posts: new Map(), sending: new Set() };
    current = run;
    const handler = (req, res) => {
      handle(run, req, res).catch(error => {
        if (res.headersSent || res.destroyed) { res.destroy(); return; }
        const code = errors.has(error.statusCode) ? error.statusCode : 500;
        if (code === 413) res.setHeader('Connection', 'close');
        json(res, code, { error: error.public ? error.message : errors.get(code) || 'The host could not complete the request.' });
      });
    };
    try {
      const options = { headersTimeout: 10_000, requestTimeout: 20_000, maxHeaderSize: 8 * 1024 };
      if (tls) {
        const { cert: certPath, key: keyPath } = certPaths();
        if (!certPath || !keyPath) throw new Error('Set both CONVOKE_TEAM_TLS_CERT and CONVOKE_TEAM_TLS_KEY to use HTTPS.');
        let cert, key;
        try { [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]); }
        catch { throw new Error('Could not load the team TLS certificate and matching private key.'); }
        run.server = createTlsServer({ ...options, cert, key, minVersion: 'TLSv1.2' }, handler);
      } else run.server = createServer(options, handler);
      run.server.maxConnections = 120;
      // Reuse the last port so links and signed-in browsers keep working across restarts.
      const team = teamData(getData());
      const preferred = Number.isInteger(team.port) && team.port > 1024 && team.port < 65536 ? team.port : 0;
      try { await listen(run, run.server, address, preferred); }
      catch (error) { if (!preferred || error.code !== 'EADDRINUSE') throw error; await listen(run, run.server, address, 0); }
      if (current !== run) { run.server.close(); throw new Error('Team sharing was stopped.'); }
      const port = run.server.address().port;
      run.host = `${address}:${port}`;
      run.origin = `${tls ? 'https' : 'http'}://${run.host}`;
      team.port = port;
      team.sharing = { address, allowPlaintext: !tls && allowPlaintext === true };
      save();
    } catch (error) {
      if (current === run) current = null;
      throw error;
    }
    run.heartbeat = setInterval(() => {
      for (const stream of [...run.streams.values()]) {
        if (stream.res.writableNeedDrain) dropStream(stream);
        else writeFrame(stream, ': ping\n\n');
      }
    }, 20_000);
    run.heartbeat.unref();
    onChange();
    return status();
  }

  // Restart sharing after Convoke restarts, if the host left it on.
  async function resume() {
    const sharing = teamData(getData()).sharing;
    if (!sharing?.address || current) return false;
    try { await start(sharing); return true; } catch { return false; }
  }

  async function stop({ forget = true } = {}) {
    const run = current;
    if (!run) return;
    current = null;
    clearInterval(run.heartbeat);
    for (const stream of [...run.streams.values()]) {
      try { stream.res.end('event: stopped\ndata: {}\n\n'); } catch { stream.res.destroy(); }
    }
    run.streams.clear();
    if (forget) { delete teamData(getData()).sharing; save(); }
    if (run.server?.listening) {
      const closed = new Promise(resolve => run.server.close(resolve));
      const force = setTimeout(() => run.server.closeAllConnections(), 100);
      force.unref();
      await closed;
      clearTimeout(force);
    }
    onChange();
  }

  function inviteLink(code) {
    return current?.origin ? `${current.origin}/team#invite=${code}` : null;
  }

  return { start, stop, resume, status, publish, disconnectMember, inviteLink, online };
}

export function teamInterfaces() {
  return [...new Set(privateInterfaces().map(entry => entry.address))];
}
