import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import {
  fallbackTeammateDraft, normalizeDraftSchedule, parseTeammateDraft, pendingTeammateDraft, teammateCommandArgument,
} from '../src/teammate-chat.js';
import { parseSlashCommand } from '../public/mention-autocomplete.js';
import { teammateDraftPrefill } from '../public/teammate-draft-card.js';

test('/teammate and /bot are recognized with or without a description', () => {
  assert.equal(teammateCommandArgument('/teammate watch CI hourly'), 'watch CI hourly');
  assert.equal(teammateCommandArgument('  /BOT   triage issues '), 'triage issues');
  assert.equal(teammateCommandArgument('/teammate'), '');
  assert.equal(teammateCommandArgument('/teammates please'), null);
  assert.equal(teammateCommandArgument('make a /teammate'), null);

  const bare = parseSlashCommand('/teammate');
  assert.equal(bare.command, '/teammate');
  assert.equal(bare.instant, true, 'a bare command opens the dialog right away');
  const described = parseSlashCommand('/bot check CI');
  assert.equal(described.command, '/teammate');
  assert.equal(described.body, 'check CI');
  assert.equal(described.instant, false);
});

test('agent drafts are parsed, with a bad cron falling back to weekday mornings', () => {
  const draft = parseTeammateDraft('```json\n{"name":"CI Watcher.","summary":"Explains CI failures.","instruction":"Check CI.","schedule":"hourly","note":"Assumed the main branch.","revises":false}\n```');
  assert.deepEqual(draft, { name: 'CI Watcher', summary: 'Explains CI failures.', instruction: 'Check CI.', schedule: 'hourly', cron: '', note: 'Assumed the main branch.', revises: false });

  const custom = parseTeammateDraft('Sure! {"name":"Night Owl","instruction":"Summarize the day. Then stop.","schedule":"custom","cron":"0 22 * * *"}');
  assert.equal(custom.schedule, 'custom');
  assert.equal(custom.cron, '0 22 * * *');
  assert.equal(custom.summary, 'Summarize the day.', 'an empty summary comes from the instruction');

  assert.deepEqual(normalizeDraftSchedule('custom', 'not a cron'), { schedule: 'weekday-morning', cron: '' });
  assert.deepEqual(normalizeDraftSchedule('*/30 * * * *', ''), { schedule: 'custom', cron: '*/30 * * * *' });
  assert.equal(parseTeammateDraft('{"name":"","instruction":"x"}'), null);
  assert.equal(parseTeammateDraft('no json here'), null);
});

test('without an agent, a draft still comes from the description', () => {
  const ci = fallbackTeammateDraft('Watch our CI pipeline every hour and tell me why builds fail.');
  assert.equal(ci.name, 'CI Watcher');
  assert.equal(ci.schedule, 'hourly');
  assert.match(ci.instruction, /CI pipeline/);
  assert.ok(ci.note);

  const plain = fallbackTeammateDraft('summarize standup notes');
  assert.equal(plain.name, 'Summarize Standup Notes');
  assert.equal(plain.schedule, 'weekday-morning');

  const changed = fallbackTeammateDraft('run it daily instead', { ...ci, note: '' });
  assert.equal(changed.revises, true);
  assert.equal(changed.schedule, 'daily');
  assert.match(changed.instruction, /run it daily instead$/);
});

test('Edit details opens the dialog with exactly what the chat drafted', () => {
  const prefill = teammateDraftPrefill({ name: 'Night Owl', summary: 'S', instruction: 'I', schedule: 'custom', cron: '0 22 * * *', folderId: 'f1', repoPath: 'C:/repo', runtimeId: 'auto' }, { conversationId: 'c1', messageId: 'm1' });
  assert.deepEqual(prefill, { name: 'Night Owl', summary: 'S', instruction: 'I', schedulePreset: 'custom', cron: '0 22 * * *', folderId: 'f1', repoPath: 'C:/repo', runtimeId: '', draftRef: { conversationId: 'c1', messageId: 'm1' } });
});

test('a teammate is drafted, changed and created from chat', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-teammate-chat-'));
  const env = { DATA_FILE: path.join(dir, 'state.json'), CONVOKE_TEAMMATES_DIR: path.join(dir, 'teammates') };
  const requests = [];
  let reply = { name: 'CI Watcher', summary: 'Explains CI failures.', instruction: 'Check the latest CI runs. Explain failures. Stay quiet while green.', schedule: 'hourly', cron: '', note: '', revises: false };
  const server = createApp({
    env,
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, installed: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async options => {
      requests.push(JSON.parse(options.messages[1].content));
      assert.equal(options.persistent, false);
      return { content: JSON.stringify(reply), runtimeId: 'codex' };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (url, method = 'GET', body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: await res.json() };
  };
  try {
    const { json: { conversation: room } } = await api('/api/conversations', 'POST', { title: 'New chat' });
    const roomId = room?.id || (await api('/api/state')).json.conversations.at(-1).id;
    const send = body => api(`/api/conversations/${roomId}/messages`, 'POST', { body, mode: 'ask', runtimeId: 'codex', model: '', effort: '', webSearch: false });
    const drafts = async () => (await api('/api/state')).json.messages.filter(message => message.conversationId === roomId && message.kind === 'teammate-draft');

    const bare = await send('/teammate');
    assert.equal(bare.status, 200);
    assert.equal(requests.length, 0, 'a bare command explains itself without running an agent');

    const first = await send('/teammate watch CI every hour and explain failures');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(requests[0].request, 'watch CI every hour and explain failures');
    assert.equal(requests[0].previous, undefined);
    let [draft] = await drafts();
    assert.equal(draft.teammateDraft.status, 'draft');
    assert.equal(draft.teammateDraft.name, 'CI Watcher');
    assert.equal(draft.teammateDraft.runtimeId, 'codex');
    assert.match(draft.body, /Teammate draft: \*\*CI Watcher\*\*/);

    reply = { ...reply, schedule: 'daily', revises: true };
    await send('/teammate run it once a day instead');
    assert.equal(requests[1].previous.name, 'CI Watcher', 'the pending draft goes to the agent to change');
    const [old, updated] = await drafts();
    assert.equal(old.teammateDraft.status, 'replaced');
    assert.equal(updated.teammateDraft.schedule, 'daily');
    assert.equal(updated.revisesMessageId, old.id);
    const state = (await api('/api/state')).json;
    assert.equal(pendingTeammateDraft(state.messages, roomId).id, updated.id);

    const stale = await api(`/api/conversations/${roomId}/messages/${old.id}/teammate-draft`, 'POST', { action: 'create' });
    assert.equal(stale.status, 409);

    const created = await api(`/api/conversations/${roomId}/messages/${updated.id}/teammate-draft`, 'POST', { action: 'create' });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.teammate.name, 'CI Watcher');
    assert.equal(created.json.assignment.trigger.kind, 'cron');
    assert.equal(created.json.assignment.trigger.expr, '0 9 * * *');
    assert.equal(created.json.teammate.routing.defaultRuntimeId, 'codex');
    [, draft] = await drafts();
    assert.equal(draft.teammateDraft.status, 'created');
    assert.equal(draft.teammateDraft.teammateId, created.json.teammate.id);

    const again = await api(`/api/conversations/${roomId}/messages/${updated.id}/teammate-draft`, 'POST', { action: 'dismiss' });
    assert.equal(again.status, 409, 'a used draft cannot be dismissed or created twice');

    reply = { ...reply, name: 'Issue Triage', revises: false };
    await send('/bot triage new issues');
    const third = (await drafts()).at(-1);
    assert.equal(third.teammateDraft.name, 'Issue Triage');
    const dismissed = await api(`/api/conversations/${roomId}/messages/${third.id}/teammate-draft`, 'POST', { action: 'dismiss' });
    assert.equal(dismissed.status, 200);
    assert.equal(dismissed.json.teammateDraft.status, 'dismissed');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
