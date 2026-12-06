import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  canApproveOpenCodeAction,
  createOpenCodeProvider,
  openCodePermissionPrompt,
  openCodePermissions,
} from '../src/native-opencode.js';
import { formatOpenCodeModelId, openCodeModelRef } from '../src/opencode.js';
import { providerCapabilities } from '../src/provider-capabilities.js';
import { createProviderHub } from '../src/provider-hub.js';
import { detectRuntimes, RUNTIMES, validateRuntimeSettings } from '../src/runtimes.js';
import { seededData } from './fixtures.js';

function fakeOpenCodeProcess(url = 'http://127.0.0.1:41234', password = 'secret-test-password') {
  const child = new EventEmitter();
  child.pid = 0;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    if (child.killed) return;
    child.killed = true;
    queueMicrotask(() => child.emit('close', 0));
  };
  queueMicrotask(() => {
    child.stdout.write(`server listening on ${url}\nserver password ${password}\n`);
  });
  return child;
}

function sseResponse(events, { onPull } = {}) {
  const encoder = new TextEncoder();
  const queue = [...events];
  let waiting = null;
  let closed = false;
  const push = event => {
    if (closed) return;
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(event);
    } else queue.push(event);
  };
  const end = () => {
    closed = true;
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(null);
    }
  };
  const body = new ReadableStream({
    async pull(controller) {
      if (onPull) onPull();
      const next = queue.length ? queue.shift() : closed ? null : await new Promise(resolve => { waiting = resolve; });
      if (next === null) { controller.close(); return; }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(next)}\n\n`));
    },
    cancel() { closed = true; },
  });
  return {
    response: { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/event-stream' }), body },
    push,
    end,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    async text() { return body === null ? '' : JSON.stringify(body); },
  };
}

test('OpenCode model refs and permission rules enforce each Convoke project access level', () => {
  assert.deepEqual(openCodeModelRef('opencode-go', ''), { providerID: 'opencode-go', id: 'kimi-k3.1-pro' });
  assert.deepEqual(openCodeModelRef('opencode-zen', 'opencode/muse-wonder-1.0'), { providerID: 'opencode', id: 'muse-wonder-1.0' });
  assert.deepEqual(openCodeModelRef('openrouter', 'stepfun/step-5'), { providerID: 'openrouter', id: 'stepfun/step-5' });
  assert.equal(formatOpenCodeModelId({ providerID: 'openrouter', id: 'stepfun/step-5' }), 'openrouter/stepfun/step-5');

  const ruleMap = rules => Object.fromEntries(rules.map(rule => [rule.action, rule.effect]));
  assert.deepEqual(ruleMap(openCodePermissions()), { '*': 'deny' });
  assert.deepEqual(ruleMap(openCodePermissions({ webSearch: true })), { '*': 'deny', websearch: 'allow', webfetch: 'allow' });
  assert.deepEqual(ruleMap(openCodePermissions({ project: { path: '/repo', access: 'read' } })), {
    '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', external_directory: 'deny',
  });
  assert.deepEqual(ruleMap(openCodePermissions({ project: { path: '/repo', access: 'ask' } })), {
    '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', edit: 'ask', shell: 'ask', external_directory: 'deny',
  });
  assert.deepEqual(ruleMap(openCodePermissions({ project: { path: '/repo', access: 'auto' } })), {
    '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', edit: 'allow', shell: 'ask', external_directory: 'deny',
  });
  assert.deepEqual(ruleMap(openCodePermissions({ project: { path: '/repo', access: 'approve-all' }, webSearch: true })), {
    '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', edit: 'allow', shell: 'allow', external_directory: 'deny', websearch: 'allow', webfetch: 'allow',
  });

  assert.equal(canApproveOpenCodeAction('edit', { project: { access: 'ask' } }), true);
  assert.equal(canApproveOpenCodeAction('shell', { project: { access: 'auto' } }), true);
  assert.equal(canApproveOpenCodeAction('edit', { project: { access: 'auto' } }), false);
  assert.equal(canApproveOpenCodeAction('external_directory', { project: { access: 'ask' } }), false);
  assert.equal(canApproveOpenCodeAction('shell', { project: { access: 'read' } }), false);
  assert.deepEqual(openCodePermissionPrompt({ action: 'shell', resources: ['npm test'], metadata: { command: 'npm test' } }), { title: 'Run command', detail: 'npm test' });
});

test('OpenCode providers support native server mode by default and keep CLI compatibility chat-only', async () => {
  for (const id of ['opencode-go', 'opencode-zen', 'openrouter']) {
    const nativeCaps = providerCapabilities({ id, transport: 'native' });
    assert.equal(nativeCaps.transport, 'opencode-server');
    assert.equal(nativeCaps.projectRead, true);
    assert.equal(nativeCaps.projectEdit, true);
    assert.equal(nativeCaps.persistentSessions, true);
    assert.equal(nativeCaps.interactiveApprovals, true);
    assert.equal(nativeCaps.webSearch, true);

    const cliCaps = providerCapabilities({ id, transport: 'cli' });
    assert.equal(cliCaps.transport, 'cli');
    assert.equal(cliCaps.projectRead, false);
    assert.equal(cliCaps.projectEdit, false);
    assert.equal(cliCaps.persistentSessions, false);
    assert.equal(cliCaps.webSearch, false);
  }

  const all = RUNTIMES.map(item => ({ id: item.id, enabled: true, executablePath: '', transport: item.id === 'opencode-go' ? 'native' : item.id === 'openrouter' ? 'cli' : undefined }));
  const settings = validateRuntimeSettings(all);
  assert.equal(settings['opencode-go'].transport, 'native');
  assert.equal(settings.openrouter.transport, 'cli');

  const detected = await detectRuntimes({ env: {}, settings: { 'opencode-go': { enabled: true, executablePath: process.execPath } } });
  const go = detected.runtimes.find(item => item.id === 'opencode-go');
  assert.equal(go.transport, 'native');
  assert.equal(go.capabilities.projectRead, true);
});

test('native OpenCode provider runs project turns with streaming activity, approvals, files, and session resume', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-native-opencode-'));
  const imagePath = path.join(dir, 'shot.png');
  await writeFile(imagePath, Buffer.from([137, 80, 78, 71]));

  let spawns = 0;
  let sse;
  const requests = [];
  const approvals = [];
  const provider = createOpenCodeProvider({
    spawnImpl: () => { spawns += 1; return fakeOpenCodeProcess(); },
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : null;
      requests.push({ method: init.method || 'GET', path: parsed.pathname, query: parsed.search, body, auth: init.headers?.Authorization });
      assert.equal(init.headers?.Authorization, 'Basic ' + Buffer.from('opencode:secret-test-password').toString('base64'));

      if (parsed.pathname === '/api/model') {
        return jsonResponse({ data: [
          { id: 'kimi-k3.1-pro', providerID: 'opencode-go', name: 'Kimi K3.1 Pro', enabled: true, limit: { context: 128000 } },
          { id: 'muse-spark-1.3', providerID: 'opencode', name: 'Muse Spark 1.3', enabled: true, limit: { context: 64000 } },
        ] });
      }
      if (parsed.pathname === '/api/session' && init.method === 'POST') {
        return jsonResponse({ data: { id: 'ses_proj_1', agent: body.agent, model: body.model, location: body.location } });
      }
      if (parsed.pathname === '/api/session/ses_proj_1' && (!init.method || init.method === 'GET')) {
        return jsonResponse({ data: { id: 'ses_proj_1' } });
      }
      if (parsed.pathname === '/api/session/ses_proj_1/model' && init.method === 'POST') {
        return jsonResponse(null, 204);
      }
      if (parsed.pathname === '/api/experimental/session/ses_proj_1/instructions/entries/convoke' && init.method === 'PUT') {
        return jsonResponse(null, 204);
      }
      if (parsed.pathname === '/api/event') {
        sse = sseResponse([{ type: 'server.connected', data: { stream: 's1' } }]);
        return sse.response;
      }
      if (parsed.pathname === '/api/session/ses_proj_1/prompt' && init.method === 'POST') {
        queueMicrotask(() => {
          sse.push({ type: 'session.step.started', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', agent: 'build', model: { providerID: 'opencode-go', id: 'kimi-k3.1-pro' }, started: 1 } });
          sse.push({ type: 'session.reasoning.delta', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', ordinal: 0, delta: 'Checking files...' } });
          sse.push({ type: 'session.reasoning.ended', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', ordinal: 0, text: 'Checking files...' } });
          sse.push({ type: 'session.text.delta', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', ordinal: 1, delta: 'Inspecting project.' } });
          sse.push({ type: 'session.text.ended', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', ordinal: 1, text: 'Inspecting project.' } });
          sse.push({ type: 'session.tool.input.started', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', id: 'tool_edit', name: 'edit' } });
          sse.push({ type: 'session.tool.called', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', id: 'tool_edit', input: { filePath: path.join(dir, 'src/index.js') }, executed: true } });
          sse.push({ type: 'session.tool.success', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_1', id: 'tool_edit', content: [{ type: 'text', text: 'Updated' }], executed: true } });
          // Disallowed external_directory request must be auto-rejected without prompting the user.
          sse.push({ type: 'permission.asked', data: { id: 'perm_ext', sessionID: 'ses_proj_1', action: 'external_directory', resources: ['/etc/hosts'] } });
          // Allowed shell prompt in auto mode should reach onApproval and resolve once.
          sse.push({ type: 'permission.asked', data: { id: 'perm_sh', sessionID: 'ses_proj_1', action: 'shell', resources: ['npm test'], metadata: { command: 'npm test' } } });
          // Unexpected form should be auto-cancelled.
          sse.push({ type: 'form.created', data: { form: { id: 'form_1', sessionID: 'ses_proj_1' } } });
        });
        return jsonResponse({ data: { id: 'inbox_1' } });
      }
      if (parsed.pathname === '/api/session/ses_proj_1/permission/perm_sh/reply' && init.method === 'POST') {
        queueMicrotask(() => {
          sse.push({ type: 'session.tool.input.started', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', id: 'tool_sh', name: 'shell' } });
          sse.push({ type: 'session.tool.called', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', id: 'tool_sh', input: { command: 'npm test' }, executed: true } });
          sse.push({ type: 'session.tool.success', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', id: 'tool_sh', content: [{ type: 'text', text: 'All tests passed' }], executed: true } });
          sse.push({ type: 'session.text.delta', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', ordinal: 0, delta: 'Done! ' } });
          sse.push({ type: 'session.text.delta', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', ordinal: 0, delta: 'Tests pass.' } });
          sse.push({ type: 'session.text.ended', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', ordinal: 0, text: 'Done! Tests pass.' } });
          sse.push({ type: 'session.step.ended', data: { sessionID: 'ses_proj_1', assistantMessageID: 'msg_2', finish: 'stop', cost: 0.012, tokens: { input: 100, output: 25, reasoning: 10, cache: { read: 20, write: 5 } }, files: ['src/index.js'] } });
          sse.push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_proj_1' } });
          sse.end();
        });
        return jsonResponse(null, 204);
      }
      if (parsed.pathname.includes('/permission/') || parsed.pathname.includes('/form/') || parsed.pathname === '/api/session/ses_proj_1') {
        return jsonResponse(null, 204);
      }
      throw new Error(`Unexpected request: ${init.method || 'GET'} ${parsed.pathname}`);
    },
  });

  try {
    const models = await provider.listModels({ runtime: { id: 'opencode-go', executablePath: process.execPath }, env: {} });
    assert.deepEqual(models, [{ id: 'opencode-go/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', contextWindow: 128000 }]);

    const result = await provider.sendTurn({
      runtime: { id: 'opencode-go', name: 'OpenCode Go', executablePath: process.execPath, model: '', webSearch: false },
      cwd: dir,
      project: { path: dir, access: 'auto' },
      persistent: true,
      systemPrompt: 'Follow project rules.',
      prompt: 'Fix bug and run tests',
      images: [{ name: 'shot.png', type: 'image/png', path: imagePath }],
      env: {},
      onApproval: async request => { approvals.push(request); return 'allow'; },
    });

    assert.equal(spawns, 1, 'server is reused across listModels and sendTurn');
    assert.equal(result.content, 'Done! Tests pass.');
    assert.equal(result.model, 'opencode-go/kimi-k3.1-pro');
    assert.equal(result.sessionId, 'ses_proj_1');
    assert.deepEqual(result.usage, { input_tokens: 100, output_tokens: 25, reasoning_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 5 });
    assert.equal(result.costUsd, 0.012);
    assert.deepEqual(result.activity.changedFiles, ['src/index.js']);
    assert.ok(result.activity.entries.some(entry => entry.kind === 'thinking' && entry.text === 'Checking files...'));
    assert.ok(result.activity.entries.some(entry => entry.kind === 'step' && entry.action === 'edit' && entry.status === 'done'));
    assert.ok(result.activity.entries.some(entry => entry.kind === 'step' && entry.action === 'command' && entry.output === 'All tests passed'));

    // Only the shell request reached the user; external_directory was rejected automatically.
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].title, 'Run command');
    assert.equal(approvals[0].detail, 'npm test');
    const extReply = requests.find(req => req.path === '/api/session/ses_proj_1/permission/perm_ext/reply');
    assert.equal(extReply.body.decision, 'reject');
    const shReply = requests.find(req => req.path === '/api/session/ses_proj_1/permission/perm_sh/reply');
    assert.equal(shReply.body.decision, 'once');
    assert.ok(requests.some(req => req.method === 'DELETE' && req.path === '/api/session/ses_proj_1/form/form_1'));

    const promptReq = requests.find(req => req.path === '/api/session/ses_proj_1/prompt');
    assert.equal(promptReq.body.files.length, 1);
    assert.match(promptReq.body.files[0].uri, /^data:image\/png;base64,/);

    // Resuming the session checks GET /api/session/:id and updates model without creating a new session.
    const resumed = await provider.sendTurn({
      runtime: { id: 'opencode-go', name: 'OpenCode Go', executablePath: process.execPath, model: 'opencode-go/qwen4-max' },
      cwd: dir,
      project: { path: dir, access: 'auto' },
      sessionId: 'ses_proj_1',
      persistent: true,
      systemPrompt: 'Follow project rules.',
      prompt: 'Now check docs',
      env: {},
      onApproval: async () => 'allow',
    });
    assert.equal(resumed.sessionId, 'ses_proj_1');
    assert.equal(requests.filter(req => req.method === 'POST' && req.path === '/api/session').length, 1);
    assert.ok(requests.some(req => req.method === 'POST' && req.path === '/api/session/ses_proj_1/model' && req.body.model.id === 'qwen4-max'));
  } finally {
    await provider.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('native OpenCode interrupts on abort and deletes ephemeral sessions', async () => {
  const requests = [];
  let sse;
  const provider = createOpenCodeProvider({
    spawnImpl: () => fakeOpenCodeProcess(),
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(url);
      requests.push({ method: init.method || 'GET', path: parsed.pathname });
      if (parsed.pathname === '/api/session' && init.method === 'POST') return jsonResponse({ data: { id: 'ses_temp' } });
      if (parsed.pathname === '/api/event') {
        sse = sseResponse([{ type: 'server.connected', data: { stream: 's1' } }]);
        init.signal?.addEventListener('abort', () => sse.end(), { once: true });
        return sse.response;
      }
      if (parsed.pathname === '/api/session/ses_temp/prompt') return jsonResponse({ data: { id: 'in_1' } });
      return jsonResponse(null, 204);
    },
  });
  const controller = new AbortController();
  try {
    const turn = provider.sendTurn({
      runtime: { id: 'openrouter', name: 'OpenRouter', executablePath: process.execPath },
      cwd: os.tmpdir(),
      persistent: false,
      prompt: 'Long task',
      signal: controller.signal,
      env: {},
    });
    await new Promise(resolve => setTimeout(resolve, 25));
    controller.abort();
    await assert.rejects(turn, /Stopped/);
    assert.ok(requests.some(req => req.method === 'POST' && req.path === '/api/session/ses_temp/interrupt'));
    assert.ok(requests.some(req => req.method === 'DELETE' && req.path === '/api/session/ses_temp'));
  } finally {
    await provider.close();
  }
});

test('provider hub routes native OpenCode in projects and rejects OpenCode CLI compatibility in projects', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-opencode-hub-'));
  const store = { data: seededData(), save() {} };
  const calls = [];
  const adapter = {
    async sendTurn(options) { calls.push(options); return { content: 'Native answer', sessionId: options.sessionId || 'ses_1' }; },
    async close() {},
  };
  const hub = createProviderHub({
    store,
    root,
    env: {},
    legacyRunner: { async run() { return { content: 'CLI answer' }; }, cancelAll() {} },
    antigravity: { close() {} },
    adapters: { 'opencode-go': adapter },
  });
  const messages = [{ role: 'system', content: 'System' }, { role: 'user', content: 'Inspect repo' }];
  try {
    await assert.rejects(
      hub.run({ runtime: { id: 'opencode-go', name: 'OpenCode Go', executablePath: process.execPath, enabled: true, transport: 'cli' }, project: { path: root, access: 'auto' }, messages }),
      /project access/,
    );
    const first = { id: 't1', body: 'Inspect repo', senderId: 'you', kind: 'message', conversationId: 'test-chat' };
    const result = await hub.run({
      runtime: { id: 'opencode-go', name: 'OpenCode Go', executablePath: process.execPath, enabled: true, transport: 'native' },
      conversationId: 'test-chat',
      turnId: 't1',
      persistent: true,
      history: [first],
      project: { path: root, access: 'auto' },
      messages,
    });
    assert.equal(result.content, 'Native answer');
    assert.equal(result.sessionMode, 'started');
    assert.equal(calls[0].cwd, root);
    assert.deepEqual(calls[0].project, { path: root, access: 'auto' });
  } finally {
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
});
