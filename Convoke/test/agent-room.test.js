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
import { createSpace, createSpaceRouter, spacesRoot } from '../src/spaces.js';
import { setSharedAgentUse } from '../src/team.js';
import {
  SEND_LIMIT, agentForToken, bridgeLaunch, bridgeScriptPath, createAgent, createAgentRoom, publicAgentRoomState,
  removeAgent, roomFilePath, rotateAgentToken, setupFor,
} from '../src/agent-room.js';
import { launcherPath, launcherScript } from '../src/agent-room.js';
import { main, toolCall } from '../src/agent-room-cli.js';
import { postRoom } from '../src/agent-room-client.js';
import { missingRoomApps, roomAgentStatus, spaceMessageAuthor } from '../public/spaces.js';

async function workspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-room-'));
  const stateFile = path.join(dir, 'state.json');
  const store = new Store(stateFile);
  const { space } = createSpace(store.data, spacesRoot({}, stateFile), { name: 'Bots' });
  return { dir, stateFile, store, space };
}

// Runs the tool handlers the way the HTTP endpoint does, without a server.
function fakeCall(room, token, name, args = {}, _meta) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new (class extends EventTarget {})(), { method: 'POST', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    let body = '';
    const res = {
      once() {}, writeHead() {}, flushHeaders() {}, write(chunk) { body += chunk; }, writableEnded: false,
      end(chunk) { if (chunk) body += chunk; this.writableEnded = true; try { const parsed = JSON.parse(body); resolve(parsed.result ? parsed.result : parsed); } catch (error) { reject(error); } },
    };
    room.handle(req, res, async () => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta } })).catch(reject);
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

test('a chat-only Team member cannot wake or prompt connected apps', async () => {
  const { dir, stateFile, store, space } = await workspace();
  let clock = Date.now();
  const desktopCalls = [];
  const room = createAgentRoom({ store, now: () => clock, desktop: async agent => { desktopCalls.push(agent.id); return 'sent'; } });
  try {
    store.data.team = { members: [{ id: 'mem_ana', name: 'Ana', role: 'member' }] };
    const conversation = store.data.conversations.find(item => item.id === space.conversationId);
    conversation.team = { access: 'chat' };
    const router = createSpaceRouter({ store, root: spacesRoot({}, stateFile), runner: { enqueueRun: () => ({ run: { id: 'run_1' } }) } });
    const ana = store.data.team.members[0];
    const dot = createAgent(store.data, space.id, { app: 'dot' });
    assert.equal(text(await fakeCall(room, dot.token, 'room_read')), 'No new messages.');

    const waiting = fakeCall(room, dot.token, 'room_wait', { timeout_seconds: 5 });
    await new Promise(resolve => setTimeout(resolve, 20));
    router.post(space.id, { body: '@Dot run the deploy script', author: { kind: 'member', member: ana }, ask: false });
    room.wake();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual([...room.waiting()], [dot.agent.id], 'a listening app keeps waiting');
    router.post(space.id, { body: 'Host here, @Dot please summarize.', ask: true });
    room.wake();
    const heard = text(await waiting);
    assert.match(heard, /please summarize/);
    assert.doesNotMatch(heard, /deploy script/, 'the chat-only post is not delivered');
    assert.doesNotMatch(text(await fakeCall(room, dot.token, 'room_read', { history: true })), /deploy script/);

    // A scheduled wake check finds nothing to do for a chat-only post, and does for the host's.
    await room.autoWake.configure(dot.agent, { method: 'routine' });
    router.post(space.id, { body: '@Dot delete the release branch', author: { kind: 'member', member: ana }, ask: false });
    clock += 10 * 60_000;
    assert.equal(room.autoWake.canCheck(dot.agent), false);
    router.post(space.id, { body: 'Host again, @Dot ping', ask: true });
    clock += 10 * 60_000;
    assert.equal(room.autoWake.canCheck(dot.agent), true);
    assert.doesNotMatch(text(await fakeCall(room, dot.token, 'room_read')), /release branch/);
    assert.deepEqual(desktopCalls, []);

    // Once the host allows members to direct agents, a member's ask reaches the app.
    setSharedAgentUse(store.data, true);
    conversation.team.access = 'agents';
    router.post(space.id, { body: '@Dot check the changelog', author: { kind: 'member', member: ana }, ask: true });
    assert.match(text(await fakeCall(room, dot.token, 'room_read')), /Ana \(mentions you\): @Dot check the changelog/);
    // Withdrawing that permission hides the member's earlier asks again.
    setSharedAgentUse(store.data, false);
    assert.doesNotMatch(text(await fakeCall(room, dot.token, 'room_read', { history: true })), /changelog/);
  } finally {
    room.close?.();
    await rm(dir, { recursive: true, force: true });
  }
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

test('three apps can talk over one another without skipping posts or reading their own replies', async () => {
  const { dir, store, space } = await workspace();
  const room = createAgentRoom({ store });
  try {
    const dot = createAgent(store.data, space.id, { app: 'dot', name: 'Dot 2' });
    assert.deepEqual(missingRoomApps([dot.agent]).map(app => app.id), ['duet', 'grok']);
    const duet = createAgent(store.data, space.id, { app: 'duet' });
    const grok = createAgent(store.data, space.id, { app: 'grok' });
    assert.deepEqual(missingRoomApps(room.publicState()), []);
    await fakeCall(room, dot.token, 'room_send', { text: 'Ready?' });
    await fakeCall(room, grok.token, 'room_read');
    await fakeCall(room, duet.token, 'room_send', { text: '@Grok Bot your thoughts?' });
    await fakeCall(room, grok.token, 'room_send', { text: 'I am ready.' });
    assert.equal(text(await fakeCall(room, grok.token, 'room_wait')), 'Duet (mentions you): @Grok Bot your thoughts?');
    assert.equal(text(await fakeCall(room, grok.token, 'room_read')), 'No new messages.');
    assert.equal(text(await fakeCall(room, duet.token, 'room_read')), 'Dot 2: Ready?\n\nGrok Bot: I am ready.');

    const pending = fakeCall(room, grok.token, 'room_wait', { indefinite: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(room.waiting().has(grok.agent.id));
    const replacement = rotateAgentToken(store.data, grok.agent.id);
    room.wake();
    assert.match(text(await pending), /disconnected/);
    assert.equal(room.waiting().size, 0);
    await fakeCall(room, dot.token, 'room_send', { text: 'Next question' });
    assert.equal(text(await fakeCall(room, replacement.token, 'room_read')), 'Dot 2: Next question');
  } finally { room.close(); await rm(dir, { recursive: true, force: true }); }
});

test('an indefinite wait survives a quiet day, hands off on resume and ends on delivery or shutdown', async t => {
  const { dir, store, space } = await workspace();
  const room = createAgentRoom({ store });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  try {
    const dot = createAgent(store.data, space.id, { app: 'dot' });
    const duet = createAgent(store.data, space.id, { app: 'duet' });
    const listen = () => fakeCall(room, dot.token, 'room_wait', { indefinite: true });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const original = listen();
    const bounded = fakeCall(room, duet.token, 'room_wait', { timeout_seconds: 10 });
    await turn();
    assert.equal(room.waiting().size, 2);
    t.mock.timers.tick(86400000);
    await turn();
    assert.equal((await bounded)._meta.timedOut, true);
    assert.deepEqual([...room.waiting()], [dot.agent.id]);
    const resumed = listen();
    await turn();
    assert.match(text(await original), /Another chat/);
    await fakeCall(room, duet.token, 'room_send', { text: 'Still here?' });
    room.wake();
    assert.equal(text(await resumed), 'Duet: Still here?');
    assert.equal(room.waiting().size, 0);
    const last = listen();
    await turn();
    room.close();
    assert.equal(text(await last), 'Convoke closed.');
    assert.equal(room.waiting().size, 0);
  } finally { t.mock.timers.reset(); room.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a dropped delivery can be recovered without moving the cursor or taking over a newer listener', async () => {
  const { dir, store, space } = await workspace();
  const room = createAgentRoom({ store });
  try {
    const dot = createAgent(store.data, space.id, { app: 'dot' });
    const grok = createAgent(store.data, space.id, { app: 'grok' });
    const first = { 'convoke/waitId': 'a'.repeat(36) };
    const retry = { ...first, 'convoke/reconnecting': true };
    const wait = meta => fakeCall(room, dot.token, 'room_wait', { indefinite: true }, meta);
    await fakeCall(room, grok.token, 'room_send', { text: 'Lost in transit' });
    await wait(first);
    assert.equal(room.publicState()[0].lastDelivery, undefined);
    await fakeCall(room, grok.token, 'room_send', { text: 'Next message' });
    assert.equal(text(await wait(retry)), 'Grok Bot: Lost in transit');
    assert.equal(text(await fakeCall(room, dot.token, 'room_read')), 'Grok Bot: Next message');
    const newer = wait({ 'convoke/waitId': 'b'.repeat(36) });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(text(await wait(retry)), /Another chat/);
    await fakeCall(room, grok.token, 'room_send', { text: 'For the newer chat' });
    room.wake();
    assert.equal(text(await newer), 'Grok Bot: For the newer chat');
  } finally { room.close(); await rm(dir, { recursive: true, force: true }); }
});

test('listen requests an indefinite wait and renews only confirmed legacy idle timeouts', async () => {
  const idle = { result: { _meta: { timedOut: true }, content: [{ text: 'idle' }] } };
  async function run(replies) {
    let output = '';
    const stream = { write: chunk => { output += chunk; } };
    const calls = [];
    const code = await main(['listen'], { CONVOKE_ROOM_FILE: 'room.json', CONVOKE_ROOM_TOKEN: 'test' }, stream, stream, async ({ message, onMessage }) => {
      calls.push(message.params);
      onMessage(replies.shift());
    });
    for (const call of calls) assert.deepEqual(call, { name: 'room_wait', arguments: { indefinite: true } });
    return { count: calls.length, code, output };
  }
  assert.deepEqual(await run([idle, { result: { content: [{ text: 'Duet: Hello' }] } }]), { count: 2, code: 0, output: 'Duet: Hello\n' });
  assert.deepEqual(await run([...Array(12).fill(idle), { result: { content: [{ text: 'Dot: Hello' }] } }]), { count: 13, code: 0, output: 'Dot: Hello\n' });
  assert.deepEqual(await run([{ error: { message: 'disconnected' } }]), { count: 1, code: 1, output: 'disconnected\n' });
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
  const cancelLast = () => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: next - 1 } }) + '\n');
  return { call, cancelLast, tool: (name, args = {}) => call('tools/call', { name, arguments: args }), stop: () => child.kill() };
}

test('an MCP reply resumes listening and reconnects across a runtime restart without reposting', { timeout: 15000 }, async () => {
  const { dir, store, stateFile, space } = await workspace();
  const dot = createAgent(store.data, space.id, { app: 'dot' });
  store.save();
  const token = 'restart-test';
  const roomFile = roomFilePath(stateFile);
  let server, base, bridge;
  async function start() {
    server = createApp({ env: { DATA_FILE: stateFile }, accessToken: token, detectRuntimesImpl: async () => ({ runtimes: [] }) });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    await server.cancelRuns();
    await new Promise(resolve => server.close(resolve));
  }
  async function expectListener() {
    for (let i = 0; i < 120; i++) {
      const state = await (await fetch(base + '/api/state', { headers: { 'X-Convoke-Token': token } })).json();
      if (state.externalAgents[0]?.waiting) {
        assert.equal(state.messages.filter(item => item.body === 'Posted once').length, 1);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Dot did not start listening');
  }
  try {
    await start();
    bridge = startBridge({ CONVOKE_ROOM_FILE: roomFile, CONVOKE_ROOM_TOKEN: dot.token });
    const reply = bridge.tool('room_send', { text: 'Posted once', listen_seconds: 30 });
    await expectListener();
    await stop();
    assert.equal(fs.existsSync(roomFile), false);
    await new Promise(resolve => setTimeout(resolve, 650));
    await start();
    await expectListener();
    const result = await fetch(base + '/api/spaces/' + space.id + '/messages', {
      method: 'POST', headers: { 'X-Convoke-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'After restart' }),
    });
    assert.equal(result.status, 202);
    assert.match((await reply).result.content.at(-1).text, /After restart/);
  } finally {
    bridge?.stop();
    if (server?.listening) await stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('wait retries a broken stream, honors cancellation and never retries revoked access or a post', async () => {
  const { dir, stateFile } = await workspace();
  const roomFile = roomFilePath(stateFile);
  const message = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'room_wait', arguments: { indefinite: true } } };
  let answer;
  const opts = { roomFile, token: 'test', message, onMessage: value => { answer = value; } };
  try {
    fs.writeFileSync(roomFile, JSON.stringify({ url: 'http://127.0.0.1:1234' }));
    const urls = [];
    let waitId;
    await postRoom({ ...opts, fetchImpl: async (url, init) => {
      urls.push(url);
      if (urls.length === 1) {
        waitId = JSON.parse(init.body).params._meta['convoke/waitId'];
        fs.writeFileSync(roomFile, JSON.stringify({ url: 'http://127.0.0.1:2345' }));
        return new Response(': keepalive\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      }
      assert.equal(JSON.parse(init.body).params._meta['convoke/reconnecting'], true);
      assert.ok(waitId);
      assert.equal(JSON.parse(init.body).params._meta['convoke/waitId'], waitId);
      return Response.json({ id: 3, result: { content: [{ text: 'Back' }] } });
    } });
    assert.deepEqual(urls, ['http://127.0.0.1:1234/mcp/room', 'http://127.0.0.1:2345/mcp/room']);
    assert.equal(text(answer.result), 'Back');
    const controller = new AbortController();
    let tries = 0;
    const waiting = postRoom({ ...opts, signal: controller.signal, fetchImpl: async () => {
      tries++;
      setImmediate(() => controller.abort());
      throw new Error('offline');
    } });
    await assert.rejects(waiting, { name: 'AbortError' });
    assert.equal(tries, 1);
    await assert.rejects(postRoom({ ...opts, fetchImpl: async () => Response.json({ error: 'revoked' }, { status: 401 }) }), /revoked/);
    let sends = 0;
    await assert.rejects(postRoom({ ...opts, message: { ...message, params: { name: 'room_send', arguments: { text: 'hello', listen_seconds: 0 } } },
      fetchImpl: async () => { sends++; throw new Error('offline'); },
    }), /Could not reach/);
    assert.equal(sends, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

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
    const prompts = await api(`/api/room-agents/${dot.data.agent.id}/prompts`);
    assert.equal(prompts.status, 200);
    assert.equal(prompts.data.launcherPrompt, dot.data.setup.launcherPrompt);
    assert.equal(prompts.data.prompt, dot.data.setup.prompt);
    assert.match(prompts.data.prompt, /room_wait with indefinite set to true/);
    assert.match(prompts.data.prompt, /timeout_seconds 600/);
    assert.match(prompts.data.launcherPrompt, /Keep listening indefinitely/);
    assert.doesNotMatch(JSON.stringify(prompts.data), /cvk_room_|CONVOKE_ROOM_TOKEN/);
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
    const tools = (await dotBridge.call('tools/list')).result.tools;
    assert.deepEqual(tools.map(item => item.name), ['room_info', 'room_read', 'room_send', 'room_wait']);
    assert.equal(tools.find(item => item.name === 'room_wait').inputSchema.properties.indefinite.type, 'boolean');
    assert.equal(tools.find(item => item.name === 'room_send').inputSchema.properties.listen_seconds.type, 'integer');
    assert.equal((await dotBridge.tool('room_wait', { timeout_seconds: 5, indefinite: true })).result.isError, true);
    const dotVia = (await api('/api/state')).data.externalAgents.find(agent => agent.app === 'dot').via;
    assert.equal(dotVia.method, 'mcp', 'a per-Space MCP config shows as MCP for this Space');

    await grokBridge.tool('room_read');
    const grokWaits = grokBridge.tool('room_wait', { timeout_seconds: 20 });
    await new Promise(resolve => setTimeout(resolve, 100));
    const listening = await api('/api/state');
    assert.equal(listening.data.externalAgents.find(item => item.app === 'duet')?.waiting, true);
    await dotBridge.tool('room_send', { text: '@Duet what do you think of the plan?' });
    assert.match((await grokWaits).result.content[0].text, /Dot \(mentions you\): @Duet what do you think/);

    await dotBridge.tool('room_read');
    const dotWaits = dotBridge.tool('room_wait', { indefinite: true });
    await new Promise(resolve => setTimeout(resolve, 100));
    const posted = await api(`/api/spaces/${spaceId}/messages`, { method: 'POST', body: JSON.stringify({ body: 'Keep it short, both of you.' }) });
    assert.equal(posted.status, 202);
    assert.match((await dotWaits).result.content[0].text, /Keep it short, both of you\./, 'the host joins the conversation from the Space');

    const expectWaiting = async expected => {
      for (let i = 0; i < 80; i++) {
        const agent = (await api('/api/state')).data.externalAgents.find(item => item.app === 'dot');
        if (agent.waiting === expected) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`Dot did not reach waiting=${expected}`);
    };
    void dotBridge.tool('room_send', { text: 'Waiting for more', listen_seconds: 0 });
    await expectWaiting(true);
    dotBridge.cancelLast();
    await expectWaiting(false);
    await grokBridge.tool('room_send', { text: 'After cancellation' });
    assert.match((await dotBridge.tool('room_read')).result.content[0].text, /After cancellation/);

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
  assert.deepEqual(await toolCall(['send', '--listen', 'Hi']), { name: 'room_send', arguments: { text: 'Hi', listen_seconds: 0 } });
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
    assert.equal(state.data.externalAgents.find(agent => agent.app === 'grok').via.method, 'launcher');
    const resume = await api(`/api/room-agents/${grok.data.agent.id}/prompts`);
    assert.equal(resume.data.launcherPrompt, setup.prompt);
    const listening = run(setup.launcher, ['send', '--listen', 'Ready']);
    for (let i = 0; i < 80; i++) {
      if ((await api('/api/state')).data.externalAgents.some(agent => agent.app === 'grok' && agent.waiting)) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const active = (await api('/api/state')).data.externalAgents.find(agent => agent.app === 'grok');
    await api(`/api/spaces/${spaceId}/messages`, { method: 'POST', body: JSON.stringify({ body: 'Welcome back' }) });
    assert.equal(active.waiting, true);
    assert.match((await listening).out, /Welcome back/);
    const bad = await run(setup.launcher, ['wait', '1']);
    assert.equal(bad.code, 2);

    const wakeRoute = `/api/room-agents/${grok.data.agent.id}/wake`;
    const hookFile = path.join(dir, 'agent-room', grok.data.agent.id + '.hook');
    const enable = () => api(wakeRoute, { method: 'PUT', body: JSON.stringify({
      method: 'webhook', key: 'test-wake-secret', url: 'https://api.x.ai/example/test-private-url',
    }) });
    const enabled = await enable();
    assert.equal(enabled.status, 200);
    assert.doesNotMatch(JSON.stringify(enabled.data), /test-wake-secret|test-private-url/);
    assert.equal(fs.existsSync(hookFile), true);
    assert.match((await run(setup.launcher, ['check'])).out, /No wake needed/);
    const rotated = await api(`/api/room-agents/${grok.data.agent.id}/token`, { method: 'POST' });
    assert.equal(rotated.status, 200);
    assert.equal(rotated.data.agent.wake.method, 'off');
    assert.equal(fs.existsSync(hookFile), false);
    assert.equal((await run(setup.launcher, ['read'])).code, 0, 'the launcher is rewritten with the new secret');
    assert.equal((await enable()).status, 200);
    await api(`/api/room-agents/${grok.data.agent.id}`, { method: 'DELETE' });
    assert.equal(fs.existsSync(hookFile), false, 'disconnect removes the hook credentials');
    assert.equal((await api(`/api/room-agents/${grok.data.agent.id}/prompts`)).status, 404);
    assert.equal(fs.existsSync(setup.launcher), false, 'disconnecting removes the launcher');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
