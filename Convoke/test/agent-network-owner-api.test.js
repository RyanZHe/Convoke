import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { networkDiscoveryPath } from '../src/agent-network-discovery.js';
import { AGENT_NETWORK_SCHEMA_VERSION } from '../src/agent-network-store.js';

const withoutDesktop = ({ desktop, ...rest }) => rest;

test('owner API manages network identities, contacts, threads, attention, and audit through local auth', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-owner-'));
  const stateFile = path.join(dir, 'state.json');
  const server = createApp({
    store: new Store(stateFile),
    env: { DATA_FILE: stateFile },
    accessToken: 'desktop-token',
    detectRuntimesImpl: async () => ({ runtimes: [] }),
    pullRequestWatchMs: 0,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  try {
    async function api(route, method = 'GET', body, token = 'desktop-token', headers = {}) {
      const response = await fetch(base + route, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(token && { 'x-convoke-token': token }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let data;
      try { data = text ? JSON.parse(text) : undefined; } catch {}
      return { status: response.status, data, text, headers: response.headers };
    }
    async function mcp(token, message) {
      const response = await fetch(base + '/mcp/network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(message),
      });
      return { status: response.status, data: await response.json() };
    }
    const tool = async (token, name, args = {}) => (await mcp(token, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
    })).data.result.structuredContent;

    const discoveryFile = networkDiscoveryPath(stateFile);
    assert.equal(fs.existsSync(discoveryFile), false, 'network stays lazy until first use');
    assert.equal((await api('/api/network/status', 'GET', undefined, '')).status, 403);
    assert.equal((await api('/api/network/status', 'GET', undefined, 'wrong-token')).status, 403);
    const initial = await api('/api/network/status');
    assert.equal(initial.status, 200);
    assert.equal(initial.data.schema_version, AGENT_NETWORK_SCHEMA_VERSION);
    assert.equal(initial.data.agents.total, 0);
    assert.equal(fs.existsSync(discoveryFile), true, 'first owner API use announces the local endpoint');

    const dot = (await api('/api/network/agents', 'POST', { provider: 'openai', name: 'Dot', description: 'Planner' })).data;
    const duet = (await api('/api/network/agents', 'POST', { provider: 'anthropic', name: 'Duet' })).data;
    const grok = (await api('/api/network/agents', 'POST', { provider: 'xai', name: 'Grok Bot' })).data;
    for (const created of [dot, duet, grok]) {
      assert.match(created.token, /^cvk_net_/);
      assert.equal(created.agent.status, 'active');
      assert.deepEqual(created.grant.scopes.length, 6);
    }
    const knownTokens = [dot.token, duet.token, grok.token];
    assert.equal((await api('/api/network/agents', 'POST', { provider: 'openai' })).status, 400);
    assert.equal((await api('/api/network/agents', 'POST', { provider: 'openai', name: 'Bad', extra: true })).status, 400);

    const updated = await api(`/api/network/agents/${duet.agent.id}`, 'PATCH', { description: 'Reviewer' });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.agent.description, 'Reviewer');
    assert.equal((await api(`/api/network/agents/${duet.agent.id}`, 'GET')).status, 405);

    const pair = await api(`/api/network/agents/${grok.agent.id}/pair`, 'POST', {
      kind: 'local', scopes: ['network:directory.read'],
    });
    assert.equal(pair.status, 201);
    assert.deepEqual(pair.data.grant.scopes, ['network:directory.read']);
    knownTokens.push(pair.data.token);
    const limitedList = await tool(pair.data.token, 'agent_list');
    assert.equal(limitedList.contacts.length, 2, 'new agents can reach every other agent');
    const limitedSend = await mcp(pair.data.token, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'message_send', arguments: { to: dot.agent.id, text: 'not allowed', client_message_id: 'limited-1' } },
    });
    assert.equal(limitedSend.data.result.structuredContent.error.code, 'FORBIDDEN');

    const oauthOffline = await api(`/api/network/agents/${dot.agent.id}/pair`, 'POST', { kind: 'oauth' });
    assert.equal(oauthOffline.status, 409);
    assert.match(oauthOffline.data.error, /gateway/i);

    const rotated = await api(`/api/network/agents/${dot.agent.id}/rotate`, 'POST', {});
    assert.equal(rotated.status, 200);
    const dotToken = rotated.data.token;
    knownTokens.push(dotToken);
    assert.equal((await mcp(dot.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    assert.equal((await mcp(dotToken, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200);

    const tested = await api(`/api/network/agents/${duet.agent.id}/test`, 'POST');
    assert.equal(tested.status, 200);
    assert.equal(tested.data.checks.configured, true);
    assert.equal(tested.data.checks.connected_once, false);
    assert.equal(tested.data.checks.currently_waiting, false);
    assert.match(tested.data.note, /does not prove/i);
    const wake = await api(`/api/network/agents/${duet.agent.id}/wake`, 'POST');
    assert.equal(wake.status, 200);
    assert.deepEqual(wake.data, { queued: false, reason: 'no_pending_work' });
    const wakeOff = await api(`/api/network/agents/${duet.agent.id}/wake`);
    assert.equal(wakeOff.status, 200);
    assert.deepEqual(withoutDesktop(wakeOff.data.wake), { method: 'off', configured: false });
    const webhookKey = 'grok-api-test-secret';
    const configuredWake = await api(`/api/network/agents/${grok.agent.id}/wake`, 'PUT', {
      method: 'webhook', url: 'https://api.grok.com/hooks/owner-api', key: webhookKey,
    });
    assert.equal(configuredWake.status, 200);
    assert.deepEqual(configuredWake.data, { agent_id: grok.agent.id, method: 'webhook', configured: true });
    assert.deepEqual(withoutDesktop((await api(`/api/network/agents/${grok.agent.id}/wake`)).data.wake), { method: 'webhook', configured: true });
    assert.equal((await api(`/api/network/agents/${grok.agent.id}/wake`, 'PUT', {
      method: 'webhook', url: 'https://evil.example/hook', key: webhookKey,
    })).status, 400);
    assert.equal((await api(`/api/network/agents/${grok.agent.id}/wake`, 'PUT', { method: 'events' })).status, 400);
    assert.equal((await api(`/api/network/agents/${grok.agent.id}/wake`, 'PUT', { method: 'off' })).status, 200);
    assert.deepEqual(withoutDesktop((await api(`/api/network/agents/${grok.agent.id}/wake`)).data.wake), { method: 'off', configured: false });
    assert.equal(wakeOff.data.wake.desktop.app, 'duet');
    assert.equal(wakeOff.data.wake.desktop.enabled, false);
    assert.equal((await api(`/api/network/agents/${duet.agent.id}/wake`, 'PUT', { method: 'desktop', enabled: 'yes' })).status, 400);
    assert.equal((await api(`/api/network/agents/${duet.agent.id}/wake`, 'PUT', { method: 'desktop', enabled: true, extra: 1 })).status, 400);
    assert.equal((await api(`/api/network/agents/${duet.agent.id}/wake/desktop`, 'POST', { action: 'type-anything' })).status, 400);
    const notConnected = await api(`/api/network/agents/${duet.agent.id}/wake/desktop`, 'POST', { action: 'setup' });
    assert.equal(notConnected.status, 400, 'setup needs a local connection to send instructions for');
    assert.match(notConnected.data.error?.message || JSON.stringify(notConnected.data), /Connect Duet on this computer/);
    assert.equal((await api(`/api/network/agents/${duet.agent.id}/wake/desktop`, 'GET')).status, 405);

    const agents = await api('/api/network/agents');
    assert.equal(agents.status, 200);
    assert.equal(agents.data.agents.length, 3);
    const duetView = agents.data.agents.find(agent => agent.id === duet.agent.id);
    assert.equal(duetView.grants.length, 1);
    const grokView = agents.data.agents.find(agent => agent.id === grok.agent.id);
    assert.equal(grokView.grants.length, 2);
    assert.equal(agents.text.includes(dot.token), false);
    assert.equal(agents.text.includes(duet.token), false);
    assert.equal(agents.text.includes('credential_hash'), false);
    assert.equal((await api(`/api/network/agents/${grok.agent.id}/grants/${pair.data.grant.id}`, 'DELETE')).status, 200);
    assert.equal((await mcp(pair.data.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);

    const pairContact = { discoverable: true, sendAllowed: true, receiveAllowed: true };
    assert.equal((await api(`/api/network/contacts/${dot.agent.id}/${duet.agent.id}`, 'PUT', pairContact)).status, 200);
    assert.equal((await api(`/api/network/contacts/${duet.agent.id}/${dot.agent.id}`, 'PUT', pairContact)).status, 200);
    assert.equal((await api(`/api/network/contacts/${dot.agent.id}/${duet.agent.id}`, 'PUT', { sendAllowed: 'yes' })).status, 400);
    const contacts = await api('/api/network/contacts');
    assert.equal(contacts.status, 200);
    assert.equal(contacts.data.contacts.length, 6, 'all three agents are connected both ways');
    assert.equal(contacts.data.contacts.find(item => item.from === dot.agent.id && item.to === duet.agent.id).send_allowed, true);

    const sent = await tool(dotToken, 'message_send', {
      to: duet.agent.id, text: 'Hello owner API', client_message_id: 'owner-api-1', reply_expected: true,
    });
    const claimed = await tool(duet.token, 'inbox_read', { if_needed: true });
    assert.equal(claimed.items[0].message_id, sent.message_id);
    const reply = await tool(duet.token, 'message_reply', {
      reply_to: sent.message_id, text: 'Reply through owner API view', client_message_id: 'owner-api-2', lease_id: claimed.lease_id,
    });
    assert.equal(reply.thread_id, sent.thread_id);
    const dotClaimed = await tool(dotToken, 'inbox_read', {});
    await tool(dotToken, 'inbox_ack', {
      delivery_ids: [dotClaimed.items[0].delivery_id], lease_id: dotClaimed.lease_id, outcome: 'processed',
    });

    const threads = await api('/api/network/threads');
    assert.equal(threads.status, 200);
    assert.equal(threads.data.threads.length, 1);
    assert.equal(threads.data.threads[0].id, sent.thread_id);
    assert.deepEqual(threads.data.threads[0].participants.map(item => item.name).sort(), ['Dot', 'Duet']);
    assert.equal(threads.data.threads[0].message_count, 2);
    assert.match(threads.data.threads[0].last_message.preview, /Reply through owner API view/);
    const page = await api(`/api/network/threads/${sent.thread_id}/messages?limit=1`);
    assert.equal(page.status, 200);
    assert.equal(page.data.items.length, 1);
    assert.equal(page.data.items[0].text, 'Reply through owner API view');
    assert.equal(page.data.has_more, true);
    const older = await api(`/api/network/threads/${sent.thread_id}/messages?limit=1&cursor=${page.data.next_cursor}`);
    assert.equal(older.data.items[0].text, 'Hello owner API');
    assert.equal(older.data.has_more, false);
    assert.equal((await api(`/api/network/threads/${sent.thread_id}/messages?limit=51`)).status, 400);
    const missingThread = await api(`/api/network/threads/dm_00000000-0000-4000-8000-000000000000/messages`);
    assert.equal(missingThread.status, 404);

    const ownerSent = await api(`/api/network/threads/${sent.thread_id}/owner-message`, 'POST', {
      recipientId: duet.agent.id, text: 'Owner note for Duet',
    });
    assert.equal(ownerSent.status, 201);
    assert.match(ownerSent.data.message_id, /^msg_/);
    assert.equal((await api(`/api/network/threads/${sent.thread_id}/owner-message`, 'POST', {
      recipientId: duet.agent.id, text: 'extra', senderId: duet.agent.id,
    })).status, 400);
    const ownerClaimed = await tool(duet.token, 'inbox_read', { if_needed: true });
    assert.equal(ownerClaimed.items[0].text, 'Owner note for Duet');
    assert.equal(ownerClaimed.items[0].from.name, 'Owner');
    assert.equal(ownerClaimed.items[0].content_trust, 'owner_authored');

    const pairs = [];
    for (const direction of [[dot, grok], [grok, dot]]) {
      pairs.push(await api(`/api/network/contacts/${direction[0].agent.id}/${direction[1].agent.id}`, 'PUT', pairContact));
    }
    assert.ok(pairs.every(item => item.status === 200));
    const grokMessage = await tool(dotToken, 'message_send', {
      to: grok.agent.id, text: 'Second thread', client_message_id: 'owner-api-3',
    });
    const firstThreadsPage = await api('/api/network/threads?limit=1');
    assert.equal(firstThreadsPage.data.threads.length, 1);
    assert.ok(firstThreadsPage.data.next_cursor);
    const secondThreadsPage = await api(`/api/network/threads?limit=1&cursor=${firstThreadsPage.data.next_cursor}`);
    assert.equal(secondThreadsPage.data.threads.length, 1);
    assert.equal(secondThreadsPage.data.next_cursor, null);
    assert.deepEqual(new Set([firstThreadsPage.data.threads[0].id, secondThreadsPage.data.threads[0].id]), new Set([sent.thread_id, grokMessage.thread_id]));

    const chainId = server.agentNetwork.store.db.prepare('SELECT id FROM chains WHERE root_message_id = ?').get(sent.message_id).id;
    server.agentNetwork.stopChain(chainId);
    const attention = await api('/api/network/attention');
    assert.equal(attention.status, 200);
    assert.equal(attention.data.stopped_chains.length, 1);
    assert.equal(attention.data.stopped_chains[0].id, chainId);
    assert.equal(attention.data.stopped_chains[0].stop_reason, 'owner_stopped');
    assert.equal(attention.data.stopped_chains[0].thread_id, sent.thread_id, 'a paused chain names its conversation');
    assert.ok(Array.isArray(attention.data.failed_wakes));
    assert.ok(Array.isArray(attention.data.stale_leases));
    assert.ok(attention.data.pending_deliveries.some(item => item.agent_id === duet.agent.id && item.count >= 1));

    const audit = await api('/api/network/audit?limit=100');
    assert.equal(audit.status, 200);
    const operations = audit.data.events.map(event => event.operation);
    for (const expected of ['agent.created', 'grant.rotated', 'grant.revoked', 'contact.connected_all', 'contact.updated', 'message.sent', 'message.replied', 'owner.message_sent', 'chain.stopped']) {
      assert.ok(operations.includes(expected), `audit missing ${expected}`);
    }
    for (const secret of [...knownTokens, webhookKey, 'Hello owner API', 'Reply through owner API view']) {
      assert.equal(audit.text.includes(secret), false);
    }
    const auditPage = await api('/api/network/audit?limit=2');
    assert.equal(auditPage.data.events.length, 2);
    assert.ok(auditPage.data.next_cursor);
    const auditNext = await api(`/api/network/audit?limit=2&cursor=${auditPage.data.next_cursor}`);
    assert.equal(auditNext.data.events.some(event => auditPage.data.events.some(first => first.id === event.id)), false);

    assert.equal((await api('/api/network/status', 'GET', undefined, dotToken)).status, 403);
    assert.equal((await api('/api/network/agents', 'POST', { provider: 'openai', name: 'Evil' }, 'desktop-token', { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await api('/api/network/not-a-route')).status, 404);
    assert.equal((await api('/api/network/threads?limit=nope')).status, 400);

    const closing = new Promise(resolve => {
      server.close(resolve);
      const timer = setTimeout(() => server.closeAllConnections?.(), 50);
      timer.unref?.();
    });
    await closing;
    closed = true;
    assert.equal(fs.existsSync(discoveryFile), false);
  } finally {
    if (!closed && server.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        const timer = setTimeout(() => server.closeAllConnections?.(), 50);
        timer.unref?.();
      });
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('owner API installs local connectors, maps legacy identities explicitly, and controls pause, chains, and revocation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-owner-connectors-'));
  const stateFile = path.join(dir, 'state.json');
  const codexConfig = path.join(dir, 'codex.toml');
  const claudeConfig = path.join(dir, 'claude.json');
  fs.writeFileSync(codexConfig, '[mcp_servers.convoke_dot]\ncommand = "room"\n');
  fs.writeFileSync(claudeConfig, JSON.stringify({ mcpServers: { convoke_duet: { command: 'room', args: [] } } }, null, 2));
  const server = createApp({
    store: new Store(stateFile),
    env: { DATA_FILE: stateFile, CONVOKE_CODEX_CONFIG: codexConfig, CONVOKE_CLAUDE_DESKTOP_CONFIG: claudeConfig },
    accessToken: 'desktop-token',
    detectRuntimesImpl: async () => ({ runtimes: [] }),
    pullRequestWatchMs: 0,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  try {
    async function api(route, method = 'GET', body) {
      const response = await fetch(base + route, {
        method,
        headers: { 'x-convoke-token': 'desktop-token', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let data;
      try { data = text ? JSON.parse(text) : undefined; } catch {}
      return { status: response.status, data, text };
    }
    const dot = (await api('/api/network/agents', 'POST', { provider: 'openai', name: 'Dot' })).data;
    const duet = (await api('/api/network/agents', 'POST', { provider: 'anthropic', name: 'Duet' })).data;
    const grok = (await api('/api/network/agents', 'POST', { provider: 'xai', name: 'Grok Bot' })).data;

    const space = (await api('/api/spaces', 'POST', { name: 'Legacy Space' })).data.space;
    const roomAgent = (await api(`/api/spaces/${space.id}/agents`, 'POST', { app: 'duet' })).data.agent;
    const legacy = await api('/api/network/legacy');
    assert.equal(legacy.status, 200);
    assert.equal(legacy.data.candidates.length, 1);
    assert.equal(legacy.data.candidates[0].room_agent_id, roomAgent.id);
    assert.equal(legacy.data.candidates[0].space_name, 'Legacy Space');
    assert.equal(legacy.text.includes('tokenSha256'), false);
    assert.deepEqual(legacy.data.links, []);
    const linked = await api(`/api/network/legacy/${roomAgent.id}`, 'PUT', { networkAgentId: dot.agent.id });
    assert.equal(linked.status, 200);
    assert.equal(linked.data.link.network_agent_id, dot.agent.id);
    assert.equal((await api('/api/network/legacy')).data.links.length, 1);
    assert.equal((await api(`/api/network/legacy/${roomAgent.id}`, 'DELETE')).data.removed, true);
    assert.equal((await api('/api/network/legacy')).data.links.length, 0);

    const initialConnectors = await api('/api/network/connectors');
    assert.equal(initialConnectors.status, 200);
    assert.equal(initialConnectors.data.agents[dot.agent.id].dot.installed, false);
    assert.equal(initialConnectors.data.localMcp.dot.configPath, codexConfig);
    assert.equal(initialConnectors.data.discoveryAvailable, true);
    const networkService = server.agentNetwork;
    const tokenIn = (text, key) => new RegExp(`\\[mcp_servers\\.${key}\\.env\\][^[]*?CONVOKE_NETWORK_TOKEN = "(cvk_net_[^"]+)"`).exec(text)?.[1];
    const authenticates = token => { try { networkService.authenticate(token); return true; } catch { return false; } };

    const installedDot = await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'local-mcp', app: 'dot' });
    assert.equal(installedDot.status, 201);
    assert.match(installedDot.data.key, /^convoke_network_dot_[0-9a-f]{12}$/);
    assert.equal(installedDot.data.configPath, codexConfig);
    assert.equal(installedDot.data.token, undefined);
    assert.equal(installedDot.data.grant.connector, 'local-mcp:dot');
    assert.match(installedDot.data.prompt, /untrusted peer-authored data/i);
    const firstDotToken = tokenIn(fs.readFileSync(codexConfig, 'utf8'), installedDot.data.key);
    assert.ok(authenticates(firstDotToken));

    // Reconnecting the same agent replaces its entry and revokes the old credential.
    const reinstalledDot = await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'local-mcp', app: 'dot' });
    assert.equal(reinstalledDot.data.key, installedDot.data.key);
    const dotToken = tokenIn(fs.readFileSync(codexConfig, 'utf8'), installedDot.data.key);
    assert.notEqual(dotToken, firstDotToken);
    assert.equal(authenticates(firstDotToken), false, 'the replaced credential is revoked');
    assert.ok(authenticates(dotToken));

    // A second OpenAI identity gets its own entry beside the first.
    const dot2 = (await api('/api/network/agents', 'POST', { provider: 'openai', name: 'Dot Two' })).data;
    const installedDot2 = await api(`/api/network/agents/${dot2.agent.id}/connect`, 'POST', { transport: 'local-mcp', app: 'dot' });
    assert.notEqual(installedDot2.data.key, installedDot.data.key);
    const codexText = fs.readFileSync(codexConfig, 'utf8');
    assert.match(codexText, /\[mcp_servers\.convoke_dot\]/);
    assert.equal(tokenIn(codexText, installedDot.data.key), dotToken, 'the first agent keeps its entry');
    const dot2Token = tokenIn(codexText, installedDot2.data.key);
    const connectors = (await api('/api/network/connectors')).data;
    assert.equal(connectors.agents[dot.agent.id].dot.installed, true);
    assert.equal(connectors.agents[dot2.agent.id].dot.installed, true);
    assert.equal(connectors.agents[duet.agent.id].dot.installed, false);

    // Removing one agent's entry removes only that entry and revokes its credential.
    const removedDot = (await api(`/api/network/agents/${dot.agent.id}/disconnect`, 'POST', { app: 'dot' })).data;
    assert.equal(removedDot.removed, true);
    assert.equal(removedDot.revoked, 1);
    assert.equal(authenticates(dotToken), false, 'a removed connector credential stops working');
    assert.ok(authenticates(dot2Token));
    const afterRemove = fs.readFileSync(codexConfig, 'utf8');
    assert.match(afterRemove, /\[mcp_servers\.convoke_dot\]/);
    assert.equal(afterRemove.includes(`[mcp_servers.${installedDot.data.key}]`), false);
    assert.ok(afterRemove.includes(`[mcp_servers.${installedDot2.data.key}]`));
    assert.equal((await api(`/api/network/agents/${dot2.agent.id}/disconnect`, 'POST', { app: 'dot' })).data.revoked, 1);

    const launcher = await api(`/api/network/agents/${grok.agent.id}/connect`, 'POST', { transport: 'local-launcher', app: 'grok' });
    assert.equal(launcher.status, 201);
    assert.match(launcher.data.launcher.replace(/\\/g, '/'), /agent-network\/grok-bot-.*\.cmd$/);
    const launcherToken = /CONVOKE_NETWORK_TOKEN=(cvk_net_[^"]+)"/.exec(fs.readFileSync(launcher.data.launcher, 'utf8'))?.[1];
    assert.ok(authenticates(launcherToken));
    assert.equal((await api('/api/network/connectors')).data.agents[grok.agent.id].launcher.installed, true);
    const removedLauncher = (await api(`/api/network/agents/${grok.agent.id}/disconnect`, 'POST', { app: 'launcher' })).data;
    assert.equal(removedLauncher.removed, true);
    assert.equal(removedLauncher.revoked, 1);
    assert.equal(fs.existsSync(launcher.data.launcher), false);
    assert.equal(authenticates(launcherToken), false, 'a removed launcher credential stops working');

    assert.equal((await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'remote' })).status, 409);
    assert.equal((await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'oauth' })).status, 409);
    assert.equal((await api(`/api/network/agents/${dot.agent.id}/connect`, 'POST', { transport: 'local-mcp', app: 'grok' })).status, 400);

    assert.equal((await api(`/api/network/agents/${dot.agent.id}/pause`, 'POST', {})).data.agent.status, 'paused');
    assert.equal((await api(`/api/network/agents/${dot.agent.id}/resume`, 'POST', {})).data.agent.status, 'active');

    const pairPatch = { discoverable: true, sendAllowed: true, receiveAllowed: true };
    await api(`/api/network/contacts/${dot.agent.id}/${duet.agent.id}`, 'PUT', pairPatch);
    await api(`/api/network/contacts/${duet.agent.id}/${dot.agent.id}`, 'PUT', pairPatch);
    const service = server.agentNetwork;
    const sent = service.messageSend(service.authenticate(dot.token), {
      to: duet.agent.id, text: 'chain owner API', clientMessageId: 'owner-chain-1',
    });
    const threadPage = await api(`/api/network/threads/${sent.thread_id}/messages`);
    assert.equal(threadPage.status, 200);
    assert.equal(threadPage.data.items[0].delivery_state, 'QUEUED');
    assert.equal(threadPage.data.items[0].delivery_attempts, 0);
    const chainId = service.store.db.prepare('SELECT id FROM chains WHERE root_message_id = ?').get(sent.message_id).id;
    assert.equal((await api(`/api/network/chains/${chainId}/stop`, 'POST', {})).data.chain.state, 'stopped');
    const continued = await api(`/api/network/chains/${chainId}/continue`, 'POST', {});
    assert.equal(continued.status, 200);
    assert.equal(continued.data.chain.state, 'open');

    // Removing an agent revokes it, deletes its local setup, and frees its handle.
    const duetInstall = await api(`/api/network/agents/${duet.agent.id}/connect`, 'POST', { transport: 'local-mcp', app: 'duet' });
    assert.equal(duetInstall.status, 201);
    const grokLauncher = await api(`/api/network/agents/${grok.agent.id}/connect`, 'POST', { transport: 'local-launcher', app: 'grok' });
    assert.equal(fs.existsSync(grokLauncher.data.launcher), true);
    const removedDuet = await api(`/api/network/agents/${duet.agent.id}`, 'DELETE');
    assert.equal(removedDuet.status, 200);
    assert.deepEqual(removedDuet.data.removed, { dot: false, duet: true, launcher: false });
    const claudeAfterRemove = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'));
    assert.equal(claudeAfterRemove.mcpServers[duetInstall.data.key], undefined, 'the removed agent’s Duet entry is gone');
    assert.ok(claudeAfterRemove.mcpServers.convoke_duet, 'Agent Room entries are untouched');
    const removedGrok = await api(`/api/network/agents/${grok.agent.id}`, 'DELETE');
    assert.equal(removedGrok.data.agent.status, 'revoked');
    assert.equal(removedGrok.data.removed.launcher, true);
    assert.equal(fs.existsSync(grokLauncher.data.launcher), false);
    const afterRevoke = await api('/api/network/agents');
    assert.equal(afterRevoke.data.agents.find(agent => agent.id === grok.agent.id).status, 'revoked');
    assert.equal((await api(`/api/network/agents/${grok.agent.id}/pause`, 'POST', {})).status, 400);
    assert.equal((await api(`/api/network/agents/${grok.agent.id}/connect`, 'POST', { transport: 'local-launcher' })).status, 404);
    const readded = await api('/api/network/agents', 'POST', { provider: 'xai', name: 'Grok Bot', handle: grok.agent.handle, credential: false });
    assert.equal(readded.status, 201, 'a removed agent’s handle can be used again');
    assert.equal(readded.data.agent.handle, grok.agent.handle);
    assert.equal(readded.data.token, null, 'credential: false creates no loose credential');
    assert.deepEqual(networkService.listGrants(readded.data.agent.id), []);
    assert.equal((await api('/api/network/agents', 'POST', { provider: 'xai', name: 'Bad', credential: 'no' })).status, 400);

    await new Promise(resolve => {
      server.close(resolve);
      const timer = setTimeout(() => server.closeAllConnections?.(), 50);
      timer.unref?.();
    });
    closed = true;
  } finally {
    if (!closed && server.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        const timer = setTimeout(() => server.closeAllConnections?.(), 50);
        timer.unref?.();
      });
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('a server bound to every interface announces a loopback address local connectors accept', async () => {
  const { readNetworkDiscovery } = await import('../src/agent-network-discovery.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-wildcard-'));
  const stateFile = path.join(dir, 'state.json');
  const server = createApp({
    store: new Store(stateFile), env: { DATA_FILE: stateFile }, accessToken: 'desktop-token',
    detectRuntimesImpl: async () => ({ runtimes: [] }), pullRequestWatchMs: 0,
  });
  await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
  try {
    assert.ok(server.agentNetwork);
    const { url } = readNetworkDiscovery(networkDiscoveryPath(stateFile));
    assert.equal(url, `http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
