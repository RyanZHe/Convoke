import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Store, addMessage, newConversation } from '../src/core.js';
import { createApp } from '../src/server.js';
import { transcriptLine } from '../src/attachments.js';
import { cleanName, createInvite, memberForToken, redeemInvite, setSharedAgentUse, sharedAgentUse, teamRoomSnapshot } from '../src/team.js';
import { deriveAttentionItems } from '../public/attention-inbox.js';

const address = '127.0.0.1';
const interfaces = () => [{ address, netmask: '255.255.255.255' }];

test('invites are one-time, names are cleaned, and identities survive a new sign-in', () => {
  const data = { conversations: [], messages: [] };
  assert.equal(cleanName(`  Ada ${String.fromCodePoint(0x202e)} Lovelace\n`), 'Ada Lovelace');
  assert.throws(() => cleanName('x'.repeat(41)), /1–40/);
  assert.throws(() => createInvite(data, { name: 'Ada', role: 'admin' }), /Viewer or Member/);
  const { invite, code } = createInvite(data, { name: 'Ada', role: 'member' });
  assert.equal(invite.codeHash, undefined, 'the public invite has no secret');
  assert.ok(!JSON.stringify(data.team).includes(code), 'only a hash of the code is stored');
  assert.equal(redeemInvite(data, code, 'Ada L.', Date.now(), true), null);
  const joined = redeemInvite(data, code, 'Ada L.');
  assert.equal(memberForToken(data, joined.token, true), null);
  assert.equal(joined.member.name, 'Ada L.');
  assert.equal(redeemInvite(data, code), null, 'an invite works once');
  assert.equal(memberForToken(data, joined.token).id, joined.member.id);
  assert.ok(!JSON.stringify(data.team).includes(joined.token));
  const again = createInvite(data, { memberId: joined.member.id });
  const second = redeemInvite(data, again.code, 'Someone else');
  assert.equal(second.member.id, joined.member.id, 'a sign-in link keeps the same identity');
  assert.equal(second.member.name, 'Ada L.');
  assert.equal(memberForToken(data, joined.token), null, 'the old browser is signed out');
  assert.equal(memberForToken(data, second.token).id, joined.member.id);
  const expired = createInvite(data, { name: 'Late', role: 'viewer' }, Date.now() - 25 * 3600_000);
  assert.equal(redeemInvite(data, expired.code), null);
});

test('room snapshots attribute people and agents, and agents with tools need HTTPS', () => {
  const data = { conversations: [], messages: [], team: { members: [{ id: 'm1', name: 'Ada', role: 'member', tokenHash: 'x' }], invites: [] } };
  const room = newConversation(data, 'Launch');
  room.team = { access: 'agents' };
  addMessage(data, room.id, 'you', 'Host here', 'message');
  addMessage(data, room.id, 'you', 'Ada here', 'message', { member: { id: 'm1', name: 'Old name' }, teamNote: true });
  addMessage(data, room.id, 'local:codex', 'Agent answer', 'message', { runtimeName: 'Codex' });
  addMessage(data, room.id, 'local:codex', 'secret stack trace', 'error');
  const snapshot = teamRoomSnapshot(data, room, { hostName: 'Sam' });
  assert.deepEqual(snapshot.messages.map(message => [message.author.kind, message.author.name, message.text]), [
    ['host', 'Sam', 'Host here'], ['member', 'Ada', 'Ada here'], ['agent', 'Codex', 'Agent answer'], ['agent', 'codex', 'The reply could not be completed.'],
  ], 'members see current names, and error details stay on the host');
  assert.equal(snapshot.canAsk, false, 'agents can read host files, so asking needs HTTPS');
  const unconfirmed = teamRoomSnapshot(data, room, { tls: true });
  assert.equal(unconfirmed.canAsk, false, 'a personal plan stays owner-only until the host confirms shared use');
  assert.match(unconfirmed.askBlocked, /host has not allowed/);
  setSharedAgentUse(data, true);
  assert.match(teamRoomSnapshot(data, room).askBlocked, /needs HTTPS/);
  assert.equal(teamRoomSnapshot(data, room, { tls: true }).canAsk, true);
  assert.equal(teamRoomSnapshot(data, room, { tls: true }).askBlocked, undefined);
  room.team.access = 'chat';
  assert.equal(teamRoomSnapshot(data, room, { tls: true }).canAsk, false);
  room.project = { path: '/work/app', access: 'edit' };
  assert.equal(teamRoomSnapshot(data, room).project, 'app', 'members see the folder name, not its path');
  assert.equal(transcriptLine(data.messages[1]), 'Old name (teammate): Ada here');
});

test('the inbox shows teammate posts the host has not answered', () => {
  const data = { conversations: [], messages: [] };
  const room = newConversation(data, 'Shared');
  room.team = { access: 'chat' };
  addMessage(data, room.id, 'you', 'Ping', 'message', { member: { id: 'm1', name: 'Ada' }, teamNote: true });
  addMessage(data, room.id, 'you', 'Ping 2', 'message', { member: { id: 'm2', name: 'Bo' }, teamNote: true });
  let items = deriveAttentionItems({ state: { ...data, operations: [] } }).items.filter(item => item.kind === 'team_message');
  assert.equal(items.length, 1);
  assert.equal(items[0].summary, '2 messages from Ada and Bo');
  addMessage(data, room.id, 'you', 'Answered', 'message');
  items = deriveAttentionItems({ state: { ...data, operations: [] } }).items.filter(item => item.kind === 'team_message');
  assert.equal(items.length, 0);
});

async function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-team-'));
  const store = new Store(path.join(root, 'state.json'));
  const room = newConversation(store.data, 'Team room');
  addMessage(store.data, room.id, 'you', 'Earlier host prompt', 'message', { mode: 'ask', requestOptions: { mode: 'ask', runtimeId: 'codex', model: '', effort: '', webSearch: false } });
  addMessage(store.data, room.id, 'local:codex', 'Earlier answer', 'message', { runtimeId: 'codex', runtimeName: 'Codex' });
  const other = newConversation(store.data, 'Private');
  const runs = [];
  const app = createApp({
    store, env: {}, accessToken: 'desk', teamInterfacesImpl: interfaces,
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => { runs.push(options); return { runtimeId: 'codex', content: 'Agent reply for the team' }; },
    ...options,
  });
  await new Promise(resolve => app.listen(0, address, resolve));
  t.after(async () => { await new Promise(resolve => app.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://${address}:${app.address().port}`;
  const desktop = async (route, method = 'GET', body) => {
    const response = await fetch(base + route, { method, headers: { 'x-convoke-token': 'desk', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { store, room, other, runs, app, desktop };
}

function member(origin, token) {
  const headers = { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  return {
    get: route => fetch(origin + route, { headers: token ? { Authorization: `Bearer ${token}` } : {} }),
    post: (route, body, extra = {}) => fetch(origin + route, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) }),
  };
}

async function waitFor(check, label) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for ${label}`);
}

test('only the desktop manages team sharing, and plain HTTP needs consent', async t => {
  const web = await fixture(t, { accessToken: undefined });
  assert.equal((await web.desktop('/api/team')).status, 403);
  const { desktop } = await fixture(t);
  assert.equal((await desktop('/api/team')).body.active, false);
  assert.deepEqual((await desktop('/api/team')).body.addresses, [address]);
  assert.match((await desktop('/api/team/start', 'POST', { address })).body.error, /Confirm unencrypted sharing/);
  assert.match((await desktop('/api/team/start', 'POST', { address: '10.9.9.9', allowPlaintext: true })).body.error, /private IPv4/);
  assert.equal((await desktop('/api/team/invites', 'POST', { name: 'Ada', role: 'member' })).status, 409);
});

test('members join with an invite, see only shared rooms, post under their name, cannot start agents over HTTP, and can be removed', async t => {
  const { store, room, other, runs, desktop } = await fixture(t);
  const started = await desktop('/api/team/start', 'POST', { address, allowPlaintext: true });
  assert.equal(started.status, 200, started.body.error);
  const origin = new URL(started.body.url).origin;
  assert.equal(store.data.team.sharing.address, address, 'sharing restarts with Convoke');

  // The page and its assets are served with a strict policy.
  const page = await fetch(origin + '/team');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/);

  const invite = await desktop('/api/team/invites', 'POST', { name: 'Ada', role: 'member' });
  const code = new URLSearchParams(new URL(invite.body.link).hash.slice(1)).get('invite');
  assert.deepEqual(invite.body.team.invites.map(item => item.name), ['Ada']);
  const anon = member(origin);
  assert.equal((await anon.post('/team/join', { code }, { Origin: 'http://evil.example' })).status, 403, 'cross-site joins are refused');
  assert.equal((await anon.get('/team/state')).status, 401);
  const joined = await (await anon.post('/team/join', { code, name: 'Ada Lovelace' })).json();
  assert.equal(joined.member.name, 'Ada Lovelace');
  assert.equal((await anon.post('/team/join', { code })).status, 401, 'the invite is used up');
  const ada = member(origin, joined.token);

  let state = await (await ada.get('/team/state')).json();
  assert.deepEqual(state.rooms, [], 'nothing is shared yet');
  assert.equal((await ada.get(`/team/state?room=${other.id}`)).status, 404);

  assert.equal((await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'bogus' })).status, 400);
  assert.equal((await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'read' })).status, 200);
  state = await (await ada.get(`/team/state?room=${room.id}`)).json();
  assert.deepEqual(state.rooms.map(item => item.title), ['Team room']);
  assert.deepEqual(state.room.messages.map(message => [message.author.kind, message.text]), [['host', 'Earlier host prompt'], ['agent', 'Earlier answer']]);
  assert.equal((await ada.get(`/team/state?room=${other.id}`)).status, 404, 'unshared rooms stay private');
  assert.equal((await ada.post('/team/messages', { roomId: room.id, body: 'hi' })).status, 403, 'read-only rooms refuse posts');

  // Live updates reach a connected member.
  const events = await fetch(`${origin}/team/events?room=${room.id}`, { headers: { Authorization: `Bearer ${joined.token}` } });
  const reader = events.body.getReader();
  const frames = [];
  const decoder = new TextDecoder();
  void (async () => { for (;;) { const { done, value } = await reader.read().catch(() => ({ done: true })); if (done) break; frames.push(decoder.decode(value)); } })();
  await waitFor(async () => (await desktop('/api/team')).body.members[0]?.online === true, 'presence');

  await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'chat' });
  assert.equal((await ada.post('/team/messages', { roomId: room.id, body: 'Can we ship Friday?' })).status, 202);
  const note = store.data.messages.findLast(message => message.conversationId === room.id);
  assert.deepEqual([note.senderId, note.member.name, note.teamNote, note.requestOptions], ['you', 'Ada Lovelace', true, undefined]);
  assert.equal(runs.length, 0, 'a post to people does not start agents');
  assert.equal((await ada.post('/team/messages', { roomId: room.id, body: 'agents?', ask: true })).status, 403, 'asking agents needs agents access');
  await waitFor(() => frames.join('').includes('Can we ship Friday?'), 'the live snapshot');

  // Over plain HTTP, members never start agents, even in a room that allows it.
  await desktop('/api/team/agent-use', 'PUT', { allowed: true });
  assert.equal((await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'agents' })).status, 200);
  const refused = await ada.post('/team/messages', { roomId: room.id, body: 'Summarize the plan', ask: true });
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /needs HTTPS/);
  assert.equal(runs.length, 0);
  assert.equal((await (await ada.get(`/team/state?room=${room.id}`)).json()).room.canAsk, false);

  // Viewers read only.
  await desktop(`/api/team/members/${joined.member.id}`, 'PUT', { role: 'viewer' });
  assert.equal((await ada.post('/team/messages', { roomId: room.id, body: 'still here?' })).status, 403);

  // Removing a member signs them out everywhere.
  await desktop(`/api/team/members/${joined.member.id}`, 'DELETE');
  await waitFor(() => frames.join('').includes('event: revoked'), 'the revoked event');
  assert.equal((await ada.get('/team/state')).status, 401);
  assert.equal(store.data.messages.filter(message => message.member).length, 1, 'their messages stay');

  await desktop('/api/team/stop', 'POST');
  assert.equal(store.data.team.sharing, undefined);
  await assert.rejects(fetch(origin + '/team'));
});

test('members cannot ask agents until the host confirms its provider accounts allow shared use', async t => {
  const { store, room, runs, desktop } = await fixture(t);
  assert.equal((await desktop('/api/team')).body.sharedAgentUse, false, 'personal plans are owner-only by default');
  const refusedRoom = await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'agents' });
  assert.equal(refusedRoom.status, 409);
  assert.match(refusedRoom.body.error, /provider accounts allow requests from other people/);
  assert.equal(room.team, undefined);
  assert.equal((await desktop('/api/team/agent-use', 'PUT', { allowed: 'yes' })).status, 400);
  assert.equal(sharedAgentUse(store.data), false);

  const confirmed = await desktop('/api/team/agent-use', 'PUT', { allowed: true });
  assert.equal(confirmed.body.sharedAgentUse, true);
  assert.ok(Date.parse(store.data.team.sharedAgentUse.confirmedAt));
  assert.equal((await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'agents' })).status, 200);

  // Withdrawing the confirmation blocks members at once, even in a room that still allows agents.
  assert.equal((await desktop('/api/team/agent-use', 'PUT', { allowed: false })).body.sharedAgentUse, false);
  assert.equal(room.team.access, 'agents');
  const started = await desktop('/api/team/start', 'POST', { address, allowPlaintext: true });
  const origin = new URL(started.body.url).origin;
  const invite = await desktop('/api/team/invites', 'POST', { name: 'Ada', role: 'member' });
  const code = new URLSearchParams(new URL(invite.body.link).hash.slice(1)).get('invite');
  const joined = await (await member(origin).post('/team/join', { code })).json();
  const ada = member(origin, joined.token);
  const refused = await ada.post('/team/messages', { roomId: room.id, body: 'Summarize the plan', ask: true });
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /host has not allowed team members to ask agents/);
  const snapshot = (await (await ada.get(`/team/state?room=${room.id}`)).json()).room;
  assert.equal(snapshot.canAsk, false);
  assert.match(snapshot.askBlocked, /host has not allowed/);
  assert.equal(runs.length, 0);
  await desktop('/api/team/stop', 'POST');
});

// A throwaway self-signed certificate for 127.0.0.1, when OpenSSL is installed.
function selfSignedCert(dir) {
  const candidates = ['openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe'];
  for (const command of candidates) {
    try {
      execFileSync(command, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
        '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
      return { cert: path.join(dir, 'cert.pem'), key: path.join(dir, 'key.pem') };
    } catch { /* try the next one */ }
  }
  return null;
}
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-team-cert-'));
const certificate = selfSignedCert(certDir);
process.on('exit', () => fs.rmSync(certDir, { recursive: true, force: true }));

function httpsJson(url, { method = 'GET', body, token, origin, ca }) {
  return new Promise((resolve, reject) => {
    const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const req = https.request(url, { method, headers, ca }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

test('over HTTPS, members ask the room\'s agents, who see who asked', { skip: !certificate && 'OpenSSL is not installed' }, async t => {
  const { store, room, runs, desktop } = await fixture(t, { env: { CONVOKE_TEAM_TLS_CERT: certificate.cert, CONVOKE_TEAM_TLS_KEY: certificate.key } });
  const started = await desktop('/api/team/start', 'POST', { address });
  assert.equal(started.status, 200, started.body.error);
  assert.equal(started.body.tls, true);
  const origin = new URL(started.body.url).origin;
  assert.match(origin, /^https:/);
  const ca = fs.readFileSync(certificate.cert);
  const invite = await desktop('/api/team/invites', 'POST', { name: 'Grace', role: 'member' });
  const code = new URLSearchParams(new URL(invite.body.link).hash.slice(1)).get('invite');
  const { body: joined } = await httpsJson(`${origin}/team/join`, { method: 'POST', body: { code }, origin, ca });
  const as = (route, body) => httpsJson(origin + route, { method: body ? 'POST' : 'GET', body, token: joined.token, origin, ca });

  await desktop('/api/team/agent-use', 'PUT', { allowed: true });
  await desktop(`/api/conversations/${room.id}/team`, 'PUT', { access: 'agents' });
  assert.equal((await as(`/team/state?room=${room.id}`)).body.room.canAsk, true);
  assert.equal((await as('/team/messages', { roomId: room.id, body: 'Context for everyone' })).status, 202);
  assert.equal((await as('/team/messages', { roomId: room.id, body: 'Summarize the plan', ask: true })).status, 202);
  await waitFor(() => store.data.messages.some(message => message.conversationId === room.id && message.body === 'Agent reply for the team'), 'the agent reply');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].runtime.id, 'codex', 'the room keeps the agent the host last asked');
  const prompt = runs[0].messages.map(message => message.content).join('\n');
  assert.match(prompt, /Grace \(teammate\): Summarize the plan/);
  assert.match(prompt, /Grace \(teammate\): Context for everyone/);
  const state = (await as(`/team/state?room=${room.id}`)).body;
  assert.deepEqual(state.room.messages.slice(-2).map(message => [message.author.kind, message.text, message.asked || false]), [['member', 'Summarize the plan', true], ['agent', 'Agent reply for the team', false]]);
  const asked = store.data.messages.find(message => message.body === 'Summarize the plan');
  assert.equal(asked.teamNote, undefined, 'a request to agents is a normal prompt for the host');
  await desktop('/api/team/stop', 'POST');
});
