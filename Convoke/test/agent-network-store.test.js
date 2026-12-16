import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { AgentNetworkService, agentNetworkDbPath } from '../src/agent-network-service.js';
import { AGENT_NETWORK_MIGRATIONS, AGENT_NETWORK_SCHEMA_VERSION, AgentNetworkStore } from '../src/agent-network-store.js';
import { networkWorkspace, threeAgents } from './agent-network-fixtures.js';

const SERVICE_URL = new URL('../src/agent-network-service.js', import.meta.url).href;

test('store migrates a WAL SQLite database with all network tables, foreign keys, and durable pragmas', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    assert.equal(service.store.schemaVersion, AGENT_NETWORK_SCHEMA_VERSION);
    assert.equal(agentNetworkDbPath(path.join(ws.dir, 'state.json')), path.join(path.resolve(ws.dir), 'agent-network.sqlite'));
    const tables = service.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(row => row.name);
    for (const expected of [
      'agents', 'agent_grants', 'audit_events', 'chains', 'contacts', 'counters', 'deliveries',
      'idempotency_keys', 'messages', 'network_event_subscriptions', 'network_legacy_links',
      'network_oauth', 'thread_members', 'threads', 'wake_outbox',
    ]) assert.ok(tables.includes(expected), `missing table ${expected}`);
    assert.equal(service.store.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(service.store.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(service.store.db.prepare('PRAGMA synchronous').get().synchronous, 2);
    assert.equal(service.store.db.prepare('PRAGMA user_version').get().user_version, AGENT_NETWORK_SCHEMA_VERSION);
  } finally {
    await ws.close();
  }
});

test('existing v1 databases migrate additively to the current schema without losing data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-upgrade-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  try {
    // Seed with plain SQL: today's registry writes columns that a v1 database does not have yet.
    const old = new AgentNetworkService({ filename, migrations: [AGENT_NETWORK_MIGRATIONS[0]] });
    const dotId = 'ag_00000000-0000-4000-8000-0000000000d1';
    const grantId = 'grt_00000000-0000-4000-8000-0000000000d1';
    const at = new Date().toISOString();
    old.store.db.prepare(`
      INSERT INTO agents (id, owner_network_id, provider, handle, display_name, description, status, created_at, revoked_at, last_seen_at)
      VALUES (?, ?, 'openai', 'dot', 'Dot', NULL, 'active', ?, NULL, NULL)
    `).run(dotId, old.ownerNetworkId, at);
    old.store.db.prepare(`
      INSERT INTO agent_grants (id, agent_id, owner_network_id, resource, kind, scopes, credential_hash, issued_at)
      VALUES (?, ?, ?, ?, 'local', '["agent:read"]', 'hash-v1', ?)
    `).run(grantId, dotId, old.ownerNetworkId, `/mcp/network/${dotId}`, at);
    assert.equal(old.store.schemaVersion, 1);
    old.close();

    const upgraded = new AgentNetworkService({ filename });
    assert.equal(upgraded.store.schemaVersion, AGENT_NETWORK_SCHEMA_VERSION);
    assert.equal(upgraded.getAgent(dotId).name, 'Dot');
    assert.equal(upgraded.store.db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('network_oauth', 'network_event_subscriptions')").get().count, 2);
    assert.equal(upgraded.store.db.prepare('SELECT connector FROM agent_grants WHERE id = ?').get(grantId).connector, null, 'existing grants gain an empty connector column');
    assert.equal(upgraded.issueConnectorGrant(dotId, 'launcher').grant.connector, 'launcher');
    upgraded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('the v6 migration opens contacts between existing non-revoked agents and keeps pause settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-contacts-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  try {
    const old = new AgentNetworkService({ filename, migrations: AGENT_NETWORK_MIGRATIONS.slice(0, 5) });
    const at = new Date().toISOString();
    const insertAgent = old.store.db.prepare(`
      INSERT INTO agents (id, owner_network_id, provider, handle, display_name, description, status, created_at, revoked_at, last_seen_at)
      VALUES (?, ?, 'other', ?, ?, NULL, ?, ?, NULL, NULL)
    `);
    const ids = {
      dot: 'ag_00000000-0000-4000-8000-0000000000a1',
      duet: 'ag_00000000-0000-4000-8000-0000000000a2',
      grok: 'ag_00000000-0000-4000-8000-0000000000a3',
      gone: 'ag_00000000-0000-4000-8000-0000000000a4',
    };
    insertAgent.run(ids.dot, old.ownerNetworkId, 'dot', 'Dot', 'active', at);
    insertAgent.run(ids.duet, old.ownerNetworkId, 'duet', 'Duet', 'paused', at);
    insertAgent.run(ids.grok, old.ownerNetworkId, 'grok', 'Grok', 'active', at);
    insertAgent.run(ids.gone, old.ownerNetworkId, 'gone', 'Gone', 'revoked', at);
    old.store.db.prepare(`
      INSERT INTO contacts (sender_id, recipient_id, discoverable, send_allowed, receive_allowed, paused, muted, allow_late_replies, updated_at)
      VALUES (?, ?, 0, 0, 0, 1, 1, 1, ?)
    `).run(ids.dot, ids.duet, at);
    assert.equal(old.store.schemaVersion, 5);
    old.close();

    const upgraded = new AgentNetworkService({ filename });
    const contacts = upgraded.listContacts();
    assert.equal(contacts.length, 6, 'every ordered pair of the three non-revoked agents');
    assert.ok(contacts.every(item => item.discoverable && item.send_allowed && item.receive_allowed));
    assert.ok(contacts.every(item => item.from !== ids.gone && item.to !== ids.gone), 'revoked agents stay disconnected');
    const kept = upgraded.getContact(ids.dot, ids.duet);
    assert.deepEqual([kept.paused, kept.muted, kept.allow_late_replies], [true, true, true], 'existing pause, mute, and late-reply settings are kept');
    upgraded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('the v7 migration frees handles held by revoked agents', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-handles-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  try {
    const old = new AgentNetworkService({ filename, migrations: AGENT_NETWORK_MIGRATIONS.slice(0, 6) });
    const at = new Date().toISOString();
    const insertAgent = old.store.db.prepare(`
      INSERT INTO agents (id, owner_network_id, provider, handle, display_name, description, status, created_at, revoked_at, last_seen_at)
      VALUES (?, ?, 'openai', ?, 'Dot', NULL, ?, ?, ?, NULL)
    `);
    const revokedId = 'ag_00000000-0000-4000-8000-0000000000b1';
    const activeId = 'ag_00000000-0000-4000-8000-0000000000b2';
    insertAgent.run(revokedId, old.ownerNetworkId, 'dot', 'revoked', at, at);
    insertAgent.run(activeId, old.ownerNetworkId, 'dot-2', 'active', at, null);
    old.close();

    const upgraded = new AgentNetworkService({ filename });
    assert.equal(upgraded.getAgent(revokedId).handle, '~removed-00000000-0000-4000-8000-0000000000b1');
    assert.equal(upgraded.getAgent(activeId).handle, 'dot-2', 'active agents keep their handle');
    assert.equal(upgraded.createAgent({ provider: 'openai', name: 'Dot', handle: 'dot' }).agent.handle, 'dot');
    upgraded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('a newer database schema fails closed and leaves the file unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-schema-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  try {
    const service = new AgentNetworkService({ filename });
    service.createAgent({ provider: 'openai', name: 'Dot' });
    service.close();

    const newerVersion = AGENT_NETWORK_SCHEMA_VERSION + 1;
    const raw = new DatabaseSync(filename);
    raw.exec(`PRAGMA user_version = ${newerVersion}`);
    raw.close();

    let thrown;
    try {
      new AgentNetworkService({ filename });
    } catch (error) {
      thrown = error;
    }
    assert.equal(thrown?.code, 'SCHEMA_NEWER');
    assert.equal(thrown.schemaVersion, newerVersion);
    assert.equal(thrown.supportedVersion, AGENT_NETWORK_SCHEMA_VERSION);

    const check = new DatabaseSync(filename);
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, newerVersion);
    assert.equal(check.prepare('SELECT COUNT(*) AS count FROM agents').get().count, 1);
    check.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('a failed migration rolls back its DDL and keeps schema version zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-migration-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  try {
    assert.throws(() => new AgentNetworkStore(filename, {
      migrations: [{ version: 1, sql: 'CREATE TABLE half_applied (id TEXT); THIS IS NOT SQL;' }],
    }));
    const raw = new DatabaseSync(filename);
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 0);
    assert.equal(raw.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'half_applied'").get().count, 0);
    raw.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('nested transactions roll back every network mutation together', async () => {
  const ws = await networkWorkspace();
  try {
    const service = ws.service;
    const { dot } = threeAgents(service);
    const beforeAgents = service.listAgents().length;
    const beforeAudit = service.listAudit({ limit: 100 }).events.length;
    assert.throws(() => service.store.transaction(() => {
      service.createAgent({ provider: 'openai', name: 'Rollback Bot' });
      throw new Error('abort outer transaction');
    }), /abort outer transaction/);
    assert.equal(service.listAgents().length, beforeAgents);
    assert.equal(service.listAudit({ limit: 100 }).events.length, beforeAudit);
    assert.equal(service.authenticate(dot.token).agentId, dot.agent.id);
  } finally {
    await ws.close();
  }
});

test('a committed message survives an abrupt process exit without close and stays idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-crash-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  try {
    const script = `
      import { AgentNetworkService } from ${JSON.stringify(SERVICE_URL)};
      const service = new AgentNetworkService({ filename: ${JSON.stringify(filename)} });
      const dot = service.createAgent({ provider: 'openai', name: 'Dot' });
      const duet = service.createAgent({ provider: 'anthropic', name: 'Duet' });
      service.setMutualContact(dot.agent.id, duet.agent.id, { discoverable: true, sendAllowed: true, receiveAllowed: true });
      const sent = service.messageSend(service.authenticate(dot.token), {
        to: duet.agent.id, text: 'Survives abrupt exit', clientMessageId: 'crash-1', replyExpected: true,
      });
      process.stdout.write(JSON.stringify({ dotToken: dot.token, duetToken: duet.token, sent }));
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const created = JSON.parse(child.stdout);

    const service = new AgentNetworkService({ filename });
    try {
      const duet = service.authenticate(created.duetToken);
      const inbox = service.inboxRead(duet, { ifNeeded: true });
      assert.equal(inbox.items.length, 1);
      assert.equal(inbox.items[0].message_id, created.sent.message_id);
      assert.equal(inbox.items[0].delivery_id, created.sent.delivery_id);
      assert.equal(inbox.items[0].text, 'Survives abrupt exit');

      const dot = service.authenticate(created.dotToken);
      const retried = service.messageSend(dot, {
        to: inbox.items[0].recipient_id, text: 'Survives abrupt exit', clientMessageId: 'crash-1', replyExpected: true,
      });
      assert.equal(retried.message_id, created.sent.message_id);
      assert.equal(retried.delivery_id, created.sent.delivery_id);
      assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 1);
      assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM deliveries').get().count, 1);
    } finally {
      service.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
