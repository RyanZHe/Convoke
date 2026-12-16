import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, realpath, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ACP_TIMEOUT, openAcp } from '../src/acp.js';
import { createAntigravity, accountModels, parseAuthorizationUrl, runtimeEnvironment, applyCliSettings, loginUrl } from '../src/antigravity.js';
import { installAntigravity, installedAntigravity, acpFilename, harnessFilename, nativeFilename, antigravitySignInVersion } from '../src/antigravity-install.js';
import { detectRuntimes } from '../src/runtimes.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';
import { Store } from '../src/core.js';

const session = { sessionId: 'session', configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-default', options: [{ group: 'Google', options: [{ value: 'gemini-default', name: 'Gemini default' }, { value: 'gemini-choice', name: 'Gemini choice' }] }] }] };
const googleUrl = 'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=state123&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2F';
async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-antigravity-test-'));
  try {
    const executablePath = path.join(root, acpFilename());
    await writeFile(executablePath, 'fixture'); await writeFile(path.join(root, harnessFilename()), 'fixture');
    await run({ root, runtime: { id: 'antigravity', name: 'Antigravity', enabled: true, executablePath } });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('Antigravity models come from account options and legacy ACP model lists', () => {
  assert.deepEqual(accountModels(session).models.map(model => model.id), ['gemini-default', 'gemini-choice']);
  assert.equal(accountModels(session).currentModel, 'gemini-default');
  assert.deepEqual(accountModels({ models: { currentModelId: 'legacy', availableModels: [{ modelId: 'legacy', name: 'Legacy' }] } }), { currentModel: 'legacy', models: [{ id: 'legacy', label: 'Legacy' }] });
});

test('Google auth URLs require the expected host, state, and loopback redirect', () => {
  assert.equal(parseAuthorizationUrl(googleUrl).redirectUri, 'http://127.0.0.1:54321/');
  for (const invalid of [googleUrl.replace('accounts.google.com', 'evil.example'), googleUrl.replace('54321', '80'), googleUrl + '&state=other', googleUrl.replace('state=state123', 'state='), googleUrl.replace('127.0.0.1', 'localhost')]) assert.throws(() => parseAuthorizationUrl(invalid), /Invalid Google/);
});

test('native Google code sign-in accepts only the Antigravity OAuth redirect', () => {
  const codeUrl = googleUrl.replace('/o/oauth2/v2/auth', '/o/oauth2/auth').replace(/redirect_uri=.*/, 'redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback');
  assert.equal(parseAuthorizationUrl(codeUrl, true).redirectUri, 'https://antigravity.google/oauth-callback');
  assert.throws(() => parseAuthorizationUrl(codeUrl), /Invalid Google/);
  assert.throws(() => parseAuthorizationUrl(codeUrl.replace('antigravity.google', 'example.com'), true), /Invalid Google/);
});

test('native sign-in links are read from runtime output', () => {
  assert.equal(loginUrl(`  ${googleUrl}  `), googleUrl);
  assert.equal(loginUrl('Visit https://accounts.google.com/o/oauth2/v2/auth to sign in'), null);
});

test('the runtime gets only the selected method credentials and no undocumented overrides', () => {
  const ambient = { GEMINI_API_KEY: 'ambient-key', google_api_key: 'other-key', GEMINI_HOME: 'cli-home', GOOGLE_APPLICATION_CREDENTIALS: 'adc.json', AGY_ADC_AUTH: 'true', ANTIGRAVITY_HARNESS_PATH: 'wrong', ELECTRON_RUN_AS_NODE: '1', PATH: process.env.PATH };
  const env = runtimeEnvironment({ method: 'oauth-personal' }, ambient);
  assert.equal(env.GEMINI_API_KEY, undefined); assert.equal(env.google_api_key, undefined); assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, undefined); assert.equal(env.AGY_ADC_AUTH, undefined);
  // The CLI's own home is respected, so Convoke and a terminal `agy` share settings and sign-in.
  assert.equal(env.GEMINI_HOME, 'cli-home');
  for (const key of ['AGY_ACP_FORCE_FILE_STORAGE', 'BROWSER', 'ELECTRON_RUN_AS_NODE', 'SSH_CONNECTION']) assert.equal(env[key], undefined);
  assert.equal(runtimeEnvironment({ method: 'gemini-api-key', apiKey: 'key' }, ambient).GEMINI_API_KEY, 'key');
  const platform = runtimeEnvironment({ method: 'agent-platform', project: 'proj', location: 'us-central1', apiKey: 'ignored' }, ambient);
  assert.deepEqual([platform.GOOGLE_CLOUD_PROJECT, platform.GOOGLE_CLOUD_LOCATION, platform.GOOGLE_APPLICATION_CREDENTIALS, platform.GOOGLE_API_KEY], ['proj', 'us-central1', 'adc.json', undefined]);
  assert.throws(() => runtimeEnvironment({ method: 'agent-platform', apiKey: 'key' }, ambient), /project and location/);
});

test('sign-in methods update only their documented CLI settings and keep the rest', async () => fixture(async ({ root }) => {
  const file = path.join(root, 'cli', 'settings.json');
  await applyCliSettings(file, { method: 'oauth-personal' });
  await assert.rejects(access(file));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ model: 'mine', gcp: { project: 'old', extra: 1 } }));
  await applyCliSettings(file, { method: 'gemini-api-key' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { model: 'mine', gcp: { project: 'old', extra: 1 }, modelProvider: 'gemini' });
  await applyCliSettings(file, { method: 'oauth-business', project: 'proj', location: 'global' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { model: 'mine', gcp: { project: 'proj', extra: 1, location: 'global' } });
  await writeFile(file, '{ broken');
  await assert.rejects(applyCliSettings(file, { method: 'gemini-api-key' }), /Could not read/);
  assert.equal(await readFile(file, 'utf8'), '{ broken');
}));

test('ACP streams fragmented JSON-RPC, denies file requests, and cancels process trees', async () => fixture(async ({ root }) => {
  const file = path.join(root, 'peer.cjs');
  await writeFile(file, `const rl = require('node:readline').createInterface({input:process.stdin});
    const emit = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value})+'\\n');
    let prompt;
    rl.on('line', line => { const m = JSON.parse(line);
      if (m.method === 'initialize') { const s=JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:2,agentInfo:{name:'antigravity-acp'}}})+'\\n'; process.stdout.write(s.slice(0,13)); setTimeout(()=>process.stdout.write(s.slice(13)),5); }
      else if (m.method === 'session/prompt') { prompt=m; emit({id:90,method:'session/request_permission',params:{toolCall:{kind:'execute',title:'run_command'},options:[{kind:'allow_once',optionId:'allow'}]}}); }
      else if (m.id===90) { emit({id:91,method:'fs/read_text_file',params:{path:'private'}}); }
      else if (m.id===91) { emit({method:'session/update',params:{sessionId:'session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify({permission:'denied',fileError:m.error.code})}}}}); emit({id:prompt.id,result:{stopReason:'end_turn'}}); }
    });`);
  const updates = [];
  const rpc = openAcp({ executablePath: process.execPath, cwd: root, env: process.env, timeoutMs: 2000, spawnImpl: (fileName, args, options) => spawn(process.execPath, [file], options), onUpdate: value => updates.push(value) });
  try {
    assert.equal((await rpc.request('initialize')).protocolVersion, 2);
    assert.equal((await rpc.request('session/prompt', {})).stopReason, 'end_turn');
    assert.equal(JSON.parse(updates[0].update.content.text).fileError, -32601);
  } finally { await rpc.close(); }
  const controller = new AbortController();
  const cancelled = openAcp({ executablePath: process.execPath, cwd: root, env: process.env, signal: controller.signal, spawnImpl: (fileName, args, options) => spawn(process.execPath, [file], options) });
  const pending = cancelled.request('never-replies'); controller.abort();
  await assert.rejects(pending, /cancelled/); await cancelled.close();
}));

test('ACP authentication, account models, per-turn selection, streaming and cleanup use one connection', async () => fixture(async ({ root, runtime }) => {
  const calls = [], launches = [];
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), env: { GEMINI_API_KEY: 'ignored' }, openAcpImpl: input => {
    launches.push(input);
    return { async request(method, params) {
      calls.push({ method, params });
      if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
      if (method === 'session/new') return session;
      if (method === 'session/prompt') {
        input.onUpdate({ sessionId: 'different', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ignore' } } });
        for (const [kind, text] of [['agent_thought_chunk', 'Thinking'], ['agent_message_chunk', 'Hello '], ['agent_message_chunk', 'world']]) input.onUpdate({ sessionId: 'session', update: { sessionUpdate: kind, content: { type: 'text', text } } });
        return { stopReason: 'end_turn' };
      }
      return {};
    }, async close() {} };
  } });
  try {
    const result = await service.run({ runtime: { ...runtime, model: 'gemini-choice' }, messages: [{ role: 'user', content: 'Hi $(whoami) & %PATH%' }] });
    assert.equal(result.content, 'Hello world'); assert.equal(result.model, 'gemini-choice');
    assert.equal(result.activity.entries[0].kind, 'thinking');
    assert.deepEqual(calls.map(call => call.method), ['initialize', 'authenticate', 'session/new', 'session/set_config_option', 'session/prompt']);
    assert.equal(calls[1].params.methodId, 'oauth-personal');
    assert.deepEqual(calls[2].params.mcpServers, []);
    assert.ok(calls[2].params._meta.antigravity.disabledTools.includes('run_command'));
    assert.ok(calls[4].params.prompt[0].text.includes('$(whoami)'));
    assert.equal(launches[0].env.GEMINI_API_KEY, undefined);
    await assert.rejects(access(launches[0].cwd));
    await assert.rejects(service.run({ runtime: { ...runtime, model: 'missing' }, messages: [] }), /not available/);
    assert.ok(!calls.some(call => call.method === 'session/set_model'));
  } finally { await service.close(); }
}));

test('Antigravity ACP connects to a temporary read-only project MCP server', async () => fixture(async ({ root, runtime }) => {
  let endpoint;
  const rpc = async (method, params) => (await fetch(endpoint, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  await writeFile(path.join(root, 'sample.txt'), 'project file');
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), env: {}, openAcpImpl: input => ({ async request(method, params) {
    if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
    if (method === 'session/new') {
      const [server] = params.mcpServers;
      endpoint = server.url;
      assert.notEqual(params.cwd, root);
      const decision = await input.onPermission({ toolCall: { title: `Run mcp_${server.name}_project_read`, kind: 'other' }, options: [{ optionId: 'once', kind: 'allow_once' }] });
      assert.equal(decision.outcome.optionId, 'once');
      assert.deepEqual((await rpc('tools/list')).result.tools.map(tool => tool.name), ['project_list', 'project_read']);
      return session;
    }
    if (method === 'session/prompt') {
      assert.equal((await rpc('tools/call', { name: 'project_read', arguments: { path: 'sample.txt' } })).result.content[0].text, 'project file');
      assert.equal((await rpc('tools/call', { name: 'project_edit', arguments: {} })).error.code, -32602);
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Read.' } } });
      return { stopReason: 'end_turn' };
    }
    return {};
  }, async close() {} }) });
  try {
    const result = await service.run({ runtime, project: { path: await realpath(root), access: 'read' }, messages: [{ role: 'user', content: 'Read the file' }] });
    assert.equal(result.content, 'Read.');
    await assert.rejects(fetch(endpoint));
  } finally { await service.close(); }
}));

test('Google sign-in remains pending until account access is verified and validates remote callbacks', async () => fixture(async ({ root, runtime }) => {
  let authorize, finishSession, fetched;
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), fetchImpl: async url => { fetched = url; return new Response('ok'); }, openAcpImpl: input => ({
    async request(method) {
      if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
      if (method === 'authenticate') { input.onAuthorizationUrl(googleUrl); await new Promise(resolve => { authorize = resolve; }); }
      if (method === 'session/new') return new Promise(resolve => { finishSession = () => resolve(session); });
      return {};
    }, async close() {},
  }) });
  try {
    service.connect(runtime);
    for (let i = 0; !authorize && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await service.status()).phase, 'waiting');
    await assert.rejects(service.callback('http://127.0.0.1:54322/?state=state123&code=secret'), /does not match/);
    await assert.rejects(service.callback('http://127.0.0.1:54321/?state=wrong&code=secret'), /does not match/);
    await service.callback('http://127.0.0.1:54321/?state=state123&code=secret');
    assert.ok(fetched.startsWith('http://127.0.0.1:54321/'));
    authorize();
    for (let i = 0; !finishSession && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.notEqual((await service.status()).phase, 'ready');
    finishSession();
    for (let i = 0; (await service.status()).phase !== 'ready' && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    const status = await service.status(); assert.equal(status.phase, 'ready'); assert.equal(status.authorizationUrl, null); assert.equal(status.models.length, 2);
    // Each verified sign-in and sign-out records a new Convoke marker instead of exposing the runtime's token.
    let signedIn;
    for (let i = 0; !(signedIn = await antigravitySignInVersion(root)) && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(signedIn);
    await service.logout(runtime);
    const signedOut = await antigravitySignInVersion(root);
    assert.ok(signedOut); assert.notEqual(signedOut, signedIn);
  } finally { await service.close(); }
}));

test('Antigravity API keys stay outside conversation data and public status', async () => fixture(async ({ root }) => {
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json') });
  await service.configure({ method: 'gemini-api-key', apiKey: 'private-api-key' });
  assert.equal((await service.status()).auth.hasApiKey, true);
  assert.ok(!JSON.stringify(await service.status()).includes('private-api-key'));
  // Configuration uses a single authoritative selected auth method.
  assert.equal(runtimeEnvironment(JSON.parse(await readFile(path.join(root, 'auth.json'))), {}).GEMINI_API_KEY, 'private-api-key');
  assert.equal(JSON.parse(await readFile(path.join(root, 'cli-settings.json'), 'utf8')).modelProvider, 'gemini');
  await assert.rejects(service.configure({ method: 'agent-platform', apiKey: 'key' }), /project and location/);
  await service.close();
}));

test('managed installation verifies the Google CLI checksum and replaces the legacy marker', async () => fixture(async ({ root }) => {
  const binary = Buffer.from('runtime-fixture');
  const legacy = path.join(root, 'runtime', 'legacy');
  await mkdir(legacy, { recursive: true });
  await writeFile(path.join(legacy, acpFilename()), binary);
  await writeFile(path.join(legacy, harnessFilename()), binary);
  await writeFile(path.join(root, 'installed.json'), JSON.stringify({ directory: 'legacy', version: '1.4.5' }));
  let bad = true;
  const fetchImpl = async url => String(url).includes('/manifests/') ? Response.json({
    version: '1.5.14',
    url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/test',
    sha512: bad ? '0'.repeat(128) : createHash('sha512').update(binary).digest('hex'),
  }) : new Response(binary);
  await assert.rejects(installAntigravity(root, { fetchImpl }), /checksum/);
  assert.equal((await installedAntigravity(root)).executablePath, path.join(legacy, acpFilename()));
  bad = false;
  const installed = await installAntigravity(root, { fetchImpl });
  assert.deepEqual(await installedAntigravity(root), installed);
  assert.equal(path.basename(installed.executablePath), nativeFilename());
  assert.deepEqual(await readFile(installed.executablePath), binary);
  const detection = await detectRuntimes({ env: { CONVOKE_ANTIGRAVITY_HOME: root }, home: root });
  assert.equal(detection.runtimes.find(runtime => runtime.id === 'antigravity').executablePath, (await installedAntigravity(root)).executablePath);
  assert.equal(detection.runtimes.find(runtime => runtime.id === 'antigravity-desktop').kind, 'desktop');
}));

test('native ACP advertises and selects Claude and Orchestrator account models', async () => fixture(async ({ root, runtime }) => {
  const models = [{ value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' }];
  const selected = [];
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), openAcpImpl: input => {
    assert.equal(input.args[0], 'acp');
    assert.deepEqual(input.args, ['acp', '--sandbox']);
    assert.equal(input.env.ANTIGRAVITY_HARNESS_PATH, undefined);
    assert.equal(input.env.SSH_CONNECTION, undefined);
    return { async request(method, params) {
      if (method === 'initialize') {
        assert.equal(params.protocolVersion, 1);
        return { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' } };
      }
      if (method === 'session/new') return { sessionId: 'session', configOptions: [{ id: 'model', currentValue: models[0].value, options: models }] };
      if (method === 'session/set_config_option') selected.push(params.value);
      if (method === 'session/prompt') {
        input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ready' } } });
        return { stopReason: 'end_turn' };
      }
      return {};
    }, async close() {} };
  } });
  const native = { ...runtime, executablePath: path.join(root, nativeFilename()) };
  try {
    assert.deepEqual((await service.catalog(native)).models.map(model => model.id), models.map(model => model.value));
    await service.run({ runtime: { ...native, model: models[1].value }, messages: [{ role: 'user', content: 'Ready?' }] });
    assert.deepEqual(selected, [models[1].value]);
  } finally { await service.close(); }
}));

test('Antigravity setup endpoints use the provider service and protect public status', async () => {
  const calls = [];
  const provider = { status: async () => ({ phase: 'ready', auth: { method: 'oauth-personal', hasApiKey: false }, models: [] }), configure: async body => { calls.push(body.method); }, install: () => calls.push('install'), connect: () => calls.push('connect'), close: async () => {} };
  const server = createApp({ store: { data: seededData(), save() {} }, env: {}, detectRuntimesImpl: async () => ({ runtimes: [] }), antigravityImpl: provider });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(base + '/api/antigravity/status')).status, 200);
    for (const action of ['install', 'connect']) assert.equal((await fetch(base + '/api/antigravity/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 200);
    assert.deepEqual(calls, ['install', 'connect']);
    assert.equal((await fetch(base + '/antigravity-settings.js')).status, 200);
    assert.equal((await fetch(base + '/api/antigravity/unknown', { method: 'POST', body: '{}' })).status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); }
});


test('legacy desktop paths are migrated separately from the ACP provider exactly once', async () => fixture(async ({ root }) => {
  const file = path.join(root, 'state.json');
  const data = seededData();
  data.runtimeSettings = { antigravity: { enabled: true, executablePath: 'C:/old/antigravity.exe' } };
  await writeFile(file, JSON.stringify(data));
  const store = new Store(file);
  assert.equal(store.data.runtimeSettings.antigravity, undefined);
  assert.equal(store.data.runtimeSettings['antigravity-desktop'].executablePath, 'C:/old/antigravity.exe');
  store.data.runtimeSettings.antigravity = { enabled: true, executablePath: 'C:/new/agy_acp_server.exe' };
  store.save();
  assert.equal(new Store(file).data.runtimeSettings.antigravity.executablePath, 'C:/new/agy_acp_server.exe');
}));

test('ACP permission requests reach the user only for web tools, and only offered answers are sent', async () => fixture(async ({ root, runtime }) => {
  const asked = [], answers = [];
  const web = { toolCallId: 'w', kind: 'search', title: 'search_web: convoke', rawInput: { query: 'convoke' } };
  const options = [{ kind: 'allow_once', optionId: 'yes', name: 'Allow' }, { kind: 'reject_once', optionId: 'no', name: 'Deny' }, { kind: 'bogus', optionId: 'x' }];
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), openAcpImpl: input => ({ async request(method) {
    if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
    if (method === 'session/new') return session;
    if (method === 'session/prompt') {
      answers.push(await input.onPermission({ toolCall: web, options }));
      answers.push(await input.onPermission({ toolCall: web, options }));
      answers.push(await input.onPermission({ toolCall: { kind: 'execute', title: 'run_command' }, options }));
      answers.push(await input.onPermission({ toolCall: { toolCallId: 'r', kind: 'other', title: 'Run search_web?' }, options }));
      answers.push(await input.onPermission({ toolCall: { kind: 'execute', title: 'Run search_web?' }, options }));
      answers.push(await input.onPermission({ toolCall: { kind: 'other', title: 'Run search_webx?' }, options }));
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } } });
      return { stopReason: 'end_turn' };
    }
    return {};
  }, async close() {} }) });
  const replies = ['yes', 'forged', 'yes'];
  const snapshots = []; const result = await service.run({ runtime: { ...runtime, webSearch: true }, messages: [], onActivity: activity => snapshots.push(activity.entries.map(e => e.text || e.label)), onApproval: async request => { asked.push(request); return replies.shift(); } }); assert.ok(snapshots.some(entries => entries.includes('done')));
  assert.ok(result.activity.entries.some(entry => entry.label === 'Blocked: run_command' && entry.status === 'failed'), 'a refused request is recorded');
  assert.equal(asked.length, 3, 'non-web tools never reach the user');
  assert.equal(asked[2].kind, 'search', 'the current "Run search_web?" title is recognised as a web search');
  assert.deepEqual(asked[0], { title: 'search_web: convoke', kind: 'search', detail: '{"query":"convoke"}', options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }, { optionId: 'no', kind: 'reject_once', name: 'Deny' }] });
  assert.deepEqual(answers, [{ outcome: { outcome: 'selected', optionId: 'yes' } }, { outcome: { outcome: 'cancelled' } }, { outcome: { outcome: 'cancelled' } }, { outcome: { outcome: 'selected', optionId: 'yes' } }, { outcome: { outcome: 'cancelled' } }, { outcome: { outcome: 'cancelled' } }]);
}));

test('Antigravity ACP web tool calls render as web searches with decoded queries', async () => fixture(async ({ root, runtime }) => {
  const snapshots = [];
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), openAcpImpl: input => ({ async request(method) {
    if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
    if (method === 'session/new') return session;
    if (method === 'session/prompt') {
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId: 'w1', kind: 'search', title: '"\\"Top 20\\" 2026 prediction" on Web', status: 'in_progress' } });
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'tool_call_update', toolCallId: 'w1', status: 'completed' } });
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId: 'w2', title: `"${'long query '.repeat(40).trim()}" on Web`, status: 'in_progress' } });
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'tool_call_update', toolCallId: 'w2', status: 'failed' } });
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId: 'f1', kind: 'fetch', title: '"https://example.com/page" on Web', status: 'in_progress' } });
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'tool_call_update', toolCallId: 'f1', status: 'completed' } });
      input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } });
      return { stopReason: 'end_turn' };
    }
    return {};
  }, async close() {} }) });
  const result = await service.run({ runtime: { ...runtime, webSearch: true }, messages: [], onActivity: activity => snapshots.push(activity.entries.map(entry =>({ ...entry }))) });
  assert.ok(snapshots.some(entries => entries.some(entry => entry.label === 'Web search' && entry.detail === '"Top 20" 2026 prediction' && entry.action === 'web')));
  assert.equal(result.activity.entries.length, 3);
  assert.deepEqual(result.activity.entries[0], { kind: 'step', action: 'web', label: 'Web search', detail: '"Top 20" 2026 prediction', status: 'done' });
  assert.equal(result.activity.entries[1].detail.length, 400);
  assert.equal(result.activity.entries[1].status, 'failed');
  assert.deepEqual(result.activity.entries[2], { kind: 'step', action: 'web', label: 'Fetch', detail: 'https://example.com/page', status: 'done' });
}));

test('an Antigravity turn can ask for a longer deadline than chat replies', async () => fixture(async ({ root, runtime }) => {
  const deadlines = [];
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), timeoutMs: 180000, openAcpImpl: input => { deadlines.push(input.timeoutMs); return { async request(method) {
    if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
    if (method === 'session/new') return session;
    if (method === 'session/prompt') { input.onUpdate({ sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } } }); return { stopReason: 'end_turn' }; }
    return {};
  }, async close() {} }; } });
  await service.run({ runtime, messages: [] });
  await service.run({ runtime, messages: [], timeoutMs: 12 * 60000 });
  assert.deepEqual(deadlines, [180000, 12 * 60000]);
}));

test('Antigravity preserves the reply timeout phase after sanitizing the error', async () => fixture(async ({ root, runtime }) => {
  let closed = false;
  const service = createAntigravity({ root, settingsFile: path.join(root, 'cli-settings.json'), openAcpImpl: () => ({
    async request(method) {
      if (method === 'initialize') return { protocolVersion: 2, agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.4.5' } };
      if (method === 'session/new') return session;
      if (method === 'session/prompt') throw Object.assign(new Error('Antigravity timed out waiting for a reply.'), { code: ACP_TIMEOUT, method });
      return {};
    },
    async close() { closed = true; },
  }) });
  await assert.rejects(service.run({ runtime, messages: [] }), { code: ACP_TIMEOUT, method: 'session/prompt' });
  assert.equal(closed, true);
}));

test('ACP reply timeouts identify the pending phase', async () => fixture(async ({ root }) => {
  const rpc = openAcp({ executablePath: process.execPath, cwd: root, env: process.env, timeoutMs: 100,
    spawnImpl: (fileName, args, options) => spawn(fileName, ['-e', 'process.stdin.resume()'], options) });
  try {
    await assert.rejects(rpc.request('session/prompt'), {
      code: ACP_TIMEOUT, method: 'session/prompt', message: 'Antigravity timed out waiting for a reply. Retry the agent or try a shorter request.',
    });
  } finally { await rpc.close(); }
}));

test('ACP turn deadline pauses while a permission request waits for the user', async () => fixture(async ({ root }) => {
  const file = path.join(root, 'slow-permission.cjs');
  await writeFile(file, `const rl = require('node:readline').createInterface({input:process.stdin});
    const emit = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value})+'\\n');
    let prompt;
    rl.on('line', line => { const m = JSON.parse(line);
      if (m.method === 'session/prompt') { prompt = m; emit({id:90,method:'session/request_permission',params:{toolCall:{kind:'search',title:'search_web'},options:[{kind:'allow_once',optionId:'allow'}]}}); }
      else if (m.id === 90) emit({id:prompt.id,result:{stopReason:'end_turn',answer:m.result.outcome.optionId}});
    });`);
  const rpc = openAcp({ executablePath: process.execPath, cwd: root, env: process.env, timeoutMs: 1000, spawnImpl: (fileName, args, options) => spawn(process.execPath, [file], options),
    onPermission: () => new Promise(resolve => setTimeout(() => resolve({ outcome: { outcome: 'selected', optionId: 'allow' } }), 2000)) });
  try { assert.equal((await rpc.request('session/prompt', {})).answer, 'allow'); }
  finally { await rpc.close(); }
}));
