import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runClaudeSdk, claudeSdkOptions, runCursorSdk } from '../src/sdk-worker.js';
import { createCodexProvider, codexLaunchArguments } from '../src/native-codex.js';
import { openJsonRpc } from '../src/json-rpc.js';
import { createSdkProvider } from '../src/native-sdk.js';
import { spawn } from 'node:child_process';

const packet = { action: 'run', runtime: { id: 'claude', model: 'sonnet', effort: 'high' }, cwd: os.tmpdir(), prompt: 'Literal $(whoami) & %PATH%', systemPrompt: 'System instructions', persistent: true, sessionId: 'saved-session' };

test('Claude SDK resumes sessions with explicit tools, permissions and isolated settings', async () => {
  let received, closed = false;
  const events = [];
  const query = input => {
    received = input;
    return { async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', model: 'claude-reported', session_id: 'saved-session' };
      yield { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } };
      yield { type: 'result', subtype: 'success', result: 'Answer', usage: { output_tokens: 2 }, total_cost_usd: 0.012, session_id: 'saved-session' };
    }, close() { closed = true; } };
  };
  const result = await runClaudeSdk(packet, event => events.push(event), { query });
  assert.equal(received.options.resume, 'saved-session');
  assert.equal(received.options.persistSession, true);
  assert.deepEqual(received.options.tools, []);
  assert.deepEqual(received.options.settingSources, []);
  assert.equal(received.options.strictMcpConfig, true);
  assert.equal(received.prompt, packet.prompt);
  assert.equal(result.costUsd, null); // A resumed total without a baseline includes earlier turns.
  assert.equal(result.sessionId, 'saved-session'); assert.equal(result.model, 'claude-reported'); assert.ok(closed);
  assert.ok(events.some(event => event.type === 'rate-limit'));
  const readonly = claudeSdkOptions({ ...packet, project: { access: 'read' } }, { CLAUDECODE: 'nested' });
  assert.deepEqual(readonly.tools, ['Read', 'Glob', 'Grep']); assert.equal(readonly.env.CLAUDECODE, undefined);
  assert.equal((await readonly.canUseTool('Bash', {})).behavior, 'deny');
  assert.ok(Object.hasOwn(readonly.extraArgs, 'restricted'));
  const editable = claudeSdkOptions({ ...packet, project: { access: 'edit' }, runtime: { ...packet.runtime, webSearch: true } });
  assert.equal(editable.permissionMode, 'acceptEdits'); assert.ok(editable.tools.includes('Bash')); assert.ok(editable.tools.includes('WebSearch'));
  assert.equal(claudeSdkOptions({ ...packet, persistent: false, sessionId: undefined }).persistSession, false);
});

test('Claude SDK reads plan usage through the official control API without a model turn', async () => {
  let received, closed = false, iterated = false;
  const usage = { subscription_type: 'max', rate_limits_available: true, rate_limits: { five_hour: { utilization: 31, resets_at: '2026-12-07T00:00:00Z' } }, behaviors: null };
  const query = input => {
    received = input;
    return {
      async *[Symbol.asyncIterator]() { iterated = true; },
      async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options) {
        assert.deepEqual(options, { skipBehaviors: true });
        return usage;
      },
      close() { closed = true; },
    };
  };
  const result = await runClaudeSdk({ ...packet, action: 'usage' }, () => assert.fail('no turn events expected'), { query });
  assert.equal(result.usage, usage);
  assert.equal(iterated, false);
  assert.equal(received.options.tools.length, 0);
  assert.ok(closed);
});

test('Claude SDK rejects partial and failed turns and always closes the query', async () => {
  for (const event of [null, { type: 'result', subtype: 'error_during_execution', errors: ['Authentication required'] }]) {
    let closed = false;
    await assert.rejects(runClaudeSdk(packet, () => {}, { query: () => ({ async *[Symbol.asyncIterator]() { if (event) yield event; }, close() { closed = true; } }) }), /completed answer|Authentication/);
    assert.ok(closed);
  }
});

test('Cursor SDK uses a private credential store and restores all restrictions on resume', async () => {
  const calls = [], events = [];
  let closed = false;
  let billingReads = 0;
  const agent = { agentId: 'cursor-session', async getUsage() {
    return ++billingReads === 1 ? { runs: [{ runId: 'old', cost: { chargedCents: 1 } }] } : { runs: [{ runId: 'old', cost: { chargedCents: 5 } }, { runId: 'new', cost: { chargedCents: 2.5 } }] };
  }, async send(text, options) {
    calls.push({ text, options }); options.onDelta({ update: { type: 'text-delta', text: 'Cursor' } });
    return { async *stream() { yield { type: 'thinking', text: 'Thinking' }; }, async wait() { return { status: 'finished', result: 'Cursor answer', model: { id: 'composer-test' } }; } };
  }, close() { closed = true; } };
  const sdk = {
    FileCredentialStore: class { async load() { return { apiKey: 'private-key' }; } },
    JsonlLocalAgentStore: class { constructor(root) { this.root = root; } },
    tempFs: () => ({ virtual: true }),
    Agent: { async resume(id, options) { calls.push({ id, options }); return agent; }, async create() { throw new Error('Unexpected creation'); } },
  };
  const result = await runCursorSdk({ ...packet, runtime: { id: 'cursor-agent', model: 'auto' }, authPath: '/private/auth.json' }, event => events.push(event), sdk);
  assert.equal(calls[0].id, 'saved-session'); assert.deepEqual(calls[0].options.tools, []);
  assert.deepEqual(calls[0].options.local.settingSources, []); assert.deepEqual(calls[0].options.local.fs, { virtual: true });
  assert.equal(calls[0].options.model.id, 'default'); assert.deepEqual(calls[0].options.mcpServers, {});
  assert.ok(calls[1].text.includes(packet.prompt)); assert.ok(closed);
  assert.equal(result.costUsd, 0.025); // Late billing on the older turn is excluded.
  assert.equal(result.sessionId, 'cursor-session'); assert.equal(result.model, 'composer-test');
  assert.ok(!JSON.stringify(result).includes('private-key'));
  assert.ok(events.some(event => event.type === 'cursor-delta'));
});

test('Cursor SDK restores web permissions on creation and resume and removes them when off', async () => {
  for (const sessionId of [undefined, 'saved-session']) {
    for (const webSearch of [true, false]) {
      let received;
      const agent = { agentId: 'cursor-session', async send() {
        return { async *stream() {}, async wait() { return { status: 'finished', result: 'Answer' }; } };
      }, close() {} };
      const capture = async (...args) => { received = args.at(-1); return agent; };
      const sdk = {
        FileCredentialStore: class { async load() { return { apiKey: 'private-key' }; } },
        JsonlLocalAgentStore: class {}, tempFs: () => ({ virtual: true }),
        Agent: { create: capture, resume: capture },
      };
      await runCursorSdk({ ...packet, sessionId, runtime: { id: 'cursor-agent', webSearch }, authPath: '/private/auth.json' }, () => {}, sdk);
      assert.deepEqual(received.tools, webSearch ? ['webSearch', 'webFetch', 'read', 'grep'] : []);
      assert.deepEqual(received.local.fs, { virtual: true });
      assert.deepEqual(received.local.settingSources, []);
      assert.deepEqual(received.mcpServers, {});
    }
  }
});

test('Cursor SDK offers scoped project tools and requires approval for edits in Ask', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'convoke-cursor-project-')));
  const file = path.join(root, 'sample.txt');
  const events = [];
  let allow = false;
  const sdk = {
    FileCredentialStore: class { async load() { return { apiKey: 'private-key' }; } },
    JsonlLocalAgentStore: class {}, tempFs: () => ({ virtual: true }),
    Agent: { async resume(_id, options) {
      assert.deepEqual(options.tools, ['mcp']);
      const tools = options.local.customTools;
      assert.equal((await tools.project_read.execute({ path: 'sample.txt' })).content[0].text, 'before');
      assert.equal((await tools.project_read.execute({ path: '../sample.txt' })).isError, true);
      assert.equal((await tools.project_edit.execute({ path: 'sample.txt', before: 'before', after: 'after' })).isError, true);
      allow = true;
      assert.equal((await tools.project_edit.execute({ path: 'sample.txt', before: 'before', after: 'after' })).isError, undefined);
      return { agentId: 'cursor-session', async send() { return { async *stream() {}, async wait() { return { status: 'finished', result: 'Answer' }; } }; }, close() {} };
    } },
  };
  try {
    await writeFile(file, 'before');
    await runCursorSdk({ ...packet, runtime: { id: 'cursor-agent' }, project: { path: root, access: 'ask' } }, event => events.push(event), sdk, async () => allow);
    assert.deepEqual(events, [{ type: 'project-change', file: 'sample.txt' }]);
    assert.equal(await readFile(file, 'utf8'), 'after');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Codex app-server starts or resumes with current permissions and requires turn completion', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-codex-adapter-'));
  const requests = [], launches = [];
  let fail = false;
  const provider = createCodexProvider({ openRpcImpl: hooks => {
    launches.push(hooks);
    return { async request(method, params) {
      requests.push({ method, params });
      if (method === 'initialize') return {};
      if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: 'codex-thread' }, model: 'codex-model' };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          hooks.onNotification('item/agentMessage/delta', { threadId: 'codex-thread', turnId: 'turn', itemId: 'answer', delta: 'Hello' });
          hooks.onNotification('item/completed', { threadId: 'codex-thread', turnId: 'turn', item: { id: 'answer', type: 'agentMessage', text: 'Hello' } });
          for (const total of [1020, 1040, 1040]) hooks.onNotification('thread/tokenUsage/updated', { threadId: 'codex-thread', turnId: 'turn', tokenUsage: { modelContextWindow: 272000, last: { inputTokens: 15, outputTokens: 5, totalTokens: 20 }, total: { inputTokens: total * .75, outputTokens: total * .25, totalTokens: total } } });
          hooks.onNotification('turn/completed', { threadId: 'codex-thread', turn: { id: 'turn', status: fail ? 'failed' : 'completed', error: fail ? { message: 'Failed turn' } : null } });
        });
        return { turn: { id: 'turn' } };
      }
    }, notify(method) { requests.push({ method }); }, async close() {} };
  } });
  const options = { ...packet, runtime: { id: 'codex', executablePath: process.execPath, model: 'codex-model' }, env: { ELECTRON_RUN_AS_NODE: '1' }, cwd: root, profileDirectory: path.join(root, 'codex-home'), sessionId: undefined };
  try {
    let live;
    const snapshots = []; const result = await provider.sendTurn({ ...options, onActivity: activity => { live = activity; snapshots.push(activity.entries.map(e => e.text)); } }); assert.ok(snapshots.some(entries => entries.includes('Hello')));
    assert.equal(result.usage.totalTokens, 40); assert.equal(result.usage.inputTokens, 30);
    assert.deepEqual(result.context, { used: 20, size: 272000 });
    assert.equal(result.content, 'Hello'); assert.equal(result.sessionId, 'codex-thread'); assert.equal(live.entries[0].text, 'Hello');
    assert.equal(launches[0].env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(launches[0].env.CODEX_HOME, options.profileDirectory);
    assert.equal(requests.find(request => request.method === 'thread/start').params.sandbox, 'read-only');
    assert.deepEqual(requests.find(request => request.method === 'turn/start').params.input, [{ type: 'text', text: packet.prompt }]);
    assert.deepEqual(await launches[0].onRequest('item/commandExecution/requestApproval'), { decision: 'decline' });
    assert.ok(!codexLaunchArguments().includes('--ignore-user-config'));
    requests.length = 0;
    await provider.sendTurn({ ...options, sessionId: 'codex-thread', project: { path: root, access: 'edit' } });
    assert.equal(requests.find(request => request.method === 'thread/resume').params.threadId, 'codex-thread');
    assert.deepEqual(requests.find(request => request.method === 'turn/start').params.sandboxPolicy.writableRoots, [root]);
    fail = true;
    await assert.rejects(provider.sendTurn(options), /Failed turn/);
  } finally { await provider.close(); await rm(root, { recursive: true, force: true }); }
});

test('JSON-RPC cancellation rejects pending work and terminates its worker', async () => {
  const controller = new AbortController();
  const rpc = openJsonRpc({ executablePath: process.execPath, args: ['-e', 'process.stdin.resume();setInterval(()=>{},1000)'], cwd: os.tmpdir(), env: process.env, signal: controller.signal });
  const pending = rpc.request('never-replies'); controller.abort();
  await assert.rejects(pending, /cancelled/); await rpc.close();
});

test('SDK worker handles fragmented streaming and cancellation without returning partial success', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-sdk-worker-test-'));
  const fixture = path.join(directory, 'worker.cjs');
  await writeFile(fixture, `let input='';process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{
    const p=JSON.parse(input);const emit=e=>process.stdout.write(JSON.stringify(e)+'\\n');
    const chunk=(thinking,text)=>{
      emit({type:'cursor-delta',update:{type:thinking?'thinking-delta':'text-delta',text}});
      emit({type:'cursor-activity',event:thinking?{type:'thinking',text}:{type:'assistant',message:{content:[{type:'text',text}]}}});
    };
    for(const text of ['I',' will answer',' briefly.'])chunk(true,text);
    emit({type:'cursor-activity',event:{type:'thinking',text:'',thinking_duration_ms:5}});
    chunk(false,'Hel');chunk(false,'lo');
    chunk(true,'Then');chunk(true,' more.');
    if(p.prompt==='hang'){setInterval(()=>{},1000);return;}
    const result=JSON.stringify({type:'result',result:{content:'Hello',sessionId:'worker-session'}})+'\\n';
    process.stdout.write(result.slice(0,9));setTimeout(()=>process.stdout.write(result.slice(9)),10);
  });`);
  const provider = createSdkProvider({ spawnImpl: (file, args, options) => spawn(process.execPath, [fixture], options) });
  try {
    let live;
    const snapshots = []; const options = { runtime: { id: 'cursor-agent' }, cwd: directory, env: process.env, prompt: 'literal', onActivity: activity => { live = activity; snapshots.push(activity.entries.map(({ kind, text }) => [kind, text])); } };
    const result = await provider.sendTurn(options);
    assert.equal(result.content, 'Hello'); assert.equal(result.sessionId, 'worker-session');
    assert.deepEqual(live.entries.map(({ kind, text }) => [kind, text]), [['thinking', 'I will answer briefly.'], ['text', 'Hello'], ['thinking', 'Then more.']]); assert.ok(snapshots.some(entries => entries.some(([kind, text]) => kind === 'text' && text === 'Hel')));
    const controller = new AbortController();
    const pending = provider.sendTurn({ ...options, prompt: 'hang', signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(pending, /cancelled/);
  } finally { await provider.close(); await rm(directory, { recursive: true, force: true }); }
});

test('interactive project permissions gate Codex commands and edits before execution', async () => {
  const { runProjectTool } = await import('../src/codex-project-tools.js');
  const cwd = process.cwd(), calls = [], cards = [];
  const rpc = { request(method, params) { calls.push({ method, params }); return { exitCode: 0, stdout: '', stderr: '' }; } };
  const edit = { tool: 'project_edit', arguments: { path: 'example.txt', before: 'old', after: 'new' } };
  const command = { tool: 'project_command', arguments: { command: 'npm test' } };
  const run = (access, request, answer) => runProjectTool(request, { cwd, project: { access }, onApproval(card) { cards.push(card); return answer; } }, rpc);
  assert.equal((await run('ask', edit, null)).success, false);
  assert.equal((await run('auto', command, 'deny')).success, false);
  assert.equal(cards[1].detail, 'npm test');
  assert.equal(calls.length, 0);
  assert.ok((await run('auto', edit)).success);
  assert.ok((await run('ask', command, 'allow')).success);
  assert.equal(cards.length, 3);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ method, params }) => method === 'command/exec' && params.sandboxPolicy.writableRoots[0] === cwd));
  // Git metadata is never edited without approval, however the path is spelled.
  for (const name of ['.git/config', '.GIT/hooks/pre-commit', 'sub/../.git/config', 'GIT~1\\config', '.git./config', 'vendor/lib/.git/config']) {
    const result = await run('approve-all', { tool: 'project_edit', arguments: { path: name, before: '', after: '[core]\n\tfsmonitor = evil' } });
    assert.equal(result.success, false, name);
  }
  assert.equal(calls.length, 2);
  assert.ok((await run('auto', { tool: 'project_edit', arguments: { path: '.github/workflows/ci.yml', before: 'a', after: 'b' } })).success, '.github is not Git metadata');
});

test('Claude asks through the SDK before gated actions and only grants the submitted input', async () => {
  const input = { command: 'npm test' };
  for (const mode of ['ask', 'auto', 'approve-all', 'read']) {
    let approved = false;
    const options = claudeSdkOptions({ ...packet, project: { access: mode } }, {}, async () => approved);
    const ask = options.settings?.permissions.ask || [];
    assert.deepEqual(ask, mode === 'ask' ? ['Bash', 'Edit', 'Write'] : mode === 'auto' ? ['Bash'] : []);
    assert.ok(ask.every(name => !options.allowedTools.includes(name)));
    assert.equal(options.allowedTools.includes('Edit'), mode === 'approve-all', 'Auto screens each edit for Git metadata');
    if (mode === 'auto') {
      const allowed = { file_path: path.join(packet.cwd, 'src', 'app.js') };
      assert.deepEqual(await options.canUseTool('Edit', allowed), { behavior: 'allow', updatedInput: allowed });
      for (const file_path of [path.join(packet.cwd, '.git', 'config'), '.GIT/hooks/pre-commit', 'GIT~1/config', '']) {
        assert.equal((await options.canUseTool('Write', { file_path })).behavior, 'deny', file_path);
      }
    }
    assert.equal((await options.canUseTool('Bash', input)).behavior, 'deny');
    approved = true;
    if (ask.includes('Bash')) assert.deepEqual(await options.canUseTool('Bash', input), { behavior: 'allow', updatedInput: input });
    assert.equal((await options.canUseTool('Unknown', input)).behavior, 'deny');
  }
});

test('Codex forwards account rate-limit pushes and ignores failures in usage bookkeeping', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-codex-limits-'));
  const provider = createCodexProvider({ openRpcImpl: hooks => ({ async request(method) {
    if (method === 'initialize') return {};
    if (method === 'thread/start') return { thread: { id: 'codex-thread' } };
    if (method === 'turn/start') {
      queueMicrotask(() => {
        hooks.onNotification('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300 } } });
        hooks.onNotification('item/completed', { threadId: 'codex-thread', turnId: 'turn', item: { id: 'answer', type: 'agentMessage', text: 'Hello' } });
        hooks.onNotification('turn/completed', { threadId: 'codex-thread', turn: { id: 'turn', status: 'completed' } });
      });
      return { turn: { id: 'turn' } };
    }
  }, notify() {}, async close() {} }) });
  const options = { ...packet, runtime: { id: 'codex', executablePath: process.execPath }, env: {}, cwd: root, profileDirectory: path.join(root, 'codex-home'), sessionId: undefined };
  try {
    const pushes = [];
    assert.equal((await provider.sendTurn({ ...options, onUsageLimits: limits => pushes.push(limits) })).content, 'Hello');
    assert.deepEqual(pushes, [{ limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300 } }]);
    assert.equal((await provider.sendTurn({ ...options, onUsageLimits: () => { throw new Error('bookkeeping'); } })).content, 'Hello');
  } finally { await provider.close(); await rm(root, { recursive: true, force: true }); }
});
