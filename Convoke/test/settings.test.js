import { seededData } from './fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, seededData as emptyData } from '../src/core.js';
import { createApp } from '../src/server.js';
import { codexWorkspaceMcpConfig } from '../src/native-codex.js';
import { claudeSdkOptions } from '../src/sdk-worker.js';

test('legacy conversations retain history and runtime settings while removing persona settings', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'convoke-migration-'));
  try {
    const filename = path.join(dir, 'state.json');
    const data = seededData();
    data.conversations[0].type = 'group';
    data.conversations[0].participantIds = ['manager', 'builder'];
    data.agentSettings = { builder: { enabled: false, modelRole: 'Old persona' } };
    data.runtimeSettings = { codex: { enabled: true } };
    data.messages.push({ id: 'old', conversationId: 'test-room', senderId: 'builder', body: 'Historical reply' });
    writeFileSync(filename, JSON.stringify(data));
    const migrated = new Store(filename).data;
    assert.deepEqual(migrated.messages, data.messages);
    assert.deepEqual(migrated.runtimeSettings, data.runtimeSettings);
    assert.deepEqual(migrated.conversations.map(c => c.id), data.conversations.map(c => c.id));
    assert.equal(migrated.conversations[0].type, 'chat');
    assert.equal(Object.hasOwn(migrated.conversations[0], 'participantIds'), false);
    assert.equal(Object.hasOwn(migrated, 'agentSettings'), false);
    assert.deepEqual(new Store(filename).data, migrated);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('persona settings API is removed and state exposes no roster', async () => {
  const store = { data: seededData(), save() {} };
  const app = createApp({ store, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const response = await fetch(base + '/api/settings/agents', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 404);
    const state = await (await fetch(base + '/api/state')).json();
    assert.equal(Object.hasOwn(state, 'teammates'), false);
    assert.equal(Object.hasOwn(state.capabilities, 'assignees'), false);
  } finally { await new Promise(resolve => app.close(resolve)); }
});

test('MCP and skills are opt-in per project or conversation and Compare shares the same toolset', async t => {
  const store = { data: seededData(), save() {} };
  const projectPath = process.cwd();
  store.data.conversations[0].project = { path: projectPath, access: 'read' };
  store.data.conversations[1].project = { path: projectPath, access: 'read' };
  const mcp = { id: 'docs', kind: 'mcp', name: 'Docs', url: 'https://example.test/mcp', tools: ['search'], tokenEnv: 'FIXTURE_TOKEN' };
  const skill = { id: 'style', kind: 'skill', name: 'Style', instructions: 'Use fixture vocabulary.' };
  const calls = [];
  const ids = ['codex', 'claude'];
  const server = createApp({
    store, env: { FIXTURE_TOKEN: 'fixture-secret' },
    detectRuntimesImpl: async () => ({ runtimes: ids.map(id => ({ id, name: id, enabled: true, installed: true, executablePath: id })) }),
    discoverChatModelsImpl: async () => ({}),
    runLocalAgentImpl: async options => { calls.push(options); return { runtimeId: options.runtime.id, content: 'Answer' }; },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function send(route, method, data, expected = 200) {
    const response = await fetch(base + '/api/' + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const result = await response.json();
    assert.equal(response.status, expected, result.error);
    return result;
  }
  await send('settings/workspace-tools', 'PUT', { items: [{ ...mcp, url: 'file:///tmp/socket' }] }, 400);
  const config = await send('settings/workspace-tools', 'PUT', { items: [mcp, skill] });
  assert.doesNotMatch(JSON.stringify(config), /fixture-secret/);
  const options = { body: 'Compare answers', mode: 'compare', compareRuntimeIds: ids };
  await send('conversations/test-room/messages', 'POST', options);
  assert.ok(calls.every(call => !call.workspaceMcp && !call.messages[0].content.includes(skill.instructions)));
  await send('conversations/test-room/workspace-tools', 'PUT', { scope: 'project', projectPath, ids: ['docs', 'style'] });
  await send('conversations/test-chat/messages', 'POST', options);
  for (const call of calls.slice(-2)) {
    assert.deepEqual(call.workspaceMcp, [mcp]);
    assert.match(call.messages[0].content, /Use fixture vocabulary/);
  }
  await send('conversations/test-chat/workspace-tools', 'PUT', { scope: 'conversation', ids: [] });
  await send('conversations/test-chat/messages', 'POST', options);
  assert.ok(calls.slice(-2).every(call => !call.workspaceMcp && !call.messages[0].content.includes(skill.instructions)));
  await send('conversations/test-chat/workspace-tools', 'PUT', { scope: 'conversation', ids: null });
  assert.equal((await send('conversations/test-chat/workspace-tools', 'GET')).conversationIds, null);
  assert.deepEqual(codexWorkspaceMcpConfig([mcp])['mcp_servers.workspace_docs.enabled_tools'], ['search']);
  const claude = claudeSdkOptions({ runtime: { id: 'claude' }, workspaceMcp: [mcp] }, { FIXTURE_TOKEN: 'fixture-secret' });
  assert.equal(claude.mcpServers.workspace_docs.headers.Authorization, 'Bearer fixture-secret');
  assert.deepEqual(claude.allowedTools, ['mcp__workspace_docs__search']);
  assert.equal((await claude.canUseTool('mcp__workspace_docs__delete', {})).behavior, 'deny');
});

test('new workspaces have no starter conversations', () => {
  assert.deepEqual(emptyData().conversations, []);
  assert.deepEqual(emptyData().messages, []);
});

test('starter cleanup removes their messages and task links once while preserving user chats', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'convoke-starters-'));
  try {
    const filename = path.join(dir, 'state.json');
    const data = seededData();
    delete data.starterConversationsRemoved;
    data.conversations.push(
      { id: 'product-room', title: 'Product Lab' },
      { id: 'manager-dm', title: 'Chat' },
      { id: 'custom-builder', title: 'Builder' },
      { id: 'custom-manager', title: 'Manager' },
    );
    data.messages.push({ id: 'removed', conversationId: 'product-room', body: 'Starter history' });
    data.tasks.push({ id: 'removed-task', conversationId: 'custom-builder' }, { id: 'keep-task', conversationId: 'test-chat' });
    writeFileSync(filename, JSON.stringify(data));
    const migrated = new Store(filename);
    assert.deepEqual(migrated.data.conversations.map(c => c.id), ['test-room', 'test-chat']);
    assert.deepEqual(migrated.data.messages, data.messages.filter(m => m.id !== 'removed'));
    assert.deepEqual(migrated.data.tasks.map(t => t.id), ['keep-task']);
    migrated.data.conversations.push({ id: 'user-created', title: 'Manager' });
    migrated.save();
    assert.equal(new Store(filename).data.conversations.at(-1).id, 'user-created');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
