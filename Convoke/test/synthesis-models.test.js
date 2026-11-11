import test from 'node:test';
import assert from 'node:assert/strict';
import { selectSynthesisModels } from '../src/synthesis-models.js';

const runtime = id => ({ id, name: id, model: 'cheap-default' });
const catalog = (...ids) => ids.map(id => ({ id }));

test('synthesis selects top families, newest versions and strongest Cursor variants', () => {
  const catalogs = {
    codex: catalog('gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-astra'),
    claude: catalog('haiku', 'opus', 'fable'),
    'cursor-agent': catalog('fable', 'gpt-6.1-astra', 'composer-2.5', 'grok-4.6-xhigh', 'grok-4.7-low', 'grok-4.7-xhigh-fast', 'grok-4.7-xhigh'),
    antigravity: catalog('gemini-3.1-flash', 'gemini-3.1-pro'),
  };
  const runtimes = Object.keys(catalogs).map(runtime);
  const { participants, synthesizer } = selectSynthesisModels(runtimes, catalogs);
  assert.deepEqual(participants.map(r => r.model), ['gpt-6.1-astra', 'fable', 'grok-4.7-xhigh', 'gemini-3.1-pro']);
  assert.equal(synthesizer.id, 'claude');
  assert.equal(synthesizer.model, 'fable');
  assert.ok(runtimes.every(r => r.model === 'cheap-default'));
  delete catalogs.claude;
  assert.throws(() => selectSynthesisModels(runtimes.filter(r => r.id !== 'claude'), catalogs), /requires Claude Fable/);
});

test('synthesis ranks labels, preserves provider order for unknown families, and rejects missing catalogs', () => {
  const runtimes = [runtime('codex'), runtime('claude')];
  const catalogs = { codex: [{ id: 'model-a', label: 'Astra' }], claude: [{ id: 'model-b', label: 'Fable' }] };
  assert.equal(selectSynthesisModels(runtimes, catalogs).synthesizer.id, 'claude');
  assert.equal(selectSynthesisModels(runtimes, { ...catalogs, codex: catalog('auto', 'default', 'new-model', 'other-model') }).participants[0].model, 'new-model');
  for (const codex of [[], catalog('auto', 'default'), catalog('--invalid')]) {
    assert.throws(() => selectSynthesisModels(runtimes, { ...catalogs, codex }), /no model catalog/);
  }
});

test('synthesis requires Grok for Cursor and Fable from enabled Claude', () => {
  const runtimes = [runtime('cursor-agent'), runtime('claude')];
  const catalogs = { 'cursor-agent': catalog('grok-4.7-high'), claude: catalog('fable') };
  for (const cursor of [[], catalog('auto', 'composer-2.5', 'claude-fable')]) {
    assert.throws(() => selectSynthesisModels(runtimes, { ...catalogs, 'cursor-agent': cursor }), /no Grok model/);
  }
  for (const claude of [[], catalog('opus')]) {
    assert.throws(() => selectSynthesisModels(runtimes, { ...catalogs, claude }), /requires Claude Fable/);
  }
  assert.throws(() => selectSynthesisModels([runtime('cursor-agent'), { ...runtime('claude'), enabled: false }], catalogs), /requires Claude Fable/);
});
