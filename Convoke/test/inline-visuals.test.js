import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChart } from '../public/inline-visuals.js';

test('inline charts accept bar and line data including negative values', () => {
  for (const type of ['bar', 'line']) assert.deepEqual(parseChart(JSON.stringify({ type, labels: ['A', 'B'], values: [-2, 3] })).values, [-2, 3]);
});
test('inline charts reject malformed, mismatched and unbounded data', () => {
  for (const data of [null, {}, { type: 'pie', labels: ['A'], values: [1] }, { type: 'bar', labels: ['A'], values: [] }, { type: 'line', labels: ['A'], values: ['3'] }, { type: 'bar', labels: Array(101).fill('A'), values: Array(101).fill(1) }]) assert.throws(() => parseChart(JSON.stringify(data)));
  assert.throws(() => parseChart('invalid JSON'));
});
