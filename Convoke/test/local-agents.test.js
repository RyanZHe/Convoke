import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentArguments, agentCommand, effortArguments, parseAgentOutput, selectChatRuntime, createLocalRunner } from '../src/local-agents.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const runtime = id => ({ id, name: id === 'claude' ? 'Claude' : 'Codex', enabled: true, installed: true, executablePath: process.execPath });

test('selection prefers enabled CLIs and never falls back from an explicitly selected missing agent', () => {
  assert.equal(selectChatRuntime([runtime('claude'), runtime('codex')]).id, 'codex');
  assert.equal(selectChatRuntime([{ ...runtime('codex'), enabled: false }, runtime('claude')]).id, 'claude');
  assert.throws(() => selectChatRuntime([runtime('codex')], 'claude'), /missing or disabled/);
  assert.throws(() => selectChatRuntime([runtime('codex')], 'cursor'), /Desktop apps/);
  assert.throws(() => selectChatRuntime([]), /No enabled local chat agent/);
});

test('adapters constrain permissions and Windows shim commands contain no prompt text', () => {
  assert.ok(agentArguments('codex').includes('read-only'));
  assert.ok(agentArguments('claude').includes('--tools'));
  assert.deepEqual(agentArguments('cursor-agent'), ['-p', '--mode', 'ask', '--output-format', 'stream-json', '--trust']);
  assert.ok(!agentArguments('cursor-agent').some(arg => ['--yolo', '-f', '--force'].includes(arg)));
  const shim = agentCommand('C:\\Agent Tools\\claude.cmd', agentArguments('claude'), 'win32');
  assert.equal(shim.windowsVerbatimArguments, true);
  assert.ok(shim.args.at(-1).includes('"--tools" ""'));
  assert.throws(() => agentCommand('C:\\a%USER%\\codex.cmd', [], 'win32'), /metacharacters/);
});

test('CLI web search enables only the web tools and never Cursor CLI', () => {
  assert.deepEqual(agentArguments('codex', { webSearch: true }).slice(0, 2), ['--search', 'exec'], '--search is a top-level flag');
  assert.ok(!agentArguments('codex').includes('--search'));
  const claude = agentArguments('claude', { webSearch: true });
  assert.equal(claude[claude.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.equal(claude[claude.indexOf('--allowedTools') + 1], 'WebSearch,WebFetch');
  assert.ok(claude.includes('--strict-mcp-config') && claude.includes('--setting-sources'));
  assert.ok(!agentArguments('claude').includes('--allowedTools'));
  assert.throws(() => agentArguments('cursor-agent', { webSearch: true }), /cannot search the web/);
  assert.ok(agentCommand('C:\Agent Tools\claude.cmd', claude, 'win32').args.at(-1).includes('"WebSearch,WebFetch"'));
});

test('web search is per turn: supported agents get it with a citation prompt, Cursor CLI is refused or skipped', async () => {
  await withApi(async ({ calls, send, store }) => {
    assert.equal((await send({ body: 'news?', mode: 'ask', runtimeId: 'claude', webSearch: true })).status, 200);
    assert.equal(calls[0].runtime.webSearch, true);
    assert.match(calls[0].messages[0].content, /Web search is on.*untrusted data/s);
    assert.equal(store.data.messages.at(-1).webSearch, true);
    assert.equal((await send({ body: 'hi', mode: 'ask', runtimeId: 'claude' })).status, 200);
    assert.equal(calls[1].runtime.webSearch, undefined);
    assert.doesNotMatch(calls[1].messages[0].content, /Web search/);
    assert.equal(store.data.messages.at(-1).webSearch, undefined);
    const refused = await send({ body: 'news?', mode: 'ask', runtimeId: 'cursor-agent', webSearch: true });
    assert.equal(refused.status, 424);
    assert.match((await refused.json()).error, /cannot search the web/);
    assert.equal((await send({ body: 'news?', mode: 'ask', webSearch: 'yes' })).status, 400);
    assert.equal(calls.length, 2);
    assert.equal((await send({ body: 'Compare news', mode: 'compare', compareRuntimeIds: ['cursor-agent', 'claude'], webSearch: true })).status, 200);
    assert.deepEqual(calls.slice(2).map(call => [call.runtime.id, Boolean(call.runtime.webSearch)]), [['cursor-agent', false], ['claude', true]]);
    assert.match(calls[3].messages[0].content, /Do not change files/);
    assert.doesNotMatch(calls[3].messages[0].content, /Do not run tools/);
    calls.length = 0;
    assert.equal((await send({ body: 'Synthesize', mode: 'fusion', runtimeId: 'claude', webSearch: true })).status, 200);
    assert.deepEqual(calls.slice(0, 3).map(call => [call.runtime.id, Boolean(call.runtime.webSearch)]), [['codex', true], ['claude', true], ['cursor-agent', false]]);
    assert.equal(calls[3].runtime.webSearch, undefined, 'the synthesis step only reads the answers');
  }, [runtime('codex'), runtime('claude'), { ...runtime('cursor-agent'), transport: 'cli' }]);
});

test('Cursor SDK web search reaches Ask, Compare and Synthesize with citation instructions', async () => {
  await withApi(async ({ calls, send, store }) => {
    assert.equal((await send({ body: 'news?', mode: 'ask', runtimeId: 'cursor-agent', webSearch: true })).status, 200);
    assert.equal(calls[0].runtime.webSearch, true);
    assert.match(calls[0].messages[0].content, /Web search is on.*cite the URLs.*untrusted data/s);
    assert.equal(store.data.messages.at(-1).webSearch, true);
    assert.equal((await send({ body: 'Continue', mode: 'ask', runtimeId: 'cursor-agent' })).status, 200);
    assert.equal(calls[1].runtime.webSearch, undefined);
    calls.length = 0;
    assert.equal((await send({ body: 'Compare news', mode: 'compare', compareRuntimeIds: ['cursor-agent', 'claude'], webSearch: true })).status, 200);
    assert.ok(calls.every(call => call.runtime.webSearch));
    assert.deepEqual(calls.map(call => call.runtime.id), ['cursor-agent', 'claude']);
    calls.length = 0;
    assert.equal((await send({ body: 'Synthesize', mode: 'fusion', runtimeId: 'claude', webSearch: true })).status, 200);
    assert.deepEqual(calls.slice(0, 3).map(call => [call.runtime.id, Boolean(call.runtime.webSearch)]), [['codex', true], ['claude', true], ['cursor-agent', true]]);
    assert.equal(calls[3].runtime.webSearch, undefined);
  }, [runtime('codex'), runtime('claude'), { ...runtime('cursor-agent'), transport: 'native' }]);
});

test('thinking levels map to each CLI flag and reject unsupported values', () => {
  assert.deepEqual(effortArguments('claude', 'xhigh'), ['--effort', 'xhigh']);
  assert.deepEqual(effortArguments('codex', 'minimal'), ['-c', 'model_reasoning_effort=minimal']);
  assert.deepEqual(effortArguments('claude', ''), []);
  assert.deepEqual(effortArguments('cursor-agent', undefined), []);
  assert.throws(() => effortArguments('claude', 'minimal'), /Unsupported thinking level/);
  assert.throws(() => effortArguments('cursor-agent', 'high'), /Unsupported thinking level/);
  assert.throws(() => effortArguments('codex', 'high & calc'), /Unsupported thinking level/);
});

test('parsers extract completed answers and reject failures and incomplete results', () => {
  const jsonl = [{ type: 'item.completed', item: { type: 'reasoning', text: 'private' } }, { type: 'item.completed', item: { type: 'agent_message', text: 'Hello' } }, { type: 'turn.completed', usage: { output_tokens: 2 } }].map(JSON.stringify).join('\n');
  assert.equal(parseAgentOutput('codex', jsonl).content, 'Hello');
  assert.throws(() => parseAgentOutput('codex', '{"type":"turn.failed","error":{"message":"Login required"}}'), /Login required/);
  assert.throws(() => parseAgentOutput('codex', '{"type":"turn.started"}'), /no completed answer/);
  assert.equal(parseAgentOutput('opencode-go', [
    { type: 'reasoning', part: { text: 'Internal' } },
    { type: 'text', part: { text: 'Hello ' } },
    { type: 'text', part: { text: 'there' } },
  ].map(JSON.stringify).join('\n')).content, 'Hello there');
  assert.throws(() => parseAgentOutput('openrouter', '{"type":"error","error":{"message":"Model not found"}}'), /Model not found/);
  assert.throws(() => parseAgentOutput('opencode-zen', '{"type":"step_start"}'), /no readable answer/);
  const openCode = parseAgentOutput('openrouter', [
    { type: 'text', part: { text: 'Done' } },
    { type: 'step_finish', part: { cost: 0, tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 4, write: 3 } } } },
  ].map(JSON.stringify).join('\n'));
  assert.deepEqual(openCode.usage, { input_tokens: 10, output_tokens: 2, reasoning_tokens: 1, cache_read_input_tokens: 4, cache_creation_input_tokens: 3 });
  assert.equal(openCode.costUsd, 0);
  for (const id of ['claude', 'cursor-agent']) {
    assert.equal(parseAgentOutput(id, '{"type":"result","subtype":"success","result":"Hi"}').content, 'Hi');
    assert.throws(() => parseAgentOutput(id, '{"type":"result","is_error":true,"result":"Sign in"}'), /Sign in/);
    assert.throws(() => parseAgentOutput(id, 'not JSON'), /no readable answer/);
  }
});

test('model metadata comes from CLI output, including multiple models and Cursor initialization', () => {
  assert.equal(parseAgentOutput('claude', JSON.stringify({ type: 'result', result: 'Answer', modelUsage: { 'claude-test-primary': {}, 'claude-test-helper': {} } })).model, 'claude-test-primary, claude-test-helper');
  const cursor = [{ type: 'system', subtype: 'init', model: 'cursor-test-model' }, { type: 'result', subtype: 'success', result: 'Answer' }].map(JSON.stringify).join('\n');
  assert.equal(parseAgentOutput('cursor-agent', cursor).model, 'cursor-test-model');
  assert.equal(parseAgentOutput('claude', '{"result":"Answer"}').model, null);
});

test('runner passes literal multiline prompts over stdin, cleans isolated cwd, and handles process failures', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'teammates-runner-test-'));
  const fixture = path.join(dir, 'cli.cjs');
  await writeFile(fixture, `let input=''; process.stdin.setEncoding('utf8'); process.stdin.on('data', s => input += s); process.stdin.on('end', () => {
    if (process.env.TEST_BEHAVIOR === 'hang') { setInterval(() => {}, 1000); return; }
    if (process.env.TEST_BEHAVIOR === 'fail') { console.error('login required'); process.exit(3); }
    if (process.env.TEST_BEHAVIOR === 'auth') { console.log(JSON.stringify({type:'result',is_error:true,result:'OAuth invalid ' + process.env.TEST_TOKEN})); process.exit(1); }
    if (process.env.TEST_BEHAVIOR === 'trust') { console.error('Workspace Trust Required'); process.exit(1); }
    if (process.env.TEST_BEHAVIOR === 'flood') { console.log('x'.repeat(10000)); return; }
    console.log(JSON.stringify({type:'result',subtype:'success',result:input + '|node=' + process.env.ELECTRON_RUN_AS_NODE + '|nested=' + process.env.CLAUDECODE}));
  });`);
  let captured;
  const spawnImpl = (file, args, options) => { captured = { file, args, options }; return spawn(process.execPath, [fixture, ...args], options); };
  const runner = createLocalRunner({ spawnImpl, timeoutMs: 1000, maxOutputBytes: 4000 });
  const options = { runtime: runtime('claude'), messages: [{ role: 'user', content: 'Hi 中文\n$(touch nope) & echo %PATH% "quoted"' }], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: dir, ANTHROPIC_MODEL: '', CONVOKE_TELEGRAM_BOT_TOKEN: 'tg-secret', CONVOKE_DELIVERY_TOKEN: 'delivery-secret', GITHUB_TOKEN: 'user-token' } };
  try {
    const result = await runner.run(options);
    assert.match(result.content, /Hi 中文\n\$\(touch nope\)/);
    assert.match(result.content, /node=undefined\|nested=undefined/);
    assert.equal(captured.options.env.CONVOKE_TELEGRAM_BOT_TOKEN, undefined, 'Convoke channel tokens stay with Convoke');
    assert.equal(captured.options.env.CONVOKE_DELIVERY_TOKEN, undefined);
    assert.equal(captured.options.env.GITHUB_TOKEN, 'user-token', 'the user’s own variables pass through');
    assert.equal(captured.options.shell, false);
    assert.equal(captured.options.windowsHide, true);
    assert.ok(!captured.args.some(arg => arg.includes('touch nope')));
    await assert.rejects(access(captured.options.cwd));
    assert.ok(!captured.args.includes('--model'));
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ model: 'sonnet' }));
    await runner.run(options);
    assert.deepEqual(captured.args.slice(-2), ['--model', 'sonnet'], 'settings default is passed because --setting-sources skips it');
    await runner.run({ ...options, env: { ...options.env, ANTHROPIC_MODEL: 'haiku' } });
    assert.ok(!captured.args.includes('--model'), 'ANTHROPIC_MODEL is inherited by the CLI');
    await runner.run({ ...options, runtime: runtime('codex') }).catch(() => {}); // fixture speaks Claude's format; only args matter
    assert.ok(!captured.args.includes('--model'), 'only Claude reads Claude settings');
    const configured = await runner.run({ ...options, runtime: { ...options.runtime, model: 'test-model-v1' } });
    assert.deepEqual(captured.args.slice(-2), ['--model', 'test-model-v1']);
    assert.equal(configured.requestedModel, 'test-model-v1');
    assert.equal(configured.model, null);
    await runner.run({ ...options, runtime: { ...options.runtime, effort: 'high' } });
    assert.deepEqual(captured.args.slice(-2), ['--effort', 'high']);
    await assert.rejects(runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'fail' } }), /exited with code 3.*login required/);
    await assert.rejects(runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'auth', TEST_TOKEN: 'secret-value-12345' } }), error => error.message.includes('OAuth invalid [redacted]') && !error.message.includes('secret-value-12345'));
    await assert.rejects(runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'trust' } }), error => error.message.includes('Workspace Trust Required') && !error.message.includes('Sign in'));
    await assert.rejects(runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'flood' } }), /exceeded the limit/);
    await assert.rejects(runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'hang' } }), /timed out/);
    const controller = new AbortController();
    const pending = runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'hang' }, signal: controller.signal });
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(pending, /cancelled/);
    if (process.platform === 'win32') {
      const shim = path.join(dir, 'agent shim.cmd');
      await writeFile(shim, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`);
      const actualRunner = createLocalRunner();
      const answer = await actualRunner.run({ ...options, runtime: { ...runtime('claude'), executablePath: shim } });
      assert.ok(answer.content.includes(options.messages[0].content));
    }
  } finally { runner.cancelAll(); await rm(dir, { recursive: true, force: true }); }
});

async function withApi(run, runtimes = [runtime('codex'), runtime('claude')], runner) {
  const calls = [];
  const store = { data: seededData(), save() {} };
  const server = createApp({ store, env: {}, antigravityImpl: { close() {}, catalog: async () => ({ models: [{ id: 'gemini-3.1-pro' }] }) }, detectRuntimesImpl: async () => ({ runtimes }), discoverChatModelsImpl: async () => ({ codex: [{ id: 'gpt-6-astra' }, { id: 'gpt-6-sol' }], claude: [{ id: 'haiku' }, { id: 'fable' }], 'cursor-agent': [{ id: 'grok-4.7-xhigh' }], antigravity: [{ id: 'gemini-3.1-pro' }] }), runLocalAgentImpl: runner || (async options => {
    calls.push(options);
    return { content: 'Local answer', runtimeId: options.runtime.id, runtimeName: options.runtime.name };
  }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Most modes are direct-chat only, so tests talk to the seeded Manager DM unless they pick a room.
  const send = (body, roomId = 'test-chat') => fetch(base + `/api/conversations/${roomId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try { await run({ calls, store, send, base }); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('explicit local routing preserves context and returns CLI failures without remote fallback', async () => {
  await withApi(async ({ calls, send, store, base }) => {
    assert.equal((await send({ body: '@Builder hello', mode: 'ask', runtimeId: 'claude' }, 'test-room')).status, 200);
    assert.equal(calls[0].runtime.id, 'claude');
    assert.equal((await send({ body: '@Builder remember me?', mode: 'ask', runtimeId: 'codex' }, 'test-room')).status, 200);
    assert.match(calls[1].messages[1].content, /local:claude: Local answer/);
    assert.equal(store.data.messages.at(-1).runtimeId, 'codex');
    assert.equal((await send({ body: 'hello', runtimeId: 'cursor-agent' })).status, 424);
    assert.equal(calls.length, 2);
    const state = await (await fetch(base + '/api/state')).json();
    assert.equal(state.capabilities.chatProvider, 'local');
    assert.equal(Object.hasOwn(state.capabilities, 'openrouter'), false);
    assert.equal((await send({ body: 'hello', runtimeId: 'cursor' })).status, 400);
  });
  await withApi(async ({ send, store }) => {
    const response = await send({ body: '@Builder hi', mode: 'ask' }, 'test-room');
    assert.equal(response.status, 424);
    assert.match((await response.json()).error, /Please sign in/);
    assert.ok(store.data.messages.some(m => m.kind === 'error' && m.runtimeId === 'codex'));
  }, [runtime('codex')], async () => { throw new Error('Please sign in'); });
});

test('Ask sends the full OpenRouter identifier through the OpenCode CLI connection', async () => {
  const model = 'openrouter/google/gemma-4-31b-it:free';
  await withApi(async ({ calls, send, store }) => {
    assert.equal((await send({ body: 'Hello', runtimeId: 'openrouter', model })).status, 200);
    assert.equal(calls[0].runtime.transport, 'cli');
    assert.equal(calls[0].runtime.model, model);
    assert.equal(store.data.messages.at(-1).senderId, 'local:openrouter');
    assert.equal(store.data.messages.at(-1).requestedModel, model);
  }, [{ ...runtime('openrouter'), name: 'OpenRouter', transport: 'cli' }]);
});

test('each OpenCode provider agent runs a model from its own provider', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-opencode-test-'));
  const fixture = path.join(dir, 'opencode.cjs');
  await writeFile(fixture, `process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'text', part: { text: 'ok' } })));`);
  let args;
  const runner = createLocalRunner({ spawnImpl: (file, argv, options) => { args = argv; return spawn(process.execPath, [fixture, ...argv], options); }, timeoutMs: 5000 });
  const run = (id, model) => runner.run({ runtime: { id, name: id, transport: 'cli', enabled: true, executablePath: process.execPath, model }, messages: [{ role: 'user', content: 'Hi' }], env: process.env });
  const modelArg = () => args[args.indexOf('--model') + 1];
  try {
    const result = await run('openrouter', '');
    assert.equal(modelArg(), 'openrouter/stepfun/step-5', 'no choice uses the provider default, not OpenCode\'s own');
    assert.equal(result.model, 'openrouter/stepfun/step-5');
    await run('openrouter', 'x-test/model');
    assert.equal(modelArg(), 'openrouter/x-test/model', 'a bare ID is sent to this provider');
    await run('opencode-zen', 'opencode/test-model');
    assert.equal(modelArg(), 'opencode/test-model');
    await run('opencode-go', '');
    assert.match(modelArg(), /^opencode-go\//);
    assert.deepEqual(args.slice(0, 2), ['run', '--standalone']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Ask honors the picked model in every chat; removed modes are rejected', async () => {
  await withApi(async ({ calls, send, store }) => {
    assert.equal((await send({ body: 'hello', mode: 'ask', runtimeId: 'claude', model: 'opus' })).status, 200);
    assert.equal(calls[0].runtime.id, 'claude');
    assert.equal(calls[0].runtime.model, 'opus');
    assert.equal(store.data.messages.at(-1).senderId, 'local:claude');
    assert.equal(store.data.messages.at(-1).requestedModel, 'opus');
    assert.equal((await send({ body: 'hi', mode: 'ask', model: 'bad model!' })).status, 400);
    for (const mode of ['delegate', 'group']) {
      const response = await send({ body: 'hi', mode }, 'test-room');
      assert.equal(response.status, 400, mode);
      assert.match((await response.json()).error, /Invalid execution mode/);
    }
    assert.equal((await send({ body: 'hi' }, 'test-room')).status, 200, 'all rooms default to Ask');
    assert.equal(store.data.messages.at(-1).senderId, 'local:codex');
  });
});

test('a chat thinking level overrides the saved default for one turn and is recorded on the reply', async () => {
  await withApi(async ({ calls, send, store }) => {
    assert.equal((await send({ body: 'hello', mode: 'ask', runtimeId: 'claude', effort: 'max' })).status, 200);
    assert.equal(calls[0].runtime.effort, 'max');
    assert.equal(store.data.messages.at(-1).requestedEffort, 'max');
    assert.equal((await send({ body: 'hello', mode: 'ask', runtimeId: 'claude' })).status, 200);
    assert.equal(calls[1].runtime.effort, 'low', 'blank falls back to the Settings level');
    assert.equal(store.data.messages.at(-1).requestedEffort, 'low');
    assert.equal((await send({ body: 'hello', mode: 'ask', runtimeId: 'claude', effort: 'minimal' })).status, 424, 'Claude has no minimal level');
    assert.equal((await send({ body: 'hello', mode: 'ask', effort: 'high & calc' })).status, 400);
    assert.equal(calls.length, 2);
    assert.equal((await send({ body: 'Compare', mode: 'compare', compareRuntimeIds: ['codex', 'claude'], compareEfforts: { codex: 'minimal', claude: '' } })).status, 200);
    assert.deepEqual(calls.slice(2).map(call => [call.runtime.id, call.runtime.effort]), [['codex', 'minimal'], ['claude', 'low']]);
    assert.equal((await send({ body: 'Compare', mode: 'compare', compareRuntimeIds: ['codex', 'claude'], compareEfforts: { claude: 'minimal' } })).status, 400);
    assert.equal((await send({ body: 'Compare', mode: 'compare', compareRuntimeIds: ['codex', 'claude'], compareEfforts: { 'cursor-agent': 'high' } })).status, 400);
  }, [runtime('codex'), { ...runtime('claude'), effort: 'low' }]);
});

test('Compare and Synthesize use available local CLIs and require two independent agents', async () => {
  await withApi(async ({ send, calls, store }) => {
    assert.equal((await send({ body: 'Compare plans', mode: 'compare' })).status, 200);
    assert.deepEqual(calls.map(c => c.runtime.id), ['codex', 'claude']);
    assert.equal(store.data.messages.filter(m => m.kind === 'comparison').length, 2);
    calls.length = 0;
    assert.equal((await send({ body: 'Synthesize plans', mode: 'fusion', runtimeId: 'cursor-agent', model: 'cheap-model', effort: 'minimal' })).status, 200);
    assert.deepEqual(calls.map(c => c.runtime.id), ['codex', 'claude', 'claude']);
    assert.deepEqual(calls.map(c => c.runtime.model), ['gpt-6-astra', 'fable', 'fable']);
    assert.equal(store.data.messages.at(-1).requestedModel, 'fable');
    assert.match(calls[2].messages[1].content, /Independent answers/);
    assert.equal(store.data.messages.at(-1).kind, 'fusion');
  });
  await withApi(async ({ send, calls }) => {
    assert.equal((await send({ body: 'Compare', mode: 'compare' })).status, 424);
    assert.equal(calls.length, 0);
  }, [runtime('codex')]);
});

test('Compare runs only its selected agents independently of the single-agent picker', async () => {
  await withApi(async ({ send, calls, store }) => {
    const response = await send({ body: 'Selected comparison', mode: 'compare', runtimeId: 'claude', compareRuntimeIds: ['cursor-agent', 'codex'] });
    assert.equal(response.status, 200);
    assert.deepEqual(calls.map(call => call.runtime.id), ['cursor-agent', 'codex']);
    const replies = store.data.messages.filter(message => message.kind === 'comparison');
    assert.equal(replies.length, 2);
    assert.deepEqual(replies[0].comparisonRuntimeIds, ['cursor-agent', 'codex']);
    assert.ok(!replies.some(message => message.runtimeId === 'claude'));
  }, [runtime('codex'), runtime('cursor-agent')]);
});

test('Compare passes each selected model to its agent and records selected versus reported models', async () => {
  const calls = [];
  await withApi(async ({ send, store, base }) => {
    const selected = { codex: 'codex-choice', claude: 'sonnet' };
    assert.equal((await send({ body: 'Compare models', mode: 'compare', compareRuntimeIds: ['codex', 'claude'], compareModels: selected })).status, 200);
    assert.deepEqual(calls.map(call => [call.runtime.id, call.runtime.model]), [['codex', 'codex-choice'], ['claude', 'sonnet']]);
    const replies = store.data.messages.filter(message => message.kind === 'comparison');
    assert.equal(replies[0].requestedModel, 'codex-choice');
    assert.equal(replies[0].model, null);
    assert.equal(replies[1].requestedModel, 'sonnet');
    assert.equal(replies[1].model, 'resolved-claude-model');
    const settings = { runtimeIds: ['codex', 'claude'], models: selected };
    const saved = await fetch(base + '/api/conversations/test-room/compare-settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings) });
    assert.equal(saved.status, 200);
    assert.deepEqual(store.data.conversations.find(room => room.id === 'test-room').compareSettings, settings);
    assert.deepEqual((await (await fetch(base + '/api/state')).json()).conversations.find(room => room.id === 'test-room').compareSettings, settings);
    assert.equal((await send({ body: 'Invalid model', mode: 'compare', compareRuntimeIds: ['codex', 'claude'], compareModels: { codex: 'unsafe & command' } })).status, 400);
    assert.equal(calls.length, 2);
  }, [{ ...runtime('codex'), model: 'global-default' }, runtime('claude')], async options => {
    calls.push(options);
    return { content: 'Answer', runtimeId: options.runtime.id, model: options.runtime.id === 'claude' ? 'resolved-claude-model' : null };
  });
});

test('Compare rejects invalid selections and never substitutes an unavailable selected agent', async () => {
  await withApi(async ({ send, calls, store }) => {
    const initialCount = store.data.messages.length;
    for (const selection of [[], ['codex'], ['codex', 'codex'], ['codex', 'unknown'], 'codex,claude', null]) {
      assert.equal((await send({ body: 'Invalid comparison', mode: 'compare', compareRuntimeIds: selection })).status, 400);
    }
    assert.equal(store.data.messages.length, initialCount);
    assert.equal((await send({ body: 'Missing agent', mode: 'compare', compareRuntimeIds: ['codex', 'cursor-agent'] })).status, 424);
    assert.equal(calls.length, 0);
  });
});

test('a running conversation rejects overlapping sends without persisting duplicate requests', async () => {
  let finish;
  await withApi(async ({ send, store }) => {
    const first = send({ body: 'First', mode: 'ask' });
    while (!finish) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await send({ body: 'Second', mode: 'ask' })).status, 409);
    assert.equal(store.data.messages.filter(m => m.senderId === 'you').length, 1);
    finish({ content: 'Done', runtimeId: 'codex', runtimeName: 'Codex' });
    assert.equal((await first).status, 200);
  }, [runtime('codex')], () => new Promise(resolve => { finish = resolve; }));
});

test('Compare exposes live agent activity and partial replies with stable turn IDs', async () => {
  const finish = new Map();
  await withApi(async ({ send, base, store }) => {
    const pending = send({ body: 'Compare live', mode: 'compare' });
    try {
      const deadline = Date.now() + 3000;
      while (finish.size < 2) {
        if (Date.now() > deadline) throw new Error('Comparison agents did not start together');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      let snapshot = await (await fetch(base + '/api/state')).json();
      assert.deepEqual(snapshot.operations[0].agents.map(a => a.runtimeId), ['codex', 'claude']);
      assert.equal(snapshot.operations[0].agents[0].model, 'codex-test-model');
      const turnId = snapshot.operations[0].replyToId;
      assert.deepEqual(snapshot.messages.find(m => m.id === turnId).comparisonRuntimeIds, ['codex', 'claude']);
      finish.get('codex')({ content: 'Codex answer', runtimeId: 'codex', runtimeName: 'Codex', model: 'codex-test-model' });
      await new Promise(resolve => setTimeout(resolve, 10));
      snapshot = await (await fetch(base + '/api/state')).json();
      assert.deepEqual(snapshot.operations[0].agents.map(a => a.runtimeId), ['claude']);
      assert.equal(snapshot.messages.at(-1).comparisonId, turnId);
      assert.equal(snapshot.messages.at(-1).model, 'codex-test-model');
      finish.get('claude')({ content: 'Claude answer', runtimeId: 'claude', runtimeName: 'Claude', model: 'claude-test-model' });
      assert.equal((await pending).status, 200);
      assert.equal((await (await fetch(base + '/api/state')).json()).operations.length, 0);
      assert.equal(store.data.messages.at(-1).comparisonId, turnId);
    } finally { for (const [id, resolve] of finish) resolve({ content: 'Done', runtimeId: id }); await pending; }
  }, [runtime('codex'), runtime('claude')], options => {
    options.onMetadata({ model: `${options.runtime.id}-test-model` });
    return new Promise(resolve => finish.set(options.runtime.id, resolve));
  });
});

test('thinking is saved on regular, comparison, synthesis, and failed replies', async () => {
  const thinking = { entries: [{ kind: 'thinking', text: 'Checking options.' }], changedFiles: [], truncated: false };
  let fail = false;
  let failingMode;
  await withApi(async ({ send, store }) => {
    for (const mode of ['ask', 'compare', 'fusion']) {
      const start = store.data.messages.length;
      assert.equal((await send({ body: 'Think it through', mode, runtimeId: 'codex' })).status, 200);
      const replies = store.data.messages.slice(start).filter(m => m.senderId !== 'you');
      assert.equal(replies.length, mode === 'ask' ? 1 : mode === 'compare' ? 2 : 3);
      for (const reply of replies) assert.deepEqual(reply.activity.entries, thinking.entries);
    }
    fail = true;
    for (const mode of ['ask', 'compare', 'fusion']) {
      failingMode = mode;
      const start = store.data.messages.length;
      assert.equal((await send({ body: 'Think then fail', mode, runtimeId: 'codex' })).status, 424);
      const failed = store.data.messages.slice(start).filter(m => m.kind === 'error' && m.senderId !== 'system');
      assert.ok(failed.length);
      for (const reply of failed) assert.deepEqual(reply.activity.entries, thinking.entries);
    }
  }, [runtime('codex'), runtime('claude')], async ({ runtime: agent, onActivity, messages }) => {
    onActivity(structuredClone(thinking));
    // For fusion, let the independent answers succeed and fail during synthesis.
    if (fail && (failingMode !== 'fusion' || messages[0].content.startsWith('Synthesize'))) throw new Error('Interrupted');
    return { content: 'Answer', runtimeId: agent.id, activity: { ...thinking, stepCount: 0 } };
  });
});

test('failed comparison cards keep their turn association and clear typing activity', async () => {
  await withApi(async ({ send, base, store }) => {
    assert.equal((await send({ body: 'Compare failures', mode: 'compare' })).status, 424);
    const failed = store.data.messages.find(m => m.kind === 'error' && m.runtimeId === 'claude');
    assert.ok(failed.comparisonId);
    assert.equal(failed.replyToId, failed.comparisonId);
    assert.equal((await (await fetch(base + '/api/state')).json()).operations.length, 0);
  }, [runtime('codex'), runtime('claude')], async ({ runtime }) => {
    if (runtime.id === 'claude') throw new Error('Sign in');
    return { content: 'Done', runtimeId: runtime.id, model: 'test-model' };
  });
});

test('Antigravity routes through Ask, Compare, and Fusion and serves its icon', async () => {
  await withApi(async ({ send, calls, store, base }) => {
    assert.equal((await send({ body: 'Hello', runtimeId: 'antigravity', model: 'gemini-custom' })).status, 200);
    assert.equal(calls[0].runtime.id, 'antigravity');
    assert.equal(calls[0].runtime.model, 'gemini-custom');
    assert.equal(calls[0].runtime.webSearch, undefined);
    assert.equal(store.data.messages.at(-1).senderId, 'local:antigravity');
    calls.length = 0;
    assert.equal((await send({ body: 'Compare', mode: 'compare', compareRuntimeIds: ['antigravity', 'codex'], compareModels: { antigravity: 'gemini-custom' } })).status, 200);
    assert.deepEqual(calls.map(call => call.runtime.id), ['antigravity', 'codex']);
    calls.length = 0;
    assert.equal((await send({ body: 'Synthesize', mode: 'fusion', runtimeId: 'antigravity' })).status, 200);
    assert.deepEqual(calls.map(call => call.runtime.id), ['codex', 'claude', 'antigravity', 'claude'], 'Synthesize defaults to the three strongest providers');
    assert.equal((await fetch(base + '/icons/gemini.svg')).status, 200);
  }, [runtime('codex'), runtime('claude'), runtime('cursor-agent'), { ...runtime('antigravity'), name: 'Antigravity ACP' }]);
});

test('agent permission requests wait for the user and accept only offered answers', async () => {
  let decided;
  const runner = async options => {
    decided = await options.onApproval({ title: 'search_web: news', kind: 'search', detail: '', options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }] });
    return { content: 'Local answer', runtimeId: options.runtime.id, runtimeName: options.runtime.name };
  };
  await withApi(async ({ send, base }) => {
    const reply = send({ body: 'news?', mode: 'ask', runtimeId: 'claude' });
    let pending;
    for (let attempt = 0; !pending && attempt < 100; attempt++) {
      const state = await (await fetch(base + '/api/state')).json();
      pending = state.operations[0]?.agents[0]?.approvals[0];
      if (!pending) await new Promise(resolve => setTimeout(resolve, 10));
    }
    const answer = (optionId, roomId = 'test-chat') => fetch(base + `/api/conversations/${roomId}/approvals/${pending.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ optionId }) });
    assert.equal(pending.title, 'search_web: news');
    assert.equal((await answer('yes', 'test-room')).status, 404, 'another conversation cannot answer');
    assert.equal((await answer('forged')).status, 400);
    assert.equal((await answer('yes')).status, 200);
    assert.equal((await reply).status, 200);
    assert.equal(decided, 'yes');
    assert.equal((await answer('yes')).status, 404, 'an answered request is gone');
  }, undefined, runner);
});

test('non-Ask modes record each agent\'s last fresh prompt size per mode, and Ask does not', async () => {
  await withApi(async ({ send, store, base }) => {
    assert.equal((await send({ body: 'Compare plans', mode: 'compare', compareRuntimeIds: ['codex', 'claude'] })).status, 200);
    assert.equal((await send({ body: 'Just ask', mode: 'ask', runtimeId: 'codex' })).status, 200);
    const compare = store.data.freshContext['test-chat'].compare;
    assert.deepEqual(Object.keys(compare).sort(), ['claude', 'codex']);
    assert.equal(compare.codex.used, 5000); assert.equal(compare.claude.size, 200000);
    assert.deepEqual(Object.keys(store.data.freshContext['test-chat']), ['compare']);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.contextUsage['test-chat'].compare.codex.used, 5000);
  }, undefined, async options => ({ content: 'Local answer', runtimeId: options.runtime.id, runtimeName: options.runtime.name, model: `${options.runtime.id}-model`, context: { used: 5000, size: 200000 } }));
});
