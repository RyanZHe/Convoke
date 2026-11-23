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

test('inline charts support multi-series, title, and validate series lengths', () => {
  const multi = parseChart(JSON.stringify({
    type: 'line',
    title: 'Latency',
    yLabel: 'ms',
    labels: ['P50', 'P95'],
    series: [{ name: 'Codex', values: [120, 340] }, { name: 'Claude', values: [140, 290] }],
  }));
  assert.equal(multi.title, 'Latency');
  assert.equal(multi.yLabel, 'ms');
  assert.equal(multi.series.length, 2);
  assert.throws(() => parseChart(JSON.stringify({ type: 'bar', labels: ['A', 'B'], series: [{ name: 'One', values: [1] }] })));
  assert.throws(() => parseChart(JSON.stringify({ type: 'bar', labels: ['A'], series: [] })));
});
