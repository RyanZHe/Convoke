import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('the server serves the thread search module for the browser', async t => {
  const app = createApp({ store: { data: seededData(), save() {} }, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${app.address().port}/thread-search.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  assert.match(await response.text(), /highlightThreadMatches/);
});
