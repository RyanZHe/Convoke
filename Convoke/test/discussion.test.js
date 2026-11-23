import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAttachmentStore } from '../src/attachments.js';
import { addMessage, Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createProviderHub } from '../src/provider-hub.js';
import { discussionMentions, isPass, readDiscussionDecision, readNoveltyClaim, restoreDiscussionRooms, runDiscussion } from '../src/discussion.js';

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

test('Discuss saves agent replies as chat messages and requests native room sessions', async t => {
  const { calls, store, post } = await server(t, options => options.runtime.id === 'claude' ? 'Use a queue.' : '[pass]');
  const result = await post({ body: '@claude how should we buffer this?', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'], compareModels: { claude: 'fable' } });
  assert.equal(result.status, 200);
  assert.deepEqual(calls.map(call => [call.runtime.id, call.runtime.model, call.persistent]), [['claude', 'fable', true], ['codex', 'default', true]]);
  const [prompt, answer] = store.data.messages;
  assert.equal(prompt.mode, 'discuss');
  assert.deepEqual(prompt.requestOptions.compareRuntimeIds, ['codex', 'claude']);
  assert.deepEqual([answer.senderId, answer.body, answer.kind, answer.discussion, answer.replyToId], ['local:claude', 'Use a queue.', 'message', true, prompt.id]);
  assert.deepEqual(answer.readBy, ['codex']);
  assert.equal(store.data.messages.length, 2);
  assert.equal((await post({ body: 'Solo', mode: 'discuss', compareRuntimeIds: ['codex'] })).status, 400);
});

test('legacy discussions keep their last roster and modern settings take precedence', () => {
  const room = { id: 'room', compareSettings: { runtimeIds: ['codex', 'cursor-agent'], models: { codex: 'test-codex' } } };
  const data = { conversations: [room], messages: [] };
  addMessage(data, room.id, 'you', 'Group question', 'message', { mode: 'discuss', requestOptions: { compareRuntimeIds: ['codex', 'claude'], compareModels: { claude: 'sonnet' }, webSearch: true } });
  addMessage(data, room.id, 'you', 'Ask question', 'message', { mode: 'ask' });
  restoreDiscussionRooms(data);
  assert.deepEqual(room.discussion, { runtimeIds: ['codex', 'claude'], models: { codex: 'test-codex', claude: 'sonnet' }, efforts: {}, worktrees: false, webSearch: true });
  room.discussion.runtimeIds = ['claude', 'antigravity'];
  restoreDiscussionRooms(data);
  assert.deepEqual(room.discussion.runtimeIds, ['claude', 'antigravity']);
  assert.deepEqual(room.compareSettings.runtimeIds, ['codex', 'cursor-agent']);
});

test('decision markers must be standalone, outside code, and at the end of a reply', () => {
  assert.deepEqual(readDiscussionDecision('Agreed.\n<!--room-decision: Use a bounded queue.-->'), { content: 'Agreed.', decision: 'Use a bounded queue.' });
  for (const value of ['Quote <!--room-decision: Example-->', '```html\n<!--room-decision: Example-->', 'Hello\n<!--room-decision: Example-->\nBye']) {
    assert.deepEqual(readDiscussionDecision(value), { content: value });
  }
  assert.equal(readDiscussionDecision(`Agreed.\n<!--room-decision: ${'x'.repeat(501)}-->`).decision, '');
});

test('a reply that names nothing new is a pass unless the agent was mentioned', () => {
  assert.deepEqual(readNoveltyClaim('<!--new: bypassing the cache still reproduces it-->\nI bypassed the cache and still reproduced it.'),
    { content: 'I bypassed the cache and still reproduced it.', novelty: 'bypassing the cache still reproduces it' });
  for (const claim of ['none', 'Nothing new.', 'n/a', '']) {
    const reply = `<!--new: ${claim}-->\nAgreed, the cache may be stale.`;
    assert.equal(isPass(readNoveltyClaim(reply).content), true, claim);
    assert.deepEqual(readNoveltyClaim(reply, { mentioned: true }), { content: 'Agreed, the cache may be stale.' });
  }
  // Without the line, or with it anywhere but first, the reply is kept as written.
  for (const value of ['Agreed, the cache may be stale.', 'Agreed.\n<!--new: none-->', '```\n<!--new: none-->\n```']) {
    assert.deepEqual(readNoveltyClaim(value), { content: value });
  }
});

test('Discuss suppresses replies that name nothing new and records what the others add', async t => {
  const replies = {
    codex: '<!--new: none-->\nWe might be serving outdated cached data.',
    claude: '<!--new: bypassing the cache made the bug disappear-->\nI bypassed the cache and the problem disappeared.\n<!--room-decision: The stale cache causes the bug.-->',
  };
  const { calls, store, post } = await server(t, (options, all) => all.filter(call => call.runtime.id === options.runtime.id).length === 1 ? replies[options.runtime.id] : '[pass]');
  const result = await post({ body: 'The cache may be stale. Thoughts?', mode: 'discuss', compareRuntimeIds: ['codex', 'claude'] });
  assert.equal(result.status, 200);
  assert.match(calls[0].messages[0].content, /<!--new: /);
  const answers = store.data.messages.slice(1).filter(message => message.kind === 'message');
  assert.deepEqual(answers.map(message => [message.senderId, message.body, message.novelty]),
    [['local:claude', 'I bypassed the cache and the problem disappeared.', 'bypassing the cache made the bug disappear']]);
  assert.equal(store.data.conversations[0].discussion.notes, '- The stale cache causes the bug.');
});

test('Discuss stores notes, roster and isolated provider checkpoints across a restart', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-discuss-'));
  const filename = path.join(root, 'state.json');
  const attachmentStore = createAttachmentStore(path.join(root, 'attachments'));
  const calls = [];
  const runtimes = agents(['codex', 'claude', 'cursor-agent']).map(runtime => ({ ...runtime, enabled: true, transport: 'native', executablePath: process.execPath }));
  const adapter = {
    async sendTurn(options) {
      calls.push(options);
      const discussing = options.systemPrompt.includes('group chat');
      const content = !discussing ? 'An Ask answer.' : options.runtime.id === 'claude' && options.prompt.includes('must reply')
        ? 'Claude agrees with the plan.\n<!--room-decision: Use a bounded queue.-->\n<!--avatar look=cheer-->' : '[pass]';
      return { content, sessionId: options.sessionId || `private-session-${calls.length}`, context: { used: 100, size: 2000 } };
    },
  };
  let app, store;
  const close = () => new Promise(resolve => app.close(resolve));
  t.after(async () => { if (app?.listening) await close(); await rm(root, { recursive: true, force: true }); });
  const start = async () => {
    store = new Store(filename);
    const antigravity = { close() {} };
    const providerHubImpl = createProviderHub({ store, env: {}, antigravity, attachmentStore, root: path.join(root, 'providers'),
      legacyRunner: { cancelAll() {} }, adapters: Object.fromEntries(runtimes.map(runtime => [runtime.id, adapter])) });
    app = createApp({ store, env: {}, providerHubImpl, antigravityImpl: antigravity, detectRuntimesImpl: async () => ({ runtimes }) });
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  };
  const request = async (suffix, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/${suffix}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  await start();
  const notes = 'Design a queue for ingestion.';
  const decision = '- Use a bounded queue.';
  const runtimeIds = ['claude', 'codex'];
  const { room } = await request('conversations', 'POST', { title: 'Ingestion design', discussion: { notes, runtimeIds, models: { claude: 'sonnet' }, efforts: { codex: 'high' }, webSearch: false } });
  const route = `conversations/${room.id}`;
  assert.equal((await request(`${route}/messages`, 'POST', { body: 'Ask first.', runtimeId: 'codex' })).status, 200);
  const askSession = store.data.providerSessions[room.id].codex.id;
  const attached = await attachmentStore.save({ name: 'constraints.txt', body: Buffer.from('attachment bytes') });
  const first = await request(`${route}/messages`, 'POST', { body: '@claude Pick an approach.', mode: 'discuss', attachments: [attached.id] });
  assert.equal(first.status, 200);
  assert.equal(first.state.conversations[0].discussion.notes, `${notes}\n\n${decision}`);
  assert.deepEqual(calls.slice(1).map(({ runtime, sessionId }) => [runtime.id, runtime.model, runtime.effort, sessionId]), [['claude', 'sonnet', undefined, undefined], ['codex', undefined, 'high', undefined]]);
  assert.match(calls[1].prompt, /Design a queue for ingestion\.[\s\S]+attachment bytes/);
  assert.match(calls[2].prompt, /- Use a bounded queue\./);
  assert.equal(first.state.messages.find(message => message.discussion).body, 'Claude agrees with the plan.');
  assert.equal((await request(`${route}/discussion`, 'PATCH', { notes: 'Stale edit', expectedNotes: notes })).status, 409);
  assert.equal((await request(`${route}/discussion`, 'PATCH', { notes: 'x'.repeat(8001) })).status, 400);
  assert.equal((await request(`${route}/compare-settings`, 'PUT', { runtimeIds: ['codex', 'cursor-agent'] })).status, 200);
  const savedNotes = `Track queue overflow.\n\n${decision}`;
  assert.equal((await request(`${route}/discussion`, 'PATCH', { notes: savedNotes, expectedNotes: `${notes}\n\n${decision}` })).status, 200);
  const claudeSession = store.data.discussionSessions[room.id].claude.id;
  const codexSession = store.data.discussionSessions[room.id].codex.id;
  assert.notEqual(codexSession, askSession);
  await close();
  await start();
  const nextAttachment = await attachmentStore.save({ name: 'follow-up.txt', body: Buffer.from('new constraints') });
  const second = await request(`${route}/messages`, 'POST', { body: '@claude Carry the plan forward.', mode: 'discuss', attachments: [nextAttachment.id] });
  assert.equal(second.status, 200);
  assert.deepEqual(calls.slice(3).map(call => [call.runtime.id, call.sessionId]), [['claude', claudeSession], ['codex', codexSession]]);
  assert.match(calls[3].prompt, /Track queue overflow\.[\s\S]+New messages since your last turn:[\s\S]+Carry the plan forward[\s\S]+new constraints/);
  assert.doesNotMatch(calls[3].prompt, /Pick an approach|attachment bytes|Claude agrees with the plan|Design a queue/);
  assert.equal(second.state.conversations[0].discussion.notes, savedNotes);
  assert.equal(second.state.messages.findLast(message => message.discussion).sessionMode, 'resumed');
  assert.equal(second.state.contextUsage[room.id].discuss.claude.used, 100);
  assert.doesNotMatch(JSON.stringify(second.state), /private-session-/);

  const lastPrompt = second.state.messages.findLast(message => message.senderId === 'you');
  const branch = await request(`${route}/messages/${lastPrompt.id}/branch`, 'POST', {});
  assert.equal(branch.status, 201);
  assert.deepEqual(branch.room.discussion.runtimeIds, runtimeIds);
  assert.equal(branch.room.discussion.notes, savedNotes);
  assert.equal(store.data.discussionSessions[branch.room.id], undefined);
  assert.equal((await request(`${route}/sessions?mode=discuss`, 'DELETE')).status, 200);
  assert.equal(store.data.discussionSessions[room.id], undefined);
  assert.equal((await request(`${route}/messages`, 'POST', { body: 'Ask again.', runtimeId: 'codex' })).status, 200);
  assert.equal(calls.at(-1).sessionId, askSession);
  assert.doesNotMatch(calls.at(-1).prompt, /Track queue overflow/);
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
