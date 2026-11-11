import test from 'node:test';
import assert from 'node:assert/strict';
import { addMessage } from '../src/core.js';
import { createApp } from '../src/server.js';
import { discussionMentions, isPass, runDiscussion } from '../src/discussion.js';

const agents = ids => ids.map(id => ({ id, name: id }));

// Runs a discussion over an in-memory conversation. `reply(runtime, prompt, calls)` returns the agent's text.
async function discuss(body, reply, { ids = ['codex', 'claude', 'cursor-agent'], ...options } = {}) {
  const store = { data: { conversations: [{ id: 'room' }], messages: [] }, save() {} };
  const turn = addMessage(store.data, 'room', 'you', body);
  const calls = [], notes = [], failures = [];
  const outcome = await runDiscussion({ store, roomId: 'room', turnId: turn.id, participants: agents(ids), random: () => 0,
    run: async (runtime, messages) => { calls.push({ id: runtime.id, prompt: messages[1].content, system: messages[0].content }); return { content: await reply(runtime, messages[1].content, calls, store) }; },
    post: (runtime, content, result, replyToId) => addMessage(store.data, 'room', `local:${runtime.id}`, content, 'message', { runtimeId: runtime.id, replyToId }),
    fail: (runtime, error) => failures.push(`${runtime.id}: ${error.message}`),
    note: text => notes.push(text), ...options }).then(() => null, error => error);
  return { store, turn, calls, notes, failures, outcome, said: store.data.messages.slice(1).map(message => `${message.senderId}: ${message.body}`) };
}

test('mentions resolve aliases, @all, and ignore addresses and unknown names', () => {
  assert.deepEqual(discussionMentions('@Claude and @cursor, then @claude again'), { all: false, ids: ['claude', 'cursor-agent'] });
  assert.deepEqual(discussionMentions('@all please weigh in'), { all: true, ids: [] });
  assert.deepEqual(discussionMentions('mail me@codex.dev or ask @nobody'), { all: false, ids: [] });
  assert.equal(isPass(' [PASS]. '), true);
  assert.equal(isPass('`[pass]`'), true);
  assert.equal(isPass('I will pass on the second option'), false);
});

test('agents may all stay silent, and the message records who read it', async () => {
  const { calls, said, turn, outcome } = await discuss('Anyone have thoughts?', () => '[pass]');
  assert.equal(outcome, null);
  assert.deepEqual(calls.map(call => call.id), ['codex', 'claude', 'cursor-agent']);
  assert.deepEqual(said, []);
  assert.deepEqual(turn.readBy, ['codex', 'claude', 'cursor-agent']);
  assert.match(calls[0].prompt, /or exactly \[pass\] to stay silent/);
});

test('a mentioned agent answers first and is told it must reply', async () => {
  const { calls, said } = await discuss('@cursor what do you think?', runtime => runtime.id === 'cursor-agent' ? 'Cursor: Ship it.' : '[pass]');
  assert.equal(calls[0].id, 'cursor-agent');
  assert.match(calls[0].prompt, /You mentioned you directly, so you must reply/);
  assert.match(calls[0].system, /You are Cursor \(@cursor\)/);
  assert.deepEqual(said, ['local:cursor-agent: Ship it.']);
  // The others still get the floor, once for the question and Cursor's answer together.
  assert.deepEqual(calls.slice(1).map(call => call.id), ['codex', 'claude']);
  assert.match(calls[1].prompt, /Cursor: Ship it\./);
});

test('@all obliges every agent, and agents can oblige each other', async () => {
  const everyone = await discuss('@all one word each', runtime => runtime.id);
  assert.deepEqual(everyone.said.slice(0, 3), ['local:codex: codex', 'local:claude: claude', 'local:cursor-agent: cursor-agent']);

  const { calls, said } = await discuss('Is this safe?', (runtime, prompt, all) => {
    if (runtime.id === 'codex' && all.length === 1) return 'Not sure. @claude can you check the lock?';
    return runtime.id === 'claude' && /must reply/.test(prompt) ? 'The lock is fine.' : '[pass]';
  });
  assert.deepEqual(calls.slice(0, 2).map(call => call.id), ['codex', 'claude']);
  assert.match(calls[1].prompt, /Codex mentioned you directly/);
  assert.deepEqual(said, ['local:codex: Not sure. @claude can you check the lock?', 'local:claude: The lock is fine.']);
});

test('the chat pauses after the agent message limit', async () => {
  const { said, notes, calls } = await discuss('Debate this', (runtime, prompt, all) => `Point ${all.length}`, { ids: ['codex', 'claude'], maxAgentMessages: 4 });
  assert.equal(said.length, 4);
  assert.equal(calls.length, 4);
  assert.match(notes[0], /paused after 4 messages/);
});

test('a failing agent is recorded once and left out of the rest of the chat', async () => {
  const { calls, failures, said, outcome } = await discuss('Thoughts?', (runtime, prompt, all) => {
    if (runtime.id === 'codex') throw new Error('Not signed in');
    return all.filter(call => call.id === runtime.id).length === 1 ? `${runtime.id} here` : '[pass]';
  });
  assert.equal(outcome, null);
  assert.deepEqual(failures, ['codex: Not signed in']);
  assert.equal(calls.filter(call => call.id === 'codex').length, 1);
  assert.equal(said.length, 2);

  const broken = await discuss('Thoughts?', () => { throw new Error('offline'); }, { ids: ['codex', 'claude'] });
  assert.match(broken.outcome.message, /No agent in this discussion could respond/);
});

test('a user mention of an agent outside the discussion is explained', async () => {
  const { notes } = await discuss('@antigravity help', () => '[pass]', { ids: ['codex', 'claude'] });
  assert.match(notes[0], /Antigravity is not in this discussion/);
});

async function server(t, reply) {
  const calls = [];
  const runtimes = ['codex', 'claude'].map(id => ({ id, name: id, enabled: true, installed: true, executablePath: process.execPath, model: 'default' }));
  const store = { data: { conversations: [{ id: 'room', title: 'Chat' }], messages: [], tasks: [] }, save() {} };
  const app = createApp({ store, env: {}, detectRuntimesImpl: async () => ({ runtimes }), discoverChatModelsImpl: async () => ({}),
    runLocalAgentImpl: async options => { calls.push(options); return { content: await reply(options, calls), runtimeId: options.runtime.id, runtimeName: options.runtime.name }; } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const post = async payload => {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/conversations/room/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    return { status: response.status, ...await response.json() };
  };
  return { calls, store, post };
}

test('Discuss saves agent replies as chat messages with the chosen models in fresh sessions', async t => {
  const { calls, store, post } = await server(t, options => options.runtime.id === 'claude' ? 'Use a queue.' : '[pass]');
  const result = await post({ body: '@claude how should we buffer this?', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'], compareModels: { claude: 'fable' } });
  assert.equal(result.status, 200);
  assert.deepEqual(calls.map(call => [call.runtime.id, call.runtime.model, call.persistent]), [['claude', 'fable', false], ['codex', 'default', false]]);
  const [prompt, answer] = store.data.messages;
  assert.equal(prompt.mode, 'discuss');
  assert.deepEqual(prompt.requestOptions.compareRuntimeIds, ['codex', 'claude']);
  assert.deepEqual([answer.senderId, answer.body, answer.kind, answer.discussion, answer.replyToId], ['local:claude', 'Use a queue.', 'message', true, prompt.id]);
  assert.deepEqual(answer.readBy, ['codex']);
  assert.equal(store.data.messages.length, 2);
  assert.equal((await post({ body: 'Solo', mode: 'discuss', compareRuntimeIds: ['codex'] })).status, 400);
});

test('a message sent during a discussion joins it, and other modes still wait', async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const { calls, store, post } = await server(t, async (options, all) => {
    if (all.length === 1) await held;
    return /Second thought/.test(options.messages[1].content) && options.runtime.id === 'codex' ? 'Noted the second thought.' : '[pass]';
  });
  const first = post({ body: 'First thought', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'] });
  while (!calls.length) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await post({ body: 'Ask instead', mode: 'ask', runtimeId: 'codex' })).status, 409);
  const joined = await post({ body: 'Second thought', mode: 'discuss' });
  assert.equal(joined.status, 202);
  assert.equal(joined.state.operations[0].mode, 'discuss');
  release();
  assert.equal((await first).status, 200);
  const bodies = store.data.messages.map(message => `${message.senderId}: ${message.body}`);
  assert.deepEqual(bodies, ['you: First thought', 'you: Second thought', 'local:codex: Noted the second thought.']);
  assert.equal(store.data.messages[2].replyToId, store.data.messages[1].id);
  assert.deepEqual(store.data.messages[1].requestOptions.compareRuntimeIds, ['codex', 'claude']);
});
