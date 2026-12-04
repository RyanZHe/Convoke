import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPrompt, routeByCategory, routeChatAuto, candidatePacing, resolveModelPresets, recordAutoFailure, activeAutoBlocks, AUTO_BLOCK_MS, MODEL_PRESETS, WORK_CATEGORIES } from '../public/model-presets.js';
import { openCodeModels } from '../src/opencode.js';
import { stalledProjectTest } from '../public/test-progress.js';
import { createActivityTracker, finalizeActivity } from '../src/activity.js';
import { parseBenchmarks, modelSignature, matchBenchmarks, createBenchmarkRefresh, benchmarkInfo, validateBenchmarkKey, BENCHMARK_URL } from '../src/model-benchmarks.js';

const entry = (name, { intelligence = 50, coding = null, domains = {}, outputSpeed = 100, firstToken = 1, priceInput = 1, priceOutput = 4 } = {}) =>
  ({ name, slug: '', creator: '', intelligence, coding, domains: { engineering: null, finance: null, legal: null, health: null, strategy: null, economics: null, ...domains }, outputSpeed, firstToken, priceInput, priceOutput });

test('classifyPrompt sorts drafts into categories of work', () => {
  const cases = [
    ['Why does server.js throw on start?', 'debugging'],
    ['TypeError: x is undefined\n    at main (app.js:12:3)', 'debugging'],
    ['Add a dark mode toggle to the settings page in React', 'coding'],
    ['Review this NDA clause about liability', 'legal'],
    ['What dosage of ibuprofen is typical for adults?', 'health'],
    ['Explain the depreciation on this balance sheet', 'finance'],
    ['How does inflation affect interest rates?', 'economics'],
    ['Draft a go-to-market roadmap for our new product', 'strategy'],
    ['What are the latest releases from this week?', 'research'],
    ['Rewrite this email so it sounds friendlier', 'writing'],
    ['What is the capital of France?', 'quick'],
    ['I keep going back and forth on whether to move to a new city for a fresh start. ' + 'There are good and bad sides. '.repeat(5), 'general'],
  ];
  for (const [text, category] of cases) assert.equal(classifyPrompt(text).category, category, text);
});

test('project folders and web search shape the category', () => {
  assert.equal(classifyPrompt('Tidy up the README', { project: true }).category, 'coding');
  assert.equal(classifyPrompt('The page is broken after the update', { project: true }).category, 'debugging');
  assert.equal(classifyPrompt('Who won the match?', { webSearch: true }).category, 'research');
  // Code signals win over domain words that appear inside code work.
  assert.equal(classifyPrompt('Write a python function that validates an invoice total').category, 'coding');
});

test('classifyPrompt reports the preset tier alongside the category', () => {
  assert.equal(classifyPrompt('What is 2+2?').tier, 0);
  assert.equal(classifyPrompt('Do a thorough audit of the payment flow and design a migration plan').tier, 3);
  for (const id of Object.keys(WORK_CATEGORIES)) assert.ok(WORK_CATEGORIES[id].label);
});

const runtimes = [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }, { id: 'cursor-agent', enabled: true }];
const catalogs = {
  codex: [{ id: 'gpt-fast-mini', label: 'Mini' }],
  claude: [{ id: 'claude-big', label: 'Big' }, { id: 'claude-unscored', label: 'Unscored' }],
  'cursor-agent': [{ id: 'law-model-high', base: 'law-model', effort: 'high', fast: false }, { id: 'law-model-low', base: 'law-model', effort: 'low', fast: false }, { id: 'law-model-high-fast', base: 'law-model', effort: 'high', fast: true }],
};
const mini = entry('Mini', { intelligence: 30, outputSpeed: 300, firstToken: 0.3, priceInput: 0.1, priceOutput: 0.4 });
const big = entry('Big', { intelligence: 70, outputSpeed: 60, firstToken: 3, priceInput: 5, priceOutput: 25 });
const law = entry('Law', { intelligence: 55, domains: { legal: 90 }, outputSpeed: 80, firstToken: 2, priceInput: 2, priceOutput: 8 });
const benchmarks = { codex: { 'gpt-fast-mini': mini }, claude: { 'claude-big': big }, 'cursor-agent': { 'law-model-high': law, 'law-model-low': law, 'law-model-high-fast': law } };

test('routine coding sets a quality floor before choosing on quota and known price', () => {
  const runtime = { id: 'codex', enabled: true };
  const entries = Object.fromEntries([
    ['strong', 80, 5], ['enough', 72, 1], ['weak', 71, 0], ['unpriced', 79, null],
  ].map(([id, coding, price]) => [id, entry(id, { coding, priceInput: price, priceOutput: price })]));
  const options = { runtimes: [runtime], catalogs: { codex: Object.keys(entries).map(id => ({ id })) },
    benchmarks: { codex: entries }, text: 'Implement a function' };
  const route = routeChatAuto(options);
  assert.equal(route.model, 'enough');
  assert.match(route.description, /score floor of 72/);
  const hot = [{ runtimeId: 'codex', windows: [{ bucket: 'enough', usedPercent: 95 }] }];
  assert.equal(routeChatAuto({ ...options, planUsage: hot }).model, 'strong');
  assert.doesNotMatch(routeChatAuto({ ...options, text: 'Refactor this function' }).description, /score floor/);
});

test('Free only constrains scored, unscored and retry selections', () => {
  const free = 'openrouter/vendor/model:free', spare = 'openrouter/vendor/spare:free', paid = 'openrouter/vendor/model';
  const options = { freeOnly: true, text: 'Hello', runtimes: [...runtimes, { id: 'openrouter', enabled: true }],
    catalogs: { ...catalogs, openrouter: [paid, free, spare].map(id => ({ id })) } };
  for (const scores of [{}, { ...benchmarks, openrouter: { [paid]: big, [free]: mini } }]) {
    const route = extra => routeChatAuto({ ...options, benchmarks: scores, ...extra });
    assert.equal(route({}).model, free);
    assert.equal(route({ blocked: [{ runtimeId: 'openrouter', model: free }] }).model, spare);
    for (const extra of [{ project: true }, { webSearch: true }, { hasImages: true },
      { exhausted: ['openrouter'] }, { runtimes: [{ id: 'openrouter', enabled: true, allowedModels: [paid] }] },
      { planUsage: [{ runtimeId: 'openrouter', windows: [{ modelSuffix: ':free', usedPercent: 100 }] }] }]) assert.equal(route(extra), null);
  }
});

test('Free only persists on the saved turn and protects its title and retries from paid defaults', async t => {
  const { createApp } = await import('../src/server.js');
  const { seededData } = await import('./fixtures.js');
  const store = memoryStore(seededData());
  const room = store.data.conversations.find(item => item.id === 'test-chat');
  room.autoTitle = true;
  const model = 'openrouter/vendor/model:free', paid = 'openrouter/vendor/paid';
  const calls = [];
  const server = createApp({ store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'openrouter', name: 'OpenRouter', enabled: true, executablePath: process.execPath, transport: 'cli', model: paid }] }),
    runLocalAgentImpl: async ({ runtime }) => {
      calls.push(runtime.model);
      return { runtimeId: runtime.id, runtimeName: runtime.name, content: 'Hello there' };
    } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (path, payload) => fetch(`http://127.0.0.1:${server.address().port}/api/conversations/test-chat/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const options = { mode: 'ask', body: 'Hello', freeOnly: true, model, runtimeId: 'openrouter' };
  assert.equal((await post('messages', options)).status, 200);
  assert.deepEqual(calls, [model, model]);
  const prompt = store.data.messages.find(item => item.senderId === 'you');
  assert.equal(prompt.requestOptions.freeOnly, true);
  assert.equal((await post(`messages/${prompt.id}/retry`, { runtimeId: 'openrouter', model: paid })).status, 400);
  assert.equal((await post('messages', { ...options, model: '' })).status, 400);
  assert.deepEqual(calls, [model, model]);
});

test('recorded project edits and matching failed tests raise effort on the same eligible model', () => {
  const previous = { runtimeId: 'codex', model: 'gpt-fast-mini', tier: 2, category: 'debugging' };
  function reply(name = 'rejects empty input', edit = true, failed = true) {
    const tracker = createActivityTracker('codex');
    const complete = item => tracker.push({ type: 'item.completed', item });
    if (edit) complete({ id: 'edit', type: 'file_change', changes: [{ path: 'parser.js' }] });
    complete({ id: 'test', type: 'command_execution', command: 'node --test', exit_code: Number(failed),
      aggregated_output: `not ok 3 - ${name}\n${'x'.repeat(2000)}` });
    return { kind: 'message', requestedEffort: 'high', project: { path: '/work' }, runtimeId: 'codex',
      requestedModel: previous.model, activity: finalizeActivity(tracker.state) };
  }
  const first = reply();
  const signal = replies => stalledProjectTest(replies, '/work', previous);
  for (const second of [reply('a different test'), reply(undefined, false), reply(undefined, true, false)]) assert.equal(signal([first, second]), null);
  const stalledTest = signal([first, reply()]);
  assert.equal(stalledTest.name, 'rejects empty input');
  const options = { runtimes, catalogs, previous, stalledTest, project: true, text: 'Debug the parser' };
  for (const scores of [{}, benchmarks]) {
    const route = routeChatAuto({ ...options, benchmarks: scores });
    assert.deepEqual([route.model, route.effort], [previous.model, 'xhigh']);
    assert.match(route.description, /rejects empty input/);
    const limited = { ...catalogs, codex: [{ id: previous.model, effortLevels: ['high', 'max'] }] };
    assert.equal(routeChatAuto({ ...options, benchmarks: scores, catalogs: limited }).effort, 'max');
    assert.notEqual(routeChatAuto({ ...options, benchmarks: scores, blocked: [previous] }).model, previous.model);
  }
});

test('Auto picks by the score that matters for the category', () => {
  const quick = routeByCategory({ runtimes, catalogs, benchmarks, text: 'Capital of France?' });
  assert.deepEqual([quick.category, quick.runtimeId, quick.model, quick.effort], ['quick', 'codex', 'gpt-fast-mini', 'low']);
  const hard = routeByCategory({ runtimes, catalogs, benchmarks, text: 'Refactor the auth module in server.js and explain the trade-offs' });
  assert.deepEqual([hard.category, hard.runtimeId, hard.model, hard.effort], ['coding', 'claude', 'claude-big', 'high']);
  const legal = routeByCategory({ runtimes, catalogs, benchmarks, text: 'Is this indemnification clause in our contract enforceable?' });
  assert.equal(legal.category, 'legal');
  assert.equal(legal.runtimeId, 'cursor-agent');
  // Cursor's thinking level is part of the model ID: the tier's variant, never the fast one.
  assert.equal(legal.model, 'law-model-low');
  assert.equal(legal.effort, '');
  assert.match(legal.description, /legal score 90.*Artificial Analysis/);
});

test('Auto respects project folders, web search, and spent plans', () => {
  const project = routeByCategory({ runtimes, catalogs, benchmarks, text: 'Is this indemnification clause enforceable?', project: true });
  assert.ok(['codex', 'claude'].includes(project.runtimeId));
  const searching = routeByCategory({ runtimes, catalogs, benchmarks, text: 'latest news', webSearch: true, webSearchAgents: ['claude'] });
  assert.equal(searching.runtimeId, 'claude');
  const spent = routeByCategory({ runtimes, catalogs, benchmarks, text: 'Capital of France?', exhausted: ['codex'] });
  assert.notEqual(spent.runtimeId, 'codex');
});

test('coding work ranks on the engineering score when no coding score is reported', () => {
  const builder = entry('Builder', { intelligence: 40, domains: { engineering: 90 } });
  const thinker = entry('Thinker', { intelligence: 70, domains: { engineering: 40 } });
  const options = { runtimes: [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }], catalogs: { codex: [{ id: 'builder' }], claude: [{ id: 'thinker' }] }, benchmarks: { codex: { builder }, claude: { thinker } } };
  const coding = routeByCategory({ ...options, text: 'Refactor the parser in server.js' });
  assert.deepEqual([coding.category, coding.model], ['coding', 'builder']);
  assert.match(coding.description, /engineering score 90/);
  // Other work still ranks on intelligence.
  assert.equal(routeByCategory({ ...options, text: 'What should I name my cat?' }).model, 'thinker');
});

test('short follow-ups continue the conversation’s work at the level it reached', () => {
  const debugging = { category: 'debugging', tier: 2 };
  assert.deepEqual(classifyPrompt('yes, do it', { previous: debugging }), { category: 'debugging', tier: 2, continued: true });
  assert.deepEqual(classifyPrompt('yes, do it'), { category: 'quick', tier: 0 });
  const coding = { category: 'coding', tier: 2 };
  assert.deepEqual(classifyPrompt('Now add tests for parser.js', { previous: coding }), { category: 'coding', tier: 2, continued: true });
  // Different work, or a long draft, is classified on its own.
  assert.deepEqual(classifyPrompt('Rewrite this email so it sounds friendlier', { previous: coding }), { category: 'writing', tier: 0 });
  const long = 'I keep going back and forth on whether to move to a new city for a fresh start. ' + 'There are good and bad sides. '.repeat(5);
  assert.deepEqual(classifyPrompt(long, { previous: coding }), classifyPrompt(long));
  // Saved routes come from browser storage, so unknown categories are ignored and tiers are capped.
  assert.deepEqual(classifyPrompt('ok', { previous: { category: 'made-up', tier: 2 } }), { category: 'quick', tier: 0 });
  assert.equal(classifyPrompt('ok', { previous: { category: 'coding', tier: 9 } }).tier, 3);

  const previous = { ...coding, runtimeId: 'claude', model: 'claude-big' };
  const followUp = routeChatAuto({ runtimes, catalogs, benchmarks, text: 'yes, do it', previous });
  assert.deepEqual([followUp.category, followUp.tier, followUp.runtimeId, followUp.effort], ['coding', 2, 'claude', 'high']);
  assert.match(followUp.description, /to continue this conversation/);
  assert.deepEqual(followUp.basis, { category: 'coding', tier: 2 });
  assert.equal(routeChatAuto({ runtimes, catalogs, benchmarks, text: 'yes, do it' }).model, 'gpt-fast-mini');
  // Without scores, the preset tier follows the conversation too.
  const preset = routeChatAuto({ runtimes: [{ id: 'claude', enabled: true }], catalogs: { claude: [{ id: 'haiku' }, { id: 'opus' }] }, text: 'yes, do it', previous });
  assert.deepEqual([preset.label, preset.model, preset.basis], ['High', 'opus', { category: 'coding', tier: 2 }]);
});

test('Auto stays on the current model unless another is clearly better', () => {
  const options = { runtimes: [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }], catalogs: { codex: [{ id: 'a' }], claude: [{ id: 'b' }] }, text: 'Review this NDA clause about liability' };
  const close = { codex: { a: entry('A', { intelligence: 60 }) }, claude: { b: entry('B', { intelligence: 61 }) } };
  const previous = { category: 'legal', tier: 0, runtimeId: 'codex', model: 'a' };
  assert.equal(routeChatAuto({ ...options, benchmarks: close }).model, 'b');
  assert.equal(routeChatAuto({ ...options, benchmarks: close, previous }).model, 'a');
  const better = { ...close, claude: { b: entry('B', { intelligence: 80 }) } };
  assert.equal(routeChatAuto({ ...options, benchmarks: better, previous }).model, 'b');
  // Presets prefer the current model within a tier over a higher-ranked one.
  const presets = { runtimes: options.runtimes, catalogs: { codex: [{ id: 'gpt-6.2-sol' }], claude: [{ id: 'haiku' }] }, text: 'Hi' };
  assert.equal(routeChatAuto(presets).model, 'gpt-6.2-sol');
  assert.equal(routeChatAuto({ ...presets, previous: { ...previous, runtimeId: 'claude', model: 'haiku' } }).model, 'haiku');
});

test('Auto skips models that just failed, then the whole agent once another of its models fails', () => {
  let blocks = recordAutoFailure([], 'claude', 'claude-big', 1000);
  assert.deepEqual(blocks, [{ runtimeId: 'claude', model: 'claude-big', until: 1000 + AUTO_BLOCK_MS }]);
  const hard = { runtimes, catalogs, benchmarks, text: 'Refactor the auth module in server.js and explain the trade-offs' };
  assert.equal(routeChatAuto(hard).model, 'claude-big');
  const skipped = routeChatAuto({ ...hard, blocked: activeAutoBlocks(blocks, 2000) });
  assert.notEqual(skipped.runtimeId, 'claude');
  // Blocks expire, and a failed model is skipped even when it was the conversation's model.
  assert.deepEqual(activeAutoBlocks(blocks, 1000 + AUTO_BLOCK_MS), []);
  assert.notEqual(routeChatAuto({ ...hard, blocked: blocks, previous: { category: 'coding', tier: 2, runtimeId: 'claude', model: 'claude-big' } }).model, 'claude-big');
  blocks = recordAutoFailure(blocks, 'claude', 'claude-unscored', 2000);
  assert.deepEqual(blocks.at(-1), { runtimeId: 'claude', model: '', until: 2000 + AUTO_BLOCK_MS });
  // Presets skip a failed model, and every model of a failed agent.
  const presets = { runtimes: [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }], catalogs: { codex: [{ id: 'gpt-6.2-sol' }], claude: [{ id: 'haiku' }] }, text: 'Hi' };
  assert.equal(routeChatAuto({ ...presets, blocked: [{ runtimeId: 'codex', model: 'gpt-6.2-sol' }] }).model, 'haiku');
  assert.equal(routeChatAuto({ ...presets, blocked: [{ runtimeId: 'claude', model: '' }] }).model, 'gpt-6.2-sol');
  assert.equal(routeChatAuto({ ...presets, blocked: [{ runtimeId: 'codex', model: '' }, { runtimeId: 'claude', model: '' }] }), null);
});

test('Auto falls back to presets when no enabled model has scores', () => {
  assert.equal(routeByCategory({ runtimes, catalogs, benchmarks: {}, text: 'hi' }), null);
  assert.equal(routeByCategory({ runtimes: runtimes.map(runtime => ({ ...runtime, enabled: false })), catalogs, benchmarks, text: 'hi' }), null);
});

test('Auto preset fallback respects an explicit web search selection', () => {
  const options = { runtimes, catalogs, text: 'What is 2+2?', webSearchAgents: ['claude'] };
  for (const scores of [{}, { codex: benchmarks.codex }]) {
    assert.equal(routeChatAuto({ ...options, benchmarks: scores, webSearch: true }).runtimeId, 'claude');
    assert.equal(routeChatAuto({ ...options, benchmarks: scores, webSearch: false }).runtimeId, 'codex');
  }
});

test('model signatures ignore vendor, thinking level, and word order', () => {
  assert.equal(modelSignature('claude-opus-4-6'), 'opus@4.6');
  assert.equal(modelSignature('claude-4.6-opus-high-thinking'), 'opus@4.6');
  assert.equal(modelSignature('Claude Opus 4.6 (Adaptive Reasoning, Max Effort)'), 'opus@4.6');
  assert.equal(modelSignature('claude-sonnet-4-5-20250929'), 'sonnet@4.5');
  assert.equal(modelSignature('anthropic/claude-sonnet-4-5[1m]'), 'sonnet@4.5');
  assert.equal(modelSignature('grok-4.7-xhigh-fast'), 'grok@4.7');
  assert.equal(modelSignature('gemini-3-pro-preview'), 'gemini pro@3');
  assert.equal(modelSignature('opus'), null);
  assert.notEqual(modelSignature('gpt-5.5'), modelSignature('gpt-5.5-codex'));
});

test('each preset tier picks its named OpenCode and OpenRouter model', () => {
  const tiers = {
    'opencode-go': ['opencode-go/deepseek-v4.1-flash', 'opencode-go/step-5', 'opencode-go/qwen4-max', 'opencode-go/kimi-k3.1-pro'],
    'opencode-zen': ['opencode/muse-ember-1.0', 'opencode/muse-spark-1.3', 'opencode/muse-wonder-1.0', 'opencode/muse-wonder-1.0'],
    openrouter: ['openrouter/baidu/ernie-5.5-flash-preview:free', 'openrouter/stepfun/step-5', 'openrouter/qwen/qwen4-max', 'openrouter/moonshotai/kimi-k3.1-pro'],
  };
  for (const [id, models] of Object.entries(tiers)) {
    const presets = resolveModelPresets([{ id, enabled: true }], { [id]: openCodeModels(id) });
    assert.deepEqual(presets.map(preset => [preset.label, preset.runtimeId, preset.model, preset.effort]), MODEL_PRESETS.map(({ label }, index) => [label, id, models[index], '']), id);
  }
  // Once the daily free requests are spent, Light moves to a paid flash model rather than a heavier tier.
  const planUsage = [{ runtimeId: 'openrouter', windows: [{ id: 'free-daily', modelSuffix: ':free', usedPercent: 100 }] }];
  const [light] = resolveModelPresets([{ id: 'openrouter', enabled: true }], { openrouter: openCodeModels('openrouter') }, { planUsage });
  assert.equal(light.model, 'openrouter/deepseek/deepseek-v4.1-flash');
  // Existing providers stay ahead of the new ones in every tier.
  const all = ['codex', 'claude', 'opencode-go', 'opencode-zen', 'openrouter'];
  const catalogs = { codex: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }], claude: [{ id: 'fable' }, { id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }], ...Object.fromEntries(Object.keys(tiers).map(id => [id, openCodeModels(id)])) };
  assert.deepEqual(resolveModelPresets(all.map(id => ({ id, enabled: true })), catalogs).map(preset => preset.model), ['gpt-6.2-sol', 'opus', 'gpt-6.2-astra', 'fable']);
});

test('Auto routes each OpenCode provider with and without benchmark scores', () => {
  for (const [id, light, ultra] of [
    ['opencode-go', 'opencode-go/deepseek-v4.1-flash', 'opencode-go/kimi-k3.1-pro'],
    ['opencode-zen', 'opencode/muse-ember-1.0', 'opencode/muse-wonder-1.0'],
    ['openrouter', 'openrouter/baidu/ernie-5.5-flash-preview:free', 'openrouter/moonshotai/kimi-k3.1-pro'],
  ]) {
    const options = { runtimes: [{ id, enabled: true }], catalogs: { [id]: openCodeModels(id) }, text: 'Hi' };
    assert.equal(routeChatAuto(options).model, light);
    const deep = routeChatAuto({ ...options, text: 'Do a thorough architecture audit' });
    assert.deepEqual([deep.model, deep.effort], [ultra, '']);
    for (const benchmarks of [{}, { [id]: { [ultra]: big } }]) {
      const request = { ...options, benchmarks };
      assert.equal(routeChatAuto({ ...request, project: true }), null);
      assert.equal(routeChatAuto({ ...request, webSearch: true }), null);
      assert.equal(routeChatAuto({ ...request, exhausted: [id] }), null);
      if (benchmarks[id]) assert.deepEqual([routeChatAuto(request).model, routeChatAuto(request).effort], [ultra, '']);
    }
  }
});

test('Auto compares paid and free OpenRouter variants and respects the free request limit', () => {
  const paid = 'openrouter/nvidia/nemotron-3.5-super-vl';
  const free = paid + ':free';
  const catalogs = { openrouter: [{ id: paid }, { id: free }] };
  const benchmarks = matchBenchmarks(catalogs, [entry('Nemotron 3.5 Super VL')]);
  const options = { runtimes: [{ id: 'openrouter', enabled: true }], catalogs, benchmarks, text: 'Hi' };
  assert.equal(routeChatAuto(options).model, free);
  const planUsage = [{ runtimeId: 'openrouter', windows: [{ id: 'free-daily', modelSuffix: ':free', usedPercent: 100 }] }];
  assert.equal(routeChatAuto({ ...options, planUsage }).model, paid);
  assert.equal(routeChatAuto({ ...options, planUsage, benchmarks: {} }).model, paid);
  assert.equal(modelSignature('opencode-go/qwen4-max'), modelSignature('Qwen 4 Max'));
  assert.notEqual(modelSignature('opencode-go/qwen4-max'), modelSignature('Qwen 4'));
  assert.equal(modelSignature('openrouter/meta/muse-spark-open'), 'muse-spark-open');
  assert.equal(modelSignature('openrouter/openai/gpt-oss-120b'), modelSignature('GPT OSS 120B'));
});

test('a scored Go model can beat an established provider for the same prompt', () => {
  const model = 'opencode-go/kimi-k3.1-pro';
  const options = {
    runtimes: [...runtimes, { id: 'opencode-go', enabled: true }],
    catalogs: { ...catalogs, 'opencode-go': [{ id: model }] },
    benchmarks: { ...benchmarks, 'opencode-go': { [model]: entry('Kimi K3.1 Pro', { coding: 95 }) } },
    text: 'Refactor the authentication module',
  };
  assert.equal(routeChatAuto(options).model, model);
  assert.equal(routeChatAuto({ ...options, exhausted: ['opencode-go'] }).runtimeId, 'claude');
});

test('matchBenchmarks maps catalog IDs to the strongest AA variant', () => {
  const entries = [entry('Claude Opus 4.6 (Non-reasoning)', { intelligence: 40 }), entry('Claude Opus 4.6 (Max Effort)', { intelligence: 60 }), entry('Grok 4.7', { intelligence: 55 })];
  const matched = matchBenchmarks({ claude: [{ id: 'claude-opus-4-6', label: 'Opus 4.6' }, { id: 'default', label: 'Default' }], 'cursor-agent': [{ id: 'grok-4.7-high', label: 'Grok 4.7' }] }, entries);
  assert.equal(matched.claude['claude-opus-4-6'].intelligence, 60);
  assert.equal(matched.claude.default, undefined);
  assert.equal(matched['cursor-agent']['grok-4.7-high'].name, 'Grok 4.7');
  assert.deepEqual(matchBenchmarks({ claude: [{ id: 'x-1' }] }, undefined), {});
});

const apiModel = {
  id: 'a', name: 'Claude Opus 4.6 (Max)', slug: 'claude-opus-4-6', model_creator: { id: 'c', name: 'Anthropic' },
  evaluations: { artificial_analysis_intelligence_index: 61.2, artificial_analysis_coding_index: null, artificial_analysis_legal_index: 70.5 },
  pricing: { price_1m_input_tokens: 5, price_1m_output_tokens: 25 },
  performance: { median_output_tokens_per_second: 50, median_time_to_first_token_seconds: 2 },
  performance_v3: { mean_output_tokens_per_second: 62, mean_time_to_first_token_seconds: null },
};

test('parseBenchmarks keeps routing fields and drops unscored models', () => {
  const [parsed, ...rest] = parseBenchmarks([apiModel, { name: 'No score', evaluations: {} }, null]);
  assert.equal(rest.length, 0);
  assert.deepEqual([parsed.intelligence, parsed.coding, parsed.domains.legal, parsed.domains.finance], [61.2, null, 70.5, null]);
  // v3 speed is preferred; a missing v3 value falls back to the legacy median.
  assert.deepEqual([parsed.outputSpeed, parsed.firstToken, parsed.priceInput, parsed.priceOutput, parsed.creator], [62, 2, 5, 25, 'Anthropic']);
  assert.deepEqual(parseBenchmarks({}), []);
});

function memoryStore(data = {}) { return { data, saves: 0, save() { this.saves++; } }; }
const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

test('refresh pages through the free endpoint with the key and caches for a day', async () => {
  const store = memoryStore({ benchmarkSettings: { apiKey: 'key-12345678' } });
  const calls = [];
  let clock = Date.parse('2026-11-21T00:00:00Z');
  const fetchImpl = async (url, options) => {
    calls.push([url, options.headers['x-api-key']]);
    const page = Number(new URL(url).searchParams.get('page'));
    return reply(200, { data: [apiModel], pagination: { page, has_more: page < 2 } });
  };
  const refresh = createBenchmarkRefresh({ store, fetchImpl, now: () => clock });
  await refresh();
  assert.deepEqual(calls, [[`${BENCHMARK_URL}?page=1`, 'key-12345678'], [`${BENCHMARK_URL}?page=2`, 'key-12345678']]);
  assert.equal(store.data.modelBenchmarks.models.length, 2);
  assert.equal(store.data.modelBenchmarks.status, 'current');
  clock += 3600000; await refresh();
  assert.equal(calls.length, 2);
  clock += 86400000; await refresh();
  assert.equal(calls.length, 4);
  const info = benchmarkInfo(store.data);
  assert.equal(info.keySource, 'settings');
  assert.ok(!JSON.stringify(info).includes('key-12345678'));
});

test('refresh keeps old scores on failure, and does nothing without a key', async () => {
  const store = memoryStore({ benchmarkSettings: { apiKey: 'key-12345678' }, modelBenchmarks: { models: [{ name: 'Old' }], fetchedAt: '2026-01-01T00:00:00Z', status: 'current', keyHint: '5678' } });
  await createBenchmarkRefresh({ store, fetchImpl: async () => reply(429, {}) })(true);
  assert.equal(store.data.modelBenchmarks.status, 'stale');
  assert.equal(store.data.modelBenchmarks.models[0].name, 'Old');
  assert.match(store.data.modelBenchmarks.error, /limit/);
  const rejected = memoryStore({ benchmarkSettings: { apiKey: 'other-key-0000' } });
  await createBenchmarkRefresh({ store: rejected, fetchImpl: async () => reply(401, {}) })(true);
  assert.equal(rejected.data.modelBenchmarks.status, 'error');
  let called = false;
  const empty = memoryStore();
  await createBenchmarkRefresh({ store: empty, fetchImpl: async () => { called = true; } })(true);
  assert.equal(called, false);
  // The environment variable takes precedence over a saved key.
  assert.equal(benchmarkInfo({ benchmarkSettings: { apiKey: 'x' } }, { ARTIFICIAL_ANALYSIS_API_KEY: 'y' }).keySource, 'environment');
});

test('validateBenchmarkKey accepts plausible keys and clears on empty', () => {
  assert.equal(validateBenchmarkKey('  aa_live_1234567890  '), 'aa_live_1234567890');
  assert.equal(validateBenchmarkKey(''), null);
  assert.equal(validateBenchmarkKey(null), null);
  assert.throws(() => validateBenchmarkKey('short'));
  assert.throws(() => validateBenchmarkKey('has spaces in it'));
  assert.throws(() => validateBenchmarkKey(42));
});

test('the models endpoint attaches scores, and the key never leaves the server', async () => {
  const { createApp } = await import('../src/server.js');
  const { seededData } = await import('./fixtures.js');
  const store = memoryStore(seededData());
  const requested = [];
  const fetchImpl = async (url, options) => {
    if (!String(url).startsWith(BENCHMARK_URL)) return reply(500, {});
    requested.push(options.headers['x-api-key']);
    return reply(200, { data: [apiModel], pagination: { page: 1, has_more: false } });
  };
  const server = createApp({ store, env: {}, fetchImpl, runLocalAgentImpl: async () => ({ content: '' }),
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', name: 'Claude', enabled: true }] }),
    discoverChatModelsImpl: async () => ({ claude: [{ id: 'claude-opus-4-6', label: 'Opus 4.6' }] }),
    readClaudeDefaultModelImpl: async () => null, readCursorDefaultModelImpl: async () => null,
    antigravityImpl: { status: async () => ({ phase: 'idle' }), close: async () => {} } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const put = body => fetch(base + '/api/settings/benchmarks', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const saved = await put({ apiKey: 'secret-key-1234' });
    const savedText = await saved.text();
    assert.equal(saved.status, 200);
    assert.ok(!savedText.includes('secret-key-1234'));
    assert.deepEqual(requested, ['secret-key-1234']);
    assert.equal(JSON.parse(savedText).status, 'current');
    const models = await (await fetch(base + '/api/chat/models')).text();
    assert.ok(!models.includes('secret-key-1234'));
    const body = JSON.parse(models);
    assert.equal(body.benchmarks.claude['claude-opus-4-6'].domains.legal, 70.5);
    assert.equal(body.benchmarkInfo.keySource, 'settings');
    assert.equal((await put({ apiKey: 'bad key' })).status, 400);
    const removed = await (await put({ apiKey: null })).json();
    assert.equal(removed.keySource, null);
    assert.equal(store.data.benchmarkSettings, undefined);
    assert.equal(store.data.modelBenchmarks, undefined);
  } finally { server.cancelRuns?.(); await new Promise(resolve => server.close(resolve)); }
});

test('per-provider allowedModels filters models, benchmarks, Auto routing, and invalidates catalog cache', async () => {
  const { createApp } = await import('../src/server.js');
  const { RUNTIMES } = await import('../src/runtimes.js');
  const { seededData } = await import('./fixtures.js');
  const store = memoryStore(seededData());
  const cursorModels = [
    { id: 'grok-4.7', label: 'Grok 4.7' },
    { id: 'composer-2.5', label: 'Composer 2.5' },
    { id: 'claude-4.6-opus', label: 'Claude Opus 4.6' },
    { id: 'gpt-5.4', label: 'GPT 5.4' },
  ];
  store.data.modelBenchmarks = {
    status: 'current',
    fetchedAt: '2026-11-22T00:00:00Z',
    models: [
      entry('Grok 4.7', { intelligence: 55, domains: { legal: 65 }, outputSpeed: 120 }),
      entry('Composer 2.5', { intelligence: 45, outputSpeed: 220 }),
      entry('Claude Opus 4.6', { intelligence: 75, domains: { legal: 95 }, outputSpeed: 60 }),
      entry('GPT 5.4', { intelligence: 70, domains: { legal: 90 }, outputSpeed: 90 }),
    ],
  };
  const runtimes = RUNTIMES.map(r => ({ ...r, enabled: r.id === 'cursor-agent', installed: r.id === 'cursor-agent', executablePath: '' }));
  const server = createApp({
    store,
    env: {},
    detectRuntimesImpl: async ({ settings = {} }) => ({
      runtimes: runtimes.map(r => ({
        ...r,
        allowedModels: Array.isArray(settings[r.id]?.allowedModels) ? [...settings[r.id].allowedModels] : null,
      })),
      scannedAt: new Date().toISOString(),
      platform: 'linux',
    }),
    discoverChatModelsImpl: async () => ({ antigravity: [], codex: [], claude: [], 'cursor-agent': cursorModels }),
    runLocalAgentImpl: async () => ({ content: '' }),
    readClaudeDefaultModelImpl: async () => null,
    readCursorDefaultModelImpl: async () => null,
    antigravityImpl: { status: async () => ({ phase: 'idle' }), close: async () => {} },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const initial = await (await fetch(base + '/api/chat/models')).json();
    assert.deepEqual(initial.discoveredModels['cursor-agent'].map(m => m.id), ['grok-4.7', 'composer-2.5', 'claude-4.6-opus', 'gpt-5.4']);
    assert.deepEqual(initial.models['cursor-agent'].map(m => m.id), ['grok-4.7', 'composer-2.5', 'claude-4.6-opus', 'gpt-5.4']);
    assert.equal(routeByCategory({ runtimes, catalogs: initial.models, benchmarks: initial.benchmarks, text: 'Review this NDA liability clause' }).model, 'claude-4.6-opus');
    // Each OpenCode provider agent names the model it will use when none is chosen.
    assert.deepEqual(Object.fromEntries(['opencode-go', 'opencode-zen', 'openrouter'].map(id => [id, initial.defaults[id]])), {
      'opencode-go': { id: 'opencode-go/kimi-k3.1-pro', source: 'provider' },
      'opencode-zen': { id: 'opencode/muse-spark-1.3', source: 'provider' },
      openrouter: { id: 'openrouter/stepfun/step-5', source: 'provider' },
    });

    const payload = RUNTIMES.map(r => ({
      id: r.id,
      enabled: r.id === 'cursor-agent',
      executablePath: '',
      ...(r.id === 'cursor-agent' ? { allowedModels: ['grok-4.7', 'composer-2.5'] } : {}),
    }));
    const saved = await fetch(base + '/api/settings/runtimes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtimes: payload }) });
    assert.equal(saved.status, 200);

    const restricted = await (await fetch(base + '/api/chat/models')).json();
    assert.deepEqual(restricted.discoveredModels['cursor-agent'].map(m => m.id), ['grok-4.7', 'composer-2.5', 'claude-4.6-opus', 'gpt-5.4']);
    assert.deepEqual(restricted.models['cursor-agent'].map(m => m.id), ['grok-4.7', 'composer-2.5']);
    assert.deepEqual(Object.keys(restricted.benchmarks['cursor-agent']).sort(), ['composer-2.5', 'grok-4.7']);

    const routed = routeByCategory({
      runtimes: (await saved.json()).runtimes,
      catalogs: restricted.models,
      benchmarks: restricted.benchmarks,
      text: 'Review this NDA liability clause',
    });
    assert.equal(routed.model, 'grok-4.7');
  } finally { server.cancelRuns?.(); await new Promise(resolve => server.close(resolve)); }
});

test('candidatePacing selects worst applicable window and respects model-scoped pools', () => {
  const now = Date.parse('2026-11-12T12:00:00Z');
  // Hot 5-hour window overrides relaxed Weekly window.
  const hotSession = [{
    runtimeId: 'claude',
    windows: [
      { id: 'five_hour', label: '5-hour', usedPercent: 75, resetsAt: '2026-11-12T14:30:00Z' },
      { id: 'seven_day', label: 'Weekly', usedPercent: 10, resetsAt: '2026-11-16T00:00:00Z' },
    ],
  }];
  const sessionPace = candidatePacing(hotSession, 'claude', 'sonnet', now);
  assert.equal(sessionPace.exhausted, false);
  assert.equal(sessionPace.label, '5-hour');
  assert.equal(Math.round(sessionPace.difference), 25);

  // Hot Weekly window overrides just-reset 5-hour window.
  const hotWeekly = [{
    runtimeId: 'codex',
    windows: [
      { id: 'codex-primary', label: '5-hour', usedPercent: 5, resetsAt: '2026-11-12T14:30:00Z' },
      { id: 'codex-secondary', label: 'Weekly', usedPercent: 85, resetsAt: '2026-11-16T00:00:00Z' },
    ],
  }];
  const weeklyPace = candidatePacing(hotWeekly, 'codex', 'gpt-6-sol', now);
  assert.equal(weeklyPace.label, 'Weekly');
  assert.equal(Math.round(weeklyPace.difference), 35);

  // Near-limit urgency protects windows past 80% even when elapsed time matches usedPercent.
  const nearLimit = [{
    runtimeId: 'claude',
    windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 92, resetsAt: '2026-11-12T12:30:00Z' }],
  }];
  assert.equal(candidatePacing(nearLimit, 'claude', 'sonnet', now).pressure, 30);

  // Claude scoped windows: Opus weekly exhausted skips Opus, keeps Sonnet; Cowork weekly is ignored.
  const claudeScoped = [{
    runtimeId: 'claude',
    windows: [
      { id: 'seven_day_opus', label: 'Opus weekly', usedPercent: 100, resetsAt: '2026-11-16T00:00:00Z' },
      { id: 'seven_day_cowork', label: 'Cowork weekly', usedPercent: 100, resetsAt: '2026-11-16T00:00:00Z' },
      { id: 'five_hour', label: '5-hour', usedPercent: 20, resetsAt: '2026-11-12T14:30:00Z' },
    ],
  }];
  assert.equal(candidatePacing(claudeScoped, 'claude', 'opus', now).exhausted, true);
  assert.equal(candidatePacing(claudeScoped, 'claude', 'sonnet', now).exhausted, false);

  // Cursor pool scoping: Monthly API models at 100% does not exhaust Grok/Composer when Monthly included has room.
  const cursorScoped = [{
    runtimeId: 'cursor-agent',
    windows: [
      { id: 'total', label: 'Monthly included', usedPercent: 20, startsAt: '2026-11-01T00:00:00Z', resetsAt: '2026-12-01T00:00:00Z' },
      { id: 'auto', label: 'Monthly Auto', usedPercent: 15, startsAt: '2026-11-01T00:00:00Z', resetsAt: '2026-12-01T00:00:00Z' },
      { id: 'api', label: 'Monthly API models', usedPercent: 100, startsAt: '2026-11-01T00:00:00Z', resetsAt: '2026-12-01T00:00:00Z' },
    ],
  }];
  assert.equal(candidatePacing(cursorScoped, 'cursor-agent', 'grok-4.7', now).exhausted, false);
  assert.equal(candidatePacing(cursorScoped, 'cursor-agent', 'composer-2.5', now).exhausted, false);
  assert.equal(candidatePacing(cursorScoped, 'cursor-agent', 'claude-4.6-opus', now).exhausted, true);

  // Antigravity 3p- vs Gemini scoping and untouched 0% neutrality.
  const googleScoped = [{
    runtimeId: 'antigravity',
    windows: [
      { id: 'gemini-5h', label: '5-hour', usedPercent: 0, resetsAt: null },
      { id: '3p-weekly', label: 'Weekly', bucket: 'Claude & GPT (shared)', usedPercent: 99, resetsAt: '2026-11-16T00:00:00Z' },
    ],
  }];
  const gemPace = candidatePacing(googleScoped, 'antigravity', 'gemini-3.1-pro', now);
  assert.equal(gemPace.exhausted, false);
  assert.equal(gemPace.pressure, 0);
  assert.equal(candidatePacing(googleScoped, 'antigravity', 'claude-sonnet', now).exhausted, true);

  // Stale reports are ignored.
  assert.equal(candidatePacing([{ ...hotSession[0], stale: true }], 'claude', 'sonnet', now), null);
});

test('routeByCategory factors in pacing, preserves large quality gaps, and skips scoped exhaustion', () => {
  const now = Date.parse('2026-11-12T12:00:00Z');
  const twoRuntimes = [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }];
  const twoCatalogs = {
    codex: [{ id: 'gpt-frontier', label: 'GPT Frontier' }],
    claude: [{ id: 'claude-frontier', label: 'Claude Frontier' }],
  };
  const twoBenchmarks = {
    codex: { 'gpt-frontier': entry('GPT Frontier', { intelligence: 70, outputSpeed: 80, firstToken: 1, priceInput: 5, priceOutput: 15 }) },
    claude: { 'claude-frontier': entry('Claude Frontier', { intelligence: 68, outputSpeed: 80, firstToken: 1, priceInput: 5, priceOutput: 15 }) },
  };
  // Without usage, slightly higher score wins; when Codex burns well above pace and Claude is below pace, Claude wins.
  assert.equal(routeByCategory({ runtimes: twoRuntimes, catalogs: twoCatalogs, benchmarks: twoBenchmarks, text: 'Draft a quick note' }).runtimeId, 'codex');
  const planUsage = [
    { runtimeId: 'codex', windows: [{ id: 'codex-primary', label: '5-hour', usedPercent: 90, resetsAt: '2026-11-12T14:30:00Z' }] },
    { runtimeId: 'claude', windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 10, resetsAt: '2026-11-12T14:30:00Z' }] },
  ];
  const shifted = routeByCategory({ runtimes: twoRuntimes, catalogs: twoCatalogs, benchmarks: twoBenchmarks, text: 'Draft a quick note', planUsage, now });
  assert.equal(shifted.runtimeId, 'claude');
  assert.match(shifted.description, /40% below 5-hour pace/);

  // Hard Ultra task still picks a far stronger model over a much weaker one despite pacing pressure.
  const gapBenchmarks = {
    codex: { 'gpt-frontier': entry('GPT Frontier', { intelligence: 75, outputSpeed: 80, firstToken: 1, priceInput: 5, priceOutput: 15 }) },
    claude: { 'claude-frontier': entry('Claude Mini', { intelligence: 30, outputSpeed: 80, firstToken: 1, priceInput: 5, priceOutput: 15 }) },
  };
  assert.equal(routeByCategory({ runtimes: twoRuntimes, catalogs: twoCatalogs, benchmarks: gapBenchmarks, text: 'Do a thorough audit of the architecture and design a migration plan', planUsage, now }).runtimeId, 'codex');

  // Scoped exhaustion skips Claude Opus while keeping Cursor Grok available when Monthly API models is 100%.
  const scopedRuntimes = [{ id: 'claude', enabled: true }, { id: 'cursor-agent', enabled: true }];
  const scopedCatalogs = {
    claude: [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }],
    'cursor-agent': [{ id: 'grok-4.7', label: 'Grok 4.7' }, { id: 'claude-4.6-opus', label: 'Claude Opus' }],
  };
  const scopedBenchmarks = {
    claude: { opus: entry('Opus', { intelligence: 85 }), sonnet: entry('Sonnet', { intelligence: 60 }) },
    'cursor-agent': { 'grok-4.7': entry('Grok 4.7', { intelligence: 72 }), 'claude-4.6-opus': entry('Claude Opus', { intelligence: 88 }) },
  };
  const scopedUsage = [
    { runtimeId: 'claude', windows: [{ id: 'seven_day_opus', label: 'Opus weekly', usedPercent: 100, resetsAt: '2026-11-16T00:00:00Z' }] },
    { runtimeId: 'cursor-agent', windows: [
      { id: 'total', label: 'Monthly included', usedPercent: 20, startsAt: '2026-11-01T00:00:00Z', resetsAt: '2026-12-01T00:00:00Z' },
      { id: 'api', label: 'Monthly API models', usedPercent: 100, startsAt: '2026-11-01T00:00:00Z', resetsAt: '2026-12-01T00:00:00Z' },
    ] },
  ];
  const scoped = routeByCategory({ runtimes: scopedRuntimes, catalogs: scopedCatalogs, benchmarks: scopedBenchmarks, text: 'Analyze this complex legal agreement carefully', planUsage: scopedUsage, now });
  assert.deepEqual([scoped.runtimeId, scoped.model], ['cursor-agent', 'grok-4.7']);
});

test('routeTask routes queued TODOs by complexity and quota pace', async () => {
  const { routeTask } = await import('../public/model-presets.js');
  const editors = [{ id: 'codex', enabled: true, capabilities: { projectEdit: true } }, { id: 'claude', enabled: true, capabilities: { projectEdit: true } }, { id: 'cursor-agent', enabled: true, capabilities: { projectEdit: false } }];
  // A terse task that edits a project is at least Standard work, on an agent that can edit.
  const short = routeTask({ runtimes: editors, catalogs, benchmarks, title: 'Fix typo', project: true });
  assert.ok(short.tier >= 1);
  assert.notEqual(short.runtimeId, 'cursor-agent');
  assert.equal(short.effort, 'medium');
  // Notes count toward complexity.
  const deep = routeTask({ runtimes: editors, catalogs, benchmarks, title: 'Auth cleanup', notes: 'Refactor the session module and explain the trade-offs', project: true });
  assert.equal(deep.tier, 2);
  // An agent running far ahead of its quota pace is passed over when another can do the work.
  const presetCatalogs = { codex: [{ id: 'gpt-sol', label: 'Sol' }], claude: [{ id: 'claude-opus', label: 'Opus' }] };
  const now = Date.parse('2026-11-12T10:00:00Z');
  const calm = routeTask({ runtimes: editors, catalogs: presetCatalogs, benchmarks: {}, title: 'Add a settings toggle', project: true, now });
  assert.deepEqual([calm.runtimeId, calm.label], ['claude', 'Standard']);
  const hot = [{ runtimeId: 'claude', windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 90, resetsAt: '2026-11-12T14:00:00Z' }] }];
  const paced = routeTask({ runtimes: editors, catalogs: presetCatalogs, benchmarks: {}, title: 'Add a settings toggle', project: true, planUsage: hot, now });
  assert.deepEqual([paced.runtimeId, paced.model, paced.effort], ['codex', 'gpt-sol', 'medium']);
  // Without benchmark scores it falls back to presets; null when nothing can edit.
  assert.equal(routeTask({ runtimes: editors.map(runtime => ({ ...runtime, enabled: false })), catalogs, benchmarks: {}, title: 'x', project: true }), null);
});
