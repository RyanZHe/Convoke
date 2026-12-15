import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import {
  NETWORK_TABS, contactFor, deliveryStateLabel, formatNetworkTranscript, networkAgentPresence,
  networkAttentionCount, networkProviderLabel, networkWakeLabel, orderedAgentPairs, parseAgentNetworkHash,
  relativeContactTime, setupTransportOptions, suggestedNetworkAgents, threadPreview, threadTitle,
} from '../public/agent-network.js';

test('Agent Network UI helpers describe honest presence, wake, delivery, and setup state', () => {
  const now = Date.parse('2026-12-15T10:00:00Z');
  assert.deepEqual(parseAgentNetworkHash('#agent-network'), { tab: 'agents' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/messages'), { tab: 'messages' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/unknown'), { tab: 'agents' });
  assert.equal(parseAgentNetworkHash('#chat'), null);
  assert.deepEqual(NETWORK_TABS.map(tab => tab.id), ['agents', 'messages', 'permissions', 'attention', 'diagnostics', 'migrate']);

  assert.equal(networkProviderLabel('openai'), 'ChatGPT / Dot');
  assert.equal(networkProviderLabel('custom'), 'custom');
  assert.equal(relativeContactTime(null), 'Never confirmed');
  assert.equal(relativeContactTime(new Date(now - 120_000).toISOString(), now), '2 min ago');
  const configured = networkAgentPresence({ status: 'active', last_seen_at: null }, now);
  assert.equal(configured.label, 'Configured · not connected yet');
  assert.doesNotMatch(configured.label, /online/i);
  const seen = networkAgentPresence({ status: 'active', last_seen_at: new Date(now - 300_000).toISOString() }, now);
  assert.match(seen.label, /^Last confirmed 5 min ago$/);
  assert.equal(networkAgentPresence({ status: 'paused' }, now).label, 'Paused');
  assert.equal(networkAgentPresence({ status: 'revoked' }, now).label, 'Revoked');

  assert.match(networkWakeLabel({ method: 'events', configured: true, expires_at: new Date(now + 60_000).toISOString() }, now), /Dot events active until/);
  assert.equal(networkWakeLabel({ method: 'events', configured: false, expired: true }, now), 'Dot events expired');
  assert.equal(networkWakeLabel({ method: 'webhook', configured: true }, now), 'Grok webhook configured');
  assert.equal(networkWakeLabel({ method: 'off', configured: false }, now), 'Wake off');
  assert.equal(deliveryStateLabel('QUEUED'), 'Queued');
  assert.equal(deliveryStateLabel('CLAIMED'), 'Claimed (lease active)');
  assert.equal(deliveryStateLabel('PROCESSED', 'processed'), 'Processed (processed)');
  assert.equal(deliveryStateLabel('DEFERRED', 'deferred'), 'Deferred (deferred)');

  assert.deepEqual(setupTransportOptions({ provider: 'openai' }).map(option => option.transport), ['local-mcp', 'oauth', 'local-launcher', 'remote']);
  assert.deepEqual(setupTransportOptions({ provider: 'anthropic' }).map(option => option.transport), ['local-mcp', 'local-launcher', 'remote']);
  assert.deepEqual(setupTransportOptions({ provider: 'xai' }).map(option => option.transport), ['local-launcher', 'remote']);
  assert.equal(setupTransportOptions({ provider: 'xai' })[0].app, 'grok');
});

test('Agent Network UI helpers cover permissions, legacy suggestions, threads, and transcripts', () => {
  const agents = [
    { id: 'ag_dot', name: 'Dot', provider: 'openai', status: 'active' },
    { id: 'ag_duet', name: 'Duet', provider: 'anthropic', status: 'active' },
    { id: 'ag_grok', name: 'Grok Bot', provider: 'xai', status: 'active' },
    { id: 'ag_old', name: 'Old', provider: 'openai', status: 'revoked' },
  ];
  assert.equal(orderedAgentPairs(agents.slice(0, 3)).length, 3);
  const denied = contactFor([], 'ag_dot', 'ag_duet');
  assert.equal(denied.send_allowed, false);
  assert.equal(denied.discoverable, false);
  const allowed = contactFor([{ from: 'ag_dot', to: 'ag_duet', send_allowed: true, receive_allowed: true, discoverable: true, paused: false, muted: false, allow_late_replies: false }], 'ag_dot', 'ag_duet');
  assert.equal(allowed.send_allowed, true);
  assert.deepEqual(suggestedNetworkAgents({ app: 'dot' }, agents).map(agent => agent.id), ['ag_dot'], 'revoked and unrelated providers are not suggested');
  assert.deepEqual(suggestedNetworkAgents({ app: 'grok' }, agents).map(agent => agent.id), ['ag_grok']);
  assert.deepEqual(suggestedNetworkAgents({ app: 'other' }, agents), []);
  assert.equal(networkAttentionCount({ stopped_chains: [1], failed_wakes: [1, 2], stale_leases: [1] }), 4);

  const thread = {
    id: 'dm_1',
    participants: [{ id: 'ag_dot', name: 'Dot' }, { id: 'ag_duet', name: 'Duet' }],
    last_message: { message_id: 'msg_1', preview: 'Latest preview' },
  };
  assert.equal(threadTitle(thread), 'Dot and Duet');
  assert.equal(threadPreview(thread), 'Latest preview');
  assert.equal(threadPreview({ last_message: null }), 'No messages yet');
  const messages = [
    {
      message_id: 'msg_1', thread_id: 'dm_1', from: { id: 'ag_dot', name: 'Dot' }, sender_kind: 'agent',
      recipient_id: 'ag_duet', created_at: '2026-12-15T10:00:00.000Z', text: 'First line\n<script>alert(1)</script>',
      delivery_state: 'QUEUED', delivery_ack: null,
    },
    {
      message_id: 'msg_2', thread_id: 'dm_1', from: { id: 'own_net_local', name: 'Owner' }, sender_kind: 'owner',
      recipient_id: 'ag_duet', created_at: '2026-12-15T10:01:00.000Z', text: 'Owner note', reply_to_id: 'msg_1',
      delivery_state: 'PROCESSED', delivery_ack: 'processed',
    },
  ];
  const transcript = formatNetworkTranscript(thread, messages, Date.parse('2026-12-15T11:00:00Z'));
  assert.match(transcript, /Convoke Agent Network direct thread: Dot and Duet/);
  assert.match(transcript, /Dot -> Duet \[Queued\]/);
  assert.match(transcript, /First line\n<script>alert\(1\)<\/script>/);
  assert.match(transcript, /Owner -> Duet \(reply to msg_1\) \[Processed \(processed\)\]/);
});

test('Agent Network page, navigation, module script, and CSS are wired into the app', async () => {
  const root = new URL('..', import.meta.url);
  const html = fs.readFileSync(new URL('public/index.html', root), 'utf8');
  const app = fs.readFileSync(new URL('public/app.js', root), 'utf8');
  const server = fs.readFileSync(new URL('src/server.js', root), 'utf8');
  const css = fs.readFileSync(new URL('public/styles.css', root), 'utf8');
  assert.match(html, /id="openAgentNetwork"[^>]*href="#agent-network"|href="#agent-network"[^>]*id="openAgentNetwork"/);
  assert.match(html, /id="agentNetworkPage"/);
  assert.match(html, /id="agentNetworkPageBody"/);
  assert.match(html, /id="agentNetworkBadge"/);
  assert.match(app, /import \{ installAgentNetwork, parseAgentNetworkHash \} from '\.\/agent-network\.js';/);
  assert.match(app, /const agentNetworkController = installAgentNetwork\(\{/);
  assert.match(app, /agentNetworkController\.render\(networkRoute\.tab/);
  assert.match(app, /Boolean\(parseAgentNetworkHash\(\)\)/);
  assert.match(server, /allowedAssets\.set\('\/agent-network\.js'/);
  assert.match(css, /\.network-messages-layout/);
  assert.match(css, /\.network-agent-card/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-ui-'));
  const stateFile = path.join(dir, 'state.json');
  const httpServer = createApp({ store: new Store(stateFile), env: { DATA_FILE: stateFile }, detectRuntimesImpl: async () => ({ runtimes: [] }), pullRequestWatchMs: 0 });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${httpServer.address().port}`;
    const moduleResponse = await fetch(base + '/agent-network.js');
    assert.equal(moduleResponse.status, 200);
    const source = await moduleResponse.text();
    assert.match(source, /export function installAgentNetwork/);
    assert.match(source, /export function parseAgentNetworkHash/);
    const pageResponse = await fetch(base + '/');
    assert.equal(pageResponse.status, 200);
    assert.match(await pageResponse.text(), /id="agentNetworkPage"/);
  } finally {
    await new Promise(resolve => {
      httpServer.close(resolve);
      const timer = setTimeout(() => httpServer.closeAllConnections?.(), 50);
      timer.unref?.();
    });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
