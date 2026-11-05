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
      return { stdout: '\u001b[32mcursor-model\u001b[0m - Cursor Model (current)\nother-model - Other Model\n' };
    },
  });
  assert.deepEqual(models.codex.map(model => model.id), ['configured-model', 'cached-model']);
  assert.deepEqual(models.claude.map(model => model.id), ['sonnet', 'opus', 'haiku']);
  assert.deepEqual(models['cursor-agent'], [{ id: 'cursor-model', label: 'Cursor Model' }, { id: 'other-model', label: 'Other Model' }]);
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
