import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import {
  NETWORK_AGENT_PRESETS, NETWORK_SECTIONS, agentConnectionState, chainStopText, agentInitials, connectedNote, connectionCheckSummary,
  chatDeliveryLabel, chatTime, desktopWakeResultText, wakeFailureText, defaultComposerRecipient, mergeThreadMessages, deliveryStateLabel, recommendedConnect, uniqueAgentName, visibleNetworkAgents, formatNetworkTranscript, networkAgentPresence,
  networkAttentionCount, networkProviderLabel, networkWakeLabel, parseAgentNetworkHash,
  relativeContactTime, setupTransportOptions, suggestedNetworkAgents, threadPreview, threadTitle,
} from '../public/agent-network.js';

test('Agent Network UI helpers describe honest presence, wake, delivery, and setup state', () => {
  const now = Date.parse('2026-12-15T10:00:00Z');
  assert.deepEqual(parseAgentNetworkHash('#agent-network'), { section: 'agents' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/conversations'), { section: 'conversations' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/unknown'), { section: 'agents' });
  assert.equal(parseAgentNetworkHash('#chat'), null);
  assert.deepEqual(NETWORK_SECTIONS, ['agents', 'conversations', 'attention', 'troubleshooting']);
  // Links to the old tabs land on the matching section of the single page.
  assert.deepEqual(parseAgentNetworkHash('#agent-network/messages'), { section: 'conversations' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/attention'), { section: 'attention' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/diagnostics'), { section: 'troubleshooting' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/migrate'), { section: 'troubleshooting' });
  assert.deepEqual(parseAgentNetworkHash('#agent-network/permissions'), { section: 'agents' });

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
  assert.equal(networkWakeLabel({ method: 'desktop', configured: true, desktop: { app_name: 'Claude' } }, now), 'Desktop wake on in Claude');
  assert.match(desktopWakeResultText('Duet', 'Claude', 'sent', { setup: true }), /Sent Duet's instructions to Claude/);
  assert.equal(desktopWakeResultText('Duet', 'Claude', 'sent'), 'Asked Duet to check its messages in Claude.');
  assert.match(desktopWakeResultText('Duet', 'Claude', 'ready'), /ready/);
  assert.match(desktopWakeResultText('Duet', 'Claude', 'window', { setup: true }), /Open one Claude window/);
  assert.match(desktopWakeResultText('Duet', 'Claude', 'window'), /Couldn't find Duet's chat/);
  assert.match(desktopWakeResultText('Duet', 'Claude', 'busy'), /draft or a reply/);
  assert.match(desktopWakeResultText('Duet', null, 'failed'), /Check that the app is open/);
  assert.equal(wakeFailureText('Duet', { last_result: 'desktop_window', desktop: { app_name: 'Claude' } }), "Couldn't notify Duet: its chat wasn't showing in Claude.");
  assert.equal(wakeFailureText('Duet', { last_result: 'no_channel' }), "Couldn't notify Duet about new messages.");
  assert.equal(deliveryStateLabel('QUEUED'), 'Queued');
  assert.equal(deliveryStateLabel('CLAIMED'), 'Claimed (lease active)');
  assert.equal(deliveryStateLabel('PROCESSED', 'processed'), 'Processed (processed)');
  assert.equal(deliveryStateLabel('DEFERRED', 'deferred'), 'Deferred (deferred)');

  assert.deepEqual(setupTransportOptions({ provider: 'openai' }).map(option => option.transport), ['local-mcp', 'oauth', 'local-launcher', 'remote']);
  assert.deepEqual(setupTransportOptions({ provider: 'anthropic' }).map(option => option.transport), ['local-mcp', 'local-launcher', 'remote']);
  assert.deepEqual(setupTransportOptions({ provider: 'xai' }).map(option => option.transport), ['local-launcher', 'remote']);
  assert.equal(setupTransportOptions({ provider: 'xai' })[0].app, 'grok');
});

test('Agent Network agent cards pick a connection, unique names, and one plain status', () => {
  const now = Date.parse('2026-12-15T10:00:00Z');
  assert.deepEqual(NETWORK_AGENT_PRESETS.map(preset => preset.provider), ['openai', 'anthropic', 'xai']);
  assert.deepEqual(recommendedConnect({ provider: 'openai' }), { transport: 'local-mcp', app: 'dot', label: 'Connect to Dot' });
  assert.deepEqual(recommendedConnect({ provider: 'anthropic' }), { transport: 'local-mcp', app: 'duet', label: 'Connect to Duet' });
  assert.equal(recommendedConnect({ provider: 'xai' }).app, 'grok');
  assert.equal(recommendedConnect({ provider: 'other' }).transport, 'local-launcher');

  const agents = [{ name: 'Dot', status: 'active' }, { name: 'Dot 2', status: 'active' }, { name: 'Duet', status: 'revoked' }];
  assert.equal(uniqueAgentName('Dot', agents), 'Dot 3');
  assert.equal(uniqueAgentName('Duet', agents), 'Duet', 'removed agents do not hold their name');
  assert.equal(uniqueAgentName('Grok Bot', agents), 'Grok Bot');

  const active = { id: 'ag_a', status: 'active', grants: [{ revoked_at: null }] };
  assert.deepEqual(agentConnectionState({ ...active, grants: [] }, null, now), { state: 'disconnected', label: 'Not connected', tone: 'warn' });
  assert.equal(agentConnectionState(active, null, now).state, 'disconnected', 'a credential nobody has used is not a connection');
  assert.equal(agentConnectionState(active, { dot: { installed: true } }, now).label, 'Added to Dot · not used yet');
  assert.equal(agentConnectionState(active, { launcher: { installed: true } }, now).label, 'Launcher ready · not used yet');
  const seen = { ...active, last_seen_at: new Date(now - 120_000).toISOString() };
  assert.deepEqual(agentConnectionState(seen, { dot: { installed: true } }, now), { state: 'connected', label: 'Connected · seen 2 min ago', tone: 'ok' });
  assert.equal(agentConnectionState({ ...seen, grants: [{ revoked_at: now }] }, null, now).state, 'disconnected');
  assert.equal(agentConnectionState({ ...active, status: 'paused' }, null, now).label, 'Paused');
  assert.equal(agentConnectionState({ status: 'revoked' }, { duet: { installed: true }, launcher: { installed: true } }, now).label, 'Removed · still set up in Duet and launcher');

  const list = [{ id: 'ag_1', status: 'active' }, { id: 'ag_2', status: 'revoked' }, { id: 'ag_3', status: 'revoked' }];
  assert.deepEqual(visibleNetworkAgents(list, { ag_3: { dot: { installed: true } } }).map(agent => agent.id), ['ag_1', 'ag_3'],
    'removed agents are hidden unless they left setup behind');

  assert.equal(connectedNote({ name: 'Dot' }, { transport: 'local-mcp', app: 'dot' }), 'Added to Dot. Restart Dot so it loads the connection.');
  assert.match(connectedNote({ name: 'Grok Bot' }, { transport: 'local-launcher', launcher: 'C:/x.cmd' }), /C:\/x\.cmd/);
  assert.equal(connectionCheckSummary('Duet', { configured: true, currently_waiting: true, pending_deliveries: 1 }), 'Duet is connected and listening for messages. 1 message waiting.');
  assert.match(connectionCheckSummary('Duet', { configured: false }), /no working connection/);
  assert.match(connectionCheckSummary('Duet', { configured: true, connected_once: false }), /hasn't connected yet/);
  assert.equal(agentInitials('Grok Bot'), 'GB');
  assert.equal(agentInitials('dot'), 'D');
  assert.equal(agentInitials(''), '?');
});

test('Agent Network UI helpers cover legacy suggestions, threads, and transcripts', () => {
  const agents = [
    { id: 'ag_dot', name: 'Dot', provider: 'openai', status: 'active' },
    { id: 'ag_duet', name: 'Duet', provider: 'anthropic', status: 'active' },
    { id: 'ag_grok', name: 'Grok Bot', provider: 'xai', status: 'active' },
    { id: 'ag_old', name: 'Old', provider: 'openai', status: 'revoked' },
  ];
  assert.deepEqual(suggestedNetworkAgents({ app: 'dot' }, agents).map(agent => agent.id), ['ag_dot'], 'revoked and unrelated providers are not suggested');
  assert.deepEqual(suggestedNetworkAgents({ app: 'grok' }, agents).map(agent => agent.id), ['ag_grok']);
  assert.deepEqual(suggestedNetworkAgents({ app: 'other' }, agents), []);
  assert.equal(networkAttentionCount({ stopped_chains: [1], failed_wakes: [1, 2], stale_leases: [1] }), 3, 'interrupted reads recover on their own and are not counted');
  assert.equal(chainStopText({ stop_reason: 'message_limit', message_count: 6 }), "Paused after 6 messages so the agents don't loop.");
  assert.match(chainStopText({ stop_reason: 'depth_limit' }), /back and forth/);
  assert.match(chainStopText({ stop_reason: 'expired' }), /more than a day/);
  assert.equal(chainStopText({ stop_reason: 'owner_stopped' }), 'You paused this conversation.');
  assert.equal(chainStopText({}), 'This conversation is paused.');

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

test('Agent Network chat view helpers use plain delivery words, short times, and safe paging', () => {
  assert.equal(chatDeliveryLabel('QUEUED'), 'Waiting');
  assert.equal(chatDeliveryLabel('CLAIMED'), 'Being read');
  assert.equal(chatDeliveryLabel('PROCESSED', 'processed'), 'Read');
  assert.equal(chatDeliveryLabel('PROCESSED', 'no_reply'), 'Read · no reply needed');
  assert.equal(chatDeliveryLabel('DEFERRED', 'deferred'), 'Will retry later');
  assert.equal(chatDeliveryLabel('BLOCKED'), 'Blocked');
  assert.equal(chatDeliveryLabel('CANCELED'), 'Canceled');
  assert.equal(chatDeliveryLabel(undefined), '', 'messages without a delivery show no status');

  const now = new Date(2026, 11, 15, 16, 30).getTime();
  const today = new Date(2026, 11, 15, 9, 5);
  assert.equal(chatTime(today.toISOString(), now), today.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  const earlier = chatTime(new Date(2026, 11, 3, 9, 5).toISOString(), now);
  assert.notEqual(earlier, today.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  assert.match(earlier, /3/, 'older messages include the date');
  assert.doesNotMatch(earlier, /2026/, 'the year is left out for this year');
  assert.match(chatTime(new Date(2025, 5, 1, 9, 5).toISOString(), now), /2025/);
  assert.equal(chatTime(null, now), '');
  assert.equal(chatTime('not a date', now), '');

  const msg = id => ({ message_id: id });
  const latest = { items: [msg('m3'), msg('m4')], has_more: true, next_cursor: '3' };
  assert.deepEqual(mergeThreadMessages(null, latest).items.map(item => item.message_id), ['m3', 'm4']);
  const loaded = { items: [msg('m1'), msg('m2'), msg('m3'), msg('m4')], hasMore: false };
  const refreshed = { items: [msg('m4'), msg('m5')], has_more: true };
  const merged = mergeThreadMessages(loaded, refreshed);
  assert.deepEqual(merged.items.map(item => item.message_id), ['m1', 'm2', 'm3', 'm4', 'm5'], 'earlier pages stay after a refresh');
  assert.equal(merged.earlier, loaded);
  const gap = mergeThreadMessages(loaded, { items: [msg('m9'), msg('m10')], has_more: true });
  assert.deepEqual(gap.items.map(item => item.message_id), ['m9', 'm10'], 'a gap drops the earlier pages instead of hiding messages');
  assert.equal(gap.earlier, null);

  const thread = { participants: [{ id: 'ag_dot', name: 'Dot' }, { id: 'ag_duet', name: 'Duet' }] };
  assert.equal(defaultComposerRecipient(thread, []), 'ag_dot');
  assert.equal(defaultComposerRecipient(thread, [{ recipient_id: 'ag_dot' }, { recipient_id: 'ag_duet' }]), 'ag_duet', 'defaults to whoever is expected to act next');
  assert.equal(defaultComposerRecipient(thread, [{ recipient_id: 'ag_gone' }]), 'ag_dot');
  assert.equal(defaultComposerRecipient({}, []), '');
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
  assert.match(app, /agentNetworkController\.render\(networkRoute\.section/);
  assert.match(app, /Boolean\(parseAgentNetworkHash\(\)\)/);
  assert.match(server, /allowedAssets\.set\('\/agent-network\.js'/);
  assert.match(css, /\.network-messages-layout/);
  assert.match(css, /\.network-chat-composer/);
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
