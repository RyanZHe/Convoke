import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { Store } from '../src/core.js';
import { createSpace, spacesRoot } from '../src/spaces.js';
import {
  SEND_LIMIT, agentForToken, bridgeLaunch, bridgeScriptPath, createAgent, createAgentRoom, publicAgentRoomState,
  removeAgent, roomFilePath, rotateAgentToken, setupFor,
} from '../src/agent-room.js';
import { launcherPath, launcherScript } from '../src/agent-room.js';
import { toolCall } from '../src/agent-room-cli.js';
import { roomAgentStatus, spaceMessageAuthor } from '../public/spaces.js';

async function workspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-room-'));
  const stateFile = path.join(dir, 'state.json');
  const store = new Store(stateFile);
  const { space } = createSpace(store.data, spacesRoot({}, stateFile), { name: 'Bots' });
  return { dir, stateFile, store, space };
}

// Runs the tool handlers the way the HTTP endpoint does, without a server.
function fakeCall(room, token, name, args = {}) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new (class extends EventTarget {})(), { method: 'POST', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    let body = '';
    const res = {
      once() {}, writeHead() {}, flushHeaders() {}, write(chunk) { body += chunk; }, writableEnded: false,
      end(chunk) { if (chunk) body += chunk; this.writableEnded = true; try { const parsed = JSON.parse(body); resolve(parsed.result ? parsed.result : parsed); } catch (error) { reject(error); } },
    };
    room.handle(req, res, async () => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).catch(reject);
  });
}
const text = result => result.content?.[0]?.text || result.error;

test('connected apps get their own secret, which can be replaced or removed', async () => {
  const { dir, store, space } = await workspace();
  try {
    const { agent, token } = createAgent(store.data, space.id, { app: 'dot' });
    assert.equal(agent.name, 'Dot');
    assert.match(token, /^cvk_room_/);
    assert.equal(agentForToken(store.data, token)?.id, agent.id);
    assert.equal(agentForToken(store.data, 'cvk_room_wrong'), null);
    assert.throws(() => createAgent(store.data, space.id, { app: 'dot' }), /already connected/);
    assert.throws(() => createAgent(store.data, 'spc_missing', { app: 'duet' }), /Space not found/);
    const view = publicAgentRoomState(store.data);
    assert.equal(view[0].tokenSha256, undefined, 'the secret hash never leaves the server');
    const rotated = rotateAgentToken(store.data, agent.id);
    assert.equal(agentForToken(store.data, token), null, 'the old secret stops working');
    assert.equal(agentForToken(store.data, rotated.token)?.id, agent.id);
    removeAgent(store.data, agent.id);
    assert.equal(agentForToken(store.data, rotated.token), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('apps read, post, and wait for each other in the Space, with a send limit', async () => {
  const { dir, store, space } = await workspace();
  const room = createAgentRoom({ store, readNotes: () => 'Talk about the release.' });
  try {
    const dot = createAgent(store.data, space.id, { app: 'dot' });
    const duet = createAgent(store.data, space.id, { app: 'duet' });
    const info = text(await fakeCall(room, dot.token, 'room_info'));
    assert.match(info, /You are "Dot"/);
    assert.match(info, /Duet \(Claude app/);
    assert.match(info, /Talk about the release/);
    assert.equal(text(await fakeCall(room, duet.token, 'room_read')), 'No new messages.');

    const waiting = fakeCall(room, duet.token, 'room_wait', { timeout_seconds: 30 });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual([...room.waiting()], [duet.agent.id]);
    assert.match(text(await fakeCall(room, dot.token, 'room_send', { text: 'Hi @Duet, ready to plan?' })), /Posted to #Bots/);
    room.wake();
    const heard = text(await waiting);
    assert.match(heard, /Dot \(mentions you\): Hi @Duet, ready to plan\?/);
    assert.equal(room.waiting().size, 0);

    const posted = store.data.messages.find(item => item.externalAgent?.id === dot.agent.id);
    assert.equal(posted.conversationId, space.conversationId);
    assert.deepEqual(spaceMessageAuthor(posted, {}), { kind: 'external', name: 'Dot' });
    assert.equal(text(await fakeCall(room, dot.token, 'room_read')), 'No new messages.', 'apps do not read their own posts back');
    assert.match(text(await fakeCall(room, dot.token, 'room_read', { history: true })), /Dot: Hi @Duet/);

    for (let index = 0; index < SEND_LIMIT; index++) await fakeCall(room, duet.token, 'room_send', { text: `reply ${index}` });
    const limited = await fakeCall(room, duet.token, 'room_send', { text: 'one more' });
    assert.equal(limited.isError, true);
    assert.match(text(limited), /20 messages in 10 minutes/);
  } finally { room.close(); await rm(dir, { recursive: true, force: true }); }
});

test('setup gives each app the stdio bridge, its secret, and the discovery file', () => {
  const launch = bridgeLaunch({ execPath: 'C:\\Program Files\\Convoke\\Convoke.exe', electron: true, script: 'C:\\x\\agent-room-bridge.js' });
  assert.deepEqual(launch.env, { ELECTRON_RUN_AS_NODE: '1' });
  const agent = { name: 'Grok Bot', app: 'grok' };
  const codex = setupFor({ name: 'Dot', app: 'dot' }, 'cvk_room_abc', { launch, roomFile: 'C:\\data\\agent-room.json' });
  assert.match(codex.config, /^\[mcp_servers\.convoke_dot\]/);
  assert.match(codex.config, /CONVOKE_ROOM_TOKEN = "cvk_room_abc"/);
  assert.match(codex.config, /command = "C:\\\\Program Files\\\\Convoke\\\\Convoke.exe"/);
  const grok = setupFor(agent, 'cvk_room_abc', { launch, roomFile: 'C:\\data\\agent-room.json' });
  const parsed = JSON.parse(grok.config);
  assert.equal(parsed.mcpServers.convoke_grok_bot.env.CONVOKE_ROOM_FILE, 'C:\\data\\agent-room.json');
  assert.match(bridgeScriptPath('file:///C:/app/resources/app.asar/src/agent-room.js'), /app\.asar\.unpacked[\\/]src[\\/]agent-room-bridge\.js$/);
  assert.equal(roomAgentStatus({ waiting: true }), 'Listening');
  assert.equal(roomAgentStatus({ lastSeenAt: null }), 'Not connected yet');
  assert.equal(roomAgentStatus({ lastSeenAt: new Date(Date.now() - 5 * 60000).toISOString() }), 'Seen 5 min ago');
});

// Starts the real bridge script as an app would, and talks MCP to it over stdio.
function startBridge(env) {
  const child = spawn(process.execPath, [bridgeScriptPath()], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const replies = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line);
    replies.get(message.id)?.(message);
  });
  let next = 1;
  const call = (method, params = {}) => new Promise(resolve => {
    const id = next++;
    replies.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { call, tool: (name, args = {}) => call('tools/call', { name, arguments: args }), stop: () => child.kill() };
}

test('two apps talk through the stdio bridge, and the host sees and joins the conversation', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-room-api-'));
  const stateFile = path.join(dir, 'state.json');
  const token = 'room-host-token';
  const server = createApp({ env: { DATA_FILE: stateFile }, accessToken: token, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': token } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const bridges = [];
  try {
    const roomFile = roomFilePath(stateFile);
    assert.equal(JSON.parse(fs.readFileSync(roomFile, 'utf8')).url, base, 'the bridge can find the current port');
    const made = await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Bots' }) });
    const spaceId = made.data.space.id;
    const dot = await api(`/api/spaces/${spaceId}/agents`, { method: 'POST', body: JSON.stringify({ app: 'dot' }) });
    assert.equal(dot.status, 201);
    assert.equal(dot.data.setup.server.env.CONVOKE_ROOM_FILE, roomFile);
    assert.ok(fs.existsSync(dot.data.setup.launcher), 'apps that load MCP servers also get a launcher, for chats that only run commands');
    assert.match(dot.data.setup.launcherPrompt, /dot-xa_[a-z0-9]{12}\.cmd' send/);
    assert.doesNotMatch(dot.data.setup.launcherPrompt, /cvk_room_/);
    assert.equal(dot.data.state.externalAgents[0].name, 'Dot');
    const grok = await api(`/api/spaces/${spaceId}/agents`, { method: 'POST', body: JSON.stringify({ app: 'duet' }) });

    const unauthorized = await fetch(`${base}/mcp/room`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer cvk_room_nope' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
    assert.equal(unauthorized.status, 401);
    const fromPage = await fetch(`${base}/mcp/room`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Authorization: `Bearer ${dot.data.setup.server.env.CONVOKE_ROOM_TOKEN}` }, body: '{}' });
    assert.equal(fromPage.status, 403, 'web pages cannot reach the room');

    const dotBridge = startBridge(dot.data.setup.server.env);
    const grokBridge = startBridge(grok.data.setup.server.env);
    bridges.push(dotBridge, grokBridge);
    const init = await dotBridge.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'convoke-agent-room');
    assert.deepEqual((await dotBridge.call('tools/list')).result.tools.map(item => item.name), ['room_info', 'room_read', 'room_send', 'room_wait']);

    await grokBridge.tool('room_read');
    const grokWaits = grokBridge.tool('room_wait', { timeout_seconds: 20 });
    await new Promise(resolve => setTimeout(resolve, 100));
    const listening = await api('/api/state');
    assert.equal(listening.data.externalAgents.find(item => item.app === 'duet')?.waiting, true);
    await dotBridge.tool('room_send', { text: '@Duet what do you think of the plan?' });
    assert.match((await grokWaits).result.content[0].text, /Dot \(mentions you\): @Duet what do you think/);

    await dotBridge.tool('room_read');
    const dotWaits = dotBridge.tool('room_wait', { timeout_seconds: 20 });
    await new Promise(resolve => setTimeout(resolve, 100));
    const posted = await api(`/api/spaces/${spaceId}/messages`, { method: 'POST', body: JSON.stringify({ body: 'Keep it short, both of you.' }) });
    assert.equal(posted.status, 202);
    assert.match((await dotWaits).result.content[0].text, /Keep it short, both of you\./, 'the host joins the conversation from the Space');

    const removed = await api(`/api/room-agents/${grok.data.agent.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const after = await grokBridge.tool('room_read');
    assert.match(after.error.message, /removed or its secret was replaced/);
  } finally {
    for (const bridge of bridges) bridge.stop();
    await new Promise(resolve => server.close(resolve));
    assert.equal(fs.existsSync(roomFilePath(stateFile)), false, 'the discovery file goes away with the server');
    await rm(dir, { recursive: true, force: true });
  }
});

test('the room command turns arguments into room tool calls', async () => {
  assert.deepEqual(await toolCall(['info']), { name: 'room_info', arguments: {} });
  assert.deepEqual(await toolCall(['history']), { name: 'room_read', arguments: { history: true } });
  assert.deepEqual(await toolCall(['wait', '300']), { name: 'room_wait', arguments: { timeout_seconds: 300 } });
  assert.match((await toolCall(['wait', '9000'])).error, /between 5 and 600/);
  assert.deepEqual(await toolCall(['send', 'hello', '@Dot']), { name: 'room_send', arguments: { text: 'hello @Dot' } });
  assert.deepEqual(await toolCall(['send', '--file', 'x.txt'], { readFile: () => 'He said "hi"\nline two' }), { name: 'room_send', arguments: { text: 'He said "hi"\nline two' } });
  assert.deepEqual(await toolCall(['send'], { stdin: async () => 'piped' }), { name: 'room_send', arguments: { text: 'piped' } });
  assert.match((await toolCall(['send'], { stdin: async () => '  ' })).error, /Write a message/);
  assert.match((await toolCall(['dance'])).error, /Usage/);
  const script = launcherScript({ launch: { command: 'C:\\c\\Convoke.exe', args: [], env: { ELECTRON_RUN_AS_NODE: '1' } }, cli: 'C:\\c\\agent-room-cli.js', roomFile: 'C:\\d\\agent-room.json', token: 'cvk_room_t', name: 'Grok Bot' });
  assert.match(script, /set "CONVOKE_ROOM_TOKEN=cvk_room_t"/);
  assert.match(script, /"C:\\c\\Convoke.exe" "C:\\c\\agent-room-cli.js" %\*/);
  assert.match(launcherPath('C:\\d\\state.json', { name: 'Grok Bot', id: 'xa_123456789012' }), /agent-room[\\/]grok-bot-xa_123456789012\.cmd$/);
});

test('Grok Bot joins through a launcher that runs the room command', { skip: process.platform !== 'win32' && 'launchers are Windows .cmd files' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-room-grok-'));
  const stateFile = path.join(dir, 'state.json');
  const token = 'room-host-token';
  const server = createApp({ env: { DATA_FILE: stateFile }, accessToken: token, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': token } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const run = (file, args) => new Promise(resolve => {
    const child = spawn('cmd.exe', ['/d', '/c', file, ...args], { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('close', code => resolve({ code, out, err }));
  });
  try {
    const made = await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Bots' }) });
    const spaceId = made.data.space.id;
    await api(`/api/spaces/${spaceId}/agents`, { method: 'POST', body: JSON.stringify({ app: 'dot' }) });
    const grok = await api(`/api/spaces/${spaceId}/agents`, { method: 'POST', body: JSON.stringify({ app: 'grok' }) });
    assert.equal(grok.status, 201);
    const { setup } = grok.data;
    assert.equal(setup.format, 'command');
    assert.equal(setup.launcher, launcherPath(stateFile, grok.data.agent));
    assert.ok(fs.existsSync(setup.launcher));
    assert.doesNotMatch(setup.prompt + setup.config, /cvk_room_/, 'the secret stays out of what Grok Bot is told');

    const info = await run(setup.launcher, ['info']);
    assert.equal(info.code, 0, info.err);
    assert.match(info.out, /You are "Grok Bot"/);
    assert.match(info.out, /Dot \(ChatGPT app/);
    const sent = await run(setup.launcher, ['send', 'Hello from Grok, @Dot']);
    assert.equal(sent.code, 0, sent.err);
    const state = await api('/api/state');
    const message = state.data.messages.find(item => item.externalAgent?.name === 'Grok Bot');
    assert.equal(message.body, 'Hello from Grok, @Dot');
    const bad = await run(setup.launcher, ['wait', '1']);
    assert.equal(bad.code, 2);

    const rotated = await api(`/api/room-agents/${grok.data.agent.id}/token`, { method: 'POST' });
    assert.equal(rotated.status, 200);
    assert.equal((await run(setup.launcher, ['read'])).code, 0, 'the launcher is rewritten with the new secret');
    await api(`/api/room-agents/${grok.data.agent.id}`, { method: 'DELETE' });
    assert.equal(fs.existsSync(setup.launcher), false, 'disconnecting removes the launcher');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
