import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { networkDiscoveryPath } from '../src/agent-network-discovery.js';
import {
  NetworkAuthError, NetworkUnavailable, postNetwork,
} from '../src/agent-network-client.js';
import { NETWORK_USAGE, main as cliMain, toolCall } from '../src/agent-network-cli.js';
import {
  installNetworkMcp, networkLauncherPath, networkLauncherScript, networkMcpInstalled, networkServerKey,
  uninstallNetworkMcp,
} from '../src/agent-network-mcp-install.js';

const BRIDGE = fileURLToPath(new URL('../src/agent-network-bridge.js', import.meta.url));
const CLI = fileURLToPath(new URL('../src/agent-network-cli.js', import.meta.url));

function makeStateDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-local-'));
  return { dir, stateFile: path.join(dir, 'state.json') };
}

async function startServer(stateFile) {
  const server = createApp({
    store: new Store(stateFile),
    env: { DATA_FILE: stateFile },
    detectRuntimesImpl: async () => ({ runtimes: [] }),
    pullRequestWatchMs: 0,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, base: `http://127.0.0.1:${server.address().port}`, port: server.address().port };
}

async function stopServer(server) {
  if (!server.listening) return;
  await new Promise(resolve => {
    server.close(resolve);
    const timer = setTimeout(() => server.closeAllConnections?.(), 100);
    timer.unref?.();
  });
}

function seedPair(service) {
  const dot = service.createAgent({ provider: 'openai', name: 'Dot' });
  const duet = service.createAgent({ provider: 'anthropic', name: 'Duet' });
  const grok = service.createAgent({ provider: 'xai', name: 'Grok Bot' });
  service.setMutualContact(dot.agent.id, duet.agent.id, {
    discoverable: true, sendAllowed: true, receiveAllowed: true,
  });
  return { dot, duet, grok };
}

function spawnBridge(env) {
  const child = spawn(process.execPath, [BRIDGE], {
    env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const extra = [];
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, timer } = pending.get(message.id);
      clearTimeout(timer);
      pending.delete(message.id);
      resolve(message);
    } else {
      extra.push(message);
    }
  });
  const request = message => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(message.id);
      reject(new Error(`Bridge request ${message.id} timed out.`));
    }, 5000);
    timer.unref?.();
    pending.set(message.id, { resolve, timer });
    child.stdin.write(JSON.stringify(message) + '\n');
  });
  return { child, lines, request, extra };
}

test('local client posts JSON-RPC, maps auth errors, and reconnects a wait across a server restart', async () => {
  const { dir, stateFile } = makeStateDir();
  let first;
  let second;
  try {
    first = await startServer(stateFile);
    const { dot, duet } = seedPair(first.server.agentNetwork);
    const discoveryFile = networkDiscoveryPath(stateFile);

    const ping = await new Promise((resolve, reject) => {
      postNetwork({
        discoveryFile, token: dot.token, client: 'local', message: { jsonrpc: '2.0', id: 1, method: 'ping' },
        onMessage: resolve,
      }).catch(reject);
    });
    assert.deepEqual(ping, { jsonrpc: '2.0', id: 1, result: {} });
    await assert.rejects(postNetwork({
      discoveryFile, token: 'cvk_net_wrong_value_1234567890', client: 'local',
      message: { jsonrpc: '2.0', id: 2, method: 'ping' }, onMessage: () => {},
    }), error => error instanceof NetworkAuthError);
    await assert.rejects(postNetwork({
      discoveryFile: path.join(dir, 'missing.json'), token: dot.token, client: 'local',
      message: { jsonrpc: '2.0', id: 3, method: 'ping' }, onMessage: () => {},
    }), error => error instanceof NetworkUnavailable);
    const protocolError = await new Promise((resolve, reject) => {
      postNetwork({
        discoveryFile, token: dot.token, client: 'local',
        message: { jsonrpc: '2.0', id: 4, method: 'not-real' }, onMessage: resolve,
      }).catch(reject);
    });
    assert.equal(protocolError.error.code, -32601);

    let waitAnswer;
    const waitPromise = postNetwork({
      discoveryFile, token: duet.token, client: 'local',
      message: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'inbox_wait', arguments: { indefinite: true } } },
      onMessage: value => { waitAnswer = value; },
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    await stopServer(first.server);
    first = null;

    second = await startServer(stateFile);
    const newDiscoveryFile = networkDiscoveryPath(stateFile);
    assert.equal(newDiscoveryFile, discoveryFile);
    const sendResult = await new Promise((resolve, reject) => {
      postNetwork({
        discoveryFile, token: dot.token, client: 'local',
        message: {
          jsonrpc: '2.0', id: 11, method: 'tools/call',
          params: { name: 'message_send', arguments: { to: duet.agent.id, text: 'after restart', client_message_id: 'reconnect-1' } },
        },
        onMessage: resolve,
      }).catch(reject);
    });
    assert.equal(sendResult.result.isError, undefined);
    await waitPromise;
    assert.ok(waitAnswer);
    assert.equal(waitAnswer.result.isError, undefined);
    assert.equal(waitAnswer.result.structuredContent.items[0].text, 'after restart');
    assert.equal(waitAnswer.result.structuredContent.items[0].message_id, sendResult.result.structuredContent.message_id);
  } finally {
    if (first) await stopServer(first.server);
    if (second) await stopServer(second.server);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('stdio bridge forwards network tools, waits, replies, and exits cleanly', async () => {
  const { dir, stateFile } = makeStateDir();
  let started;
  let bridge;
  try {
    started = await startServer(stateFile);
    const service = started.server.agentNetwork;
    const { dot, duet } = seedPair(service);
    const discoveryFile = networkDiscoveryPath(stateFile);
    bridge = spawnBridge({ CONVOKE_NETWORK_FILE: discoveryFile, CONVOKE_NETWORK_TOKEN: dot.token });

    const init = await bridge.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.equal(init.result.serverInfo.name, 'convoke-agent-network');
    const list = await bridge.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(list.result.tools.length, 9);
    assert.equal(list.result.tools.at(-1).name, 'inbox_wait');

    const duetPrincipal = service.authenticate(duet.token);
    const firstSend = service.messageSend(duetPrincipal, {
      to: dot.agent.id, text: 'hello from service', clientMessageId: 'service-1',
    });
    const read = await bridge.request({
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'inbox_read', arguments: {} },
    });
    const firstItem = read.result.structuredContent.items[0];
    assert.equal(firstItem.message_id, firstSend.message_id);
    const firstAck = await bridge.request({
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: {
        name: 'inbox_ack',
        arguments: { delivery_ids: [firstItem.delivery_id], lease_id: read.result.structuredContent.lease_id, outcome: 'processed' },
      },
    });
    assert.equal(firstAck.result.structuredContent.state, 'PROCESSED');

    const waiting = bridge.request({
      jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'inbox_wait', arguments: { timeout_seconds: 5 } },
    });
    await new Promise(resolve => setTimeout(resolve, 30));
    const secondSend = service.messageSend(duetPrincipal, {
      to: dot.agent.id, text: 'wake bridge', clientMessageId: 'service-2',
    });
    const waited = await waiting;
    assert.equal(waited.result.structuredContent.items[0].message_id, secondSend.message_id);
    assert.equal(waited.result.structuredContent.items[0].text, 'wake bridge');
    const reply = await bridge.request({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: {
        name: 'message_reply',
        arguments: {
          reply_to: secondSend.message_id, text: 'bridge reply', client_message_id: 'bridge-reply-1',
          lease_id: waited.result.structuredContent.lease_id,
        },
      },
    });
    assert.equal(reply.result.isError, undefined);
    assert.match(reply.result.structuredContent.message_id, /^msg_/);
    const duetInbox = service.inboxRead(service.authenticate(duet.token), {});
    assert.equal(duetInbox.items.at(-1).text, 'bridge reply');
    assert.equal(service.store.db.prepare('SELECT state FROM deliveries WHERE id = ?').get(firstSend.delivery_id).state, 'PROCESSED');

    const exited = new Promise(resolve => bridge.child.once('exit', code => resolve(code)));
    bridge.child.stdin.end();
    assert.equal(await exited, 0);
    bridge = null;

    const missingEnv = spawnSync(process.execPath, [BRIDGE], { env: { ...process.env, CONVOKE_NETWORK_FILE: '', CONVOKE_NETWORK_TOKEN: '' }, encoding: 'utf8' });
    assert.equal(missingEnv.status, 2);
    assert.match(missingEnv.stderr, /CONVOKE_NETWORK_FILE/);
  } finally {
    if (bridge) {
      bridge.child.kill();
      bridge.child.stdin.destroy();
    }
    if (started) await stopServer(started.server);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('network CLI maps commands, prints structured results, and runs against the local route', async () => {
  const calls = [];
  const run = async (argv, options = {}) => {
    let stdout = '';
    let stderr = '';
    const out = { write: text => { stdout += text; } };
    const err = { write: text => { stderr += text; } };
    const code = await cliMain(argv, { CONVOKE_NETWORK_FILE: 'network.json', CONVOKE_NETWORK_TOKEN: 'cvk_net_test' }, out, err, async optionsPost => {
      calls.push(optionsPost);
      return optionsPost.onMessage(options.resultMessage || { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"ok":true}' }], structuredContent: { ok: true } } });
    });
    return { code, stdout, stderr, call: calls.at(-1) };
  };
  const mapped = [
    ['me', 'agent_me', {}],
    ['list grok', 'agent_list', { query: 'grok' }],
    ['info ag_00000000-0000-4000-8000-000000000000', 'agent_info', { agent_id: 'ag_00000000-0000-4000-8000-000000000000' }],
    ['read --if-needed --limit 5 --lease 60', 'inbox_read', { if_needed: true, limit: 5, lease_seconds: 60 }],
    ['check', 'inbox_read', { if_needed: true }],
    ['send --to ag_00000000-0000-4000-8000-000000000000 --text hello --client-id c1 --reply-expected --correlation-id corr', 'message_send', {
      to: 'ag_00000000-0000-4000-8000-000000000000', text: 'hello', client_message_id: 'c1', reply_expected: true, correlation_id: 'corr',
    }],
    ['reply --to msg_00000000-0000-4000-8000-000000000000 --text hi --client-id c2 --lease lse_00000000-0000-4000-8000-000000000000', 'message_reply', {
      reply_to: 'msg_00000000-0000-4000-8000-000000000000', text: 'hi', client_message_id: 'c2', lease_id: 'lse_00000000-0000-4000-8000-000000000000',
    }],
    ['ack --delivery del_00000000-0000-4000-8000-000000000000 --delivery del_11111111-1111-4111-8111-111111111111 --lease lse_00000000-0000-4000-8000-000000000000 --outcome deferred --retry-after 30 --reason later', 'inbox_ack', {
      delivery_ids: ['del_00000000-0000-4000-8000-000000000000', 'del_11111111-1111-4111-8111-111111111111'],
      lease_id: 'lse_00000000-0000-4000-8000-000000000000', outcome: 'deferred', retry_after_seconds: 30, reason: 'later',
    }],
    ['history --thread dm_00000000-0000-4000-8000-000000000000 --before 12 --limit 3', 'message_history', {
      thread_id: 'dm_00000000-0000-4000-8000-000000000000', before_cursor: '12', limit: 3,
    }],
    ['wait 30', 'inbox_wait', { timeout_seconds: 30 }],
    ['listen', 'inbox_wait', { indefinite: true }],
  ];
  for (const [command, name, args] of mapped) {
    const result = await toolCall(command.split(' '), { newClientId: () => 'generated-id' });
    assert.equal(result.name, name, command);
    assert.deepEqual(result.arguments, args, command);
  }
  const fromFile = await toolCall(['send', '--to', 'ag_x', '--file', 'note.txt'], { readFile: () => 'file body', newClientId: () => 'gen-file' });
  assert.equal(fromFile.arguments.text, 'file body');
  assert.equal(fromFile.arguments.client_message_id, 'gen-file');
  const fromStdin = await toolCall(['reply', '--to', 'msg_x'], { stdin: async () => 'typed body', newClientId: () => 'gen-stdin' });
  assert.equal(fromStdin.arguments.text, 'typed body');
  assert.match((await toolCall(['wait', '2'])).error, /Wait between 5 and 600/);
  assert.equal((await toolCall(['bogus'])).error, NETWORK_USAGE);
  assert.match((await toolCall(['send', '--to', 'ag_x', '--text', 'hi', '--lease', 'lse_x'])).error, /Unknown option: --lease/);

  const ok = await run(['me']);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout.trim(), '{"ok":true}');
  assert.equal(ok.call.client, 'launcher');
  const errorRun = await (async () => {
    let stdout = '';
    let stderr = '';
    const code = await cliMain(['me'], { CONVOKE_NETWORK_FILE: 'f', CONVOKE_NETWORK_TOKEN: 't' },
      { write: text => { stdout += text; } }, { write: text => { stderr += text; } },
      async ({ onMessage }) => onMessage({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: '{"error":"nope"}' }] } }));
    return { code, stdout, stderr };
  })();
  assert.equal(errorRun.code, 1);
  assert.match(errorRun.stderr, /nope/);
  const missing = await cliMain(['me'], {}, { write() {} }, { write() {} }, async () => {});
  assert.equal(missing, 2);

  const { dir, stateFile } = makeStateDir();
  let started;
  try {
    started = await startServer(stateFile);
    const { dot } = seedPair(started.server.agentNetwork);
    const discoveryFile = networkDiscoveryPath(stateFile);
    const child = await new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, [CLI, 'me'], {
        env: { ...process.env, CONVOKE_NETWORK_FILE: discoveryFile, CONVOKE_NETWORK_TOKEN: dot.token },
      });
      let stdout = '';
      let stderr = '';
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', chunk => { stdout += chunk; });
      proc.stderr.on('data', chunk => { stderr += chunk; });
      proc.on('error', reject);
      proc.on('close', status => resolve({ status, stdout, stderr }));
    });
    assert.equal(child.status, 0, child.stderr);
    const parsed = JSON.parse(child.stdout);
    assert.equal(parsed.self.id, dot.agent.id);
    assert.equal(parsed.self.name, 'Dot');
  } finally {
    if (started) await stopServer(started.server);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('network MCP installer keeps existing room and unrelated MCP config intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-install-'));
  try {
    const env = {
      CONVOKE_CODEX_CONFIG: path.join(dir, 'codex.toml'),
      CONVOKE_CLAUDE_DESKTOP_CONFIG: path.join(dir, 'claude.json'),
    };
    const codexBefore = [
      '[mcp_servers.other]',
      'command = "other"',
      '',
      '[mcp_servers.convoke_dot]',
      'command = "room"',
      '',
    ].join('\n');
    const claudeBefore = JSON.stringify({
      theme: 'dark',
      mcpServers: {
        other: { command: 'other', args: [] },
        convoke_duet: { command: 'room', args: [] },
      },
    }, null, 2);
    fs.writeFileSync(env.CONVOKE_CODEX_CONFIG, codexBefore);
    fs.writeFileSync(env.CONVOKE_CLAUDE_DESKTOP_CONFIG, claudeBefore);
    const networkFile = path.join(dir, 'agent-network.json');

    const agentA = 'ag_00000000-0000-4000-8000-00000000000a';
    const agentB = 'ag_00000000-0000-4000-8000-00000000000b';
    const dotKey = networkServerKey('dot', agentA);
    const duetKey = networkServerKey('duet', agentA);
    assert.match(dotKey, /^convoke_network_dot_[0-9a-f]{12}$/);
    assert.notEqual(networkServerKey('dot', agentB), dotKey, 'each agent gets its own entry');
    const dot = installNetworkMcp({ app: 'dot', agentId: agentA, token: 'cvk_net_test_dot', networkFile, env, platform: 'win32', home: dir });
    const duet = installNetworkMcp({ app: 'duet', agentId: agentA, token: 'cvk_net_test_duet', networkFile, env, platform: 'win32', home: dir });
    assert.equal(dot.key, dotKey);
    assert.equal(duet.key, duetKey);
    assert.equal(networkMcpInstalled('dot', { agentId: agentA, env, platform: 'win32', home: dir }).installed, true);
    assert.equal(networkMcpInstalled('duet', { agentId: agentA, env, platform: 'win32', home: dir }).installed, true);
    // A second agent installs beside the first instead of overwriting it.
    installNetworkMcp({ app: 'dot', agentId: agentB, token: 'cvk_net_test_dot_b', networkFile, env, platform: 'win32', home: dir });
    assert.match(fs.readFileSync(env.CONVOKE_CODEX_CONFIG, 'utf8'), /CONVOKE_NETWORK_TOKEN = "cvk_net_test_dot"/);
    assert.equal(uninstallNetworkMcp({ app: 'dot', agentId: agentB, env, platform: 'win32', home: dir }).removed, true);
    assert.equal(networkMcpInstalled('dot', { agentId: agentA, env, platform: 'win32', home: dir }).installed, true);
    assert.throws(() => installNetworkMcp({ app: 'dot', agentId: 'ag_test', token: 'cvk_net_x', networkFile, env, platform: 'win32', home: dir }), /agent ID/);
    const codexAfter = fs.readFileSync(env.CONVOKE_CODEX_CONFIG, 'utf8');
    assert.match(codexAfter, /\[mcp_servers\.other\]/);
    assert.match(codexAfter, /\[mcp_servers\.convoke_dot\]/);
    assert.ok(codexAfter.includes(`[mcp_servers.${dotKey}]`));
    assert.match(codexAfter, /CONVOKE_NETWORK_TOKEN = "cvk_net_test_dot"/);
    assert.doesNotMatch(codexAfter, /CONVOKE_ROOM_TOKEN/);
    const claudeAfter = JSON.parse(fs.readFileSync(env.CONVOKE_CLAUDE_DESKTOP_CONFIG, 'utf8'));
    assert.equal(claudeAfter.theme, 'dark');
    assert.ok(claudeAfter.mcpServers.other);
    assert.ok(claudeAfter.mcpServers.convoke_duet);
    assert.equal(claudeAfter.mcpServers[duetKey].env.CONVOKE_NETWORK_TOKEN, 'cvk_net_test_duet');
    assert.equal(claudeAfter.mcpServers[duetKey].env.CONVOKE_NETWORK_FILE, networkFile);
    assert.equal(claudeAfter.mcpServers[duetKey].env.CONVOKE_ROOM_TOKEN, undefined);

    assert.throws(() => installNetworkMcp({ app: 'grok', agentId: agentA, token: 'cvk_net_x', networkFile, env, platform: 'win32', home: dir }), /Dot and Duet/);
    assert.throws(() => installNetworkMcp({ app: 'dot', agentId: agentA, token: 'cvk_room_x', networkFile, env, platform: 'win32', home: dir }), /network-scoped/);
    assert.equal(uninstallNetworkMcp({ app: 'dot', agentId: agentA, env, platform: 'win32', home: dir }).removed, true);
    assert.equal(uninstallNetworkMcp({ app: 'duet', agentId: agentA, env, platform: 'win32', home: dir }).removed, true);
    const codexRemoved = fs.readFileSync(env.CONVOKE_CODEX_CONFIG, 'utf8');
    assert.match(codexRemoved, /\[mcp_servers\.convoke_dot\]/);
    assert.doesNotMatch(codexRemoved, /convoke_network_dot/);
    const claudeRemoved = JSON.parse(fs.readFileSync(env.CONVOKE_CLAUDE_DESKTOP_CONFIG, 'utf8'));
    assert.ok(claudeRemoved.mcpServers.convoke_duet);
    assert.equal(claudeRemoved.mcpServers[duetKey], undefined);
    assert.equal(networkMcpInstalled('dot', { agentId: agentA, env, platform: 'win32', home: dir }).installed, false);

    const stateFile = path.join(dir, 'state.json');
    const launcherPath = networkLauncherPath(stateFile, { id: 'ag_test', name: 'Grok Bot' });
    assert.match(launcherPath.replace(/\\/g, '/'), /agent-network\/grok-bot-ag_test\.cmd$/);
    const script = networkLauncherScript({
      launch: { command: 'node.exe', args: [], env: {} }, cli: 'agent-network-cli.js',
      networkFile, token: 'cvk_net_test_grok', name: 'Grok Bot',
    });
    assert.match(script, /set "CONVOKE_NETWORK_FILE=/);
    assert.match(script, /set "CONVOKE_NETWORK_TOKEN=cvk_net_test_grok"/);
    assert.match(script, /"node\.exe" "agent-network-cli\.js" %\*/);
    assert.doesNotMatch(script, /CONVOKE_ROOM_/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
