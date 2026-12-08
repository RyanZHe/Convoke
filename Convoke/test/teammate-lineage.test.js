import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { normalizeLineageStep, summarizeLineage } from '../src/activity.js';
import { appendRunLineage, readRunLineage } from '../src/teammates.js';

const RUNTIMES = [
  { id: 'codex', name: 'Codex', enabled: true, installed: true, transport: 'native' },
  { id: 'claude', name: 'Claude', enabled: true, installed: true, transport: 'native' },
];

test('lineage records commands, file edits, browser actions, MCP calls, and model switches in exact order and survives restart', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-lineage-'));
  const stateFile = path.join(dir, 'state.json');
  const tmDir = path.join(dir, 'teammates');
  const env = { DATA_FILE: stateFile, CONVOKE_TEAMMATES_DIR: tmDir, ANTHROPIC_API_KEY: 'test-key' };

  const server1 = createApp({
    env,
    detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }),
    runTeammateGitImpl: async (_repo, args) => args[0] === 'rev-parse' ? 'deadbee' : 'deadbee Initial commit',
    runLocalAgentImpl: async options => {
      if (options.turnId.endsWith(':observe')) {
        return { content: 'Observed repo changes', model: 'gpt-5.4', usage: { input_tokens: 50, output_tokens: 20 } };
      }
      return {
        content: JSON.stringify({
          summary: 'Drafted update',
          draft: { filename: 'notes.md', content: '# Notes' },
          memoryUpdate: 'Recorded checkpoint deadbee',
        }),
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 80, output_tokens: 40 },
      };
    },
  });

  await new Promise(resolve => server1.listen(0, '127.0.0.1', resolve));
  const base1 = `http://127.0.0.1:${server1.address().port}`;
  let runId;
  let teammateId;
  try {
    const created = await (await fetch(`${base1}/api/teammates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Lineage Scout',
        workspace: { repoPath: dir },
        routing: { defaultRuntimeId: 'codex', stepOverrides: { observe: 'codex', draft: 'claude' } },
        permissions: { allowedDomains: ['github.com'] },
      }),
    })).json();
    teammateId = created.teammate.id;

    const { run } = await (await fetch(`${base1}/api/teammates/${teammateId}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: 'Inspect commits and draft notes' }),
    })).json();
    runId = run.id;

    // Wait for completion.
    const start = Date.now();
    while (Date.now() - start < 4000) {
      const { runs } = await (await fetch(`${base1}/api/teammates/${teammateId}/runs`)).json();
      if (runs.find(r => r.id === runId)?.status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }

    // Append a browser step and an MCP step on the same run to verify full multi-category ordering.
    appendRunLineage(tmDir, teammateId, runId, {
      tier: 1,
      toolName: 'browser.navigate',
      inputSummary: 'https://github.com/convoke',
      outputExcerpt: 'Loaded page',
      durationMs: 42,
      status: 'ok',
    });
    appendRunLineage(tmDir, teammateId, runId, {
      tier: 1,
      toolName: 'mcp.github.list_pull_requests',
      inputSummary: '{"state":"open"}',
      outputExcerpt: '3 PRs',
      durationMs: 85,
      status: 'ok',
    });

    const beforeRestart = await (await fetch(`${base1}/api/runs/${runId}/lineage`)).json();
    const names = beforeRestart.lineage.map(s => s.toolName);
    assert.deepEqual(names, [
      'git.log',
      'teammate.observe',
      'model.switch',
      'teammate.draft',
      'draft.write',
      'memory.update',
      'browser.navigate',
      'mcp.github.list_pull_requests',
    ]);
    assert.deepEqual(
      beforeRestart.lineage.map(s => s.category),
      ['command', 'model', 'model', 'model', 'file', 'file', 'browser', 'mcp'],
    );

    const summary = summarizeLineage(beforeRestart.lineage);
    assert.deepEqual(summary.providers, ['codex', 'claude']);
    assert.equal(summary.stepCount, 8);
  } finally {
    await new Promise(resolve => server1.close(resolve));
  }

  // Restart a fresh server on the same stateFile/teammatesDir and verify lineage survives intact.
  const server2 = createApp({ env, detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }) });
  await new Promise(resolve => server2.listen(0, '127.0.0.1', resolve));
  const base2 = `http://127.0.0.1:${server2.address().port}`;
  try {
    const afterRestart = await (await fetch(`${base2}/api/runs/${runId}/lineage`)).json();
    assert.equal(afterRestart.lineage.length, 8);
    assert.equal(afterRestart.lineage[2].toolName, 'model.switch');
    assert.equal(afterRestart.lineage[2].inputSummary, 'codex → claude');
    assert.equal(readRunLineage(tmDir, teammateId, runId).length, 8);
    assert.equal(normalizeLineageStep({ toolName: 'draft.write', tier: 2 }).category, 'file');
  } finally {
    await new Promise(resolve => server2.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
