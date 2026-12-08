import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { MCP_CONNECTOR_PRESETS, classifyMcpToolTier } from '../src/teammate-mcp.js';
import { SENTINEL_TIERS } from '../src/teammate-decisions.js';

test('MCP connector presets and tier mapping prevent write-tool downgrade', () => {
  const ids = MCP_CONNECTOR_PRESETS.map(p => p.id);
  for (const expected of ['github', 'linear', 'gmail', 'google_calendar', 'slack', 'notion']) {
    assert.ok(ids.includes(expected), `missing curated preset ${expected}`);
  }
  assert.equal(classifyMcpToolTier('gmail', 'list'), SENTINEL_TIERS.OBSERVE);
  assert.equal(classifyMcpToolTier('gmail', 'createDraft'), SENTINEL_TIERS.PREPARE);
  assert.equal(classifyMcpToolTier('gmail', 'send'), SENTINEL_TIERS.EXTERNAL_ACT);
  // Attempting to downgrade gmail.send to Tier 1 is refused.
  assert.equal(classifyMcpToolTier('gmail', 'send', { teammatePermissions: { mcpToolTiers: { 'gmail.send': 1 } } }), SENTINEL_TIERS.EXTERNAL_ACT);
});

test('read-only MCP executes silently while write-tagged MCP pauses with a Tier 3 Decision Card and executes only after approval', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-tm-mcp-'));
  const mcpCalls = [];
  const mcpServer = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    mcpCalls.push({ auth: req.headers.authorization, method: body.method, params: body.params });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: body.id,
      result: { ok: true, tool: body.params.name, echo: body.params.arguments },
    }));
  });
  await new Promise(resolve => mcpServer.listen(0, '127.0.0.1', resolve));
  const mcpUrl = `http://127.0.0.1:${mcpServer.address().port}/mcp`;

  const server = createApp({
    env: {
      DATA_FILE: path.join(dir, 'state.json'),
      CONVOKE_TEAMMATES_DIR: path.join(dir, 'teammates'),
      GMAIL_MCP_TOKEN: 'secret-gmail-token',
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jsonHeaders = { 'Content-Type': 'application/json' };

  try {
    // Curated presets endpoint works.
    const presetsRes = await (await fetch(`${base}/api/mcp/presets`)).json();
    assert.equal(presetsRes.presets.length, 6);

    // Register Gmail Streamable HTTP MCP server in Workspace Tools with explicit tier tags.
    const putTools = await fetch(`${base}/api/settings/workspace-tools`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({
        items: [{
          id: 'gmail',
          kind: 'mcp',
          name: 'Gmail',
          url: mcpUrl,
          tokenEnv: 'GMAIL_MCP_TOKEN',
          tools: ['list', 'createDraft', 'send'],
          toolTiers: { list: 1, createDraft: 2, send: 3 },
        }],
      }),
    });
    assert.equal(putTools.status, 200);

    // Create teammate allowed to use gmail MCP.
    const { teammate } = await (await fetch(`${base}/api/teammates`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ name: 'Inbox Pilot', permissions: { allowedMcpServers: ['gmail'] } }),
    })).json();

    // 1. Tier 1 read-only MCP tool executes silently and passes bearer token from env.
    const readRes = await fetch(`${base}/api/teammates/${teammate.id}/mcp/call`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ serverId: 'gmail', toolName: 'list', arguments: { label: 'INBOX' } }),
    });
    assert.equal(readRes.status, 200);
    const readBody = await readRes.json();
    assert.equal(readBody.status, 'ok');
    assert.equal(readBody.tier, 1);
    assert.equal(mcpCalls.length, 1);
    assert.equal(mcpCalls[0].auth, 'Bearer secret-gmail-token');
    assert.equal(mcpCalls[0].params.name, 'list');

    // 2. Tier 3 write-tagged MCP tool pauses BEFORE hitting the remote server and creates a Decision Card in Today's Brief.
    const writeRes = await fetch(`${base}/api/teammates/${teammate.id}/mcp/call`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ serverId: 'gmail', toolName: 'send', arguments: { to: 'team@example.com', subject: 'v0.2.4' } }),
    });
    assert.equal(writeRes.status, 202);
    const writeBody = await writeRes.json();
    assert.equal(writeBody.status, 'waiting_decision');
    assert.equal(writeBody.tier, 3);
    assert.equal(mcpCalls.length, 1, 'Tier 3 MCP write must NOT call remote server before host approval');

    const brief = await (await fetch(`${base}/api/brief`)).json();
    assert.equal(brief.pendingDecisions.length, 1);
    const dec = brief.pendingDecisions[0];
    assert.equal(dec.actionType, 'mcp.write');
    assert.equal(dec.destination, 'gmail/send');

    // 3. Approving the Decision Card executes the exact MCP call!
    const approveRes = await fetch(`${base}/api/decisions/${dec.id}/resolve`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ action: 'approve', expectedSha256: dec.payloadSha256 }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal(mcpCalls.length, 2);
    assert.equal(mcpCalls[1].params.name, 'send');
    assert.deepEqual(mcpCalls[1].params.arguments, { to: 'team@example.com', subject: 'v0.2.4' });

    // 4. Disallowed MCP server returns 403.
    const blocked = await fetch(`${base}/api/teammates/${teammate.id}/mcp/call`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ serverId: 'slack', toolName: 'postMessage', arguments: { text: 'hi' } }),
    });
    assert.equal(blocked.status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => mcpServer.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
