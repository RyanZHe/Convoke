import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { browserPassword } from '../src/runtime-connection.js';
import { nextCronTime, createScheduledTask, dispatchDueLoops } from '../src/loop-schedule.js';
import { createMemoryRetriever } from '../src/conversation-memory.js';
import { expandPromptTemplate, normalizePromptTemplate } from '../public/prompt-templates.js';
import { createProjectRelays } from '../src/project-relays.js';
import { mobileProjectSnapshot } from '../src/mobile-chat.js';
import { deriveAttentionItems } from '../public/attention-inbox.js';
import { seededData } from './fixtures.js';

test('cron honors local calendar time and one-shot reminders are claimed just once', () => {
  const now = new Date(2026, 3, 6, 8, 45).getTime();
  assert.equal(nextCronTime('0 9 * * 1-5', now), new Date(2026, 3, 6, 9).getTime());
  assert.equal(nextCronTime('*/15 9-10 * * 1-5', new Date(2026, 3, 6, 9, 15).getTime()), new Date(2026, 3, 6, 9, 30).getTime());
  assert.throws(() => nextCronTime('60 * * * *', now), /out of range/);
  const room = { id: 'room' };
  room.loopSchedule = createScheduledTask(room, { kind: 'reminder', body: 'Check release notes', at: new Date(now + 1000).toISOString() }, now);
  let started = 0;
  const options = { now: now + 1000, busy: () => false, save() {}, start: () => { started++; } };
  room.loopSchedule.paused = true;
  dispatchDueLoops([room], options);
  assert.equal(started, 0);
  room.loopSchedule.paused = false;
  dispatchDueLoops([room], options);
  dispatchDueLoops([room], options);
  assert.equal(started, 1);
  assert.equal(room.loopSchedule, undefined);
});

test('local semantic recall ranks relevant memory without sharing other projects', async () => {
  const entries = [
    { title: 'Formatting', text: 'Prefer indented examples', enabled: true },
    { title: 'Project command', text: 'Use cargo test', projectPath: '/app', enabled: true },
    { title: 'Private other project', text: 'Other instructions', projectPath: '/other', enabled: true },
    { title: 'Disabled', text: 'Disabled instructions', enabled: false },
  ];
  const retrieve = createMemoryRetriever({
    env: { CONVOKE_EMBEDDINGS_URL: 'http://127.0.0.1:1234/v1/embeddings', CONVOKE_EMBEDDINGS_MODEL: 'embedding-fixture' },
    fetchImpl: async (_url, opts) => {
      const { input } = JSON.parse(opts.body);
      assert.deepEqual(input, ['Run the checks', 'Formatting\nPrefer indented examples', 'Project command\nUse cargo test']);
      return Response.json({ data: [[1, 0], [0, 1], [0.9, 0.1]].map((embedding, index) => ({ index, embedding })).reverse() });
    },
  });
  assert.deepEqual(await retrieve(entries, '/app', 'Run the checks'), [{ title: 'Project command', text: 'Use cargo test' }]);
  const fallback = createMemoryRetriever({ env: {}, fetchImpl: () => assert.fail('Unexpected fetch') });
  assert.deepEqual(await fallback(entries, null, 'run cargo test'), []);
});

test('typed template substitution is literal and validates input before execution', () => {
  const template = normalizePromptTemplate({
    name: 'Release notes', body: '{{component}} release {{version}} (public: {{public}})', mode: 'compare', preset: 1,
    fields: [{ key: 'component', type: 'text' }, { key: 'version', type: 'number' }, { key: 'public', type: 'boolean' }], skills: ['style'],
  }, { presetCount: 4, skillIds: new Set(['style']) });
  assert.equal(expandPromptTemplate(template, { component: '{{version}}', version: 2.5, public: false }), '{{version}} release 2.5 (public: false)');
  assert.throws(() => expandPromptTemplate(template, { component: 'Core', version: '2', public: true }), /version/);
});

test('project phone monitor hides transcripts and only control mode receives approval details', () => {
  const room = { id: 'room', title: 'Project', project: { path: '/repo' } };
  const data = { conversations: [room], messages: [{ id: 'one', conversationId: 'room', senderId: 'you', kind: 'message', body: 'private transcript' }] };
  const operation = { mode: 'ask', agents: [{ runtimeId: 'codex', phase: 'answer', approvals: [{
    id: 'approval', title: 'Run command', detail: 'private command', options: [{ optionId: 'approve', label: 'Run' }],
  }] }] };
  const monitor = mobileProjectSnapshot(data, room.id, { mode: 'monitor', projectPath: '/repo' }, operation, true);
  assert.equal(monitor.canSend, false);
  assert.equal(monitor.projectRun.pending.length, 1);
  assert.doesNotMatch(JSON.stringify(monitor), /private|optionId|\/repo/);
  const control = mobileProjectSnapshot(data, room.id, { mode: 'control', projectPath: '/repo' }, operation, true);
  assert.equal(control.projectRun.pending[0].options[0].optionId, 'approve');
  assert.equal(control.messages[0].text, 'private transcript');
  assert.equal(mobileProjectSnapshot(data, room.id, { mode: 'control', projectPath: '/moved' }, null, false), null);
});

test('external approval relays deduplicate and omit command data', async () => {
  const deliveries = [];
  const relay = createProjectRelays({
    env: { CONVOKE_RELAY_CONVERSATION_ID: 'project', CONVOKE_SLACK_WEBHOOK: 'https://hooks.slack.com/services/test' },
    fetchImpl: async (url, options) => { deliveries.push({ url, content: options.body }); return new Response(null, { status: 204 }); },
  });
  const data = { conversations: [{ id: 'project', title: 'Workspace', project: { path: '/private' } }] };
  const operation = { replyToId: 'turn', agents: [{ approvals: [{ id: 'id', detail: 'private command' }] }] };
  const operations = new Map([['project', operation]]);
  relay(data, operations);
  relay(data, operations);
  relay(data, new Map());
  await Promise.resolve();
  assert.equal(deliveries.length, 2);
  assert.doesNotMatch(JSON.stringify(deliveries), /private|\/repo/);
});

test('memory, prompt templates and schedule controls work through conversation APIs', async t => {
  const store = { data: seededData(), save() {} };
  const calls = [];
  const app = createApp({
    store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => { calls.push(options); return { runtimeId: 'codex', content: 'Done' }; },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = 'http://127.0.0.1:' + app.address().port + '/api';
  async function call(route, body, method = 'POST') {
    const response = await fetch(base + route, body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const result = await response.json();
    assert.equal(response.ok, true, result.error);
    return result;
  }
  await call('/settings/memory', { title: 'Release format', text: 'Include a troubleshooting section.' });
  const { items } = await call('/settings/prompt-templates', { name: 'Release', body: 'Draft release notes for {{product}}', mode: 'ask', preset: null,
    fields: [{ key: 'product', type: 'text' }], skills: [] });
  const prompt = await call('/prompt-templates/' + items[0].id + '/prepare', { values: { product: 'Library' } });
  await call('/conversations/test-chat/messages', { body: prompt.body, mode: prompt.mode, templateSkills: prompt.templateSkills, runtimeId: 'codex' });
  assert.match(calls[0].messages[0].content, /troubleshooting section/);
  const schedule = '/conversations/test-room/schedule';
  await call(schedule, { action: 'save', kind: 'reminder', at: new Date(Date.now() + 3600000).toISOString(), body: 'Send the agenda' }, 'PUT');
  await call(schedule, { action: 'pause' }, 'PUT');
  assert.equal((await call('/schedules')).schedules[0].schedule.paused, true);
  await call(schedule, { action: 'run' }, 'PUT');
  assert.equal((await call('/schedules')).schedules.length, 0);
  assert.ok(store.data.messages.some(message => message.reminder && message.body === 'Send the agenda'));
  const due = deriveAttentionItems({ state: store.data }).items.find(item => item.kind === 'reminder');
  assert.equal(due.detail, 'Send the agenda');
  assert.equal(deriveAttentionItems({ state: store.data, dismissedKeys: [due.key] }).items.some(item => item.kind === 'reminder'), false);
});

test('background runtime keeps an accepted turn alive after its client disconnects', { timeout: 5000 }, async t => {
  const store = { data: seededData(), save() {} };
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const app = createApp({
    store, env: {}, accessToken: 'test-token', backgroundRuntime: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async ({ signal }) => {
      started.resolve(signal);
      await finish.promise;
      signal.throwIfAborted();
      return { runtimeId: 'codex', content: 'Completed after disconnect' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => { finish.resolve(); return new Promise(resolve => app.close(resolve)); });
  const base = 'http://127.0.0.1:' + app.address().port;
  const controller = new AbortController();
  const request = fetch(base + '/api/conversations/test-chat/messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': 'test-token' },
    body: JSON.stringify({ body: 'Stay active', runtimeId: 'codex' }),
    signal: controller.signal,
  });
  const aborted = assert.rejects(request, { name: 'AbortError' });
  const turnSignal = await started.promise;
  controller.abort();
  await aborted;
  await delay(20);
  finish.resolve();
  assert.equal(turnSignal.aborted, false);
  for (let i = 0; i < 30 && !store.data.messages.some(message => message.body === 'Completed after disconnect'); i++) await delay(10);
  assert.ok(store.data.messages.some(message => message.body === 'Completed after disconnect'));
  const unauthenticated = await fetch(base + '/api/state');
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get('www-authenticate'), /^Basic /);
  const password = browserPassword('test-token');
  assert.equal((await fetch(base + '/api/runtime/health', { headers: { 'X-Convoke-Token': password } })).status, 401);
  const login = await fetch(base + '/api/state', { headers: { Authorization: 'Basic ' + Buffer.from('convoke:' + password).toString('base64') } });
  assert.equal(login.status, 200);
});
