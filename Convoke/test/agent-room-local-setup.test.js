import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { Store, addMessage } from '../src/core.js';
import { createSpace, spacesRoot } from '../src/spaces.js';
import { agentMentionNames, bridgeScriptPath, createAgent, createAgentRoom, roomFilePath } from '../src/agent-room.js';
import { listeningSummary, roomAgentConnection, roomAgentStatus, roomAgentUsesRemote, roomAgentWakeLabel } from '../public/spaces.js';
import {
  claudeDesktopConfigPath,
  codexConfigPath,
  installLocalRoomMcp,
  legacyConfigPathsForApp,
  publicLocalRoomMcp,
  stripTomlMcpServer,
  uninstallLocalRoomMcp,
} from '../src/agent-room-mcp-install.js';
import { installNetworkMcp, networkMcpInstalled, uninstallNetworkMcp } from '../src/agent-network-mcp-install.js';

test('Duet setup on Windows writes the config file the installed Claude build reads', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-claude-paths-'));
  try {
    const env = { LOCALAPPDATA: path.join(dir, 'Local'), APPDATA: path.join(dir, 'Roaming') };
    const roaming = path.join(env.APPDATA, 'Claude', 'claude_desktop_config.json');
    assert.equal(claudeDesktopConfigPath(env, 'win32', dir), roaming, 'classic installs keep using %APPDATA%\\Claude');
    assert.deepEqual(legacyConfigPathsForApp('duet', env, 'win32', dir), []);

    // Microsoft Store builds with a redirected copy read that copy.
    const packaged = path.join(env.LOCALAPPDATA, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json');
    fs.mkdirSync(path.dirname(packaged), { recursive: true });
    fs.writeFileSync(packaged, '{}');
    assert.equal(claudeDesktopConfigPath(env, 'win32', dir), packaged);

    // Current builds move their data to %LOCALAPPDATA%\Claude-Data\claude_<id>.
    const dataDir = path.join(env.LOCALAPPDATA, 'Claude-Data', 'claude_abc123');
    fs.mkdirSync(dataDir, { recursive: true });
    const current = path.join(dataDir, 'claude_desktop_config.json');
    fs.writeFileSync(current, JSON.stringify({ preferences: { keep: true } }));
    fs.mkdirSync(path.dirname(roaming), { recursive: true });
    const agentId = 'ag_00000000-0000-4000-8000-000000000001';
    fs.writeFileSync(roaming, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    assert.equal(claudeDesktopConfigPath(env, 'win32', dir), current);
    assert.deepEqual(legacyConfigPathsForApp('duet', env, 'win32', dir).sort(), [packaged, roaming].sort());
    assert.deepEqual(legacyConfigPathsForApp('dot', env, 'win32', dir), []);
    assert.deepEqual(legacyConfigPathsForApp('duet', { ...env, CONVOKE_CLAUDE_DESKTOP_CONFIG: current }, 'win32', dir), []);

    // An entry left in the old file is moved: written to the current file, removed from the old one.
    const legacyKey = installNetworkMcp({ app: 'duet', agentId, token: 'cvk_net_old', networkFile: 'n.json', launch: { command: 'node', args: [], env: {} }, env: { CONVOKE_CLAUDE_DESKTOP_CONFIG: roaming } }).key;
    assert.ok(JSON.parse(fs.readFileSync(roaming, 'utf8')).mcpServers[legacyKey]);
    const installed = installNetworkMcp({ app: 'duet', agentId, token: 'cvk_net_new', networkFile: 'n.json', launch: { command: 'node', args: [], env: {} }, env, platform: 'win32', home: dir });
    assert.equal(installed.configPath, current);
    const currentJson = JSON.parse(fs.readFileSync(current, 'utf8'));
    assert.equal(currentJson.mcpServers[legacyKey].env.CONVOKE_NETWORK_TOKEN, 'cvk_net_new');
    assert.deepEqual(currentJson.preferences, { keep: true }, "Claude's own settings are kept");
    const roamingJson = JSON.parse(fs.readFileSync(roaming, 'utf8'));
    assert.equal(roamingJson.mcpServers[legacyKey], undefined, 'the stale credential is removed from the old file');
    assert.ok(roamingJson.mcpServers.other, 'unrelated servers stay');
    assert.equal(networkMcpInstalled('duet', { agentId, env, platform: 'win32', home: dir }).installed, true);

    // Removal cleans every location.
    fs.writeFileSync(roaming, JSON.stringify({ mcpServers: { [legacyKey]: { command: 'node' } } }));
    assert.equal(uninstallNetworkMcp({ app: 'duet', agentId, env, platform: 'win32', home: dir }).removed, true);
    assert.equal(JSON.parse(fs.readFileSync(current, 'utf8')).mcpServers[legacyKey], undefined);
    assert.equal(JSON.parse(fs.readFileSync(roaming, 'utf8')).mcpServers[legacyKey], undefined);

    // The Agent Room entry follows the same rule.
    fs.writeFileSync(roaming, JSON.stringify({ mcpServers: { convoke_duet: { command: 'node' } } }));
    const data = {};
    installLocalRoomMcp(data, { apps: ['duet'], roomFile: path.join(dir, 'room.json'), launch: { command: 'node', args: [], env: {} }, env, platform: 'win32', home: dir });
    assert.ok(JSON.parse(fs.readFileSync(current, 'utf8')).mcpServers.convoke_duet);
    assert.equal(JSON.parse(fs.readFileSync(roaming, 'utf8')).mcpServers.convoke_duet, undefined);
    assert.equal(publicLocalRoomMcp(data, { env, platform: 'win32', home: dir }).duet.installed, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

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

test('one-click local MCP installer merges and removes Dot and Duet entries without clobbering existing config', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-mcp-install-'));
  try {
    const claudeFile = path.join(dir, 'Claude', 'claude_desktop_config.json');
    const codexFile = path.join(dir, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(claudeFile, JSON.stringify({
      globalShortcut: 'Ctrl+Space',
      mcpServers: { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } },
    }, null, 2));
    fs.writeFileSync(codexFile, [
      'model = "gpt-5"',
      '',
      '[mcp_servers.existing]',
      'command = "node"',
      'args = ["existing.js"]',
      '',
    ].join('\n'));

    const env = { CONVOKE_CLAUDE_DESKTOP_CONFIG: claudeFile, CONVOKE_CODEX_CONFIG: codexFile };
    assert.equal(claudeDesktopConfigPath(env), claudeFile);
    assert.equal(codexConfigPath(env), codexFile);

    const data = {};
    const roomFile = path.join(dir, 'agent-room.json');
    const before = publicLocalRoomMcp(data, { env });
    assert.equal(before.dot.installed, false);
    assert.equal(before.duet.installed, false);

    const installed = installLocalRoomMcp(data, {
      roomFile,
      env,
      launch: { command: '/app/Convoke', args: ['/app/agent-room-bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    });
    assert.equal(installed.status.dot.installed, true);
    assert.equal(installed.status.duet.installed, true);
    assert.ok(fs.existsSync(`${claudeFile}.bak`));
    assert.ok(fs.existsSync(`${codexFile}.bak`));

    const claudeParsed = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
    assert.equal(claudeParsed.globalShortcut, 'Ctrl+Space');
    assert.ok(claudeParsed.mcpServers.github);
    assert.equal(claudeParsed.mcpServers.convoke_duet.command, '/app/Convoke');
    assert.match(claudeParsed.mcpServers.convoke_duet.env.CONVOKE_ROOM_TOKEN, /^cvk_local_/);

    const codexText = fs.readFileSync(codexFile, 'utf8');
    assert.match(codexText, /model = "gpt-5"/);
    assert.match(codexText, /\[mcp_servers\.existing\]/);
    assert.match(codexText, /\[mcp_servers\.convoke_dot\]/);
    assert.match(codexText, /\[mcp_servers\.convoke_dot\.env\]/);
    assert.doesNotMatch(JSON.stringify(publicLocalRoomMcp(data, { env })), /cvk_local_|tokenSha256/);

    // Reinstalling replaces the Convoke block cleanly without duplicating sections.
    installLocalRoomMcp(data, {
      apps: ['dot'],
      roomFile,
      env,
      launch: { command: '/app/Convoke2', args: ['/app/bridge.js'], env: {} },
    });
    const updatedCodex = fs.readFileSync(codexFile, 'utf8');
    assert.equal((updatedCodex.match(/\[mcp_servers\.convoke_dot\]/g) || []).length, 1);
    assert.match(updatedCodex, /command = "\/app\/Convoke2"/);

    // Removing leaves all user settings and other MCP servers untouched.
    const removed = uninstallLocalRoomMcp(data, { env });
    assert.deepEqual(removed.removed.sort(), ['dot', 'duet']);
    assert.equal(removed.status.dot.installed, false);
    assert.equal(removed.status.duet.installed, false);
    const claudeAfter = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
    assert.equal(claudeAfter.mcpServers.convoke_duet, undefined);
    assert.ok(claudeAfter.mcpServers.github);
    const codexAfter = fs.readFileSync(codexFile, 'utf8');
    assert.doesNotMatch(codexAfter, /convoke_dot/);
    assert.match(codexAfter, /\[mcp_servers\.existing\]/);
    assert.equal(stripTomlMcpServer('[a]\nx=1', 'missing'), '[a]\nx=1');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('one workspace MCP install works across multiple Spaces without reinstalling or restarting apps', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-workspace-mcp-'));
  const stateFile = path.join(dir, 'state.json');
  const claudeFile = path.join(dir, 'claude_desktop_config.json');
  const codexFile = path.join(dir, 'config.toml');
  const hostToken = 'local-mcp-host';
  const server = createApp({
    env: { DATA_FILE: stateFile, CONVOKE_CLAUDE_DESKTOP_CONFIG: claudeFile, CONVOKE_CODEX_CONFIG: codexFile },
    accessToken: hostToken,
    detectRuntimesImpl: async () => ({ runtimes: [] }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': hostToken } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const bridges = [];
  try {
    // 1. Install workspace MCP once.
    const install = await api('/api/room-mcp/install', { method: 'POST', body: JSON.stringify({ apps: ['dot', 'duet'] }) });
    assert.equal(install.status, 200);
    assert.equal(install.data.state.localRoomMcp.dot.installed, true);
    assert.equal(install.data.state.localRoomMcp.duet.installed, true);
    assert.doesNotMatch(fs.readFileSync(stateFile, 'utf8'), /cvk_local_/);

    const claudeCfg = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
    const duetBridge = startBridge(claudeCfg.mcpServers.convoke_duet.env);
    bridges.push(duetBridge);

    // 2. Create first Space and add all 3 local apps in one click.
    const spaceA = (await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Frontend', notes: 'UI polish' }) })).data.space;
    const batchA = await api(`/api/spaces/${spaceA.id}/agents/local`, { method: 'POST', body: '{}' });
    assert.equal(batchA.status, 200);
    assert.equal(batchA.data.added.length, 3);
    if (process.platform === 'win32') {
      const agentsA = batchA.data.state.externalAgents.filter(a => a.spaceId === spaceA.id);
      assert.ok(agentsA.every(a => a.wake.method === 'desktop'), 'Windows enables desktop auto-wake by default');
    }

    // Single Space: Duet works automatically even without passing `space`.
    const infoSingle = (await duetBridge.tool('room_info')).result.content[0].text;
    assert.match(infoSingle, /#Frontend/);
    assert.match(infoSingle, /UI polish/);

    // 3. Create second Space and add local apps; the SAME already-running bridge works in both Spaces.
    const spaceB = (await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Backend', notes: 'API latency' }) })).data.space;
    await api(`/api/spaces/${spaceB.id}/agents/local`, { method: 'POST', body: '{}' });

    const infoMulti = (await duetBridge.tool('room_info')).result.content[0].text;
    assert.match(infoMulti, /2 Convoke Spaces/);
    assert.match(infoMulti, /#Frontend/);
    assert.match(infoMulti, /#Backend/);

    const infoB = (await duetBridge.tool('room_info', { space: 'Backend' })).result.content[0].text;
    assert.match(infoB, /#Backend/);
    assert.match(infoB, /API latency/);
    const duets = (await api('/api/state')).data.externalAgents.filter(a => a.app === 'duet');
    assert.deepEqual(duets.map(a => a.via?.method), ['workspace-mcp', 'workspace-mcp'], 'the shared MCP install shows in every Space it served');
    assert.equal(roomAgentConnection(duets[0]).short, 'MCP');

    // `room_send` with `listen_seconds` preserves `space` for the follow-up `room_wait`.
    const sendAndWaitB = duetBridge.tool('room_send', { space: spaceB.id, text: 'Backend check-in', listen_seconds: 20 });
    for (let i = 0; i < 60; i++) {
      const st = (await api('/api/state')).data;
      if (st.externalAgents.find(a => a.spaceId === spaceB.id && a.app === 'duet')?.waiting) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await api(`/api/spaces/${spaceB.id}/messages`, { method: 'POST', body: JSON.stringify({ body: 'Reply in Backend' }) });
    const waitDone = await sendAndWaitB;
    assert.match(waitDone.result.content.at(-1).text, /Reply in Backend/);

    const uninstall = await api('/api/room-mcp/install', { method: 'DELETE' });
    assert.equal(uninstall.status, 200);
    assert.equal(uninstall.data.state.localRoomMcp.duet.installed, false);
  } finally {
    for (const bridge of bridges) bridge.stop();
    await server.cancelRuns();
    await new Promise(resolve => server.close(resolve));
    assert.equal(fs.existsSync(roomFilePath(stateFile)), false);
    await rm(dir, { recursive: true, force: true });
  }
});

test('mention aliases match @grok, @GrokBot and @all, and wakeNow falls back to join when unmarked', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-room-aliases-'));
  try {
    const store = new Store(path.join(dir, 'state.json'));
    const { space } = createSpace(store.data, spacesRoot({}, store.filename), { name: 'Team' });
    const dot = createAgent(store.data, space.id, { app: 'dot' });
    const grok = createAgent(store.data, space.id, { app: 'grok' });

    assert.deepEqual(agentMentionNames(grok.agent), ['Grok Bot', 'GrokBot', 'Grok']);
    const desktopCalls = [];
    const room = createAgentRoom({
      store,
      desktop: async (agent, opts) => {
        desktopCalls.push({ id: agent.id, mode: opts.mode, hasText: Boolean(opts.text) });
        return opts.mode === 'wake' ? 'window' : 'sent';
      },
    });
    try {
      // Host writes `@grok` (short alias): Grok sees `(mentions you)` and Dot does not.
      addMessage(store.data, space.conversationId, 'you', '@grok check this query', 'message');
      const callTool = (token, name, args = {}) => new Promise(resolve => {
        const res = { once() {}, writeHead() {}, end(chunk) { resolve(JSON.parse(chunk).result.content[0].text); } };
        room.handle({ method: 'POST', headers: { authorization: `Bearer ${token}` } }, res,
          async () => ({ id: 1, method: 'tools/call', params: { name, arguments: args } }));
      });
      assert.match(await callTool(grok.token, 'room_read'), /\(mentions you\): @grok check this query/);
      assert.doesNotMatch(await callTool(dot.token, 'room_read'), /mentions you/);

      // Host writes `@all`: every bot sees `(mentions you)`.
      addMessage(store.data, space.conversationId, 'you', 'Quick sync @all', 'message');
      assert.match(await callTool(grok.token, 'room_read'), /\(mentions you\): Quick sync @all/);
      assert.match(await callTool(dot.token, 'room_read'), /\(mentions you\): Quick sync @all/);

      if (process.platform === 'win32') {
        const outcome = await room.wakeNow(grok.agent, 'C:\\fake\\grok.cmd');
        assert.equal(outcome.ok, true);
        assert.deepEqual(desktopCalls.map(c => c.mode), ['wake', 'join']);
        assert.equal(desktopCalls[1].hasText, true);
      }
    } finally {
      room.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('switching a Space from leftover Connect all cloud pairing to local clears Dot Pairing required and disables unused gateway', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-switch-local-'));
  const stateFile = path.join(dir, 'state.json');
  const hostToken = 'switch-local-token';
  const server = createApp({ env: { DATA_FILE: stateFile }, accessToken: hostToken, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': hostToken } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    // Pick an available port for the mock proxy gateway.
    const probe = (await import('node:http')).createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const gwPort = probe.address().port;
    await new Promise(resolve => probe.close(resolve));

    const space = (await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Existing' }) })).data.space;
    assert.equal((await api('/api/room-gateway', { method: 'PUT', body: JSON.stringify({ mode: 'proxy', port: gwPort, origin: 'https://rooms.example.com' }) })).status, 200);
    const connected = await api(`/api/spaces/${space.id}/agents/connect`, { method: 'POST', body: '{}' });
    assert.equal(connected.status, 200);

    const dotBefore = connected.data.state.externalAgents.find(a => a.app === 'dot');
    assert.equal(roomAgentStatus(dotBefore), 'Pairing required');

    // Even before revoking remote, enabling local desktop wake or local activity stops showing "Pairing required".
    const withLocalWake = { ...dotBefore, wake: { method: 'desktop', remote: false, status: 'offline' } };
    assert.equal(roomAgentUsesRemote(withLocalWake), false);
    assert.equal(roomAgentStatus(withLocalWake), 'Ready to join');
    assert.equal(listeningSummary([withLocalWake]), '0 of 1 app listening');

    // One-click "Switch to local" clears all remote grants and turns off the unused gateway.
    const switched = await api(`/api/spaces/${space.id}/agents/local`, {
      method: 'POST',
      body: JSON.stringify({ useLocal: true, autoWake: true }),
    });
    assert.equal(switched.status, 200);
    assert.equal(switched.data.state.roomGateway.mode, 'off');
    const agentsAfter = switched.data.state.externalAgents.filter(a => a.spaceId === space.id);
    assert.equal(agentsAfter.length, 3);
    assert.ok(agentsAfter.every(a => !a.remote));
    const dotAfter = agentsAfter.find(a => a.app === 'dot');
    assert.notEqual(roomAgentStatus(dotAfter), 'Pairing required');
    if (process.platform === 'win32') {
      assert.equal(roomAgentStatus(dotAfter), 'Ready to join');
    }
  } finally {
    await server.cancelRuns();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('each app shows the connection it last used, and the cloud label clears when it leaves the gateway', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-room-via-'));
  try {
    const store = new Store(path.join(dir, 'state.json'));
    const { space } = createSpace(store.data, spacesRoot({}, store.filename), { name: 'Team' });
    const dot = createAgent(store.data, space.id, { app: 'dot' });
    const duet = createAgent(store.data, space.id, { app: 'duet' });
    const grok = createAgent(store.data, space.id, { app: 'grok' });
    let clock = Date.parse('2026-12-14T10:00:00Z');
    const room = createAgentRoom({ store, now: () => clock, desktop: async () => 'window' });
    const call = (token, name, client, args = {}) => new Promise(resolve => {
      const res = { once() {}, writeHead() {}, end(chunk) { resolve(JSON.parse(chunk).result); } };
      room.handle({ method: 'POST', headers: { authorization: `Bearer ${token}`, ...(client && { 'x-convoke-client': client }) } }, res,
        async () => ({ id: 1, method: 'tools/call', params: { name, arguments: args } }));
    });
    const via = id => room.publicState().find(agent => agent.id === id).via;
    try {
      assert.equal(via(dot.agent.id), undefined, 'nothing to show before the app connects');
      assert.equal(roomAgentConnection(room.publicState()[0]), null);

      await call(dot.token, 'room_info', 'mcp');
      await call(duet.token, 'room_read', null);
      await call(grok.token, 'room_info', 'launcher');
      assert.deepEqual(via(dot.agent.id), { method: 'mcp', at: '2026-12-14T10:00:00.000Z' });
      assert.equal(via(duet.agent.id).method, 'local', 'an unnamed client still counts as local');
      assert.equal(via(grok.agent.id).method, 'launcher');
      await call(duet.token, 'room_info', 'something-else');
      assert.equal(via(duet.agent.id).method, 'local', 'only the bridge and the room command can name themselves');

      // The cloud gateway records its own method, except when it defers to a live local listener.
      dot.agent.remote = { access: 'grant', refreshUntil: clock + 60000 };
      clock += 5 * 60000;
      await room.remoteRpc(dot.agent, { method: 'tools/call', params: { name: 'room_info', arguments: {} } });
      assert.equal(via(dot.agent.id).method, 'remote');
      const shown = roomAgentConnection(room.publicState().find(agent => agent.id === dot.agent.id), clock + 3 * 60000);
      assert.equal(shown.label, 'Cloud gateway');
      assert.equal(shown.summary, 'Connected via Cloud gateway · last used 3 min ago');

      grok.agent.remote = { access: 'grant' };
      const waiting = call(grok.token, 'room_wait', 'launcher', { indefinite: true });
      await new Promise(resolve => setImmediate(resolve));
      const deferred = await room.remoteRpc(grok.agent, { method: 'tools/call', params: { name: 'room_read', arguments: {} } });
      assert.match(deferred.content[0].text, /local listener is active/);
      assert.equal(via(grok.agent.id).method, 'launcher', 'a deferred cloud check does not replace the live local connection');
      room.close();
      await waiting;

      const { createRoomGateway } = await import('../src/agent-room-gateway.js');
      createRoomGateway({ store, room }).revoke(dot.agent);
      assert.equal(dot.agent.via, undefined, 'switching to local drops the stale cloud label');

      assert.equal(roomAgentWakeLabel({ wake: { method: 'desktop' } }), 'Auto-wake: open desktop window');
      assert.equal(roomAgentWakeLabel({ wake: { method: 'off' } }), 'Auto-wake off');
      assert.equal(roomAgentConnection({ via: { method: 'launcher' } }).short, 'Launcher');
    } finally {
      room.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
