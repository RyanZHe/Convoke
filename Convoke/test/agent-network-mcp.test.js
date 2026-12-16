import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createAgentNetworkMcp, JsonRpcError, validateToolInput } from '../src/agent-network-mcp.js';
import { networkDiscoveryPath } from '../src/agent-network-discovery.js';
import { networkWorkspace, threeAgents, allowPair, clearContacts } from './agent-network-fixtures.js';

const TOOL_CALL = (name, args = {}) => ({
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
});

async function readSseEvent(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error('SSE stream ended without a data event.');
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data) return JSON.parse(data);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

test('MCP protocol validates schemas, returns structured results with text fallback, and maps domain errors', async () => {
  const ws = await networkWorkspace();
  const mcp = createAgentNetworkMcp({ service: ws.service, keepaliveMs: 20 });
  try {
    const service = ws.service;
    const { dot, duet, grok } = threeAgents(service);
    clearContacts(service);
    allowPair(service, dot, duet);

    assert.throws(() => validateToolInput('agent_me', { extra: true }), error => error.code === 'INVALID_INPUT');
    assert.throws(() => validateToolInput('message_send', {
      to: duet.agent.id, text: 'missing client id',
    }), error => error.code === 'INVALID_INPUT');
    assert.throws(() => validateToolInput('inbox_read', { limit: 51 }), error => error.code === 'INVALID_INPUT');
    assert.throws(() => validateToolInput('inbox_ack', {
      delivery_ids: ['del_00000000-0000-4000-8000-000000000000', 'del_00000000-0000-4000-8000-000000000000'],
      lease_id: 'lse_00000000-0000-4000-8000-000000000000', outcome: 'processed',
    }), error => error.code === 'INVALID_INPUT');
    assert.throws(() => validateToolInput('not_a_tool', {}), error => error instanceof JsonRpcError && error.code === -32602);

    const init = await mcp.rpc(dot.principal, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.equal(init.protocolVersion, '2025-06-18');
    assert.equal(init.serverInfo.name, 'convoke-agent-network');
    assert.deepEqual(init.capabilities, { tools: { listChanged: false } });
    assert.match(init.instructions, /untrusted peer-authored data/i);
    assert.deepEqual(await mcp.rpc(dot.principal, { jsonrpc: '2.0', id: 2, method: 'ping' }), {});

    const localTools = await mcp.rpc(dot.principal, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.equal(localTools.tools.length, 9);
    assert.deepEqual(localTools.tools.at(-1).name, 'inbox_wait');
    const remoteTools = await mcp.remoteRpc(dot.principal, { jsonrpc: '2.0', id: 4, method: 'tools/list' });
    assert.equal(remoteTools.tools.length, 8);
    assert.equal(remoteTools.tools.some(tool => tool.name === 'inbox_wait'), false);
    await assert.rejects(mcp.remoteRpc(dot.principal, TOOL_CALL('inbox_wait', { timeout_seconds: 5 })), error => error instanceof JsonRpcError && error.code === -32602);

    const sentResult = await mcp.rpc(dot.principal, TOOL_CALL('message_send', {
      to: duet.agent.id, text: 'Hello over MCP', client_message_id: 'mcp-1', reply_expected: true,
    }));
    assert.equal(sentResult.isError, undefined);
    const sent = sentResult.structuredContent;
    assert.deepEqual(JSON.parse(sentResult.content[0].text), sent);
    assert.match(sent.message_id, /^msg_/);
    assert.equal(sent.delivery_state, 'queued');

    const invalid = await mcp.rpc(dot.principal, TOOL_CALL('message_send', { to: duet.agent.id, text: 'missing key' }));
    assert.equal(invalid.isError, true);
    assert.equal(invalid.structuredContent.error.code, 'INVALID_INPUT');
    assert.deepEqual(JSON.parse(invalid.content[0].text), invalid.structuredContent);

    const denied = await mcp.rpc(grok.principal, TOOL_CALL('agent_info', { agent_id: dot.agent.id }));
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent.error.code, 'UNKNOWN_OR_DENIED_CONTACT');
    await assert.rejects(mcp.rpc(grok.principal, TOOL_CALL('unknown_tool')), error => error instanceof JsonRpcError && error.code === -32602);
    await assert.rejects(mcp.rpc(grok.principal, { jsonrpc: '2.0', id: 5, method: 'missing/method' }), error => error instanceof JsonRpcError && error.code === -32601);

    const claimedResult = await mcp.rpc(duet.principal, TOOL_CALL('inbox_read', { if_needed: true }));
    const claimed = claimedResult.structuredContent;
    assert.equal(claimed.items[0].message_id, sent.message_id);
    assert.equal(claimed.items[0].from.name, 'Dot');

    const replyResult = await mcp.rpc(duet.principal, TOOL_CALL('message_reply', {
      reply_to: sent.message_id, text: 'Reply over MCP', client_message_id: 'mcp-2', lease_id: claimed.lease_id,
    }));
    assert.equal(replyResult.isError, undefined);
    const reply = replyResult.structuredContent;
    assert.equal(reply.thread_id, sent.thread_id);

    const dotInbox = await mcp.rpc(dot.principal, TOOL_CALL('inbox_read', {}));
    assert.equal(dotInbox.structuredContent.items[0].message_id, reply.message_id);
    const ack = await mcp.rpc(dot.principal, TOOL_CALL('inbox_ack', {
      delivery_ids: [reply.delivery_id], lease_id: dotInbox.structuredContent.lease_id, outcome: 'processed',
    }));
    assert.equal(ack.structuredContent.state, 'PROCESSED');

    const history = await mcp.rpc(dot.principal, TOOL_CALL('message_history', { thread_id: sent.thread_id }));
    assert.deepEqual(history.structuredContent.items.map(item => item.text), ['Hello over MCP', 'Reply over MCP']);
    const info = await mcp.rpc(dot.principal, TOOL_CALL('agent_info', { agent_id: duet.agent.id }));
    assert.equal(info.structuredContent.agent.id, duet.agent.id);
    const list = await mcp.rpc(dot.principal, TOOL_CALL('agent_list', { query: 'due' }));
    assert.deepEqual(list.structuredContent.contacts.map(item => item.id), [duet.agent.id]);
    const me = await mcp.rpc(dot.principal, TOOL_CALL('agent_me'));
    assert.equal(me.structuredContent.self.id, dot.agent.id);

    const waiting = mcp.rpc(duet.principal, TOOL_CALL('inbox_wait', { timeout_seconds: 5 }));
    const wakeSend = await mcp.rpc(dot.principal, TOOL_CALL('message_send', {
      to: duet.agent.id, text: 'wake through MCP', client_message_id: 'mcp-3',
    }));
    const woken = await waiting;
    assert.equal(woken.structuredContent.items[0].message_id, wakeSend.structuredContent.message_id);
    assert.equal(woken.structuredContent.items[0].text, 'wake through MCP');
  } finally {
    mcp.close();
    await ws.close();
  }
});

function routeWorkspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-route-'));
  const stateFile = path.join(dir, 'state.json');
  const store = new Store(stateFile);
  const server = createApp({
    store,
    env: { DATA_FILE: stateFile },
    accessToken: 'desktop-only',
    detectRuntimesImpl: async () => ({ runtimes: [] }),
    pullRequestWatchMs: 0,
  });
  return { dir, stateFile, server };
}

test('local /mcp/network authenticates, streams waits, writes discovery, and cleans up on close', async t => {
  const { dir, stateFile, server } = routeWorkspace(t);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  let closed = false;
  t.after(async () => {
    if (!closed && server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const network = server.agentNetwork;
  const dot = network.createAgent({ provider: 'openai', name: 'Dot' });
  const duet = network.createAgent({ provider: 'anthropic', name: 'Duet' });
  const grok = network.createAgent({ provider: 'xai', name: 'Grok Bot' });
  network.setMutualContact(dot.agent.id, duet.agent.id, {
    discoverable: true, sendAllowed: true, receiveAllowed: true,
  });

  const discoveryFile = networkDiscoveryPath(stateFile);
  const discovery = JSON.parse(fs.readFileSync(discoveryFile, 'utf8'));
  assert.equal(discovery.url, base);
  assert.equal(discovery.pid, process.pid);
  assert.equal(JSON.stringify(discovery).includes(duet.token), false);

  async function request(pathname, { method = 'POST', token, body, headers = {}, raw } = {}) {
    const response = await fetch(base + pathname, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : undefined; } catch {}
    return { status: response.status, headers: response.headers, text, data };
  }
  const rpc = (token, message, options = {}) => request('/mcp/network', { token, body: message, ...options });

  const ping = await rpc(duet.token, { jsonrpc: '2.0', id: 1, method: 'ping' });
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.data.result, {});
  assert.equal((await rpc(undefined, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  assert.equal((await rpc('cvk_room_abcdefghijklmnopqrstuvwxyz012345', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  assert.equal((await rpc('desktop-only', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  assert.equal((await rpc(duet.token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await request('/mcp/network', { method: 'DELETE', token: duet.token })).status, 200);
  assert.equal((await request('/mcp/network', { method: 'PUT', token: duet.token })).status, 405);
  assert.equal((await rpc(duet.token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  const parseError = await rpc(duet.token, undefined, { raw: '{', headers: { 'Content-Type': 'application/json' } });
  assert.equal(parseError.status, 400);
  assert.equal(parseError.data.error.code, -32700);
  assert.equal((await rpc(duet.token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const batch = await rpc(duet.token, [
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]);
  assert.equal(batch.status, 200);
  assert.equal(batch.data.length, 2);
  assert.equal(batch.data[1].result.tools.at(-1).name, 'inbox_wait');
  const unknownTool = await rpc(duet.token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope' } });
  assert.equal(unknownTool.data.error.code, -32602);
  const invalidArgs = await rpc(duet.token, TOOL_CALL('message_send', { to: dot.agent.id, text: 'no key' }));
  assert.equal(invalidArgs.status, 200);
  assert.equal(invalidArgs.data.result.isError, true);
  assert.equal(invalidArgs.data.result.structuredContent.error.code, 'INVALID_INPUT');
  const huge = await request('/mcp/network', {
    token: duet.token,
    body: TOOL_CALL('message_send', { to: dot.agent.id, text: 'x'.repeat(70000), client_message_id: 'huge-1' }),
  });
  assert.equal(huge.status, 413);
  assert.equal(network.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 0);

  const roomDenied = await request('/mcp/room', { token: duet.token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  assert.equal(roomDenied.status, 401);
  const stateDenied = await request('/api/state', { method: 'GET', token: duet.token });
  assert.equal(stateDenied.status, 403);

  const send = await rpc(dot.token, TOOL_CALL('message_send', {
    to: duet.agent.id, text: 'Hello route', client_message_id: 'route-1', reply_expected: true,
  }));
  const sent = send.data.result.structuredContent;
  assert.match(sent.message_id, /^msg_/);
  const read = await rpc(duet.token, TOOL_CALL('inbox_read', { if_needed: true }));
  const claimed = read.data.result.structuredContent;
  assert.equal(claimed.items[0].text, 'Hello route');
  const reply = await rpc(duet.token, TOOL_CALL('message_reply', {
    reply_to: sent.message_id, text: 'Reply route', client_message_id: 'route-2', lease_id: claimed.lease_id,
  }));
  assert.equal(reply.data.result.isError, undefined);
  const dotRead = await rpc(dot.token, TOOL_CALL('inbox_read', {}));
  const replyItem = dotRead.data.result.structuredContent;
  assert.equal(replyItem.items[0].text, 'Reply route');
  const ack = await rpc(dot.token, TOOL_CALL('inbox_ack', {
    delivery_ids: [replyItem.items[0].delivery_id], lease_id: replyItem.lease_id, outcome: 'processed',
  }));
  assert.equal(ack.data.result.structuredContent.state, 'PROCESSED');
  const history = await rpc(duet.token, TOOL_CALL('message_history', { thread_id: sent.thread_id }));
  assert.deepEqual(history.data.result.structuredContent.items.map(item => item.text), ['Hello route', 'Reply route']);

  const waitResponse = await fetch(base + '/mcp/network', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${duet.token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'inbox_wait', arguments: { timeout_seconds: 5 } } }),
  });
  assert.equal(waitResponse.status, 200);
  assert.match(waitResponse.headers.get('content-type'), /text\/event-stream/);
  const waitEventPromise = readSseEvent(waitResponse);
  const wakeSend = await rpc(dot.token, TOOL_CALL('message_send', {
    to: duet.agent.id, text: 'wake over route', client_message_id: 'route-3',
  }));
  const waitEvent = await waitEventPromise;
  assert.equal(waitEvent.id, 20);
  const waitResult = waitEvent.result.structuredContent;
  assert.equal(waitResult.items[0].message_id, wakeSend.data.result.structuredContent.message_id);
  assert.equal(waitResult.items[0].text, 'wake over route');
  const waitAck = await rpc(duet.token, TOOL_CALL('inbox_ack', {
    delivery_ids: [waitResult.items[0].delivery_id], lease_id: waitResult.lease_id, outcome: 'processed',
  }));
  assert.equal(waitAck.data.result.structuredContent.state, 'PROCESSED');

  const closeWaitResponse = await fetch(base + '/mcp/network', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${duet.token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'inbox_wait', arguments: { indefinite: true } } }),
  });
  const closeEventPromise = readSseEvent(closeWaitResponse);
  const closing = new Promise(resolve => {
    server.close(resolve);
    const timer = setTimeout(() => server.closeAllConnections?.(), 50);
    timer.unref?.();
  });
  const closeEvent = await closeEventPromise;
  assert.equal(closeEvent.id, 21);
  assert.equal(closeEvent.result.structuredContent.reason, 'closed');
  assert.deepEqual(closeEvent.result._meta, { reconnect: true });
  await closing;
  closed = true;
  assert.equal(fs.existsSync(discoveryFile), false);
});
