import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChart, parseStats } from '../public/inline-visuals.js';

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

test('stats blocks parse headline figures and infer trend from the change', () => {
  const stats = parseStats(JSON.stringify({ title: 'Q3', items: [
    { label: 'Market', value: '$167.7B' },
    { label: 'Growth', value: 55, delta: '+12 pts' },
    { label: 'Churn', value: '3%', delta: '−0.4%' },
    { label: 'Share', value: '61%', delta: '0', trend: 'flat' },
  ] }));
  assert.equal(stats.title, 'Q3');
  assert.deepEqual(stats.items.map(item => [item.value, item.trend]), [['$167.7B', ''], ['55', 'up'], ['3%', 'down'], ['61%', 'flat']]);
  assert.equal(parseStats(JSON.stringify([{ label: 'A', value: '1' }])).items.length, 1);
  for (const data of [{}, { items: [] }, { items: Array(9).fill({ label: 'A', value: '1' }) }, { items: [{ label: 'A' }] }, { items: [{ label: 'A', value: '1', trend: 'sideways' }] }, { items: [{ label: 'A', value: { x: 1 } }] }]) assert.throws(() => parseStats(JSON.stringify(data)));
});

test('chat prompts describe the visual blocks the chat can render', async () => {
  const { buildAgentMessages, RICH_FORMATTING } = await import('../src/providers.js');
  for (const fence of ['```chart', '```stats', '```mermaid']) assert.match(RICH_FORMATTING, new RegExp(fence));
  assert.ok(buildAgentMessages('hi')[0].content.includes(RICH_FORMATTING));
});
