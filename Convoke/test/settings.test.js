import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, configuredAgents } from '../src/core.js';
import { createApp } from '../src/server.js';

test('agent settings persist and control replies without losing history', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'teammates-settings-'));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const calls = [];
  const app = createApp({ store, env: {}, detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', name: 'Claude Code', enabled: true, executablePath: '/claude' }] }), runLocalAgentImpl: async options => {
    calls.push(options);
    return { content: 'Configured reply', runtimeId: 'claude', runtimeName: 'Claude Code' };
  } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const send = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const agents = configuredAgents(store.data).map(a => ({ ...a, enabled: a.id === 'builder' }));
    Object.assign(agents[1], { name: 'Ada', title: 'Lead engineer', model: '', modelRole: 'Always explain implementation tradeoffs.' });
    assert.equal((await send('/api/settings/agents', 'PUT', { agents })).status, 200);
    assert.equal(new Store(filename).data.agentSettings.builder.name, 'Ada');
    assert.equal(store.data.conversations.length, 2);
    assert.equal((await send('/api/conversations/product-room/messages', 'POST', { body: 'Review this plan', mode: 'discuss' })).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].runtime.id, 'claude');
    assert.match(calls[0].messages[0].content, /Always explain implementation tradeoffs/);
    assert.match(calls[0].messages[0].content, /Ada/);
    assert.equal((await send('/api/conversations', 'POST', { title: 'Disabled', participantIds: ['manager'] })).status, 400);
    assert.equal((await send('/api/conversations/product-room/messages', 'POST', { body: '@Manager review', mode: 'discuss' })).status, 424);
    assert.equal((await send('/api/conversations/product-room/messages', 'POST', { body: 'Build it', mode: 'delegate', assignee: 'manager' })).status, 424);
    assert.equal(calls.length, 1);
    assert.equal((await send('/api/settings/agents', 'PUT', { agents: agents.map(a => ({ ...a, enabled: false })) })).status, 400);
    assert.equal(store.data.agentSettings.builder.enabled, true);
    assert.equal((await send('/api/settings/agents', 'PUT', { agents: agents.map(a => ({ ...a, modelRole: '' })) })).status, 400);
    const crossOrigin = await fetch(base + '/api/settings/agents', { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: 'http://other.example' }, body: JSON.stringify({ agents }) });
    assert.equal(crossOrigin.status, 403);
  } finally { await new Promise(resolve => app.close(resolve)); rmSync(dir, { recursive: true, force: true }); }
});
