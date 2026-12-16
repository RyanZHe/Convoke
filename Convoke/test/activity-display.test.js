import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWebActivityTitle, unescapeQuotedText, antigravityToolActivity, activityStepView } from '../public/activity-display.js';

test('Antigravity web search titles decode Go quotes and legacy truncation', () => {
  assert.deepEqual(parseWebActivityTitle('"\\"Top 20\\" 2026 prediction" on Web'), { action: 'web', label: 'Web search', detail: '"Top 20" 2026 prediction' });
  assert.deepEqual(parseWebActivityTitle('Searching the web for "hltv top 20"'), { action: 'web', label: 'Web search', detail: 'hltv top 20' });
  assert.equal(parseWebActivityTitle('"HLTV 2026 full results').detail, 'HLTV 2026 full results');
  assert.equal(parseWebActivityTitle('"\\"antigravity.google/terms\\" OR \\"Google Antigravity\\" appeal" on ').detail, '"antigravity.google/terms" OR "Google Antigravity" appeal');
  assert.equal(parseWebActivityTitle('Run project_read'), null);
  assert.equal(unescapeQuotedText('a\\"b\\\\c\\u0041'), 'a"b\\cA');
});

test('Antigravity tool updates map web searches and fetches to concise steps', () => {
  assert.deepEqual(antigravityToolActivity({ title: '"\\"Top 20\\" 2026" on Web', kind: 'search' }, {}), { action: 'web', label: 'Web search', detail: '"Top 20" 2026' });
  assert.deepEqual(antigravityToolActivity({ kind: 'search', rawInput: { query: 'hltv top 20' } }, {}), { action: 'web', label: 'Web search', detail: 'hltv top 20' });
  assert.deepEqual(antigravityToolActivity({ title: '"https://example.com/a" on Web', kind: 'fetch' }, {}), { action: 'web', label: 'Fetch', detail: 'https://example.com/a' });
  assert.deepEqual(antigravityToolActivity({ title: 'Running search_web' }, {}), { action: 'web', label: 'Web search', detail: '' });
  assert.deepEqual(antigravityToolActivity({ status: 'completed' }, { action: 'web', label: 'Web search', detail: 'keep me' }), {});
  assert.deepEqual(antigravityToolActivity({ title: 'Run project_read' }, {}), { action: 'tool', label: 'Run project_read', detail: '' });
  const long = 'long query '.repeat(40).trim();
  const clipped = antigravityToolActivity({ title: `"${long}" on Web` }, {});
  assert.equal(clipped.detail.length, 400);
  assert.ok(clipped.detail.endsWith('…'));
});

test('saved Antigravity web steps render as web searches without changing stored data', () => {
  const saved = { kind: 'step', action: 'tool', label: '"\\"Top 20\\" 2026 prediction" on Web', detail: '', status: 'done' };
  assert.deepEqual(activityStepView(saved), { kind: 'step', action: 'web', label: 'Web search', detail: '"Top 20" 2026 prediction', status: 'done' });
  assert.equal(saved.action, 'tool');
  assert.equal(saved.label, '"\\"Top 20\\" 2026 prediction" on Web');
  const generic = { kind: 'step', action: 'tool', label: 'project_read', detail: '', status: 'done' };
  assert.equal(activityStepView(generic), generic);
  const legacy = { kind: 'step', action: 'tool', label: '"PGL Major Singapore 2026 Stage 3 full results Swiss standings FUT FURIA Vitality 1win G2 NAVI Spirit NIP match scores m', detail: '', status: 'done' };
  assert.equal(activityStepView(legacy).label, 'Web search');
  assert.equal(activityStepView(legacy).detail, 'PGL Major Singapore 2026 Stage 3 full results Swiss standings FUT FURIA Vitality 1win G2 NAVI Spirit NIP match scores m');
});
