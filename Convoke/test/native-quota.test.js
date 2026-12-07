import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readCursorSdkQuota } from '../src/native-quota.js';
import { runCursorSdk } from '../src/sdk-worker.js';
import { createSdkProvider } from '../src/native-sdk.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

test('Cursor plan reader never exchanges keys or calls a dashboard service', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No network request is permitted'));
  const report = await readCursorSdkQuota({ apiKey: 'fixture-key', backendUrl: 'https://private.invalid', fetchImpl: () => assert.fail('No fetch') });
  assert.equal(report.runtimeId, 'cursor-agent');
  assert.equal(report.status, 'unavailable');
  assert.equal(report.windows.length, 0);
  assert.match(report.reason, /supported SDK/);
});

test('Cursor worker reports unsupported whole-plan quota without creating an agent or using the network', async t => {
  const previous = process.env.CURSOR_API_KEY;
  delete process.env.CURSOR_API_KEY;
  t.after(() => { if (previous === undefined) delete process.env.CURSOR_API_KEY; else process.env.CURSOR_API_KEY = previous; });
  t.mock.method(globalThis, 'fetch', () => assert.fail('No network request is permitted'));
  let credentialReads = 0;
  const sdk = {
    FileCredentialStore: class { async load() { credentialReads++; return { apiKey: 'saved-sdk-key', backendUrl: 'https://private.invalid' }; } },
    Agent: { create: () => assert.fail('Must not create an agent'), resume: () => assert.fail('Must not resume an agent') },
  };
  const packet = { action: 'usage', runtime: { id: 'cursor-agent' }, authPath: '/private/auth.json' };
  const result = await runCursorSdk(packet, () => assert.fail('no events expected'), sdk);
  assert.equal(result.status, 'unavailable');
  assert.equal(credentialReads, 1);
});

test('usage API uses the supported Cursor result for native and CLI connections without calling account quota RPCs', async t => {
  const runtimes = [{ id: 'cursor-agent', name: 'Cursor', enabled: true, transport: 'native' }];
  const server = createApp({
    store: { data: seededData(), save() {} }, env: {},
    detectRuntimesImpl: async () => ({ runtimes }),
    providerHubImpl: { cursorAccount: () => assert.fail('Private account quota must not be called'), close() {} },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = async () => {
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api/usage`);
    assert.equal(result.status, 200);
    const body = await result.json();
    return body.agents.find(agent => agent.runtimeId === 'cursor-agent');
  };
  const native = await get();
  assert.equal(native.status, 'unavailable');
  assert.match(native.reason, /supported SDK/);
  runtimes[0].transport = 'cli';
  const cli = await get();
  assert.equal(cli.status, 'unavailable');
});

test('SDK worker preserves safe quota error metadata for same-account stale handling', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-quota-worker-'));
  try {
    const file = path.join(directory, 'worker.mjs');
    await writeFile(file, `for await (const chunk of process.stdin) {}\nprocess.stdout.write(JSON.stringify({type:'error',message:'Quota unavailable.',code:'network',accountKey:'${'a'.repeat(64)}'})+'\\n');`);
    const { spawn } = await import('node:child_process');
    const sdk = createSdkProvider({ spawnImpl: (exec, args, options) => spawn(exec, [file], options) });
    await assert.rejects(sdk.execute({ action: 'usage', runtime: { id: 'cursor-agent' }, cwd: directory }, { env: {} }), cause => cause.code === 'network' && cause.accountKey === 'a'.repeat(64));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('real Cursor SDK quota worker returns unsupported status without network access and exits normally', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'convoke-quota-exit-'));
  try {
    const shim = path.join(directory, 'fetch-shim.mjs');
    await writeFile(shim, `globalThis.fetch = () => { throw new Error('Network access is forbidden for Cursor plan quota'); };`);
    const sdk = createSdkProvider({ spawnImpl: (exec, args, options) => spawn(exec, ['--import', pathToFileURL(shim).href, ...args], options) });
    const result = await sdk.execute({ action: 'usage', runtime: { id: 'cursor-agent' }, cwd: directory, authPath: path.join(directory, 'absent.json') }, { env: { ...process.env, CURSOR_API_KEY: 'fixture-sdk-key', CURSOR_BACKEND_URL: '' }, timeoutMs: 10000 });
    assert.equal(result.status, 'unavailable');
    assert.equal(result.windows.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
