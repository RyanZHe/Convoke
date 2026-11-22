import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { detectRuntimes, validateRuntimeSettings, RUNTIMES } from '../src/runtimes.js';
import { Store } from '../src/core.js';
import { createApp } from '../src/server.js';

const executableName = name => name + (process.platform === 'win32' ? '.cmd' : '');
async function fixture(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'runtime-detection-'));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test('discovers CLI files in PATH and common directories, excludes folders and preserves disabled preferences', async () => fixture(async dir => {
  const bin = path.join(dir, 'tools with spaces');
  const localBin = path.join(dir, '.local', 'bin');
  await mkdir(bin); await mkdir(localBin, { recursive: true });
  const codex = path.join(bin, executableName('codex'));
  await writeFile(codex, 'not launched during discovery', { mode: 0o755 });
  await writeFile(path.join(localBin, executableName('claude')), '', { mode: 0o755 });
  await mkdir(path.join(bin, executableName('gemini')));
  const result = await detectRuntimes({ env: { Path: bin }, home: dir, settings: { codex: { enabled: false } } });
  assert.equal(result.runtimes.find(r => r.id === 'codex').executablePath, codex);
  assert.equal(result.runtimes.find(r => r.id === 'codex').enabled, false);
  assert.equal(result.runtimes.find(r => r.id === 'claude').installed, true);
  assert.notEqual(result.runtimes.find(r => r.id === 'gemini').executablePath, path.join(bin, executableName('gemini')));
  assert.equal(result.runtimes.find(r => r.id === 'cursor').kind, 'desktop');
}));

test('manual paths take precedence and missing overrides never fall back to another runtime', async () => fixture(async dir => {
  const custom = path.join(dir, executableName('custom-agent'));
  await writeFile(custom, '', { mode: 0o755 });
  const result = await detectRuntimes({ env: {}, home: dir, settings: {
    codex: { enabled: true, executablePath: custom },
    claude: { enabled: true, executablePath: path.join(dir, executableName('missing')) },
  } });
  assert.equal(result.runtimes.find(r => r.id === 'codex').executablePath, custom);
  assert.equal(result.runtimes.find(r => r.id === 'codex').source, 'manual');
  assert.equal(result.runtimes.find(r => r.id === 'claude').installed, false);
  assert.match(result.runtimes.find(r => r.id === 'claude').error, /missing/);
}));

test('discovers native Windows Cursor CLI outside the inherited PATH', { skip: process.platform !== 'win32' }, async () => fixture(async dir => {
  const cursorDir = path.join(dir, 'cursor-agent');
  await mkdir(cursorDir);
  await writeFile(path.join(cursorDir, 'agent.ps1'), 'not used');
  await writeFile(path.join(cursorDir, 'agent.cmd'), 'not launched');
  const result = await detectRuntimes({ env: { LOCALAPPDATA: dir }, home: dir, platform: 'win32' });
  const cursor = result.runtimes.find(runtime => runtime.id === 'cursor-agent');
  assert.equal(cursor.executablePath, path.join(cursorDir, 'agent.cmd'));
  assert.equal(cursor.enabled, true);
}));

test('validates runtime IDs, booleans, absolute executable paths, and permits all disabled', () => {
  const settings = RUNTIMES.map(r => ({ id: r.id, enabled: false, executablePath: '' }));
  assert.equal(Object.keys(validateRuntimeSettings(settings)).length, RUNTIMES.length);
  assert.equal(validateRuntimeSettings(settings.map(r => ({ ...r, model: 'test-model-v1' }))).codex.model, 'test-model-v1');
  assert.throws(() => validateRuntimeSettings(settings.map(r => ({ ...r, model: '--model evil & command' }))), /Model must/);
  const withEffort = validateRuntimeSettings(settings.map(r => ({ ...r, effort: { codex: 'minimal', claude: 'max' }[r.id] || '' })));
  assert.equal(withEffort.codex.effort, 'minimal'); assert.equal(withEffort.claude.effort, 'max'); assert.equal(withEffort.gemini.effort, undefined);
  assert.throws(() => validateRuntimeSettings(settings.map(r => ({ ...r, effort: r.id === 'claude' ? 'minimal' : '' }))), /thinking level/);
  assert.throws(() => validateRuntimeSettings(settings.map(r => ({ ...r, effort: r.id === 'cursor-agent' ? 'high' : '' }))), /thinking level/);
  assert.throws(() => validateRuntimeSettings(settings.slice(1)));
  assert.throws(() => validateRuntimeSettings(settings.map(r => ({ ...r, id: 'unknown' }))));
  assert.throws(() => validateRuntimeSettings(settings.map(r => ({ ...r, executablePath: 'relative-path' }))));
  assert.throws(() => validateRuntimeSettings(settings.map(r => ({ ...r, executablePath: 'C:\\agent.txt' })), 'win32'));
});

test('runtime API rescans, persists preferences after reload, and rejects missing manual paths atomically', async () => fixture(async dir => {
  await writeFile(path.join(dir, executableName('codex')), '', { mode: 0o755 });
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  const app = createApp({ store, env: { PATH: dir }, detectRuntimesImpl: options => detectRuntimes({ ...options, home: dir }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const initial = await (await fetch(base + '/api/settings/runtimes')).json();
    assert.equal(initial.runtimes.find(r => r.id === 'codex').installed, true);
    const runtimes = RUNTIMES.map(r => ({ id: r.id, enabled: false, executablePath: '' }));
    const put = body => fetch(base + '/api/settings/runtimes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await put({ runtimes })).status, 200);
    assert.equal(new Store(filename).data.runtimeSettings.codex.enabled, false);
    runtimes[0].model = 'test-model-v1';
    const savedModels = await (await put({ runtimes })).json();
    assert.equal(savedModels.runtimes.find(r => r.id === 'codex').model, 'test-model-v1');
    assert.equal(new Store(filename).data.runtimeSettings.codex.model, 'test-model-v1');
    runtimes[0].executablePath = path.join(dir, executableName('missing'));
    assert.equal((await put({ runtimes })).status, 400);
    assert.equal(store.data.runtimeSettings.codex.executablePath, '');
    assert.equal(store.data.messages.length, 0);
    const refreshed = await (await fetch(base + '/api/settings/runtimes')).json();
    assert.equal(refreshed.runtimes.find(r => r.id === 'codex').enabled, false);
    const blocked = await fetch(base + '/api/settings/runtimes', { method: 'PUT', headers: { Origin: 'http://other.example' }, body: JSON.stringify({ runtimes }) });
    assert.equal(blocked.status, 403);
  } finally { await new Promise(resolve => app.close(resolve)); }
}));

test('validateRuntimeSettings and runtime API persist per-provider allowedModels', async () => fixture(async dir => {
  const settings = RUNTIMES.map(r => ({ id: r.id, enabled: false, executablePath: '' }));
  const configured = validateRuntimeSettings(settings.map(r => r.id === 'cursor-agent'
    ? { ...r, allowedModels: [' grok-4.7 ', 'composer-2.5', 'grok-4.7'] }
    : r));
  assert.deepEqual(configured['cursor-agent'].allowedModels, ['grok-4.7', 'composer-2.5']);
  assert.equal(configured.codex.allowedModels, undefined);
  assert.deepEqual(validateRuntimeSettings(settings.map(r => r.id === 'codex' ? { ...r, allowedModels: [] } : r)).codex.allowedModels, []);
  assert.equal(validateRuntimeSettings(settings.map(r => r.id === 'codex' ? { ...r, allowedModels: null } : r)).codex.allowedModels, undefined);
  assert.throws(() => validateRuntimeSettings(settings.map(r => r.id === 'cursor' ? { ...r, allowedModels: ['grok-4.7'] } : r)), /chat agents/);
  assert.throws(() => validateRuntimeSettings(settings.map(r => r.id === 'codex' ? { ...r, allowedModels: 'grok-4.7' } : r)), /up to 200/);
  assert.throws(() => validateRuntimeSettings(settings.map(r => r.id === 'codex' ? { ...r, allowedModels: Array.from({ length: 201 }, (_, i) => `m-${i}`) } : r)), /up to 200/);
  assert.throws(() => validateRuntimeSettings(settings.map(r => r.id === 'codex' ? { ...r, allowedModels: ['--bad & cmd'] } : r)), /valid model ID/);
  assert.throws(() => validateRuntimeSettings(settings.map(r => r.id === 'codex' ? { ...r, allowedModels: [''] } : r)), /valid model ID/);

  const detected = await detectRuntimes({ env: {}, home: dir, settings: { 'cursor-agent': { allowedModels: ['grok-4.7', 'composer-2.5'] } } });
  assert.deepEqual(detected.runtimes.find(r => r.id === 'cursor-agent').allowedModels, ['grok-4.7', 'composer-2.5']);
  assert.equal(detected.runtimes.find(r => r.id === 'codex').allowedModels, null);

  const filename = path.join(dir, 'state.json');
  const app = createApp({ store: new Store(filename), env: {}, detectRuntimesImpl: options => detectRuntimes({ ...options, home: dir }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const put = body => fetch(base + '/api/settings/runtimes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const withAllowed = settings.map(r => r.id === 'cursor-agent' ? { ...r, allowedModels: ['grok-4.7', 'composer-2.5'] } : r);
    const saved = await (await put({ runtimes: withAllowed })).json();
    assert.deepEqual(saved.runtimes.find(r => r.id === 'cursor-agent').allowedModels, ['grok-4.7', 'composer-2.5']);
    assert.deepEqual(new Store(filename).data.runtimeSettings['cursor-agent'].allowedModels, ['grok-4.7', 'composer-2.5']);
    const loaded = await (await fetch(base + '/api/settings/runtimes')).json();
    assert.deepEqual(loaded.runtimes.find(r => r.id === 'cursor-agent').allowedModels, ['grok-4.7', 'composer-2.5']);
    const reset = await (await put({ runtimes: settings.map(r => ({ ...r, allowedModels: null })) })).json();
    assert.equal(reset.runtimes.find(r => r.id === 'cursor-agent').allowedModels, null);
    assert.equal(new Store(filename).data.runtimeSettings['cursor-agent'].allowedModels, undefined);
  } finally { await new Promise(resolve => app.close(resolve)); }
}));
