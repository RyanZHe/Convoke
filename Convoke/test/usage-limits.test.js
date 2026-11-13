import test from 'node:test';
import assert from 'node:assert/strict';
import { limitRows, limitTitle, resetText } from '../public/usage-limits.js';
const now = Date.parse('2026-11-12T12:00:00Z');
test('limit titles use session and scoped weekly names', () => {
  assert.equal(limitTitle({ label: '5-hour', bucket: 'Claude' }, 'Claude'), 'Session');
  assert.equal(limitTitle({ label: 'Opus weekly', bucket: 'Claude' }, 'Claude'), 'Weekly · Opus');
  assert.equal(limitTitle({ label: 'Monthly included', bucket: 'Cursor' }, 'Cursor'), 'Overall');
  assert.equal(limitTitle({ label: 'Weekly', bucket: 'GPT-6 Spark' }, 'Codex'), 'Weekly · GPT-6 Spark');
});
test('reset text counts down compactly', () => {
  assert.equal(resetText('2026-11-12T13:35:00Z', now), '1h 35m');
  assert.equal(resetText('2026-11-17T05:00:00Z', now), '4d 17h');
  assert.equal(resetText('2026-11-12T12:20:00Z', now), '20m');
  assert.equal(resetText('2026-11-12T11:00:00Z', now), 'resets now');
  assert.equal(resetText('bad', now), null);
});
test('rows sort session first and report remaining share and pace', () => {
  const rows = limitRows({ runtimeId: 'claude', windows: [
    { id: 'seven_day', label: 'Weekly', bucket: 'Claude', usedPercent: 80, resetsAt: '2026-11-14T09:00:00Z' },
    { id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 15, resetsAt: '2026-11-12T14:30:00Z' },
    { id: 'x', label: 'rejected', limitStatus: 'rejected' },
  ] }, now);
  assert.deepEqual(rows.map(row => row.title), ['Session', 'Weekly', 'Rejected']);
  assert.equal(rows[0].left, 85); assert.equal(rows[0].paceLeft, 50); assert.equal(rows[0].pace, 'behind');
  assert.equal(rows[1].pace, 'ahead');
  assert.equal(rows[2].left, 0);
  assert.equal(limitRows({ runtimeId: 'claude', stale: true, windows: [{ label: '5-hour', usedPercent: 10, resetsAt: '2026-11-12T14:30:00Z' }] }, now)[0].pace, null);
});
