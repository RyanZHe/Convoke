import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionQueryAt, filterMentionCandidates, applyMention } from '../public/mention-autocomplete.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('mentionQueryAt detects @queries at word boundaries and ignores emails', () => {
  assert.deepEqual(mentionQueryAt('@cl', 3), { start: 0, end: 3, query: 'cl' });
  assert.deepEqual(mentionQueryAt('Hey @codex check this', 10), { start: 4, end: 10, query: 'codex' });
  assert.deepEqual(mentionQueryAt('Ask (@', 6), { start: 5, end: 6, query: '' });
  assert.equal(mentionQueryAt('me@codex', 8), null);
  assert.equal(mentionQueryAt('plain text', 10), null);
});

test('filterMentionCandidates ranks prefix matches before substring matches', () => {
  const candidates = [
    { alias: 'codex', label: 'Codex' },
    { alias: 'claude', label: 'Claude' },
    { alias: 'cursor', label: 'Cursor' },
    { alias: 'all', label: 'Everyone' },
  ];
  assert.deepEqual(filterMentionCandidates(candidates, 'c').map(c => c.alias), ['codex', 'claude', 'cursor']);
  assert.deepEqual(filterMentionCandidates(candidates, 'la').map(c => c.alias), ['claude']);
  assert.deepEqual(filterMentionCandidates(candidates, 'every').map(c => c.alias), ['all']);
  assert.deepEqual(filterMentionCandidates(candidates, '').map(c => c.alias), ['codex', 'claude', 'cursor', 'all']);
});

test('applyMention replaces the partial token and places the cursor after a space', () => {
  const match = mentionQueryAt('Hi @cl please', 6);
  assert.deepEqual(applyMention('Hi @cl please', match, 'claude'), {
    text: 'Hi @claude please',
    cursor: 11,
  });
  const endMatch = mentionQueryAt('Ping @', 6);
  assert.deepEqual(applyMention('Ping @', endMatch, 'all'), {
    text: 'Ping @all ',
    cursor: 10,
  });
});

test('the server serves the mention autocomplete module for the browser', async t => {
  const app = createApp({ store: { data: seededData(), save() {} }, env: {} });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${app.address().port}/mention-autocomplete.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  assert.match(await response.text(), /installMentionAutocomplete/);
});
