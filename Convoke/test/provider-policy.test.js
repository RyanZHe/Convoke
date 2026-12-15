import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

// Phase 0 boundary: no shipped module reads provider sign-ins, renews their tokens, or calls private account endpoints.
test('no app module extracts provider credentials, renews tokens, or calls private usage endpoints', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const sources = [];
  for (const dir of ['src', 'desktop', 'public', 'plugins']) {
    for (const entry of await readdir(new URL(`../${dir}/`, import.meta.url), { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(?:c|m)?js$/.test(entry.name)) sources.push(path.join(entry.parentPath, entry.name));
    }
  }
  assert.ok(sources.length > 100, 'the scan covers the app');
  const forbidden = /state\.vscdb|cursorAuth\/|WorkosCursorSessionToken|api\/oauth\/|cursor\.com\/api\/usage|safeStorage|find-generic-password|refreshToken:\s*true/;
  const roomIssuer = fileURLToPath(new URL('../src/agent-room-oauth.js', import.meta.url));
  const networkIssuer = fileURLToPath(new URL('../src/agent-network-oauth.js', import.meta.url));
  const oauthGateway = fileURLToPath(new URL('../src/agent-room-gateway.js', import.meta.url));
  const ownIssuers = new Set([roomIssuer, networkIssuer]);
  for (const file of sources) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, forbidden, file);
    if (ownIssuers.has(file)) {
      // Convoke issues and rotates only its own grants. Keep these modules free of
      // provider clients, file readers and outbound requests, including token exchanges.
      const imports = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(match => match[1]);
      if (file === roomIssuer) assert.deepEqual(imports, ['node:crypto']);
      else assert.deepEqual(imports, ['node:crypto', './agent-network-contract.js', './agent-room-oauth.js']);
      assert.doesNotMatch(source, /\b(?:fetch|request|require|import|WebSocket|XMLHttpRequest)\s*\(|process\.|readFile|https?:\/\/[^\s'"]+\/oauth\/token/, file);
    } else if (file === oauthGateway) {
      // The dedicated local gateway routes Convoke's own OAuth endpoints, never provider sign-ins.
      assert.deepEqual([...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(match => match[1]).filter(name => !name.startsWith('node:')), [
        './agent-room-oauth.js', './agent-room-https.js', './agent-room-funnel.js', './agent-room.js',
        './agent-network-contract.js', './agent-network-oauth.js',
      ]);
    } else assert.doesNotMatch(source, /refresh_token|grant_type|oauth\/token/, file);
    // A provider's own sign-in file may be stat()ed to notice an account change, never opened.
    for (const line of source.split('\n').filter(text => /\.credentials\.json/.test(text))) {
      assert.equal(path.basename(file), 'provider-hub.js', `${file} mentions Claude's credential file`);
      assert.doesNotMatch(line, /readFile|createReadStream|open\(/, file);
    }
  }
});
