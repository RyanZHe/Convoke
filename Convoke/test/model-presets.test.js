import test from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_PRESETS, resolveModelPresets, routePreset, routePrompt } from '../public/model-presets.js';
import { groupCursorModels } from '../src/models.js';

test('presets use discovered model families and explicit thinking levels', () => {
  const runtimes = [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }];
  const catalogs = { codex: [{ id: 'gpt-sol', label: 'Sol' }, { id: 'gpt-astra', label: 'Astra' }], claude: [{ id: 'opus', label: 'Opus' }, { id: 'fable', label: 'Fable' }] };
  assert.deepEqual(resolveModelPresets(runtimes, catalogs).map(({ runtimeId, model, effort }) => [runtimeId, model, effort]), [
    ['codex', 'gpt-sol', 'low'], ['claude', 'opus', 'medium'], ['codex', 'gpt-astra', 'high'], ['claude', 'fable', 'max'],
  ]);
});

test('disabled agents are excluded and missing catalogs use actual defaults', () => {
  const presets = resolveModelPresets([{ id: 'codex', enabled: false }, { id: 'claude', enabled: true, model: 'my-model' }], {});
  assert.ok(presets.every(preset => preset.runtimeId === 'claude' && preset.model === 'my-model'));
  assert.deepEqual(resolveModelPresets([], {}), [null, null, null, null]);
});

test('Cursor uses real variants and is excluded for project work', () => {
  const runtimes = [{ id: 'cursor-agent', enabled: true }];
  const catalogs = { 'cursor-agent': [{ id: 'grok-high', label: 'Grok', effort: 'high', fast: false }] };
  const presets = resolveModelPresets(runtimes, catalogs);
  assert.equal(presets[2].model, 'grok-high');
  assert.equal(presets[2].effort, '');
  assert.equal(presets[3], null);
  assert.deepEqual(resolveModelPresets(runtimes, catalogs, { project: true }), [null, null, null, null]);
});

test('Light supports standard Composer with no encoded effort in a Cursor-only catalog', () => {
  const runtimes = [{ id: 'cursor-agent', enabled: true }];
  const catalogs = { 'cursor-agent': groupCursorModels([{ id: 'composer-2.5', label: 'Composer 2.5' }]) };
  const [light, ...others] = resolveModelPresets(runtimes, catalogs);
  assert.equal(light.runtimeId, 'cursor-agent');
  assert.equal(light.model, 'composer-2.5');
  assert.equal(light.effort, '');
  assert.deepEqual(others, [null, null, null]);
  assert.deepEqual(resolveModelPresets(runtimes, catalogs, { project: true }), [null, null, null, null]);
  const fastOnly = { 'cursor-agent': groupCursorModels([{ id: 'composer-2.5-fast', label: 'Composer 2.5 Fast' }]) };
  assert.equal(resolveModelPresets(runtimes, fastOnly)[0], null);
});

test('Auto routes to the chosen preset, or the nearest available one', () => {
  const [light, standard, high, ultra] = ['light', 'standard', 'high', 'ultra'].map(label => ({ label }));
  assert.equal(routePreset([light, standard, high, ultra], '', () => 2), high);
  assert.equal(routePreset([light, null, high, ultra], '', () => 1), light);
  assert.equal(routePreset([null, null, null, ultra], '', () => 0), ultra);
  assert.equal(routePreset([null, null, null, null], '', () => 0), null);
});

test('routePrompt always names a preset', () => {
  for (const text of ['', 'hi', 'What is 2 + 2?', 'Refactor the auth module and prove the migration is safe.\n'.repeat(40)]) {
    const index = routePrompt(text);
    assert.ok(Number.isInteger(index) && index >= 0 && index < MODEL_PRESETS.length, `routePrompt returned ${index}`);
  }
});

test('routePrompt scales the preset with the difficulty of the request', () => {
  assert.equal(routePrompt(''), 0);
  assert.equal(routePrompt('What is the capital of France?'), 0);
  assert.equal(routePrompt('Why does server.js throw on start?'), 1);
  assert.equal(routePrompt('Write a friendly reply to this customer. ' + 'They asked about shipping times. '.repeat(8)), 1);
  assert.equal(routePrompt('Refactor the auth module to use sessions'), 2);
  assert.equal(routePrompt('Give me a thorough summary of this'), 2);
  assert.equal(routePrompt('Do a thorough audit of the payment flow and design a migration plan'), 3);
});

test('presets exclude runtimes with empty allowedModels and restrict fallback to allowedModels', () => {
  const runtimes = [
    { id: 'codex', enabled: true, model: 'disallowed-model', allowedModels: ['allowed-model'] },
    { id: 'cursor-agent', enabled: true, allowedModels: [] },
  ];
  const catalogs = { codex: [{ id: 'allowed-model', label: 'Allowed' }], 'cursor-agent': [] };
  const presets = resolveModelPresets(runtimes, catalogs);
  assert.ok(presets.every(preset => preset.runtimeId === 'codex' && preset.model === 'allowed-model'));
  assert.deepEqual(resolveModelPresets([{ id: 'codex', enabled: true, model: 'm1', allowedModels: [] }], { codex: [] }), [null, null, null, null]);
});

test('presets account for provider pacing and per-model exhaustion when planUsage is supplied', () => {
  const now = Date.parse('2026-11-12T12:00:00Z');
  const runtimes = [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }, { id: 'cursor-agent', enabled: true }];
  const catalogs = {
    codex: [{ id: 'gpt-sol', label: 'Sol' }, { id: 'gpt-astra', label: 'Astra' }],
    claude: [{ id: 'haiku', label: 'Haiku' }, { id: 'opus', label: 'Opus' }, { id: 'fable', label: 'Fable' }],
    'cursor-agent': [{ id: 'composer-2.5', label: 'Composer 2.5', effort: '', fast: false }, { id: 'grok-4.7-high', label: 'Grok 4.7 High', effort: 'high', fast: false }],
  };
  // Without planUsage, Standard picks Claude Opus first.
  assert.equal(resolveModelPresets(runtimes, catalogs)[1].runtimeId, 'claude');

  // When Claude is burning well above pace and Codex is below pace, Standard shifts to Codex Sol.
  const planUsage = [
    { runtimeId: 'claude', windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 90, resetsAt: '2026-11-12T14:30:00Z' }] },
    { runtimeId: 'codex', windows: [{ id: 'codex-primary', label: '5-hour', usedPercent: 10, resetsAt: '2026-11-12T14:30:00Z' }] },
  ];
  const paced = resolveModelPresets(runtimes, catalogs, { planUsage, now });
  assert.deepEqual([paced[1].runtimeId, paced[1].model], ['codex', 'gpt-sol']);
  assert.match(paced[1].description, /40% below 5-hour pace/);

  // Exhausted Opus weekly window skips Claude Opus in Standard/High, while leaving Claude Haiku available in Light.
  const opusExhausted = [
    { runtimeId: 'claude', windows: [{ id: 'seven_day_opus', label: 'Opus weekly', usedPercent: 100, resetsAt: '2026-11-16T00:00:00Z' }] },
  ];
  const withoutOpus = resolveModelPresets([{ id: 'claude', enabled: true }], catalogs, { planUsage: opusExhausted, now });
  assert.equal(withoutOpus[0].model, 'haiku');
  assert.equal(withoutOpus[1], null);
  assert.equal(withoutOpus[2], null);
  assert.equal(withoutOpus[3].model, 'fable');
});
