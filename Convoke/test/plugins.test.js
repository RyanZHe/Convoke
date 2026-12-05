import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';
import { discoverPlugins, EXAMPLE_PLUGINS, EXAMPLES_DIR, injectBridge, pluginFrameCsp, pluginStatus, updatePluginStorage, validateManifest } from '../src/plugins.js';
import { seededData } from './fixtures.js';

const manifest = (extra = {}) => ({ id: 'board', name: 'Board', panels: [{ id: 'main', title: 'Board', entry: 'panel.html' }], permissions: ['conversation', 'storage'], ...extra });

test('plugin manifests are validated before a plugin can be turned on', () => {
  const plugin = validateManifest(manifest({ network: ['https://hooks.slack.com/'], events: ['context'] }), 'board');
  assert.deepEqual(plugin.panels, [{ id: 'main', title: 'Board', entry: 'panel.html' }]);
  assert.deepEqual(plugin.network, ['https://hooks.slack.com']);
  assert.equal(plugin.version, '0.0.0');
  const bad = [
    [manifest({ id: 'Board' }), /lowercase/],
    [manifest(), /must match its folder/, 'other'],
    [manifest({ panels: [] }), /1–4 panels/],
    [manifest({ panels: [{ id: 'main', title: 'Board', entry: '../escape.html' }] }), /inside the plugin folder/],
    [manifest({ panels: [{ id: 'main', title: 'Board', entry: 'panel.js' }] }), /HTML entry/],
    [manifest({ permissions: ['filesystem'] }), /Unknown permission: filesystem/],
    [manifest({ events: ['run-finished'] }), /attention permission/],
    [manifest({ network: ['http://example.com'] }), /HTTPS origins/],
    [manifest({ network: ['https://example.com/path'] }), /HTTPS origins/],
    [manifest({ network: ["https://a.com 'unsafe-eval'"] }), /HTTPS origins/],
  ];
  for (const [raw, message, folder = 'board'] of bad) assert.throws(() => validateManifest(raw, folder), message);
});

test('panel frames are sandboxed to their own files and declared origins, with the bridge first', () => {
  const plugin = validateManifest(manifest({ network: ['https://hooks.slack.com'] }), 'board');
  const csp = pluginFrameCsp(plugin, '127.0.0.1:4100');
  assert.match(csp, /^sandbox allow-scripts allow-forms allow-modals allow-downloads;/);
  assert.match(csp, /script-src 'unsafe-inline' http:\/\/127\.0\.0\.1:4100\/plugins\/board\/;/);
  assert.match(csp, /connect-src https:\/\/hooks\.slack\.com;/);
  assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation|(?:script|connect|default)-src[^;]*'self'/);
  assert.match(pluginFrameCsp(validateManifest(manifest(), 'board'), 'localhost:1'), /connect-src 'none'/);
  const page = injectBridge('<!doctype html><html><head><title>x</title><script src="panel.js"></script></head></html>');
  assert.ok(page.indexOf('window.convoke') < page.indexOf('panel.js'));
  assert.ok(injectBridge('<p>no head</p>').startsWith('<script>'));
});

test('granted permissions limit plugins, and new requests need another review', () => {
  const plugin = validateManifest(manifest(), 'board');
  assert.deepEqual(pluginStatus(plugin, {}), { enabled: false, needsReview: false, granted: [] });
  assert.equal(pluginStatus(plugin, { board: { enabled: true, permissions: ['conversation', 'storage'] } }).enabled, true);
  const grown = validateManifest(manifest({ permissions: ['conversation', 'storage', 'commands'] }), 'board');
  assert.deepEqual(pluginStatus(grown, { board: { enabled: true, permissions: ['conversation', 'storage'] } }), { enabled: false, needsReview: true, granted: ['conversation', 'storage'] });
  assert.deepEqual(updatePluginStorage({ a: 1 }, 'b', { list: [1] }), { a: 1, b: { list: [1] } });
  assert.deepEqual(updatePluginStorage({ a: 1 }, 'a', null), {});
  assert.throws(() => updatePluginStorage({}, 'big', 'x'.repeat(300 * 1024)), /256 KB/);
});

test('bundled example plugins have valid manifests', async () => {
  const found = await discoverPlugins(EXAMPLES_DIR);
  assert.deepEqual(found.map(item => item.id).sort(), [...EXAMPLE_PLUGINS].sort());
  assert.deepEqual(found.filter(item => item.error), []);
  for (const plugin of found) {
    for (const panel of plugin.panels) assert.ok(fs.existsSync(path.join(plugin.dir, panel.entry)), `${plugin.id} has ${panel.entry}`);
  }
});

test('the plugin API lists, installs, enables, serves, stores, and runs commands within permissions', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-plugins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const pluginsDir = path.join(dir, 'plugins');
  fs.mkdirSync(path.join(pluginsDir, 'broken'), { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, 'broken', 'convoke-plugin.json'), '{ nope');
  fs.mkdirSync(path.join(dir, 'secret'));
  fs.writeFileSync(path.join(dir, 'secret', 'key.txt'), 'top secret');
  const store = new Store(path.join(dir, 'state.json'));
  store.data = seededData();
  store.data.conversations.push({ id: 'proj-room', title: 'Project', type: 'chat', project: { path: project, access: 'edit' }, createdAt: new Date().toISOString() });
  const commands = [];
  const app = createApp({ store, env: { CONVOKE_PLUGINS_DIR: pluginsDir }, runCommandImpl: async (command, options) => { commands.push([command, options.cwd]); return { code: 1, stdout: 'x'.repeat(70 * 1024), stderr: 'failed', durationMs: 12, timedOut: false }; } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = (url, method = 'GET', body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });

  let list = await (await call('/api/plugins')).json();
  assert.equal(list.root, pluginsDir);
  assert.deepEqual(list.plugins.map(item => [item.id, item.error]), [['broken', 'convoke-plugin.json is not valid JSON.']]);
  assert.equal((await call('/api/plugins/broken', 'PUT', { enabled: true })).status, 400);

  list = await (await call('/api/plugins/examples', 'POST', { name: 'test-runner' })).json();
  assert.ok(list.plugins.some(item => item.id === 'test-runner' && !item.enabled));
  assert.equal((await call('/api/plugins/examples', 'POST', { name: 'test-runner' })).status, 409);
  assert.equal((await call('/plugins/test-runner/panel.html')).status, 404, 'files of a plugin that is off are not served');

  list = await (await call('/api/plugins/test-runner', 'PUT', { enabled: true })).json();
  const runner = list.plugins.find(item => item.id === 'test-runner');
  assert.equal(runner.enabled, true);
  assert.deepEqual(runner.granted, runner.permissions);

  const panel = await call('/plugins/test-runner/panel.html');
  assert.equal(panel.status, 200);
  assert.match(panel.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  const html = await panel.text();
  assert.match(html, /window\.convoke = Object\.freeze/);
  assert.equal((await call('/plugins/test-runner/panel.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
  for (const escape of ['/plugins/test-runner/..%2F..%2Fsecret%2Fkey.txt', '/plugins/test-runner/%2E%2E/convoke-plugin.json', '/plugins/test-runner/missing.js']) {
    assert.equal((await call(escape)).status, 404, escape);
  }

  assert.equal((await call('/api/plugins/test-runner/storage', 'PUT', { key: 'project:/x', value: { command: 'npm test' } })).status, 200);
  assert.deepEqual((await (await call('/api/plugins/test-runner/storage')).json()).data, { 'project:/x': { command: 'npm test' } });

  assert.equal((await call('/api/plugins/test-runner/run', 'POST', { conversationId: 'proj-room', projectPath: dir, command: 'npm test' })).status, 409);
  const run = await call('/api/plugins/test-runner/run', 'POST', { conversationId: 'proj-room', projectPath: project, command: 'npm test' });
  assert.equal(run.status, 200);
  const result = await run.json();
  assert.deepEqual(commands, [['npm test', project]]);
  assert.equal(result.code, 1);
  assert.equal(result.stdout.length, 64 * 1024, 'long output keeps its end');
  assert.equal((await call('/api/plugins/test-runner/run', 'POST', { conversationId: 'test-room', command: 'npm test' })).status, 400, 'needs a project folder');

  // A plugin without the commands permission cannot run anything.
  list = await (await call('/api/plugins/examples', 'POST', { name: 'kanban' })).json();
  await call('/api/plugins/kanban', 'PUT', { enabled: true });
  assert.equal((await call('/api/plugins/kanban/run', 'POST', { conversationId: 'proj-room', command: 'whoami' })).status, 403);
  assert.equal(commands.length, 1);

  // Asking for more access turns the plugin off until it is reviewed again.
  const file = path.join(pluginsDir, 'kanban', 'convoke-plugin.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), permissions: ['conversation', 'composer', 'storage', 'notify', 'commands'] }));
  list = await (await call('/api/plugins')).json();
  assert.deepEqual(list.plugins.filter(item => item.id === 'kanban').map(item => [item.enabled, item.needsReview]), [[false, true]]);
  assert.equal((await call('/plugins/kanban/panel.html')).status, 404);
  assert.equal((await call('/api/plugins/kanban/storage')).status, 403);
  await call('/api/plugins/kanban', 'PUT', { enabled: true });
  assert.equal((await call('/plugins/kanban/panel.html')).status, 200);
  assert.ok(fs.existsSync(path.join(dir, 'secret', 'key.txt')));
});
