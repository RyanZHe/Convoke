import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveModelPresets } from '../public/model-presets.js';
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
