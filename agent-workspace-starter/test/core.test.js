import test from 'node:test';
import assert from 'node:assert/strict';
import { seededData, newConversation, addMessage, mentionedParticipants, discussionTargets } from '../src/core.js';
import { buildAgentMessages, compareModelsFromEnv, callOpenRouter } from '../src/providers.js';
import { createPaperclipTask } from '../src/paperclip.js';
import { createApp } from '../src/server.js';

const mockStore = () => ({ data: seededData(), save() {} });

test('group rooms validate participants and persist messages', () => {
  const data = seededData();
  const room = newConversation(data, 'Architecture', ['manager', 'builder']);
  assert.equal(room.type, 'group');
  assert.equal(data.conversations.length, 3);
  const message = addMessage(data, room.id, 'you', 'Thoughts on database choice?');
  assert.equal(message.conversationId, room.id);
  assert.throws(() => newConversation(data, 'Invalid', ['ghost']));
});

test('@mentions target only listed participants; rounds bounded', () => {
  const room = { participantIds: ['manager', 'builder', 'researcher'] };
  assert.deepEqual(mentionedParticipants('Ask @Builder and @Researcher', room.participantIds), ['builder', 'researcher']);
  assert.deepEqual(discussionTargets(room, '@Builder check the plan'), ['builder']);
  assert.deepEqual(discussionTargets(room, 'Everyone?', 'discuss'), ['manager', 'builder', 'researcher']);
  assert.deepEqual(discussionTargets(room, 'Only manager?', 'ask'), ['manager']);
  assert.deepEqual(discussionTargets(room, '@Builder and @Researcher', 'ask'), ['builder']);
});

test('OpenRouter Fusion uses real model slug and forced tool call', async () => {
  let request;
  const fakeFetch = async (url, opts) => {
    request = { url, headers: opts.headers, payload: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Synthesized answer' } }], model: 'provider/judge' }) };
  };
  const result = await callOpenRouter({ model: 'openrouter/fusion', messages: [{ role: 'user', content: 'Compare X and Y' }], apiKey: 'redacted', fetchImpl: fakeFetch, forceFusion: true });
  assert.equal(request.payload.model, 'openrouter/fusion');
  assert.equal(request.payload.tool_choice, 'required');
  assert.equal(result.content, 'Synthesized answer');
});

test('Paperclip bridge builds assigned task with an origin link', async () => {
  let called;
  const fakeFetch = async (url, opts) => {
    called = { url, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ id: 'issue-42', status: 'todo', identifier: 'PROJ-42' }) };
  };
  const config = { baseUrl: 'http://127.0.0.1:3100', token: 'redacted', companyId: 'company-1', assignees: { builder: 'agent-builder' } };
  const created = await createPaperclipTask({ config, conversation: { id: 'room-7', title: 'Roadmap' }, title: 'Build the UI', description: 'Start with a chat shell', assignee: 'builder', fetchImpl: fakeFetch });
  assert.equal(created.identifier, 'PROJ-42');
  assert.equal(called.body.assigneeAgentId, 'agent-builder');
  assert.match(called.body.description, /room-7/);
  assert.match(called.url, /companies\/company-1\/issues/);
});

test('API persists user message and refuses to invent live AI replies without credentials', async () => {
  const app = createApp({ store: mockStore(), env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const result = await fetch(`${base}/api/conversations/product-room/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: '@Builder how would you implement it?', mode: 'discuss' }) });
    assert.equal(result.status, 424);
    const data = await result.json();
    assert.match(data.error, /OPENROUTER_API_KEY/);
    assert.equal(data.state.messages.filter(m => m.senderId === 'you').length, 1);
    assert.equal(data.state.messages.filter(m => m.senderId === 'builder').length, 0);
  } finally { app.close(); }
});

test('model selection is explicit and limited', () => {
  assert.deepEqual(compareModelsFromEnv('x,y,x,z,w'), ['x', 'y', 'z']);
  assert.match(buildAgentMessages('builder', 'you: Hello')[0].content, /Builder/);
});

test('group discussions call only the mentioned model and append a real attributed answer', async () => {
  const store = mockStore();
  const requests = [];
  const fakeFetch = async (url, opts) => {
    requests.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ model: 'test/model', choices: [{ message: { content: 'I suggest a smaller scope.' } }] }) };
  };
  const app = createApp({ store, env: { OPENROUTER_API_KEY: 'redacted' }, fetchImpl: fakeFetch });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const response = await fetch(`${base}/api/conversations/product-room/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: '@Builder review this', mode: 'discuss' }) });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(requests.length, 1);
    assert.match(requests[0].messages[0].content, /software engineer/);
    assert.equal(payload.state.messages.find(m => m.senderId === 'builder')?.body, 'I suggest a smaller scope.');
    assert.equal(payload.state.messages.filter(m => m.senderId === 'researcher').length, 0);
  } finally { app.close(); }
});

test('delegation creates actual Paperclip issue and stores linked task', async () => {
  const store = mockStore();
  const env = { PAPERCLIP_BASE_URL: 'http://127.0.0.1:3100', PAPERCLIP_API_KEY: 'redacted', PAPERCLIP_COMPANY_ID: 'company-1', PAPERCLIP_AGENT_BUILDER_ID: 'worker-1' };
  const fakeFetch = async (url, opts) => ({ ok: true, json: async () => ({ id: 'issue-1', identifier: 'LAB-1', status: 'todo' }) });
  const app = createApp({ store, env, fetchImpl: fakeFetch });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const response = await fetch(`${base}/api/conversations/product-room/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Implement a new auth screen', mode: 'delegate', assignee: 'builder' }) });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.state.tasks[0].identifier, 'LAB-1');
    assert.match(payload.state.messages.find(m => m.kind === 'task')?.body || '', /assigned, not necessarily executed/);
  } finally { app.close(); }
});

test('UI assets are served without an external build step', async () => {
  const app = createApp({ store: mockStore(), env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Teammates — Your AI workspace/);
  } finally { app.close(); }
});
