import test from 'node:test';
import assert from 'node:assert/strict';
import { findMessageMatches } from '../public/thread-search.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('findMessageMatches counts case-insensitive literal occurrences per message', () => {
  const messages = [
    { id: 'm1', body: 'Hello world, hello again!' },
    { id: 'm2', body: 'Use regex? [a-z]+ literally.' },
    { id: 'm3', body: 'No match here.' },
    { id: 'm4', body: '日本語とHELLO' },
  ];
  assert.deepEqual(findMessageMatches(messages, 'hello'), {
    total: 3,
    matches: [
      { messageId: 'm1', count: 2 },
      { messageId: 'm4', count: 1 },
    ],
  });
  assert.deepEqual(findMessageMatches(messages, '[a-z]+'), {
    total: 1,
    matches: [{ messageId: 'm2', count: 1 }],
  });
  assert.deepEqual(findMessageMatches(messages, '   '), { total: 0, matches: [] });
});

test('the server serves the thread search module for the browser', async t => {
  const app = createApp({ store: { data: seededData(), save() {} }, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${app.address().port}/thread-search.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  assert.match(await response.text(), /highlightThreadMatches/);
});
