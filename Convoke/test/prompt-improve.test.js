import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMPROVE_QUESTIONS, normalizeImproveAnswers, parseImproveQuestions } from '../src/prompt-improve.js';
import { createApp } from '../src/server.js';

test('parseImproveQuestions accepts fenced or wrapped JSON and normalizes question types', () => {
  const reply = 'Here you go:\n```json\n' + JSON.stringify({
    questions: [
      { question: '  Which  area matters most? ', type: 'single_choice', options: ['Routing', 'Fallbacks', 'Routing', ''] },
      { question: 'Which checks should pass?', type: 'checkbox', options: ['Unit tests', 'Lint', 'Manual run'] },
      { question: 'Anything to avoid?', type: 'text', options: ['ignored', 'also ignored'] },
      { question: 'Preferred format?', type: 'single', options: ['Only one'] },
      { question: 'Which area matters most?', type: 'text' },
      { text: 'Deadline?', options: ['Today', 'This week'] },
      { question: '' },
    ],
  }) + '\n```';
  assert.deepEqual(parseImproveQuestions(reply), [
    { id: 'q1', question: 'Which area matters most?', type: 'single', options: ['Routing', 'Fallbacks'] },
    { id: 'q2', question: 'Which checks should pass?', type: 'multiple', options: ['Unit tests', 'Lint', 'Manual run'] },
    { id: 'q3', question: 'Anything to avoid?', type: 'text', options: [] },
    { id: 'q4', question: 'Preferred format?', type: 'text', options: [] },
    { id: 'q5', question: 'Deadline?', type: 'single', options: ['Today', 'This week'] },
  ]);
  assert.deepEqual(parseImproveQuestions('{"questions":[]}'), []);
  assert.deepEqual(parseImproveQuestions('[{"question":"Scope?","type":"text"}]'), [{ id: 'q1', question: 'Scope?', type: 'text', options: [] }]);
  const many = { questions: Array.from({ length: 9 }, (_, index) => ({ question: `Q${index}?`, type: 'text' })) };
  assert.equal(parseImproveQuestions(JSON.stringify(many)).length, MAX_IMPROVE_QUESTIONS);
  assert.equal(parseImproveQuestions('I would ask about scope and format.'), null);
  assert.equal(parseImproveQuestions('{"answer": "not questions"}'), null);
});

test('normalizeImproveAnswers drops blank answers and rejects malformed payloads', () => {
  assert.deepEqual(normalizeImproveAnswers(undefined), []);
  assert.deepEqual(normalizeImproveAnswers([
    { question: 'Area?', answer: ' Routing ' },
    { question: 'Checks?', answer: ['Unit tests', ' ', 'Lint'] },
    { question: 'Avoid?', answer: '   ' },
    { question: 'Format?', answer: [] },
  ]), [
    { question: 'Area?', answer: 'Routing' },
    { question: 'Checks?', answer: ['Unit tests', 'Lint'] },
  ]);
  assert.equal(normalizeImproveAnswers('Routing'), null);
  assert.equal(normalizeImproveAnswers([{ answer: 'no question' }]), null);
  assert.equal(normalizeImproveAnswers([{ question: 'Area?', answer: 3 }]), null);
  assert.equal(normalizeImproveAnswers([{ question: 'Area?', answer: [1] }]), null);
  assert.equal(normalizeImproveAnswers(Array.from({ length: 11 }, () => ({ question: 'Q?', answer: 'A' }))), null);
});

test('improve-prompt asks questions, then rewrites with the answers', async t => {
  const store = {
    data: {
      conversations: [{ id: 'room', type: 'chat', title: 'Routing' }],
      messages: [{ id: 'q', conversationId: 'room', senderId: 'you', body: 'Auto picks the wrong fallback.', kind: 'message' }],
      tasks: [],
    },
    save() {},
  };
  const calls = [];
  const replies = [];
  const app = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: '/codex' }] }),
    runLocalAgentImpl: async options => { calls.push(options); return { content: replies.shift() }; },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const post = (path, payload) => fetch(`http://127.0.0.1:${app.address().port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });

  replies.push('{"questions":[{"question":"Which part of Auto?","type":"single","options":["Routing","Fallbacks"]},{"question":"Anything to avoid?","type":"text"}]}');
  const asked = await post('/api/improve-prompt/questions', { draft: 'improve the auto functionality', conversationId: 'room', runtimeId: 'codex' });
  assert.equal(asked.status, 200);
  assert.deepEqual((await asked.json()).questions, [
    { id: 'q1', question: 'Which part of Auto?', type: 'single', options: ['Routing', 'Fallbacks'] },
    { id: 'q2', question: 'Anything to avoid?', type: 'text', options: [] },
  ]);
  assert.match(calls[0].messages[0].content, /clarifying questions/);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content), { draft: 'improve the auto functionality', context: 'User: Auto picks the wrong fallback.' });
  assert.equal(calls[0].persistent, false);
  assert.match(calls[0].turnId, /^improve-questions:/);

  replies.push('Sorry, I cannot help with that.');
  const unusable = await post('/api/improve-prompt/questions', { draft: 'improve it' });
  assert.equal(unusable.status, 502);
  assert.match((await unusable.json()).error, /usable format/);

  assert.equal((await post('/api/improve-prompt', { draft: 'improve it', answers: 'Routing' })).status, 400);
  assert.equal(calls.length, 2);

  replies.push('Fix how Auto chooses fallback models. Do not change the scoring weights.');
  const rewritten = await post('/api/improve-prompt', {
    draft: 'improve the auto functionality',
    conversationId: 'room',
    runtimeId: 'codex',
    answers: [{ question: 'Which part of Auto?', answer: 'Fallbacks' }, { question: 'Anything to avoid?', answer: 'Scoring weights' }, { question: 'Skipped?', answer: '' }],
  });
  assert.equal(rewritten.status, 200);
  assert.equal((await rewritten.json()).prompt, 'Fix how Auto chooses fallback models. Do not change the scoring weights.');
  assert.match(calls[2].messages[0].content, /Work every answer into the prompt/);
  assert.deepEqual(JSON.parse(calls[2].messages[1].content), {
    draft: 'improve the auto functionality',
    answers: [{ question: 'Which part of Auto?', answer: 'Fallbacks' }, { question: 'Anything to avoid?', answer: 'Scoring weights' }],
    context: 'User: Auto picks the wrong fallback.',
  });
  assert.equal(store.data.messages.length, 1);
});
