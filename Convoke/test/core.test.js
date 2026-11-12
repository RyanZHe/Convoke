import { seededData } from './fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { newConversation, addMessage } from '../src/core.js';
import { buildAgentMessages } from '../src/providers.js';
import { createApp } from '../src/server.js';

const mockStore = () => ({ data: seededData(), save() {} });

test('chats validate titles and persist messages', () => {
  const data = seededData();
  const room = newConversation(data, 'Architecture');
  assert.equal(room.type, 'chat');
  assert.equal(Object.hasOwn(room, 'participantIds'), false);
  assert.equal(data.conversations.length, 3);
  const message = addMessage(data, room.id, 'you', 'Thoughts on database choice?');
  assert.equal(message.conversationId, room.id);
  assert.throws(() => newConversation(data, ''));
});



test('API persists messages and gives actionable errors when no local agent is enabled', async () => {
  const app = createApp({ store: mockStore(), env: {}, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const result = await fetch(`${base}/api/conversations/test-room/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: '@Builder how would you implement it?', mode: 'ask' }) });
    assert.equal(result.status, 424);
    const data = await result.json();
    assert.match(data.error, /No enabled local chat agent/);
    assert.equal(data.state.messages.filter(m => m.senderId === 'you').length, 1);
    assert.equal(data.state.messages.filter(m => m.senderId === 'local:codex').length, 0);
  } finally { app.close(); }
});

test('chat prompts answer directly without a persona', () => {
  assert.match(buildAgentMessages('you: Hello')[1].content, /you: Hello/);
  assert.doesNotMatch(buildAgentMessages('you: Hello')[0].content, /Builder|teammate|manager/i);
});

test('chats call one local agent and attribute the answer to the runtime', async () => {
  const store = mockStore();
  const requests = [];
  const runLocalAgentImpl = async options => {
    requests.push(options);
    return { content: 'I suggest a smaller scope.', runtimeId: options.runtime.id, runtimeName: options.runtime.name };
  };
  const app = createApp({ store, env: {}, runLocalAgentImpl, detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const response = await fetch(`${base}/api/conversations/test-room/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: '@Builder review this', mode: 'ask' }) });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(requests.length, 1);
    assert.match(requests[0].messages[0].content, /helpful AI assistant/);
    assert.equal(requests[0].runtime.id, 'codex');
    assert.equal(payload.state.messages.find(m => m.senderId === 'local:codex')?.runtimeId, 'codex');
    assert.equal(payload.state.messages.find(m => m.senderId === 'local:codex')?.body, 'I suggest a smaller scope.');
    assert.equal(payload.state.messages.filter(m => m.senderId === 'researcher').length, 0);
  } finally { app.close(); }
});


test('UI assets are served without an external build step', async () => {
  const app = createApp({ store: mockStore(), env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<title>Convoke<\/title>/);
    for (const [asset, type] of [['theme.js', 'text/javascript'], ['themes.css', 'text/css']]) {
      const resource = await fetch(`http://127.0.0.1:${app.address().port}/${asset}`);
      assert.equal(resource.status, 200, asset);
      assert.ok(resource.headers.get('content-type').startsWith(type), asset);
      assert.ok((await resource.text()).length > 0, asset);
    }
  } finally { app.close(); }
});
