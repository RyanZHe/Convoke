import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { autonomousProviderProblem, canRunAutonomousTeammate } from '../src/provider-capabilities.js';
import { createProviderHub } from '../src/provider-hub.js';
import { seededData } from './fixtures.js';

const messages = [{ role: 'system', content: 'System' }, { role: 'user', content: 'Work' }];

test('autonomous account policy is manual, conservative, and never rotates accounts', () => {
  const nativeClaude = { id: 'claude', enabled: true, transport: 'native' };
  assert.equal(canRunAutonomousTeammate('claude', { runtime: nativeClaude, env: {} }), false);
  assert.match(autonomousProviderProblem(nativeClaude, {}), /official CLI connection/);
  assert.equal(canRunAutonomousTeammate('claude', { runtime: { ...nativeClaude, transport: 'cli' }, env: {} }), true);
  for (const env of [{ ANTHROPIC_API_KEY: 'key' }, { CLAUDE_CODE_USE_BEDROCK: '1' }, { CLAUDE_CODE_USE_VERTEX: '1' }, { CLAUDE_CODE_USE_FOUNDRY: '1' }]) {
    assert.equal(canRunAutonomousTeammate('claude', { runtime: nativeClaude, env }), true);
  }
  assert.equal(canRunAutonomousTeammate('codex', { runtime: { id: 'codex', enabled: true, transport: 'native' }, env: {} }), true);
  assert.equal(canRunAutonomousTeammate('claude', { runtime: { ...nativeClaude, enabled: false }, env: { ANTHROPIC_API_KEY: 'key' } }), false);
  assert.equal(canRunAutonomousTeammate('unknown', { runtime: { id: 'unknown', enabled: true }, env: {} }), false);
});

test('provider hub blocks unattended consumer OAuth SDK runs before invoking an adapter, while preserving interactive and official CLI paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-provider-policy-'));
  const env = {};
  let nativeCalls = 0, cliCalls = 0;
  const hub = createProviderHub({
    store: { data: seededData(), save() {} }, root, env,
    legacyRunner: { async run() { cliCalls++; return { content: 'CLI answer' }; }, cancelAll() {} },
    antigravity: { close() {} },
    adapters: { claude: { async sendTurn() { nativeCalls++; return { content: 'SDK answer' }; }, async close() {} } },
  });
  const runtime = { id: 'claude', name: 'Claude', enabled: true, transport: 'native', executablePath: process.execPath };
  const options = { runtime, conversationId: 'policy-chat', turnId: 'turn', persistent: false, messages };
  try {
    await assert.rejects(hub.run({ ...options, unattended: true }), error => error.code === 'provider_auth' && /ANTHROPIC_API_KEY/.test(error.message));
    assert.equal(nativeCalls, 0);
    assert.equal(cliCalls, 0);

    await hub.run(options);
    assert.equal(nativeCalls, 1, 'interactive use is unchanged');

    await hub.run({ ...options, runtime: { ...runtime, transport: 'cli' }, unattended: true });
    assert.equal(cliCalls, 1, 'the official CLI remains available for a personal subscription');

    env.ANTHROPIC_API_KEY = 'fixture-key';
    await hub.run({ ...options, unattended: true });
    assert.equal(nativeCalls, 2, 'explicit API billing enables unattended SDK use');
  } finally {
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
});
