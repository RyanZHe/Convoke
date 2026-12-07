import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createApp } from '../src/server.js';
import { createServer } from 'node:http';
import { canLeadSubagents, chooseSubagentModel, subagentModelCandidates, classifySubagentError, createSubagentBroker, SUBAGENT_TOOL_ID } from '../src/subagents.js';
import { claudeSdkOptions } from '../src/sdk-worker.js';
import { codexSubagentConfig } from '../src/native-codex.js';
import { createActivityTracker } from '../src/activity.js';
import { seededData } from './fixtures.js';

const runtime = (id, extra = {}) => ({ id, name: { codex: 'Codex', claude: 'Claude', 'cursor-agent': 'Cursor', antigravity: 'Antigravity' }[id], installed: true, enabled: true, executablePath: `/${id}`, transport: 'native', ...extra });

test('only Opus, Fable, Sol and Astra lead subagents', () => {
  for (const [id, model] of [['claude', 'opus'], ['claude', 'claude-fable-5-2'], ['codex', 'gpt-6-sol'], ['codex', 'gpt-6-astra']]) assert.ok(canLeadSubagents(id, model), model);
  for (const [id, model] of [['claude', 'sonnet'], ['claude', 'haiku'], ['codex', 'gpt-6-luna'], ['codex', ''], ['cursor-agent', 'grok-4.7'], ['antigravity', 'gemini-3.1-pro'], ['claude', 'console']]) assert.ok(!canLeadSubagents(id, model), `${id} ${model}`);
});

test('subagent model is the strongest of its family unless the lead names an available one', () => {
  const cursor = [{ id: 'composer-2.5' }, { id: 'grok-4.6-high' }, { id: 'grok-4.7-low' }, { id: 'grok-4.7-xhigh' }, { id: 'grok-4.7-xhigh-fast' }];
  assert.equal(chooseSubagentModel('grok', cursor), 'grok-4.7-xhigh');
  assert.equal(chooseSubagentModel('grok', cursor, 'grok-4.6-high'), 'grok-4.6-high');
  assert.throws(() => chooseSubagentModel('grok', cursor, 'composer-2.5'), /not an available Grok model/);
  assert.equal(chooseSubagentModel('gemini', [{ id: 'claude-sonnet' }, { id: 'gemini-3-flash' }, { id: 'gemini-3.1-pro' }]), 'gemini-3.1-pro');
  assert.throws(() => chooseSubagentModel('gemini', [{ id: 'claude-sonnet' }]), /No Gemini model/);
});

test('lead adapters receive the per-turn subagent endpoint', () => {
  const url = 'http://127.0.0.1:4567/mcp/subagents/abc123';
  const options = claudeSdkOptions({ action: 'run', runtime: { id: 'claude', model: 'opus' }, cwd: os.tmpdir(), subagents: { url } });
  assert.deepEqual(Object.keys(options.mcpServers), ['convoke']);
  assert.equal(options.mcpServers.convoke.url, url);
  assert.ok(options.allowedTools.includes(SUBAGENT_TOOL_ID));
  assert.deepEqual(options.tools, []);
  // Only Convoke's own loopback endpoint is accepted.
  assert.deepEqual(claudeSdkOptions({ action: 'run', runtime: { id: 'claude' }, cwd: os.tmpdir(), subagents: { url: 'https://example.com/mcp/subagents/abc' } }).mcpServers, {});
  assert.deepEqual(claudeSdkOptions({ action: 'run', runtime: { id: 'claude' }, cwd: os.tmpdir() }).allowedTools, []);
  const codex = codexSubagentConfig({ url });
  assert.equal(codex['mcp_servers.convoke.url'], url);
  assert.equal(codex['mcp_servers.convoke.default_tools_approval_mode'], 'approve');
  assert.deepEqual(codexSubagentConfig(null), {});
});

test('delegations appear in the lead activity for Claude and Codex', () => {
  const claude = createActivityTracker('claude');
  claude.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: SUBAGENT_TOOL_ID, input: { provider: 'grok', task: 'Check the proof' } }] } });
  assert.equal(claude.state.entries.at(-1).label, 'Subagent · Grok');
  assert.equal(claude.state.entries.at(-1).detail, 'Check the proof');
  const codex = createActivityTracker('codex');
  codex.push({ type: 'item.started', item: { id: 'm1', type: 'mcp_tool_call', server: 'convoke', tool: 'spawn_subagent', arguments: { provider: 'gemini', task: 'Summarize' } } });
  assert.equal(codex.state.entries.at(-1).label, 'Subagent · Gemini');
});

async function withLead(models, check) {
  const calls = [];
  let rpc;
  const runtimes = [runtime('claude'), runtime('codex'), runtime('cursor-agent'), runtime('antigravity')];
  const store = { data: seededData(), save() {} };
  const server = createApp({ store, env: {}, detectRuntimesImpl: async () => ({ runtimes }),
    antigravityImpl: { close() {}, catalog: async () => ({ models: [{ id: 'gemini-3-flash' }, { id: 'gemini-3.1-pro' }] }), status: async () => ({ phase: 'idle' }) },
    discoverChatModelsImpl: async () => ({ 'cursor-agent': [{ id: 'grok-4.7-xhigh' }] }),
    providerHubImpl: { listModels: async () => [{ id: 'grok-4.6-high' }, { id: 'grok-4.7-xhigh' }], async reset() {}, async close() {} },
    runLocalAgentImpl: async options => {
      calls.push(options);
      if (options.runtime.id === 'claude' || options.runtime.id === 'codex') {
        if (options.subagents) rpc = await check.lead(options);
        return { content: 'Lead answer', runtimeId: options.runtime.id, runtimeName: options.runtime.name };
      }
      return { content: `${options.runtime.id} says hi`, model: options.runtime.model, runtimeId: options.runtime.id, runtimeName: options.runtime.name };
    } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = body => fetch(base + '/api/conversations/test-chat/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try { await check.run({ send, calls, base, rpc: () => rpc, store }); } finally { await new Promise(resolve => server.close(resolve)); }
}

// Like an MCP Streamable HTTP client: accepts JSON or an event stream, and reads the last message from a stream.
const post = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
  if (!/event-stream/.test(res.headers.get('content-type') || '')) return res;
  const text = await res.text();
  const data = text.split('\n').filter(line => line.startsWith('data: ')).at(-1)?.slice(6);
  return { status: res.status, stream: text, json: async () => JSON.parse(data) };
};

test('an Opus lead spawns Gemini and Grok subagents through the MCP endpoint', async () => {
  await withLead(null, {
    async lead(options) {
      assert.match(options.messages[0].content, /spawn_subagent/);
      assert.equal(options.timeoutMs, 45 * 60000);
      assert.equal(options.subagents.timeoutMs, 30 * 60000);
      assert.match(options.messages[0].content, /Use them to implement, not to review/);
      const { url } = options.subagents;
      const init = await (await post(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })).json();
      assert.equal(init.result.capabilities.tools.listChanged, false);
      assert.equal((await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
      const tools = (await (await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools;
      assert.deepEqual(tools.map(tool => tool.name), ['spawn_subagent']);
      assert.deepEqual(tools[0].inputSchema.properties.provider.enum, ['gemini', 'grok']);
      const [gemini, grok, bad] = await Promise.all([
        post(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'gemini', task: 'Say hi' } } }).then(res => res.json()),
        post(url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'grok', task: 'Say hi', model: 'grok-4.6-high' } } }).then(res => res.json()),
        post(url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'openai', task: 'Say hi' } } }).then(res => res.json()),
      ]);
      assert.match(gemini.result.content[0].text, /Gemini subagent \(gemini-3\.1-pro\) answered:\n\nantigravity says hi/);
      assert.match(grok.result.content[0].text, /Grok subagent \(grok-4\.6-high\)/);
      assert.equal(bad.result.isError, true);
      return url;
    },
    async run({ send, calls, rpc }) {
      assert.equal((await send({ body: 'Plan this', mode: 'ask', runtimeId: 'claude', model: 'opus' })).status, 200);
      const subagentCalls = calls.filter(call => ['antigravity', 'cursor-agent'].includes(call.runtime.id));
      assert.equal(subagentCalls.length, 2);
      for (const call of subagentCalls) { assert.equal(call.persistent, false); assert.equal(call.messages[1].content, 'Say hi'); assert.equal(call.subagents, undefined); }
      // The endpoint closes with the lead's turn.
      assert.equal((await post(rpc(), { jsonrpc: '2.0', id: 9, method: 'tools/list' })).status, 404);
    },
  });
});

test('other models and modes run without subagents', async () => {
  await withLead(null, {
    async lead() { assert.fail('No subagent endpoint expected'); },
    async run({ send, calls }) {
      assert.equal((await send({ body: 'Hi', mode: 'ask', runtimeId: 'claude', model: 'sonnet' })).status, 200);
      assert.equal((await send({ body: 'Hi', mode: 'ask', runtimeId: 'codex', model: 'gpt-6-luna' })).status, 200);
      assert.equal((await send({ body: 'Hi', mode: 'compare', compareRuntimeIds: ['claude', 'codex'], compareModels: { claude: 'opus', codex: 'gpt-6-sol' } })).status, 200);
      assert.ok(calls.every(call => !call.subagents));
    },
  });
});

test('the subagent endpoint rejects unknown sessions and browser origins', async () => {
  await withLead(null, {
    async lead() {},
    async run({ base }) {
      assert.equal((await post(`${base}/mcp/subagents/${'0'.repeat(48)}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 404);
      const res = await fetch(`${base}/mcp/subagents/x`, { method: 'POST', headers: { Origin: 'http://evil.test', 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(res.status, 403);
    },
  });
});

test('subagent failures are classified by what would help', () => {
  for (const [text, kind] of [
    ['You have exceeded your quota for gemini-3.1-pro', 'quota'], ["You've hit your usage limit. Upgrade your plan", 'quota'], ['RESOURCE_EXHAUSTED', 'quota'],
    ['prompt is too long: 250000 tokens > 200000 maximum', 'too-long'], ['Provider output exceeded the limit.', 'too-long'],
    ['Rate limit exceeded, retry later (429)', 'transient'], ['Local agents are busy. Wait for a running chat to finish.', 'transient'], ['503 Service Unavailable', 'transient'],
    ['Provider timed out. Check sign-in and try a smaller request.', 'timeout'], ['Provider request cancelled.', 'cancelled'], ['Model refused', 'failed'],
  ]) assert.equal(classifySubagentError(new Error(text)), kind, text);
});

test('quota fallback tries other base models of the family, never a named one', () => {
  const catalog = [{ id: 'grok-4.7-xhigh' }, { id: 'grok-4.7-xhigh-fast' }, { id: 'grok-4.7-low' }, { id: 'grok-4.6-high' }, { id: 'grok-4.5' }, { id: 'composer-2.5' }];
  assert.deepEqual(subagentModelCandidates('grok', catalog), ['grok-4.7-xhigh', 'grok-4.6-high', 'grok-4.5']);
  assert.deepEqual(subagentModelCandidates('grok', catalog, 'grok-4.7-low'), ['grok-4.7-low']);
});

async function withBroker(outcomes, check, available = ['cursor-agent', 'antigravity'], extra = {}) {
  const runs = [], seen = [];
  const broker = createSubagentBroker({ retryDelays: [1, 1], ...extra.broker, run: async options => {
    runs.push(options.runtime.model); seen.push(options);
    if (extra.run) return extra.run(options);
    const next = outcomes.shift();
    if (next instanceof Error) throw next;
    return { content: next || 'ok', model: options.runtime.model };
  }, catalog: async runtime => runtime.id === 'cursor-agent' ? [{ id: 'grok-4.7-xhigh' }, { id: 'grok-4.6-high' }] : [{ id: 'gemini-3.1-pro' }] });
  const server = createServer((req, res) => broker.handle(req, res, new URL(req.url, 'http://x').pathname, async r => { let body = ''; for await (const chunk of r) body += chunk; return JSON.parse(body); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const session = broker.open({ baseUrl: `http://127.0.0.1:${server.address().port}`, runtimes: available.map(id => runtime(id)), leadRuntimeId: 'claude', turnId: 't', ...extra.open });
  let id = 0;
  const spawn = async args => (await (await post(session.url, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'spawn_subagent', arguments: args } })).json()).result;
  try { await check({ spawn, runs, seen, url: session.url }); } finally { session.close(); server.close(); }
}

test('brief rate limits are retried and reported to the lead', async () => {
  await withBroker([new Error('429 Too Many Requests'), new Error('Local agents are busy.'), 'third time'], async ({ spawn, runs }) => {
    const result = await spawn({ provider: 'grok', task: 'Go' });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /Retried grok-4\.7-xhigh after: 429/);
    assert.match(result.content[0].text, /third time$/);
    assert.deepEqual(runs, ['grok-4.7-xhigh', 'grok-4.7-xhigh', 'grok-4.7-xhigh']);
  });
  await withBroker([new Error('overloaded'), new Error('overloaded'), new Error('overloaded')], async ({ spawn, runs }) => {
    const result = await spawn({ provider: 'grok', task: 'Go' });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /still unavailable after 3 attempts.*"gemini"/);
    assert.equal(runs.length, 3);
  });
});

test('quota exhaustion falls back within the family, then points the lead elsewhere', async () => {
  await withBroker([new Error('quota exceeded'), 'from 4.6'], async ({ spawn, runs }) => {
    const result = await spawn({ provider: 'grok', task: 'Go' });
    assert.match(result.content[0].text, /Grok subagent \(grok-4\.6-high\) answered:\n\[grok-4\.7-xhigh was out of quota, so grok-4\.6-high answered instead\.\]/);
    assert.deepEqual(runs, ['grok-4.7-xhigh', 'grok-4.6-high']);
  });
  await withBroker([new Error('quota exceeded'), new Error('usage limit reached')], async ({ spawn, runs }) => {
    const failed = await spawn({ provider: 'grok', task: 'Go' });
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /Grok is out of quota.*use "gemini" instead/);
    // The provider is skipped for the rest of the turn without another attempt.
    assert.match((await spawn({ provider: 'grok', task: 'Again' })).content[0].text, /out of quota for this turn/);
    assert.equal(runs.length, 2);
  });
});

test('token-limit and timeout failures are not retried', async () => {
  await withBroker([new Error('prompt is too long: 300000 tokens')], async ({ spawn, runs }) => {
    assert.match((await spawn({ provider: 'gemini', task: 'Huge' })).content[0].text, /token limit.*Shorten the task/);
    assert.equal(runs.length, 1);
  });
  await withBroker([new Error('Antigravity timed out.')], async ({ spawn, runs }) => {
    assert.match((await spawn({ provider: 'gemini', task: 'Slow' })).content[0].text, /ran out of time.*Split/);
    assert.equal(runs.length, 1);
  });
});

test('a long subagent call streams keepalives so the lead does not time out waiting for headers', async () => {
  let finish;
  await withBroker([], async ({ url }) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'grok', task: 'Build it' } } }) });
    // Headers arrive while the subagent is still working.
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    setTimeout(() => finish({ content: 'Built', model: 'grok-4.7-xhigh' }), 60);
    const text = await res.text();
    assert.match(text, /^: keepalive/m);
    const message = JSON.parse(text.split('\n').find(line => line.startsWith('data: ')).slice(6));
    assert.equal(message.id, 1);
    assert.match(message.result.content[0].text, /Built$/);
  }, undefined, { broker: { keepaliveMs: 10 }, run: () => new Promise(resolve => { finish = resolve; }) });
  // Clients that accept only JSON still get a plain JSON answer.
  await withBroker(['plain'], async ({ url }) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'grok', task: 'x' } } }) });
    assert.match((await res.json()).result.content[0].text, /plain$/);
  });
});

test('unattended parent runs preserve their provider-auth boundary in delegated work', async () => {
  await withBroker(['done'], async ({ spawn, seen }) => {
    await spawn({ provider: 'grok', task: 'Work' });
    assert.equal(seen[0].unattended, true);
  }, undefined, { open: { unattended: true } });
});

test('each subagent attempt gets the long subagent timeout and routes permission requests to the user', async () => {
  const requested = [], cancelled = [];
  const approvals = { request: async (agent, request) => { requested.push({ agent: { ...agent }, request }); return 'allow'; }, cancel: agent => cancelled.push(agent.phase) };
  await withBroker([], async ({ spawn, seen }) => {
    assert.match((await spawn({ provider: 'gemini', task: 'Find the docs' })).content[0].text, /approved: allow/);
    assert.equal(seen[0].timeoutMs, 12 * 60000);
    assert.equal(requested.length, 1);
    assert.equal(requested[0].agent.phase, 'subagent');
    assert.equal(requested[0].agent.runtimeName, 'Gemini');
    assert.equal(requested[0].request.title, 'Run search_web?');
    assert.deepEqual(cancelled, ['subagent']);
  }, undefined, { open: { approvals, webSearch: true }, run: async options => ({ content: `approved: ${await options.onApproval({ title: 'Run search_web?', kind: 'search', options: [] })}`, model: options.runtime.model }) });
});

test('Gemini subagents with web search show approval cards in the conversation', async () => {
  let approvalId, base;
  const runtimes = [runtime('claude'), runtime('antigravity')];
  const store = { data: seededData(), save() {} };
  const server = createApp({ store, env: {}, detectRuntimesImpl: async () => ({ runtimes }),
    antigravityImpl: { close() {}, catalog: async () => ({ models: [{ id: 'gemini-3.1-pro' }] }), status: async () => ({ phase: 'idle' }) },
    discoverChatModelsImpl: async () => ({}), providerHubImpl: { listModels: async () => [], async reset() {}, async close() {} },
    runLocalAgentImpl: async options => {
      if (options.runtime.id === 'antigravity') {
        const choice = await options.onApproval({ title: 'Run search_web?', kind: 'search', detail: 'convoke', options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }] });
        return { content: `choice ${choice}`, runtimeId: 'antigravity', runtimeName: 'Antigravity' };
      }
      // Answer the subagent's approval card the way the chat UI does.
      const watcher = (async () => {
        for (let i = 0; i < 200 && !approvalId; i++) {
          await new Promise(resolve => setTimeout(resolve, 10));
          const state = await (await fetch(base + '/api/state')).json();
          const agent = state.operations[0]?.agents.find(item => item.phase === 'subagent');
          if (agent?.approvals?.length) {
            approvalId = agent.approvals[0].id;
            assert.equal((await fetch(`${base}/api/conversations/test-chat/approvals/${approvalId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ optionId: 'yes' }) })).status, 200);
          }
        }
      })();
      const result = await (await post(options.subagents.url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'gemini', task: 'Look it up' } } })).json();
      await watcher;
      return { content: result.result.content[0].text, runtimeId: 'claude', runtimeName: 'Claude' };
    } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(base + '/api/conversations/test-chat/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Research', mode: 'ask', runtimeId: 'claude', model: 'fable', webSearch: true }) });
    assert.equal(res.status, 200);
    assert.ok(approvalId);
    assert.match(store.data.messages.at(-1).body, /choice yes$/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('subagentBroker filters discovered models by runtime allowedModels', async () => {
  const calls = [];
  const runtimes = [
    runtime('claude'),
    runtime('cursor-agent', { allowedModels: ['grok-4.6-high'] }),
  ];
  const store = { data: seededData(), save() {} };
  const server = createApp({
    store,
    env: {},
    detectRuntimesImpl: async () => ({ runtimes }),
    discoverChatModelsImpl: async () => ({ 'cursor-agent': [{ id: 'grok-4.7-xhigh' }, { id: 'grok-4.6-high' }] }),
    providerHubImpl: { listModels: async () => [{ id: 'grok-4.7-xhigh' }, { id: 'grok-4.6-high' }], async reset() {}, async close() {} },
    runLocalAgentImpl: async options => {
      calls.push(options);
      if (options.runtime.id === 'claude') {
        const res = await (await post(options.subagents.url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { provider: 'grok', task: 'Say hi' } } })).json();
        return { content: res.result.content[0].text, runtimeId: 'claude', runtimeName: 'Claude' };
      }
      return { content: 'hi', model: options.runtime.model, runtimeId: 'cursor-agent', runtimeName: 'Cursor' };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(base + '/api/conversations/test-chat/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Delegate', mode: 'ask', runtimeId: 'claude', model: 'opus' }) });
    assert.equal(res.status, 200);
    const cursorCall = calls.find(c => c.runtime.id === 'cursor-agent');
    assert.equal(cursorCall.runtime.model, 'grok-4.6-high');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
