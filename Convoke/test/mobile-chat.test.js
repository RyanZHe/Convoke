import assert from 'node:assert/strict';
import test from 'node:test';
import { realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store, newConversation, addMessage } from '../src/core.js';
import { createMobileLan } from '../src/mobile-lan.js';
import { createApp } from '../src/server.js';

const address = '127.0.0.1';
const native = { id: 'claude', name: 'Claude', transport: 'native', enabled: true };
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-phone-chat-'));
  const store = new Store(path.join(root, 'state.json'));
  const room = newConversation(store.data, 'Shared');
  const app = createApp({
    store, env: {}, accessToken: 'desktop-test', detectRuntimesImpl: async () => ({ runtimes: [native] }),
    createMobileLanImpl: hooks => createMobileLan({ ...hooks, interfaces: () => [{ address, netmask: '255.255.255.255' }] }),
    ...options,
  });
  await new Promise(resolve => app.listen(0, address, resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const base = 'http://' + address + ':' + app.address().port;
  function desktop(route, body, token = 'desktop-test') {
    return fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-convoke-token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  const start = (allowPlaintext = true) => desktop('/api/mobile/start', { address, conversationId: room.id, allowPlaintext });
  return { store, room, desktop, start };
}

test('only the authenticated desktop can enable a native text chat for its phone', async t => {
  const web = await fixture(t, { accessToken: undefined });
  assert.equal((await web.start()).status, 403);
  const { store, room, desktop, start } = await fixture(t);
  assert.equal((await desktop('/api/mobile', undefined, '')).status, 403);
  const status = await (await desktop('/api/mobile')).json();
  assert.equal(status.active, false);
  assert.ok(Array.isArray(status.addresses));
  for (const key of ['project', 'remote', 'goal', 'research', 'loopSchedule', 'archivedAt']) {
    room[key] = {};
    assert.match((await (await start()).json()).error, /Choose an unarchived Ask chat/);
    delete room[key];
  }
  store.data.projectTasks.push({ conversationId: room.id });
  assert.match((await (await start()).json()).error, /linked task/);
  store.data.projectTasks.pop();
  addMessage(store.data, room.id, 'you', 'Group prompt', 'message', { mode: 'discuss' });
  assert.match((await (await start()).json()).error, /Ask chat/);
  const disabled = await fixture(t, { detectRuntimesImpl: async () => ({ runtimes: [{ ...native, transport: 'cli' }] }) });
  assert.match((await (await disabled.start()).json()).error, /Enable a native Claude or Cursor/);
});

test('a paired phone sees only selected text and starts an independent tool-free turn that survives disconnect', async t => {
  const began = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(() => finish.resolve());
  const { store, room, desktop, start } = await fixture(t, {
    providerAdapters: { claude: { async sendTurn(options) {
      options.onActivity({ entries: [{ kind: 'thinking', text: 'PRIVATE_THINKING' }, { kind: 'step', output: 'PRIVATE_TOOL_OUTPUT' }, { kind: 'text', text: 'Live answer' }] });
      began.resolve(options);
      await finish.promise;
      return { content: 'Final answer', model: 'stub' };
    } } },
  });
  const other = newConversation(store.data, 'Other');
  addMessage(store.data, other.id, 'you', 'PRIVATE_OTHER');
  addMessage(store.data, room.id, 'you', 'First prompt', 'message', { attachments: [{ name: 'PRIVATE_ATTACHMENT_NAME' }] });
  addMessage(store.data, room.id, 'system', 'PRIVATE_ERROR', 'error');
  assert.match((await (await start(false)).json()).error, /Confirm unencrypted sharing/);
  const share = await (await start()).json();
  assert.ok(share.active);
  assert.ok(Array.isArray(share.addresses));
  const url = new URL(share.pairingUrl);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const post = (route, body, session) => fetch(url.origin + route, {
    method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json', ...(session && { Authorization: 'Bearer ' + session }) },
    body: JSON.stringify(body),
  });
  const { sessionToken } = await (await post('/mobile/pair', { token })).json();
  const headers = { Authorization: 'Bearer ' + sessionToken };
  const state = () => fetch(url.origin + '/mobile/state', { headers }).then(response => response.json());
  const initial = await state();
  assert.deepEqual(Object.keys(initial).sort(), ['agentId', 'agents', 'busy', 'liveText', 'messages', 'title']);
  assert.deepEqual(initial.agents, [{ id: 'claude', name: 'Claude' }]);
  assert.equal(initial.agentId, 'claude');
  assert.deepEqual(initial.messages, [{ id: store.data.messages[1].id, role: 'user', text: 'First prompt', at: store.data.messages[1].createdAt }]);
  // Slash commands from this text-only client are literal prompts.
  assert.equal((await post('/mobile/messages', { body: '/goal discuss goals' }, sessionToken)).status, 202);
  const packet = await began.promise;
  assert.equal(packet.runtime.id, 'claude');
  assert.equal(packet.runtime.webSearch, false);
  assert.equal(packet.persistent, false);
  assert.equal(packet.project, null);
  assert.equal(packet.sessionId, undefined);
  for (const field of ['onApproval', 'subagents', 'todoMcp', 'images']) assert.equal(packet[field], undefined);
  assert.match(packet.prompt, /First prompt/);
  assert.match(packet.prompt, /\/goal discuss goals/);
  assert.doesNotMatch(packet.prompt, /PRIVATE/);
  const progress = await state();
  assert.equal(progress.busy, true);
  assert.equal(progress.liveText, 'Live answer');
  // Only a coarse status leaves the PC, never thinking or tool output.
  assert.equal(progress.live.status, 'writing');
  assert.equal(progress.live.agent, 'Claude');
  assert.equal(progress.live.since, store.data.messages.findLast(message => message.senderId === 'you').createdAt);
  assert.doesNotMatch(JSON.stringify(progress), /PRIVATE/);
  assert.equal((await post('/mobile/messages', { body: 'again' }, sessionToken)).status, 409);
  assert.equal(room.goal, undefined);
  const stopped = await (await desktop('/api/mobile/stop', {})).json();
  assert.equal(stopped.active, false);
  assert.ok(Array.isArray(stopped.addresses));
  finish.resolve();
  await t.waitFor(() => store.data.messages.some(message => message.body === 'Final answer'));
  assert.equal(store.data.messages.at(-1).conversationId, room.id);
});

test('stop during runtime discovery prevents a pending start from opening a listener', async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { start, desktop } = await fixture(t, { detectRuntimesImpl: async () => {
    entered.resolve();
    await release.promise;
    return { runtimes: [native] };
  } });
  const starting = start();
  await entered.promise;
  await desktop('/api/mobile/stop', {});
  release.resolve();
  assert.equal((await starting).status, 409);
  assert.equal((await (await desktop('/api/mobile')).json()).active, false);
});

test('SSE streams incremental reply text, survives reconnect, and revokes immediately when PC stops sharing', async t => {
  const step1 = Promise.withResolvers();
  const step2 = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(() => { step1.resolve(); step2.resolve(); finish.resolve(); });
  const { desktop, start } = await fixture(t, {
    providerAdapters: {
      claude: {
        async sendTurn(options) {
          options.onActivity({ entries: [{ kind: 'text', text: 'Part 1' }] });
          step1.resolve();
          await step2.promise;
          options.onActivity({ entries: [{ kind: 'text', text: 'Part 1 + Part 2' }] });
          await finish.promise;
          return { content: 'Part 1 + Part 2 done', model: 'stub' };
        },
      },
    },
  });
  for (const route of ['/phone-sharing.js', '/vendor/qrcode.mjs']) {
    const asset = await desktop(route);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-security-policy'), /script-src 'self'/);
  }
  const share = await (await start()).json();
  const url = new URL(share.pairingUrl);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const page = await fetch(url.origin + '/mobile');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  const mobileJs = await (await fetch(url.origin + '/mobile.js')).text();
  assert.match(mobileJs, /event: revoked/);
  // The phone page shares the desktop's Markdown, math and code renderer.
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /font-src 'self'/);
  assert.match(csp, /img-src 'self' data: https:/);
  assert.doesNotMatch(csp, /unsafe/);
  for (const route of ['/markdown.js', '/math.js', '/images.js', '/rich-content.js', '/message-features.js', '/inline-visuals.js', '/vendor/marked.js', '/vendor/purify.js', '/vendor/katex.js', '/vendor/highlight.js', '/vendor/katex/katex.min.css']) {
    const asset = await fetch(url.origin + route);
    assert.equal(asset.status, 200, route);
    await asset.arrayBuffer();
  }
  const font = await fetch(url.origin + '/vendor/katex/fonts/KaTeX_Main-Regular.woff2');
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  await font.arrayBuffer();
  assert.equal((await fetch(url.origin + '/app.js')).status, 401);
  const pairRes = await fetch(url.origin + '/mobile/pair', {
    method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const { sessionToken } = await pairRes.json();
  const headers = { Authorization: 'Bearer ' + sessionToken };

  async function openStream() {
    const res = await fetch(url.origin + '/mobile/events', { headers });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    let buffer = '';
    async function nextEvent() {
      while (true) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (boundary) {
          const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          const type = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
          const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
          return { type, data: data ? JSON.parse(data) : null };
        }
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += Buffer.from(value).toString('utf8');
      }
    }
    return { reader, nextEvent };
  }

  async function waitForSnapshot(stream, predicate) {
    while (true) {
      const event = await stream.nextEvent();
      assert.ok(event, 'expected snapshot before stream closed');
      if (event.type === 'snapshot' && predicate(event.data)) return event.data;
    }
  }

  const stream1 = await openStream();
  const initial = await waitForSnapshot(stream1, () => true);
  assert.equal(initial.busy, false);

  const sendRes = await fetch(url.origin + '/mobile/messages', {
    method: 'POST', headers: { ...headers, Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: 'Stream please' }),
  });
  assert.equal(sendRes.status, 202);
  await step1.promise;
  const firstChunk = await waitForSnapshot(stream1, snap => snap.busy && snap.liveText === 'Part 1');
  assert.equal(firstChunk.messages.at(-1).text, 'Stream please');

  // Simulate mobile disconnect + reconnect mid-stream.
  await stream1.reader.cancel();
  const stream2 = await openStream();
  const resumed = await waitForSnapshot(stream2, snap => snap.busy && snap.liveText === 'Part 1');
  assert.equal(resumed.messages.at(-1).text, 'Stream please');

  step2.resolve();
  await waitForSnapshot(stream2, snap => snap.busy && snap.liveText === 'Part 1 + Part 2');
  finish.resolve();
  const finalSnap = await waitForSnapshot(stream2, snap => !snap.busy && snap.messages.some(m => m.text === 'Part 1 + Part 2 done'));
  assert.equal(finalSnap.liveText, '');

  // Stopping sharing on PC immediately revokes the open stream.
  await desktop('/api/mobile/stop', {});
  const revoked = await stream2.nextEvent();
  assert.equal(revoked?.type, 'revoked');
  assert.equal(await stream2.nextEvent(), null);
});

test('multi-chat mode switches between chats and projects, starts new chats, and works over Tailscale Serve', async t => {
  let localPort = 0;
  let stoppedPort = null;
  const tailscaleImpl = {
    detect: async () => ({
      installed: true, running: true, httpsReady: true,
      dnsName: 'studio.tail1.ts.net', port: 8443,
      host: 'studio.tail1.ts.net:8443', origin: 'https://studio.tail1.ts.net:8443',
    }),
    startServe: async ({ localPort: port }) => {
      localPort = port;
      return { dnsName: 'studio.tail1.ts.net', port: 8443, host: 'studio.tail1.ts.net:8443', origin: 'https://studio.tail1.ts.net:8443' };
    },
    stopServe: async ({ httpsPort }) => { stoppedPort = httpsPort; },
  };
  const { store, room, desktop } = await fixture(t, {
    tailscaleImpl,
    providerAdapters: {
      claude: {
        async sendTurn(options) {
          options.onActivity({ entries: [{ kind: 'text', text: 'Streaming reply' }], changedFiles: [], truncated: false });
          return { content: 'Reply for ' + options.prompt.split('\n').at(-1), model: 'stub', sessionId: 'phone-session' };
        },
      },
    },
  });
  const second = newConversation(store.data, 'Second Ask');
  addMessage(store.data, room.id, 'you', 'Hello room 1');
  addMessage(store.data, second.id, 'you', 'Hello room 2');
  const projectRoom = newConversation(store.data, 'Secret Project');
  projectRoom.project = { path: '/repo', access: 'read' };
  const archivedRoom = newConversation(store.data, 'Old Chat');
  archivedRoom.archivedAt = new Date().toISOString();

  const statusBefore = await (await desktop('/api/mobile?refresh=1')).json();
  assert.equal(statusBefore.tailscale.httpsReady, true);
  assert.equal(statusBefore.tailscale.dnsName, 'studio.tail1.ts.net');

  const shareRes = await desktop('/api/mobile/start', {
    address: 'tailscale',
    transport: 'tailscale',
    mode: 'multi',
    conversationId: room.id,
  });
  assert.equal(shareRes.status, 200);
  const share = await shareRes.json();
  assert.equal(share.active, true);
  assert.equal(share.multi, true);
  assert.equal(share.transport, 'tailscale');
  assert.match(share.pairingUrl, /^https:\/\/studio\.tail1\.ts\.net:8443\/mobile#token=/);

  const localBase = `http://127.0.0.1:${localPort}`;
  const token = new URLSearchParams(new URL(share.pairingUrl).hash.slice(1)).get('token');
  const post = (route, body, session) => fetch(localBase + route, {
    method: 'POST',
    headers: {
      Origin: share.origin,
      'X-Forwarded-Host': 'studio.tail1.ts.net:8443',
      'Content-Type': 'application/json',
      ...(session ? { Authorization: 'Bearer ' + session } : {}),
    },
    body: JSON.stringify(body),
  });
  const { sessionToken } = await (await post('/mobile/pair', { token })).json();
  const auth = { Authorization: 'Bearer ' + sessionToken, 'X-Forwarded-Host': 'studio.tail1.ts.net:8443' };

  const initial = await (await fetch(localBase + '/mobile/state', { headers: auth })).json();
  assert.equal(initial.multi, true);
  assert.equal(initial.conversationId, room.id);
  // Over HTTPS, project chats are listed too, by folder name only.
  assert.deepEqual(initial.conversations.map(c => c.id).sort(), [room.id, second.id, projectRoom.id].sort());
  assert.equal(initial.conversations.find(c => c.id === projectRoom.id).project.name, 'repo');
  assert.equal(initial.messages[0].text, 'Hello room 1');

  // Switch to second eligible Ask chat.
  const switched = await (await fetch(`${localBase}/mobile/state?conversationId=${encodeURIComponent(second.id)}`, { headers: auth })).json();
  assert.equal(switched.conversationId, second.id);
  assert.equal(switched.title, 'Second Ask');
  assert.equal(switched.messages[0].text, 'Hello room 2');

  // The project chat opens; the archived chat never does and falls back to an eligible chat.
  const projectCheck = await (await fetch(`${localBase}/mobile/state?conversationId=${encodeURIComponent(projectRoom.id)}`, { headers: auth })).json();
  assert.equal(projectCheck.conversationId, projectRoom.id);
  assert.equal(projectCheck.project.name, 'repo');
  const hiddenCheck = await (await fetch(`${localBase}/mobile/state?conversationId=${encodeURIComponent(archivedRoom.id)}`, { headers: auth })).json();
  assert.notEqual(hiddenCheck.conversationId, archivedRoom.id);

  // Create a brand new Ask chat from the phone and send a message into it.
  const createdRes = await post('/mobile/conversations', {}, sessionToken);
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  assert.ok(created.conversationId);

  const sendRes = await post('/mobile/messages', { conversationId: created.conversationId, body: 'Fresh mobile question' }, sessionToken);
  assert.equal(sendRes.status, 202);
  const sendBody = await sendRes.json();
  assert.equal(sendBody.conversationId, created.conversationId);

  await t.waitFor(() => assert.ok(store.data.messages.some(m => m.conversationId === created.conversationId && m.senderId === 'local:claude')));
  const newChatSnap = await (await fetch(`${localBase}/mobile/state?conversationId=${encodeURIComponent(created.conversationId)}`, { headers: auth })).json();
  assert.equal(newChatSnap.messages.length, 2);
  assert.equal(newChatSnap.messages[0].text, 'Fresh mobile question');
  assert.match(newChatSnap.messages[1].text, /Fresh mobile question/);

  await desktop('/api/mobile/stop', {});
  assert.equal(stoppedPort, 8443);
});

test('over HTTPS the phone uses every agent, Compare, Synthesize, project chats and approvals', async t => {
  let localPort = 0;
  const served = { dnsName: 'studio.tail1.ts.net', port: 8443, host: 'studio.tail1.ts.net:8443', origin: 'https://studio.tail1.ts.net:8443' };
  const tailscaleImpl = {
    detect: async () => ({ installed: true, running: true, httpsReady: true, ...served }),
    startServe: async ({ localPort: port }) => { localPort = port; return served; },
    stopServe: async () => {},
  };
  const calls = [];
  const adapter = id => ({
    async sendTurn(options) {
      calls.push({ id, prompt: options.prompt, cwd: options.project?.path || null });
      if (options.prompt.includes('Run the tests') && options.onApproval) {
        const decision = await options.onApproval({ kind: 'tool', title: 'Run command', detail: 'npm test', options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] });
        return { content: `${id} ran the tests: ${decision}`, model: `${id}-model`, sessionId: `${id}-session` };
      }
      if (/Synthesize the available independent answers/.test(options.systemPrompt)) return { content: `${id} synthesis`, model: `${id}-model` };
      options.onActivity({ entries: [{ kind: 'text', text: `${id} is writing` }], changedFiles: [], truncated: false });
      return { content: `${id} answer`, model: `${id}-model`, sessionId: `${id}-session` };
    },
    // Synthesize picks each agent's best model from its catalog.
    listModels: async () => [{ id: id === 'cursor-agent' ? 'grok-4' : `${id}-best` }],
  });
  const codex = { id: 'codex', name: 'Codex', transport: 'native', enabled: true, executablePath: 'codex' };
  const cursor = { id: 'cursor-agent', name: 'Cursor', transport: 'native', enabled: true };
  const antigravity = { id: 'antigravity', name: 'Antigravity', transport: 'native', enabled: false, executablePath: 'agy' };
  const folder = realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'convoke-phone-project-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { store, room, desktop } = await fixture(t, {
    tailscaleImpl,
    detectRuntimesImpl: async () => ({ runtimes: [native, codex, cursor, antigravity] }),
    providerAdapters: { claude: adapter('claude'), codex: adapter('codex'), 'cursor-agent': adapter('cursor-agent') },
  });
  const projectRoom = newConversation(store.data, 'Fix the build');
  projectRoom.project = { path: folder, access: 'ask' };
  const goalRoom = newConversation(store.data, 'Goal chat');
  goalRoom.goal = { id: 'goal', status: 'paused', objective: 'x' };

  const share = await (await desktop('/api/mobile/start', { address: 'tailscale', transport: 'tailscale', mode: 'multi', conversationId: room.id })).json();
  assert.equal(share.full, true);
  const base = `http://127.0.0.1:${localPort}`;
  const forwarded = { 'X-Forwarded-Host': served.host };
  const token = new URLSearchParams(new URL(share.pairingUrl).hash.slice(1)).get('token');
  const pairing = await fetch(base + '/mobile/pair', { method: 'POST', headers: { ...forwarded, Origin: share.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  const { sessionToken } = await pairing.json();
  const auth = { ...forwarded, Authorization: 'Bearer ' + sessionToken };
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { ...auth, Origin: share.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const state = id => fetch(`${base}/mobile/state?conversationId=${encodeURIComponent(id)}`, { headers: auth }).then(response => response.json());
  const settled = async id => {
    let snap;
    await t.waitFor(async () => { snap = await state(id); assert.equal(snap.busy, false); });
    return snap;
  };

  // Every enabled agent is offered; the project chat is listed by name, never by path.
  const initial = await state(room.id);
  assert.deepEqual(initial.agents, [
    { id: 'codex', name: 'Codex', project: true },
    { id: 'claude', name: 'Claude', project: true },
    { id: 'cursor-agent', name: 'Cursor', project: true },
  ]);
  assert.deepEqual(initial.modes, ['ask', 'compare', 'fusion']);
  assert.equal(initial.full, true);
  const listed = initial.conversations.find(item => item.id === projectRoom.id);
  assert.equal(listed.project.name, path.basename(folder));
  assert.ok(!initial.conversations.some(item => item.id === goalRoom.id));
  assert.ok(!JSON.stringify(initial).includes(JSON.stringify(folder).slice(1, -1)));

  // Ask with an agent the tool-free mode never offered.
  assert.equal((await post('/mobile/messages', { conversationId: room.id, body: 'Hello Codex', mode: 'ask', runtimeId: 'codex' })).status, 202);
  let snap = await settled(room.id);
  assert.equal(snap.messages.at(-1).text, 'codex answer');
  assert.equal(snap.messages.at(-1).agentId, 'codex');
  assert.equal(snap.agentId, 'codex');

  // Compare: each answer joins its prompt's group, and the prompt can then be synthesized.
  assert.equal((await post('/mobile/messages', { conversationId: room.id, body: 'Compare this', mode: 'compare', compareRuntimeIds: ['claude', 'cursor-agent'] })).status, 202);
  snap = await settled(room.id);
  const comparePrompt = snap.messages.find(message => message.text === 'Compare this');
  assert.equal(comparePrompt.mode, 'compare');
  assert.equal(comparePrompt.synthesizable, true);
  const answers = snap.messages.filter(message => message.group === comparePrompt.id);
  assert.deepEqual(answers.map(message => message.agentId).sort(), ['claude', 'cursor-agent']);
  assert.deepEqual(snap.compareIds, ['claude', 'cursor-agent']);
  assert.equal(snap.mode, 'compare');
  assert.equal((await post('/mobile/synthesize', { conversationId: room.id, promptId: comparePrompt.id })).status, 202);
  snap = await settled(room.id);
  const synthesis = snap.messages.find(message => message.synthesis);
  assert.match(synthesis.text, /synthesis$/);
  assert.equal(synthesis.replyTo, comparePrompt.id);
  assert.equal(snap.messages.find(message => message.id === comparePrompt.id).synthesizable, undefined);
  assert.equal((await post('/mobile/synthesize', { conversationId: room.id, promptId: comparePrompt.id })).status, 409);

  // Synthesize from the composer runs every enabled agent, then one synthesis.
  assert.equal((await post('/mobile/messages', { conversationId: room.id, body: 'Synthesize this', mode: 'fusion' })).status, 202);
  snap = await settled(room.id);
  const fusionPrompt = snap.messages.find(message => message.text === 'Synthesize this');
  assert.equal(fusionPrompt.mode, 'fusion');
  assert.equal(snap.messages.filter(message => message.group === fusionPrompt.id).length, 3);
  assert.ok(snap.messages.some(message => message.synthesis && message.replyTo === fusionPrompt.id));

  // Requests the PC refuses explain why.
  const refused = await post('/mobile/messages', { conversationId: room.id, body: 'Hi', mode: 'compare', compareRuntimeIds: ['claude', 'antigravity'] });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /antigravity is not enabled/);
  assert.equal((await post('/mobile/messages', { conversationId: room.id, body: 'Hi', mode: 'discuss' })).status, 400);

  // A project chat runs in its folder and asks the phone for approval.
  assert.equal((await post('/mobile/messages', { conversationId: projectRoom.id, body: 'Run the tests', runtimeId: 'claude' })).status, 202);
  let approval;
  await t.waitFor(async () => {
    const live = await state(projectRoom.id);
    assert.equal(live.approvals.length, 1);
    approval = live.approvals[0];
  });
  assert.equal(approval.title, 'Run command');
  assert.deepEqual(approval.options, [{ optionId: 'allow', label: 'Allow once', kind: 'allow_once' }, { optionId: 'deny', label: 'Deny', kind: 'reject_once' }]);
  assert.equal((await post('/mobile/approval', { conversationId: projectRoom.id, id: approval.id, optionId: 'allow' })).status, 200);
  snap = await settled(projectRoom.id);
  assert.equal(snap.messages.at(-1).text, 'claude ran the tests: allow');
  assert.equal(calls.findLast(call => call.id === 'claude' && call.prompt.includes('Run the tests')).cwd, folder);
  assert.equal(snap.project.name, path.basename(folder));

  // New chats from the phone can open in a project.
  const created = await (await post('/mobile/conversations', { project: listed.project.key })).json();
  const createdRoom = store.data.conversations.find(item => item.id === created.conversationId);
  assert.equal(createdRoom.project.path, folder);
  assert.equal((await post('/mobile/conversations', { project: 'unknown' })).status, 404);

  // Plain HTTP sharing keeps the tool-free Ask chats.
  await desktop('/api/mobile/stop', {});
  const plain = await (await desktop('/api/mobile/start', { address, conversationId: room.id, allowPlaintext: true, mode: 'multi' })).json();
  assert.equal(plain.full, false);
  const url = new URL(plain.pairingUrl);
  const plainPair = await fetch(url.origin + '/mobile/pair', { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: new URLSearchParams(url.hash.slice(1)).get('token') }) });
  const plainHeaders = { Authorization: 'Bearer ' + (await plainPair.json()).sessionToken };
  const plainState = await (await fetch(url.origin + '/mobile/state', { headers: plainHeaders })).json();
  assert.equal(plainState.full, undefined);
  assert.ok(!plainState.conversations.some(item => item.id === projectRoom.id));
  assert.deepEqual(plainState.agents, [{ id: 'claude', name: 'Claude' }, { id: 'cursor-agent', name: 'Cursor' }]);
  const plainPost = (route, body) => fetch(url.origin + route, { method: 'POST', headers: { ...plainHeaders, Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await plainPost('/mobile/messages', { body: 'Hi', mode: 'compare' })).status, 400);
  assert.equal((await plainPost('/mobile/synthesize', { promptId: comparePrompt.id })).status, 403);
  await desktop('/api/mobile/stop', {});
});

test('a phone stops a reply, regenerates it with another agent and switches response versions', async t => {
  const cursor = { id: 'cursor-agent', name: 'Cursor', transport: 'native', enabled: true };
  const turns = [];
  const adapter = id => ({
    async sendTurn(options) {
      const index = turns.push({ id, prompt: options.prompt });
      options.onActivity({ entries: [{ kind: 'thinking', text: 'PRIVATE_THINKING' }, { kind: 'text', text: `Draft ${index}` }] });
      if (index === 1) {
        // The first reply waits until the phone presses Stop.
        await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
        return { content: 'unused' };
      }
      return { content: `Answer ${index} from ${id}`, model: `${id}-model` };
    },
  });
  const { store, room, start } = await fixture(t, {
    detectRuntimesImpl: async () => ({ runtimes: [native, cursor] }),
    providerAdapters: { claude: adapter('claude'), 'cursor-agent': adapter('cursor-agent') },
  });
  const share = await (await start()).json();
  const url = new URL(share.pairingUrl);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const pair = await fetch(url.origin + '/mobile/pair', { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  const { sessionToken } = await pair.json();
  const headers = { Authorization: 'Bearer ' + sessionToken };
  const post = (route, body) => fetch(url.origin + route, { method: 'POST', headers: { ...headers, Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const state = () => fetch(url.origin + '/mobile/state', { headers }).then(response => response.json());

  const initial = await state();
  assert.deepEqual(initial.agents, [{ id: 'claude', name: 'Claude' }, { id: 'cursor-agent', name: 'Cursor' }]);
  assert.equal(initial.agentId, 'claude');

  // Stop keeps the text that already streamed.
  assert.equal((await post('/mobile/messages', { body: 'Question' })).status, 202);
  await t.waitFor(async () => assert.equal((await state()).liveText, 'Draft 1'));
  const cancelled = await post('/mobile/cancel', {});
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).stopped, true);
  await t.waitFor(async () => {
    const snap = await state();
    assert.equal(snap.busy, false);
    assert.equal(snap.messages.at(-1).text, 'Draft 1');
  });
  const stopped = (await state()).messages.at(-1);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.agent, 'Claude');
  assert.equal((await post('/mobile/cancel', {})).status, 200);

  // Regenerating with another agent adds a response version without the stopped answer in its context.
  assert.equal((await post('/mobile/regenerate', { runtimeId: 'cursor-agent' })).status, 202);
  await t.waitFor(async () => {
    const snap = await state();
    assert.equal(snap.busy, false);
    assert.equal(snap.messages.at(-1).text, 'Answer 2 from cursor-agent');
  });
  const regenerated = await state();
  assert.equal(regenerated.messages.length, 2);
  const [prompt, answer] = regenerated.messages;
  assert.equal(prompt.text, 'Question');
  assert.equal(prompt.versions.index, 1);
  assert.equal(prompt.versions.ids.length, 2);
  assert.equal(answer.agent, 'Cursor');
  assert.equal(answer.model, 'cursor-agent-model');
  assert.equal(regenerated.agentId, 'cursor-agent');
  assert.equal(turns[1].id, 'cursor-agent');
  assert.match(turns[1].prompt, /Question/);
  assert.doesNotMatch(turns[1].prompt, /Draft 1/);
  assert.doesNotMatch(JSON.stringify(regenerated), /PRIVATE/);

  // The phone can switch back to the stopped answer.
  assert.equal((await post('/mobile/version', { originalId: prompt.versions.originalId, versionId: prompt.versions.ids[0] })).status, 200);
  const switched = await state();
  assert.equal(switched.messages[0].versions.index, 0);
  assert.equal(switched.messages.at(-1).text, 'Draft 1');
  assert.equal((await post('/mobile/version', { originalId: prompt.versions.originalId, versionId: 'missing' })).status, 404);
  assert.equal((await post('/mobile/regenerate', { extra: true })).status, 400);
  assert.equal((await post('/mobile/cancel', { conversationId: room.id })).status, 400);
  assert.equal(store.data.messages.filter(message => message.conversationId === room.id && message.senderId === 'you').length, 2);
});

test('the phone chat list carries previews and recent activity', async t => {
  const { store, room, desktop } = await fixture(t);
  addMessage(store.data, room.id, 'you', 'Plan the **launch** with `code` and [a link](https://example.com)').createdAt = '2026-01-01T10:00:00.000Z';
  const other = newConversation(store.data, 'Other chat');
  addMessage(store.data, other.id, 'you', '```js\nconsole.log(1)\n```\nAfter the code').createdAt = '2026-01-01T11:00:00.000Z';
  const table = newConversation(store.data, 'Table chat');
  addMessage(store.data, table.id, 'you', '| Size | Cost |\n| ---: | :--- |\n| 1 | 2 |\n\n- [x] Done item\n1. First').createdAt = '2026-01-01T09:00:00.000Z';
  const share = await (await desktop('/api/mobile/start', { address, conversationId: room.id, allowPlaintext: true, mode: 'multi' })).json();
  const url = new URL(share.pairingUrl);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const pair = await fetch(url.origin + '/mobile/pair', { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  const { sessionToken } = await pair.json();
  const snap = await (await fetch(url.origin + '/mobile/state', { headers: { Authorization: 'Bearer ' + sessionToken } })).json();
  const byId = Object.fromEntries(snap.conversations.map(entry => [entry.id, entry]));
  assert.equal(byId[room.id].preview, 'Plan the launch with code and a link');
  assert.equal(byId[other.id].preview, '[code] After the code');
  assert.equal(byId[table.id].preview, 'Size Cost 1 2 Done item First');
  assert.equal(byId[other.id].at, '2026-01-01T11:00:00.000Z');
  assert.deepEqual(snap.conversations.map(entry => entry.id), [other.id, room.id, table.id]);
});
