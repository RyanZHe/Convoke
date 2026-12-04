import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { discoverChatModels, filterCatalogModels, applyAllowedModels, parseCursorModels, parseCursorVariant, readCursorDefaultModel, validateCompareModels } from '../src/models.js';
import { desktopProfilePath } from '../src/desktop-profile.js';
import { OPENCODE_PROVIDERS } from '../src/opencode.js';
import { migrateOpenCodeSettings } from '../src/runtimes.js';
import { readClaudeDefaultModel } from '../src/local-agents.js';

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
      return { stdout: '\u001b[32mcursor-grok-4.5-high\u001b[0m - Grok 4.5\ncursor-grok-4.6-high-fast - Grok 4.6 Fast\ngrok-4.7-medium-fast - Grok 4.7  Medium Fast​​\ncomposer-2.5 - Composer 2.5 (current)\ngrok-4.7-medium - Grok 4.7  Medium\nclaude-opus-5 - Claude Opus 5\ngpt-5.6-sol-high - GPT Sol\ngemini-3.1-pro - Gemini Pro\nauto - Auto\ngrok-4.50 - Future model\n' };
    },
  });
  assert.deepEqual(models.codex.map(model => model.id), ['configured-model', 'cached-model']);
  assert.deepEqual(models.claude.map(model => model.id), ['fable', 'opus', 'sonnet', 'haiku']);
  assert.ok(models.claude.every(model => model.description));
  // Premium only, grouped newest family first, CLI order kept within a family, labels cleaned of padding.
  assert.deepEqual(models['cursor-agent'], [
    { id: 'composer-2.5', label: 'Composer 2.5', group: 'Composer 2.5', base: 'composer-2.5', effort: '', fast: false },
    { id: 'grok-4.7-medium-fast', label: 'Grok 4.7 Medium Fast', group: 'Grok 4.7', base: 'grok-4.7', effort: 'medium', fast: true },
    { id: 'grok-4.7-medium', label: 'Grok 4.7 Medium', group: 'Grok 4.7', base: 'grok-4.7', effort: 'medium', fast: false },
    { id: 'cursor-grok-4.6-high-fast', label: 'Grok 4.6 Fast', group: 'Grok 4.6', base: 'cursor-grok-4.6', effort: 'high', fast: true },
    { id: 'cursor-grok-4.5-high', label: 'Grok 4.5', group: 'Grok 4.5', base: 'cursor-grok-4.5', effort: 'high', fast: false },
  ]);
  assert.deepEqual(command.args, ['--list-models']);
  assert.equal(command.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(command.options.windowsHide, true);
});

test('Cursor model IDs split into model, thinking level, and speed', () => {
  const cases = {
    'grok-4.7-xhigh-fast': ['grok-4.7', 'xhigh', true],
    'composer-2.5-fast': ['composer-2.5', '', true],
    'composer-2.5': ['composer-2.5', '', false],
    'claude-opus-5-thinking-max-fast': ['claude-opus-5-thinking', 'max', true],
    'claude-4.6-opus-high-thinking': ['claude-4.6-opus-thinking', 'high', false],
    'claude-opus-5-5-low': ['claude-opus-5-5', 'low', false],
    'gpt-5.5-extra-high-fast': ['gpt-5.5', 'xhigh', true],
    'gpt-5.6-sol-none': ['gpt-5.6-sol', 'none', false],
    'gpt-5.2-fast': ['gpt-5.2', '', true],
    auto: ['auto', '', false],
  };
  for (const [id, [base, effort, fast]] of Object.entries(cases)) assert.deepEqual(parseCursorVariant(id), { base, effort, fast }, id);
});

test('missing model catalogs leave defaults/custom entry available without invented models', async () => {
  const models = await discoverChatModels({ runtimes: [], readFileImpl: async () => { throw new Error('No cache'); } });
  assert.deepEqual(models.codex, []);
  assert.deepEqual(models['cursor-agent'], []);
  assert.deepEqual(parseCursorModels('Please sign in\nError: catalog unavailable\n'), []);
});

test('automatic selection excludes saved custom models from an unavailable catalog', async () => {
  const models = await discoverChatModels({
    runtimes: [{ id: 'codex', model: 'saved-cheap-model' }],
    includeConfigured: false,
    readFileImpl: async () => { throw new Error('No cache'); },
  });
  assert.deepEqual(models.codex, []);
});

test('OpenCode Go, OpenCode Zen, and OpenRouter each list only their own models, keeping free variants distinct', async () => {
  const models = await discoverChatModels({ runtimes: [], readFileImpl: async () => '{}' });
  const lists = Object.entries(OPENCODE_PROVIDERS).map(([id, { prefix, defaultModel }]) => {
    const ids = models[id].map(model => model.id);
    assert.ok(ids.every(model => model.startsWith(prefix)), id);
    assert.ok(ids.includes(defaultModel), `${id} default is in its list`);
    return ids;
  });
  assert.deepEqual(lists.map(ids => ids.length), [18, 5, 17]);
  assert.equal(new Set(lists.flat()).size, 40);
  assert.equal(models.opencode, undefined);
  assert.deepEqual(validateCompareModels({ openrouter: 'openrouter/nvidia/nemotron-3.5-super-vl:free' }, ['openrouter']), { openrouter: 'openrouter/nvidia/nemotron-3.5-super-vl:free' });
  assert.ok(lists[2].includes('openrouter/nvidia/nemotron-3.5-super-vl'));
  assert.ok(lists[2].includes('openrouter/nvidia/nemotron-3.5-super-vl:free'));
});

test('settings saved for the single OpenCode agent carry over to each provider agent', () => {
  const settings = { codex: { enabled: true, executablePath: '' }, opencode: { enabled: false, executablePath: 'C:\\tools\\opencode.exe', model: 'openrouter/test/model', allowedModels: ['opencode-go/a', 'openrouter/b'] } };
  assert.equal(migrateOpenCodeSettings(settings), true);
  assert.deepEqual(Object.keys(settings), ['codex', 'opencode-go', 'opencode-zen', 'openrouter']);
  assert.deepEqual(settings.openrouter, { enabled: false, executablePath: 'C:\\tools\\opencode.exe', model: 'openrouter/test/model', allowedModels: ['openrouter/b'] });
  assert.deepEqual(settings['opencode-go'], { enabled: false, executablePath: 'C:\\tools\\opencode.exe', allowedModels: ['opencode-go/a'] });
  assert.deepEqual(settings['opencode-zen'].allowedModels, []);
  assert.equal(migrateOpenCodeSettings(settings), false);
  assert.equal(migrateOpenCodeSettings(undefined), false);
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

test('Claude default model comes from ANTHROPIC_MODEL, then Claude settings, and ignores bad values', async () => {
  const home = path.resolve('test-home');
  const settings = model => async file => { assert.equal(file, path.join(home, '.claude', 'settings.json')); return JSON.stringify({ model }); };
  assert.deepEqual(await readClaudeDefaultModel({ env: {}, home, readFileImpl: settings('sonnet') }), { id: 'sonnet', source: 'settings' });
  assert.deepEqual(await readClaudeDefaultModel({ env: {}, home, readFileImpl: settings('opus[1m]') }), { id: 'opus[1m]', source: 'settings' });
  assert.deepEqual(await readClaudeDefaultModel({ env: { ANTHROPIC_MODEL: 'fable' }, home, readFileImpl: settings('sonnet') }), { id: 'fable', source: 'env' });
  assert.deepEqual(await readClaudeDefaultModel({ env: { CLAUDE_CONFIG_DIR: path.resolve('cfg') }, home, readFileImpl: async file => { assert.equal(file, path.join(path.resolve('cfg'), 'settings.json')); return '{"model":"haiku"}'; } }), { id: 'haiku', source: 'settings' });
  assert.equal(await readClaudeDefaultModel({ env: {}, home, readFileImpl: settings('--bad & cmd') }), null);
  assert.equal(await readClaudeDefaultModel({ env: {}, home, readFileImpl: settings(undefined) }), null);
  assert.equal(await readClaudeDefaultModel({ env: {}, home, readFileImpl: async () => { throw new Error('missing'); } }), null);
});

test('Cursor default model comes from the Cursor CLI config and notes Premium coverage', async () => {
  const home = path.resolve('test-home');
  const config = model => async file => { assert.equal(file, path.join(home, '.cursor', 'cli-config.json')); return JSON.stringify({ model }); };
  assert.deepEqual(await readCursorDefaultModel({ home, readFileImpl: config({ modelId: 'default', displayModelId: 'auto', displayName: 'Auto' }) }), { id: 'auto', label: 'Auto', source: 'cursor-config', premium: false });
  assert.deepEqual(await readCursorDefaultModel({ home, readFileImpl: config({ modelId: 'composer-2.5' }) }), { id: 'composer-2.5', label: 'composer-2.5', source: 'cursor-config', premium: true });
  assert.equal(await readCursorDefaultModel({ home, readFileImpl: config({ modelId: '--bad & cmd' }) }), null);
  assert.equal(await readCursorDefaultModel({ home, readFileImpl: async () => { throw new Error('missing'); } }), null);
});

test('filterCatalogModels and applyAllowedModels filter catalogs while keeping variant shape consistent', () => {
  const cliCursor = [
    { id: 'composer-2.5', label: 'Composer 2.5', group: 'Composer 2.5', base: 'composer-2.5', effort: '', fast: false },
    { id: 'grok-4.7-high', label: 'Grok 4.7 High', group: 'Grok 4.7', base: 'grok-4.7', effort: 'high', fast: false },
    { id: 'claude-4.6-opus', label: 'Claude Opus 4.6', group: 'Claude', base: 'claude-4.6-opus', effort: '', fast: false },
  ];
  assert.equal(filterCatalogModels('cursor-agent', cliCursor, null), cliCursor);
  assert.deepEqual(
    filterCatalogModels('cursor-agent', cliCursor, ['composer-2.5', 'grok-4.7-high']).map(m => m.id),
    ['composer-2.5', 'grok-4.7-high'],
  );
  // Manual IDs added to a split-variant CLI catalog receive variant fields; flat SDK catalogs do not.
  const cliWithManual = filterCatalogModels('cursor-agent', cliCursor, ['composer-2.5', 'grok-4.7-low'], { includeManual: true });
  assert.deepEqual(cliWithManual[1], { id: 'grok-4.7-low', label: 'grok-4.7-low', base: 'grok-4.7', effort: 'low', fast: false });
  assert.deepEqual(filterCatalogModels('cursor-agent', cliCursor, ['composer-2.5', 'grok-4.7-low'], { includeManual: false }).map(m => m.id), ['composer-2.5']);

  const sdkCursor = [{ id: 'grok-4.7', label: 'Grok 4.7' }, { id: 'claude-4.6-opus', label: 'Claude Opus 4.6' }];
  const sdkWithManual = filterCatalogModels('cursor-agent', sdkCursor, ['grok-4.7', 'composer-2.5'], { includeManual: true });
  assert.deepEqual(sdkWithManual, [{ id: 'grok-4.7', label: 'Grok 4.7' }, { id: 'composer-2.5', label: 'composer-2.5' }]);
  assert.equal(Object.hasOwn(sdkWithManual[1], 'base'), false);

  const filtered = applyAllowedModels(
    { 'cursor-agent': sdkCursor, claude: [{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }] },
    [{ id: 'cursor-agent', allowedModels: ['grok-4.7'] }, { id: 'claude', allowedModels: null }],
  );
  assert.deepEqual(filtered['cursor-agent'].map(m => m.id), ['grok-4.7']);
  assert.deepEqual(filtered.claude.map(m => m.id), ['opus', 'haiku']);
});
