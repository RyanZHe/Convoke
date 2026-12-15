import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Store, newConversation, addMessage, seededData, recordSubagentChat } from '../src/core.js';
import { createApp } from '../src/server.js';
import { createPreviewBroker, previewResultContent, validatePreviewArgs, PREVIEW_MCP_TOOL_IDS } from '../src/preview-broker.js';
import { codexPreviewConfig } from '../src/native-codex.js';
import { claudeSdkOptions } from '../src/sdk-worker.js';
import { createActivityTracker, finalizeActivity } from '../src/activity.js';
import { appFrameCsp, createMcpAppViews, parseRpcResponse, toolUiResource } from '../src/mcp-apps.js';
import { cloneableOrigin, moveScript, moveToMachine, remotePathWord } from '../src/move-machine.js';
import { checkWav } from '../src/dictation.js';
import { consoleLevel, formatConsole, formatElementComment, formatRepro, formatSnapshot, previewTarget, targetScript } from '../public/preview-tools.js';
import { hostReply } from '../public/mcp-apps.js';
import { bringBackText, childChatsForMessage, displayedQuestion, latestReply, sideChatPrompt } from '../public/side-chats.js';
import { downsample, encodeWav } from '../public/dictation.js';
import { desktopPromptLink, parsePromptLink, webPromptLink } from '../public/prompt-links.js';
import { captureFileName } from '../public/window-capture.js';
import { accessibilityScript, validSourceId, windowHandle } from '../desktop/window-capture.js';

const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
function git(folder, ...args) {
  return execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=tests@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}
const shell = ['C:\\Program Files\\Git\\usr\\bin\\sh.exe', 'C:\\Program Files\\Git\\bin\\sh.exe', '/bin/sh'].find(file => fs.existsSync(file));
// The remote machine's view of a local folder: Git Bash spells C:\x as /c/x.
const posixPath = folder => process.platform === 'win32' ? '/' + folder[0].toLowerCase() + folder.slice(2).replaceAll('\\', '/') : folder;

test('the preview broker answers only while a preview is open, and only from the window it asked', async () => {
  let time = 0;
  const sent = [];
  const broker = createPreviewBroker({ emit: command => sent.push(command), now: () => time, commandTimeoutMs: 200 });
  assert.equal(broker.open({ baseUrl: 'http://127.0.0.1:1', conversationId: 'room', runtimeId: 'claude' }), null);
  assert.throws(() => broker.register('room', { clientId: 'x', url: 'http://localhost:3000/' }), /Invalid preview client/);
  broker.register('room', { clientId: 'window-one', url: 'http://localhost:3000/' });
  const session = broker.open({ baseUrl: 'http://127.0.0.1:1', conversationId: 'room', runtimeId: 'claude' });
  assert.match(session.url, /^http:\/\/127\.0\.0\.1:1\/mcp\/preview\/[a-f0-9]{48}$/);
  assert.equal(session.previewUrl, 'http://localhost:3000/');

  const rpc = async body => {
    let status; let payload = '';
    const res = { writeHead: code => { status = code; }, end: text => { payload = text; } };
    await broker.handle({ method: 'POST' }, res, new URL(session.url).pathname, async () => body);
    return { status, body: payload ? JSON.parse(payload) : null };
  };
  const listed = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(listed.body.result.tools.map(tool => tool.name), ['preview_snapshot', 'preview_screenshot', 'preview_click', 'preview_type', 'preview_press', 'preview_navigate', 'preview_console']);
  const bad = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'preview_click', arguments: { ref: 'body' } } });
  assert.equal(bad.body.result.isError, true);

  const pending = rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'preview_screenshot', arguments: {} } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].clientId, 'window-one');
  assert.equal(broker.resolve(sent[0].id, 'window-two', { text: 'spoofed' }), false);
  assert.equal(broker.resolve(sent[0].id, 'window-one', { text: 'Screenshot', image: 'data:image/png;base64,iVBORw0KGgo=' }), true);
  const shot = (await pending).body.result;
  assert.deepEqual(shot.content.map(part => part.type), ['text', 'image']);
  assert.equal(shot.content[1].mimeType, 'image/png');

  // A window that stops checking in is treated as closed.
  time = 60000;
  const closed = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'preview_snapshot', arguments: {} } });
  assert.match(closed.body.result.content[0].text, /live preview is closed/);
  broker.register('room', { clientId: 'window-one', url: 'http://localhost:3000/' });
  const slow = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'preview_snapshot', arguments: {} } });
  assert.match(slow.body.result.content[0].text, /did not answer in time/);
  session.close();
  assert.equal((await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/list' })).status, 404);
});

test('preview tool arguments are validated and results become MCP content', () => {
  assert.deepEqual(validatePreviewArgs('preview_type', { ref: 'e4', text: 'hi' }), { ref: 'e4', text: 'hi', clear: true, submit: false });
  assert.deepEqual(validatePreviewArgs('preview_navigate', { action: 'back' }), { action: 'back' });
  assert.throws(() => validatePreviewArgs('preview_press', { key: 'F12' }), /Press one of/);
  assert.throws(() => validatePreviewArgs('preview_navigate', {}), /path or URL/);
  assert.deepEqual(previewResultContent({ error: 'Paused' }), { content: [{ type: 'text', text: 'Paused' }], isError: true });
  assert.deepEqual(previewResultContent({ text: 'ok', image: 'data:text/html;base64,AAAA' }).content.map(part => part.type), ['text']);
  // The URL must be the per-turn loopback endpoint before Codex or Claude is configured with it.
  const url = 'http://127.0.0.1:4000/mcp/preview/' + 'a'.repeat(48);
  assert.equal(codexPreviewConfig({ url })['mcp_servers.convoke_preview.url'], url);
  assert.deepEqual(codexPreviewConfig({ url: 'https://evil.example/mcp/preview/aa' }), {});
  const options = claudeSdkOptions({ runtime: { id: 'claude' }, cwd: '.', systemPrompt: '', previewMcp: { url }, project: { path: '.', access: 'read' } }, {});
  assert.equal(options.mcpServers.convoke_preview.url, url);
  for (const id of PREVIEW_MCP_TOOL_IDS) assert.ok(options.allowedTools.includes(id));
});

test('preview helpers format repros, element comments, snapshots and stay on the dev server origin', () => {
  const repro = formatRepro({
    startUrl: 'http://localhost:3000/',
    events: [
      { type: 'click', tag: 'button', name: 'Sign in', selector: '#login' },
      { type: 'input', tag: 'input', name: 'Password', selector: 'input:nth-of-type(2)', value: '••••' },
      { type: 'key', key: 'Enter', tag: 'input', name: 'Password' },
      { type: 'navigate', url: 'http://localhost:3000/home' },
      { type: 'navigate', url: 'http://localhost:3000/home' },
      { type: 'error', message: 'TypeError: user is undefined', source: 'http://localhost:3000/app.js', line: 12 },
    ],
    consoleEntries: [{ level: 'info', message: 'ready' }, { level: 'error', message: 'Failed to load /api/me', source: '', line: 0 }],
  });
  assert.match(repro, /1\. Opened http:\/\/localhost:3000\//);
  assert.match(repro, /2\. Clicked button "Sign in" \(#login\)/);
  assert.match(repro, /Set input "Password" .* to "••••"/);
  assert.match(repro, /Pressed Enter in input "Password"/);
  assert.equal(repro.match(/Went to \/home/g).length, 1);
  assert.match(repro, /TypeError: user is undefined \(\/app\.js:12\)/);
  assert.match(repro, /Failed to load \/api\/me/);
  assert.doesNotMatch(repro, /ready/);
  const comment = formatElementComment({ url: 'http://localhost:3000/', tag: 'button', name: 'Save', selector: '#save', text: 'Save', html: '<button id="save">Save</button>' }, 'This should be disabled until the form is valid.');
  assert.match(comment, /Element: button "Save" \(#save\)/);
  assert.match(comment, /should be disabled/);
  assert.match(formatSnapshot({ url: 'http://localhost:3000/', title: 'App', text: '[e1] button "Save"', truncated: true }), /Snapshot shortened/);
  assert.equal(previewTarget('/settings?tab=2', 'http://localhost:3000/home'), 'http://localhost:3000/settings?tab=2');
  assert.throws(() => previewTarget('https://example.com/', 'http://localhost:3000/'), /Only pages on http:\/\/localhost:3000/);
  assert.throws(() => targetScript('e1"]); alert(1); //'), /ref/);
  assert.equal(consoleLevel(3), 'error');
  assert.equal(consoleLevel('warning'), 'warning');
  assert.equal(formatConsole([{ level: 'info', message: 'hi' }], true), 'No console errors or warnings.');
});

test('a turn with the Live tab open gets preview tools that reach the renderer and return its answer', { skip: !hasGit }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-preview-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>App</h1>\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'Initial');
  const store = new Store(path.join(root, 'data', 'state.json'));
  store.data = seededData();
  const room = newConversation(store.data, 'Preview chat');
  room.project = { path: repo, access: 'read' };
  store.save();
  let agentResult = null;
  const app = createApp({
    store, env: {}, pullRequestWatchMs: 0,
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: 'codex' }] }),
    discoverChatModelsImpl: async () => ({}),
    runLocalAgentImpl: async options => {
      assert.match(options.messages[0].content, /live preview of their dev server \(http:\/\/localhost:5173\/\)/);
      const call = await fetch(options.previewMcp.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'preview_snapshot', arguments: {} } }) });
      agentResult = (await call.json()).result;
      return { content: 'Looked at the page', runtimeId: 'codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port;
  const events = await new Promise(resolve => http.get(base + '/api/events', resolve));
  t.after(async () => {
    events.destroy();
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  // The renderer's side: answer each preview command it receives over server-sent events.
  let buffered = '';
  events.setEncoding('utf8');
  events.on('data', chunk => {
    buffered += chunk;
    for (let end = buffered.indexOf('\n\n'); end >= 0; end = buffered.indexOf('\n\n')) {
      const block = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      if (!block.includes('event: preview-command')) continue;
      const command = JSON.parse(block.split('\n').find(line => line.startsWith('data: ')).slice(6));
      assert.equal(command.tool, 'preview_snapshot');
      void fetch(base + '/api/preview-commands/' + command.id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: 'renderer-1', result: { text: 'URL: http://localhost:5173/\n# App' } }) });
    }
  });
  const post = (route, body, method = 'POST') => fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('/api/conversations/' + room.id + '/preview-session', { clientId: 'renderer-1', url: 'http://localhost:5173/' })).status, 200);
  const turn = await post('/api/conversations/' + room.id + '/messages', { body: 'Check the page', mode: 'ask', runtimeId: 'codex' });
  assert.equal(turn.status, 200, await turn.clone().text());
  assert.equal(agentResult.content[0].text, 'URL: http://localhost:5173/\n# App');
  // Once the window leaves the Live tab, turns run without the tools.
  await post('/api/conversations/' + room.id + '/preview-session', { clientId: 'renderer-1' }, 'DELETE');
  assert.equal(app.listening, true);
});

test('MCP tool calls keep their input and result, and preview steps get readable labels', () => {
  const claude = createActivityTracker('claude');
  claude.push({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 't1', name: 'mcp__workspace_charts__show_chart', input: { metric: 'revenue' } },
    { type: 'tool_use', id: 't2', name: 'mcp__convoke_preview__preview_click', input: { ref: 'e3' } },
  ] } });
  claude.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"points":3}' }] }] } });
  const steps = finalizeActivity(claude.state).entries.filter(entry => entry.kind === 'step');
  assert.deepEqual(steps[0].mcp, { server: 'workspace_charts', tool: 'show_chart', input: { metric: 'revenue' }, result: { content: [{ type: 'text', text: '{"points":3}' }] } });
  assert.equal(steps[0].label, 'charts.show_chart');
  assert.equal(steps[1].label, 'Click in preview');
  assert.equal(steps[1].action, 'browser');
  const codex = createActivityTracker('codex');
  codex.push({ type: 'item.completed', item: { id: 'c1', type: 'mcp_tool_call', server: 'workspace_charts', tool: 'show_chart', arguments: { metric: 'cost' }, result: { content: [{ type: 'text', text: 'ok' }], structured_content: { points: [1, 2] } }, status: 'completed' } });
  const step = finalizeActivity(codex.state).entries.find(entry => entry.kind === 'step');
  assert.deepEqual(step.mcp.result, { content: [{ type: 'text', text: 'ok' }], structuredContent: { points: [1, 2] } });
});

test('MCP Apps: views are read from the MCP server, served with a strict CSP, and the host protocol is narrow', async t => {
  assert.equal(toolUiResource({ _meta: { ui: { resourceUri: 'ui://charts/view' } } }), 'ui://charts/view');
  assert.equal(toolUiResource({ _meta: { 'ui/resourceUri': 'https://evil.example' } }), null);
  const csp = appFrameCsp({ connectDomains: ['https://api.example.com', 'http://insecure.example', 'https://x.example/path'], resourceDomains: ['https://cdn.example.com'] });
  assert.match(csp, /^sandbox allow-scripts; default-src 'none'/);
  assert.match(csp, /connect-src https:\/\/api\.example\.com;/);
  assert.match(csp, /script-src 'unsafe-inline' https:\/\/cdn\.example\.com/);
  assert.doesNotMatch(csp, /insecure|x\.example/);
  assert.equal(parseRpcResponse('event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n', 'text/event-stream', 2).result.ok, true);

  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method, auth: init.headers.Authorization, session: init.headers['Mcp-Session-Id'] });
    const reply = result => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session-1' } });
    if (body.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: {} });
    if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
    if (body.method === 'tools/list') return reply({ tools: [{ name: 'show_chart', title: 'Revenue chart', _meta: { ui: { resourceUri: 'ui://charts/view' } } }, { name: 'plain' }] });
    if (body.method === 'resources/read') return reply({ contents: [{ uri: 'ui://charts/view', mimeType: 'text/html;profile=mcp-app', text: '<p>chart</p>', _meta: { ui: { csp: { connectDomains: ['https://api.example.com'] } } } }] });
    throw new Error('unexpected ' + body.method);
  };
  const views = createMcpAppViews({ env: { CHART_TOKEN: 'secret' }, fetchImpl });
  const server = { id: 'charts', url: 'https://mcp.example.com/mcp', tokenEnv: 'CHART_TOKEN', tools: ['show_chart', 'plain'] };
  assert.equal((await views.view(server, 'show_chart')).html, '<p>chart</p>');
  assert.equal(await views.view(server, 'plain'), null);
  assert.equal(await views.view(server, 'not_allowed'), null);
  assert.equal(calls.filter(call => call.method === 'tools/list').length, 1);
  assert.ok(calls.every(call => call.auth === 'Bearer secret'));
  assert.equal(calls.find(call => call.method === 'resources/read').session, 'session-1');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-mcp-apps-'));
  const store = new Store(path.join(root, 'state.json'));
  store.data = seededData();
  store.data.workspaceTools = [{ id: 'charts', name: 'Charts', kind: 'mcp', url: server.url, tokenEnv: 'CHART_TOKEN', tools: ['show_chart'] }];
  const app = createApp({ store, env: { CHART_TOKEN: 'secret' }, pullRequestWatchMs: 0, mcpFetchImpl: fetchImpl, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => app.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + app.address().port;
  const view = await fetch(base + '/api/mcp-apps/view?server=workspace_charts&tool=show_chart').then(response => response.json());
  assert.deepEqual(view.view, { title: 'Revenue chart', prefersBorder: true });
  const frame = await fetch(base + '/mcp-app-frame?server=workspace_charts&tool=show_chart');
  assert.equal(frame.status, 200);
  assert.match(frame.headers.get('content-security-policy'), /^sandbox allow-scripts; default-src 'none'.*connect-src https:\/\/api\.example\.com/);
  assert.equal(await frame.text(), '<p>chart</p>');
  assert.equal((await fetch(base + '/mcp-app-frame?server=workspace_other&tool=show_chart')).status, 404);

  assert.equal(hostReply({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} }).reply.result.hostInfo.name, 'Convoke');
  assert.deepEqual(hostReply({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 5000 } }), { reply: null, action: 'resize', height: 720 });
  assert.equal(hostReply({ jsonrpc: '2.0', id: 2, method: 'ui/open-link', params: { url: 'javascript:alert(1)' } }).reply.error.code, -32602);
  assert.equal(hostReply({ jsonrpc: '2.0', id: 3, method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: 'Explain Q3' }] } }).text, 'Explain Q3');
  assert.equal(hostReply({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: {} }).reply.error.code, -32601);
});

test('side chats and subagent chats are child conversations linked from the message they came from', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-side-'));
  const store = new Store(path.join(root, 'state.json'));
  store.data = seededData();
  const parent = newConversation(store.data, 'Main');
  parent.project = { path: root, access: 'edit' };
  const prompt = addMessage(store.data, parent.id, 'you', 'Explain the cache');
  const reply = addMessage(store.data, parent.id, 'local:claude', 'The cache uses LRU eviction with a TTL.', 'message', { runtimeId: 'claude', replyToId: prompt.id });
  const subagent = recordSubagentChat(store.data, parent, { runtimeId: 'antigravity', runtimeName: 'Gemini', model: 'gemini-3-pro', task: 'Write the eviction tests', content: 'Here are the tests.', leadRuntimeId: 'claude', turnId: prompt.id });
  assert.equal(subagent.parentId, parent.id);
  assert.equal(subagent.preferredRuntimeId, 'antigravity');
  assert.deepEqual(store.data.messages.filter(message => message.conversationId === subagent.id).map(message => message.senderId), ['you', 'local:antigravity']);
  store.save();
  const app = createApp({ store, env: {}, pullRequestWatchMs: 0, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => app.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + app.address().port;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('/api/conversations/' + parent.id + '/side-chats', { messageId: 'missing', quote: 'LRU' })).status, 400);
  const created = await post('/api/conversations/' + parent.id + '/side-chats', { messageId: reply.id, quote: 'LRU eviction with a TTL', runtimeId: 'claude', model: 'claude-opus-5-5' });
  assert.equal(created.status, 201);
  const { conversation: side, state } = await created.json();
  assert.equal(side.parentId, parent.id);
  // A side chat may read the project but never edit it.
  assert.deepEqual(side.project, { path: root, access: 'read' });
  assert.equal(side.preferredModel, 'claude-opus-5-5');
  assert.equal((await post('/api/conversations/' + side.id + '/side-chats', { messageId: reply.id, quote: 'x' })).status, 400);
  const links = childChatsForMessage(state.conversations, parent.id, reply);
  assert.deepEqual(links.map(chat => chat.id).sort(), [side.id, subagent.id].sort());
  assert.deepEqual(childChatsForMessage(state.conversations, parent.id, prompt), []);

  const first = sideChatPrompt('LRU eviction with a TTL', 'Why a TTL too?', 'Explain the cache');
  assert.match(first, /> LRU eviction with a TTL/);
  assert.match(first, /That answer replied to: “Explain the cache”/);
  assert.equal(displayedQuestion(first), 'Why a TTL too?');
  assert.equal(latestReply([{ conversationId: 's', senderId: 'you', body: 'q' }, { conversationId: 's', senderId: 'local:claude', body: 'Because stale data.' }], 's'), 'Because stale data.');
  assert.match(bringBackText(side, 'Because stale data.'), /^From a side chat about “LRU eviction with a TTL”:\nBecause stale data\.$/);
});

test('moving a chat clones origin on the machine and carries unpushed commits and uncommitted changes', { skip: !hasGit || !shell }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-move-'));
  const origin = path.join(root, 'origin.git');
  const local = path.join(root, 'local');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(local);
  git(local, 'init', '-b', 'main');
  git(local, 'config', 'gc.auto', '0');
  fs.writeFileSync(path.join(local, 'app.txt'), 'one\n');
  fs.writeFileSync(path.join(local, 'logo.bin'), Buffer.from([0, 1, 2, 3, 255]));
  git(local, 'add', '.');
  git(local, 'commit', '-m', 'Initial');
  git(local, 'remote', 'add', 'origin', origin);
  git(local, 'push', 'origin', 'main');
  git(local, 'checkout', '-b', 'feature');
  fs.writeFileSync(path.join(local, 'app.txt'), 'one\ntwo\n');
  git(local, 'commit', '-am', 'Unpushed work');
  const head = git(local, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(local, 'app.txt'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(local, 'new.txt'), 'brand new\n');
  fs.writeFileSync(path.join(local, 'logo.bin'), Buffer.from([9, 8, 7]));
  // The machine fetches from a URL that only exists there; here it points at the bare repository.
  const publicUrl = 'https://git.example.invalid/team/app.git';
  git(local, 'remote', 'set-url', 'origin', publicUrl);
  const remoteEnv = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${origin.replaceAll('\\', '/')}.insteadOf`, GIT_CONFIG_VALUE_0: publicUrl, GIT_TERMINAL_PROMPT: '0' };
  const runImpl = (_machine, script, { input } = {}) => new Promise(resolve => {
    const child = spawn(shell, ['-c', script], { env: remoteEnv, windowsHide: true });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });

  const store = new Store(path.join(root, 'data', 'state.json'));
  store.data = seededData();
  store.data.machines = [{ id: 'box', name: 'Build box', host: 'dev@box' }];
  const room = newConversation(store.data, 'Feature work');
  room.project = { path: local, access: 'edit' };
  store.save();
  const app = createApp({ store, env: {}, pullRequestWatchMs: 0, runRemoteImpl: runImpl, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => app.close(resolve)); fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const base = 'http://127.0.0.1:' + app.address().port;
  const move = body => fetch(base + '/api/conversations/' + room.id + '/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const occupied = path.join(root, 'occupied');
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, 'notes.txt'), 'keep');
  const refused = await move({ machineId: 'box', path: posixPath(occupied) });
  assert.equal(refused.status, 502);
  assert.match((await refused.json()).error, /not empty/);

  const target = path.join(root, 'remote', 'app');
  const moved = await move({ machineId: 'box', path: posixPath(target) });
  const result = await moved.json();
  assert.equal(moved.status, 200, result.error);
  assert.equal(git(target, 'rev-parse', 'HEAD'), head);
  assert.equal(git(target, 'branch', '--show-current'), 'feature');
  assert.equal(fs.readFileSync(path.join(target, 'app.txt'), 'utf8').replaceAll('\r\n', '\n'), 'one\ntwo\nthree\n');
  assert.equal(fs.readFileSync(path.join(target, 'new.txt'), 'utf8').replaceAll('\r\n', '\n'), 'brand new\n');
  assert.deepEqual([...fs.readFileSync(path.join(target, 'logo.bin'))], [9, 8, 7]);
  const saved = result.state.conversations.find(item => item.id === room.id);
  assert.equal(saved.project, undefined);
  assert.equal(saved.remote.machineId, 'box');
  assert.match(result.state.messages.at(-1).body, /Moved this chat to Build box .*branch feature at [0-9a-f]{7}, 1 unpushed commit, uncommitted changes in 3 files/);
  // Nothing changed locally.
  assert.equal(git(local, 'rev-parse', 'HEAD'), head);
  assert.match(git(local, 'status', '--porcelain'), /new\.txt/);
});

test('move, dictation, prompt link and capture helpers validate their input', () => {
  assert.equal(cloneableOrigin('C:\\repos\\app'), null);
  assert.equal(cloneableOrigin('git@github.com:team/app.git'), 'git@github.com:team/app.git');
  assert.equal(cloneableOrigin('https://github.com/team/app.git'), 'https://github.com/team/app.git');
  assert.equal(remotePathWord('~/work/my app'), `"$HOME"/'work/my app'`);
  const script = moveScript({ folder: '/srv/a\'b', origin: 'https://github.com/t/a.git', head: 'f'.repeat(40), branch: 'feature/x', dir: '/tmp/m', bundle: true, patch: false });
  assert.match(script, /target='\/srv\/a'\\''b'/);
  assert.match(script, /git fetch --quiet "\$dir\/move.bundle" HEAD/);
  assert.doesNotMatch(script, /move\.patch/);

  const wav = Buffer.from(encodeWav(downsample(new Float32Array(48000).fill(0.25), 48000), 16000));
  assert.equal(wav.length, 44 + 16000 * 2);
  assert.equal(checkWav(wav), true);
  assert.equal(wav.readInt16LE(44), Math.trunc(0.25 * 0x7fff));
  assert.throws(() => checkWav(Buffer.from('not audio at all, definitely not a riff wave file....')), /WAV/);

  const link = desktopPromptLink({ text: 'Review src/app.js\nfor races', project: 'C:\\repo', mode: 'compare' });
  assert.deepEqual(parsePromptLink(link), { text: 'Review src/app.js\nfor races', project: 'C:\\repo', mode: 'compare' });
  assert.deepEqual(parsePromptLink(webPromptLink('http://127.0.0.1:4317', { text: 'Hi' })), { text: 'Hi', project: '', mode: 'ask' });
  assert.equal(parsePromptLink('convoke://prompt?text='), null);
  assert.equal(parsePromptLink('https://example.com/#other'), null);

  assert.equal(captureFileName('Visual Studio Code — app.js', 'png'), 'visual-studio-code-app-js.png');
  assert.equal(windowHandle('window:65552:0'), '65552');
  assert.equal(windowHandle('screen:0:0'), null);
  assert.equal(validSourceId('window:1:0; rm -rf /'), false);
  assert.match(accessibilityScript('65552'), /FromHandle\(\[IntPtr\]::new\(\[Int64\]65552\)\)/);
  assert.throws(() => accessibilityScript('1; calc'), /Invalid window/);
});

test('dictation transcribes through the injected recognizer and reports availability', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-dictation-'));
  const store = new Store(path.join(root, 'state.json'));
  store.data = seededData();
  const heard = [];
  const app = createApp({ store, env: {}, pullRequestWatchMs: 0, transcribeImpl: async buffer => { heard.push(buffer.length); checkWav(buffer); return 'hello world'; }, detectRuntimesImpl: async () => ({ runtimes: [] }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => app.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + app.address().port;
  assert.deepEqual(await fetch(base + '/api/dictation').then(response => response.json()), { available: true });
  const wav = Buffer.from(encodeWav(new Float32Array(1600)));
  const result = await fetch(base + '/api/dictation', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });
  assert.deepEqual(await result.json(), { text: 'hello world' });
  assert.deepEqual(heard, [wav.length]);
});
