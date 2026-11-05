import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { discoverChatModels, parseCursorModels, validateCompareModels } from '../src/models.js';
import { desktopProfilePath } from '../src/desktop-profile.js';

test('model discovery uses visible cached Codex models and read-only Cursor catalog output', async () => {
  let command;
  const models = await discoverChatModels({
    env: { CODEX_HOME: path.resolve('test-codex-home'), ELECTRON_RUN_AS_NODE: '1' },
    runtimes: [{ id: 'codex', model: 'configured-model' }, { id: 'cursor-agent', enabled: true, executablePath: process.execPath }],
    readFileImpl: async file => {
      assert.equal(file, path.resolve('test-codex-home', 'models_cache.json'));
      return JSON.stringify({ models: [{ slug: 'cached-model', display_name: 'Cached model', visibility: 'list' }, { slug: 'internal', visibility: 'hide' }] });
    },
    execFileImpl: async (file, args, options) => {
      command = { file, args, options };
      return { stdout: '\u001b[32mcomposer-2.5\u001b[0m - Composer 2.5 (current)\ngrok-4.7-medium - Grok 4.7 Medium\ncursor-grok-4.6-high-fast - Grok 4.6 Fast\ncursor-grok-4.5-high - Grok 4.5\nclaude-opus-5 - Claude Opus 5\ngpt-5.6-sol-high - GPT Sol\ngemini-3.1-pro - Gemini Pro\nauto - Auto\ngrok-4.50 - Future model\n' };
    },
  });
  assert.deepEqual(models.codex.map(model => model.id), ['configured-model', 'cached-model']);
  assert.deepEqual(models.claude.map(model => model.id), ['sonnet', 'opus', 'haiku']);
  assert.deepEqual(models['cursor-agent'], [{ id: 'composer-2.5', label: 'Composer 2.5' }, { id: 'grok-4.7-medium', label: 'Grok 4.7 Medium' }, { id: 'cursor-grok-4.6-high-fast', label: 'Grok 4.6 Fast' }, { id: 'cursor-grok-4.5-high', label: 'Grok 4.5' }]);
  assert.deepEqual(command.args, ['--list-models']);
  assert.equal(command.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(command.options.windowsHide, true);
});

test('missing model catalogs leave defaults/custom entry available without invented models', async () => {
  const models = await discoverChatModels({ runtimes: [], readFileImpl: async () => { throw new Error('No cache'); } });
  assert.deepEqual(models.codex, []);
  assert.deepEqual(models['cursor-agent'], []);
  assert.deepEqual(parseCursorModels('Please sign in\nError: catalog unavailable\n'), []);
});

test('comparison model IDs validate before reaching a CLI', () => {
  assert.deepEqual(validateCompareModels({ codex: 'test-model', claude: '' }, ['codex', 'claude']), { codex: 'test-model', claude: '' });
  for (const invalid of [null, [], { unknown: 'test' }, { codex: '--bad & command' }, { codex: 1 }, { codex: 'x'.repeat(151) }]) {
    assert.throws(() => validateCompareModels(invalid, ['codex', 'claude']), /valid model ID/);
  }
});

test('Convoke retains an existing workspace profile and uses its own name for fresh installs', () => {
  const base = path.resolve('app-data');
  const legacy = path.join(base, 'Teammates');
  const current = path.join(base, 'Convoke');
  assert.equal(desktopProfilePath(base, () => false), current);
  assert.equal(desktopProfilePath(base, file => file === legacy), legacy);
  assert.equal(desktopProfilePath(base, () => true), current);
});
