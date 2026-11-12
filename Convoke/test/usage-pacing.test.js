import test from 'node:test';
import assert from 'node:assert/strict';
import { usagePacing } from '../public/usage-pacing.js';
const now = Date.parse('2026-11-12T12:00:00Z');
test('pacing compares usage with elapsed five-hour and weekly windows', () => {
  const window = { label: '5-hour', usedPercent: 60, resetsAt: '2026-11-12T14:30:00Z' };
  assert.deepEqual(usagePacing(window, now), { elapsedPercent: 50, difference: 10, status: 'Above pace' });
  assert.equal(usagePacing({ ...window, usedPercent: 0 }, now).status, 'Below pace');
  assert.equal(usagePacing({ ...window, usedPercent: 50 }, now).status, 'On pace');
  assert.equal(usagePacing({ label: 'Sonnet weekly', usedPercent: 25, resetsAt: '2026-11-16T00:00:00Z' }, now).elapsedPercent, 50);
});
test('pacing uses actual billing boundaries and explicit durations', () => {
  assert.equal(usagePacing({ usedPercent: 20, startsAt: '2026-11-01T00:00:00Z', resetsAt: '2026-12-01T00:00:00Z' }, Date.parse('2026-11-16T00:00:00Z')).elapsedPercent, 50);
  assert.equal(usagePacing({ usedPercent: 20, windowDurationMins: 120, resetsAt: '2026-11-12T13:00:00Z' }, now).elapsedPercent, 50);
});
test('missing, expired, invalid, and not-yet-started windows have no pace', () => {
  for (const window of [null, { usedPercent: null }, { usedPercent: 10, label: 'Monthly included', resetsAt: '2026-12-01' }, { usedPercent: 10, label: 'Weekly', resetsAt: 'invalid' }, { usedPercent: 10, label: '5-hour', resetsAt: '2026-11-12T12:00:00Z' }, { usedPercent: 10, label: '5-hour', resetsAt: '2026-11-13T12:00:00Z' }]) assert.equal(usagePacing(window, now), null);
});
