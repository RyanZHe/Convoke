import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/core.js';
import { HEADLESS_DEFAULT_PORT, LOCK_FILE, TOKEN_FILE, isTailscaleAddress, listenAddress, parseServeArgs, startHeadless } from '../src/headless.js';
import { readRuntime, runtimeFile, runtimeRequest } from '../src/runtime-connection.js';
import { createTeammate, teammatesRoot } from '../src/teammates.js';
import { HOST_FILE, probeRemoteHost, readHostConfig, remoteHostUrl, validHostConfig, writeHostConfig } from '../desktop/host.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const RUNTIMES = [{ id: 'claude', name: 'Claude', enabled: true, installed: true, transport: 'native' }];

function raw(url, { host, token, method = 'GET', origin } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = request({ hostname: target.hostname, port: target.port, path: target.pathname, method, headers: { Host: host || target.host, ...(token ? { 'X-Convoke-Token': token } : {}), ...(origin ? { Origin: origin, 'Content-Type': 'application/json' } : {}) } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.once('error', reject);
    req.end(method === 'GET' ? undefined : '{}');
  });
}

test('the headless host listens only on loopback or Tailscale addresses', () => {
  assert.equal(listenAddress(), '127.0.0.1');
  assert.equal(listenAddress('localhost'), '127.0.0.1');
  assert.equal(listenAddress('100.101.102.103'), '100.101.102.103');
  assert.equal(listenAddress('fd7a:115c:a1e0::1'), 'fd7a:115c:a1e0::1');
  for (const address of ['0.0.0.0', '::', '192.168.1.20', '10.0.0.4', '100.128.0.1', '8.8.8.8', 'example.com']) {
    assert.throws(() => listenAddress(address), /loopback or a Tailscale address/, address);
  }
  assert.equal(isTailscaleAddress('100.63.255.255'), false);
  assert.equal(isTailscaleAddress('100.64.0.0'), true);

  const options = parseServeArgs(['--port', '4100', '--label', '  VPS   Frankfurt ', '--allow-host', 'Convoke-VPS.tailnet.ts.net.', '--data', 'x'], { CONVOKE_HOME: '/srv/convoke' });
  assert.equal(options.port, 4100);
  assert.equal(options.label, 'VPS Frankfurt');
  assert.deepEqual(options.allowHosts, ['convoke-vps.tailnet.ts.net']);
  assert.equal(options.dataDir, path.resolve('x'));
  assert.equal(parseServeArgs([], { CONVOKE_HOME: '/srv/convoke' }).dataDir, path.resolve('/srv/convoke'));
  assert.equal(parseServeArgs([]).port, HEADLESS_DEFAULT_PORT);
  assert.throws(() => parseServeArgs(['--port', '0']), /port/);
  assert.throws(() => parseServeArgs(['--allow-host', 'evil host']), /Invalid --allow-host/);
  assert.throws(() => parseServeArgs(['--verbose']), /Unknown option/);
});

test('the desktop attaches only to HTTPS, an SSH tunnel, or a Tailscale address', async () => {
  assert.equal(remoteHostUrl('https://convoke-vps.tailnet.ts.net/'), 'https://convoke-vps.tailnet.ts.net');
  assert.equal(remoteHostUrl('http://127.0.0.1:3789'), 'http://127.0.0.1:3789');
  assert.equal(remoteHostUrl('http://100.90.1.2:3789'), 'http://100.90.1.2:3789');
  for (const url of ['http://vps.example.com:3789', 'http://192.168.1.5:3789', 'https://user:pw@host', 'https://host/path', 'https://host/?q=1', 'ftp://host', '']) {
    assert.equal(remoteHostUrl(url), null, url);
  }
  const token = 'c'.repeat(64);
  assert.equal(validHostConfig({ url: 'https://h.ts.net', token: 'short' }), null);
  assert.deepEqual(validHostConfig({ url: 'https://h.ts.net', token }), { kind: 'remote', url: 'https://h.ts.net', token, label: 'h.ts.net' });

  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-host-'));
  try {
    assert.deepEqual(await readHostConfig(dir), { kind: 'local' });
    await writeHostConfig(dir, { kind: 'remote', url: 'https://h.ts.net', token, label: 'VPS' });
    assert.deepEqual(await readHostConfig(dir), { kind: 'remote', url: 'https://h.ts.net', token, label: 'VPS' });
    if (process.platform !== 'win32') assert.equal(statSync(path.join(dir, HOST_FILE)).mode & 0o777, 0o600);
    await writeHostConfig(dir, null);
    assert.deepEqual(await readHostConfig(dir), { kind: 'local' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('convoke serve runs teammates on schedule without the desktop and keeps the Brief ready for reconnects', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'convoke-headless-'));
  const prompts = [];
  // Seed a teammate whose weekday check was due while nobody had the desktop open.
  const store = new Store(path.join(dataDir, 'state.json'));
  const root = teammatesRoot({}, store.filename);
  const { teammate, assignment } = createTeammate(store.data, root, {
    name: 'Release Scout', instruction: 'Draft release notes.', routing: { defaultRuntimeId: 'claude' },
    trigger: { kind: 'interval', everyMinutes: 60 },
  });
  store.data.teammateAssignments.find(item => item.id === assignment.id).nextAt = new Date(Date.now() - 60_000).toISOString();
  store.save();

  const options = {
    dataDir, port: 0, label: 'VPS', allowHosts: ['convoke-vps.tailnet.ts.net'], env: { ANTHROPIC_API_KEY: 'k' },
    appOptions: {
      detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }),
      runLocalAgentImpl: async options => {
        prompts.push(options.turnId);
        return { content: '```convoke-teammate\n' + JSON.stringify({ summary: 'Drafted v0.3.0', proposedAction: { actionType: 'github.release.publish', destination: 'github.com/x/y/releases', title: 'Publish v0.3.0?', payload: '# v0.3.0' }, message: 'Drafted v0.3.0.' }) + '\n```' };
      },
    },
  };
  const host = await startHeadless(options);
  try {
    assert.match(host.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const token = (await readFile(path.join(dataDir, TOKEN_FILE), 'utf8')).trim();
    assert.equal(token, host.token);
    if (process.platform !== 'win32') assert.equal(statSync(path.join(dataDir, TOKEN_FILE)).mode & 0o777, 0o600);
    await assert.rejects(startHeadless(options), /already serving/);

    // The local CLI finds it through the same authenticated descriptor as the desktop runtime.
    const runtime = await readRuntime(dataDir);
    assert.equal(runtime.mode, 'headless');
    const health = await runtimeRequest(runtime, '/api/runtime/health');
    assert.deepEqual(health.host, { mode: 'headless', label: 'VPS', alwaysOn: true });
    assert.deepEqual(await probeRemoteHost({ url: host.url, token }).then(item => item.protocol), 1);
    await assert.rejects(probeRemoteHost({ url: host.url, token: 'd'.repeat(64) }));

    // Host names other than loopback and the ones allowed are refused, even with the token.
    assert.equal(await raw(`${host.url}/api/state`, { token, host: 'evil.example' }), 403);
    assert.equal(await raw(`${host.url}/api/state`, { token, host: 'evil@127.0.0.1' }), 403);
    assert.equal(await raw(`${host.url}/api/state`, { token, host: 'convoke-vps.tailnet.ts.net' }), 200);
    assert.equal(await raw(`${host.url}/api/spaces`, { token, method: 'POST', host: 'convoke-vps.tailnet.ts.net', origin: 'https://evil.example' }), 403);
    assert.equal(await raw(`${host.url}/api/spaces`, { token, method: 'POST', host: 'convoke-vps.tailnet.ts.net', origin: 'null' }), 403);
    assert.equal(await raw(`${host.url}/api/state`, { host: 'convoke-vps.tailnet.ts.net' }), 401, 'the token is still required');

    // The schedule fires on the headless host; a reconnecting desktop or phone reads the Brief.
    const deadline = Date.now() + 6000;
    let brief;
    while (Date.now() < deadline) {
      brief = await runtimeRequest(runtime, '/api/brief');
      if (brief.pendingDecisions?.length) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(brief.pendingDecisions[0].title, 'Publish v0.3.0?');
    assert.equal(brief.pendingDecisions[0].teammateId, teammate.id);
    assert.ok(prompts.some(id => id.startsWith('teammate:')));
    const state = await runtimeRequest(runtime, '/api/state');
    assert.deepEqual(state.runtimeHost, { mode: 'headless', label: 'VPS', alwaysOn: true });
  } finally {
    await host.stop();
  }
  assert.equal(existsSync(runtimeFile(dataDir)), false);
  assert.equal(existsSync(path.join(dataDir, LOCK_FILE)), false);
  const again = await startHeadless({ ...options, appOptions: { detectRuntimesImpl: async () => ({ runtimes: [] }) } });
  try {
    assert.equal(again.token, (await readFile(path.join(dataDir, TOKEN_FILE), 'utf8')).trim(), 'the token survives restarts');
  } finally {
    await again.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('the convoke CLI serves, answers commands against the headless host, and stops it', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'convoke-serve-cli-'));
  const port = await new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
  });
  const env = { ...process.env, CONVOKE_HOME: dataDir, CONVOKE_PROFILE: dataDir };
  const child = spawn(process.execPath, [cli, 'serve', '--port', String(port), '--label', 'CI box'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = args => new Promise((resolve, reject) => {
    const command = spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    command.stdout.on('data', chunk => { out += chunk; });
    command.stderr.on('data', chunk => { err += chunk; });
    command.once('error', reject);
    command.once('close', code => code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err || `exit ${code}`)));
  });
  try {
    const started = await new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      child.stdout.on('data', chunk => {
        out += chunk;
        if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0]));
      });
      child.stderr.on('data', chunk => { err += chunk; });
      child.once('exit', code => reject(new Error(`serve exited ${code}: ${err}`)));
    });
    assert.equal(started.serving, `http://127.0.0.1:${port}`);
    assert.equal(started.label, 'CI box');
    const { token } = await run(['token', '--data', dataDir]);
    assert.match(token, /^[a-f0-9]{64}$/);
    const listed = await run(['list']);
    assert.deepEqual(listed.conversations, []);
    const exited = new Promise(resolve => child.once('exit', resolve));
    await run(['stop']);
    await exited;
    assert.equal(existsSync(runtimeFile(dataDir)), false);
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true });
  }
});
