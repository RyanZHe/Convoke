import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.js';
import { Store } from '../src/core.js';
import { setSharedAgentUse, teamRoom, teamRooms } from '../src/team.js';
import { createTeammate, deleteTeammate, teammatesRoot } from '../src/teammates.js';
import { createTeammateRunner } from '../src/teammate-runner.js';
import {
  MAX_CHAIN_RUNS, MAX_SPACE_HOPS, SPACE_NOTES_FILE, createSpace, createSpaceRouter, deleteSpace, migrateSpaces,
  planHandoffs, publicSpacesState, readSpaceNotes, spaceMentions, spacesRoot, updateSpace,
} from '../src/spaces.js';

const RUNTIMES = [
  { id: 'codex', name: 'Codex', enabled: true, installed: true, transport: 'native' },
  { id: 'claude', name: 'Claude', enabled: true, installed: true, transport: 'native' },
];

async function workspace(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  const stateFile = path.join(dir, 'state.json');
  const store = new Store(stateFile);
  return { dir, stateFile, store, root: teammatesRoot({}, stateFile), spaces: spacesRoot({}, stateFile) };
}

const reply = (message, extra = {}) => ({
  content: '```convoke-teammate\n' + JSON.stringify({ summary: message.slice(0, 60), noChanges: false, message, ...extra }) + '\n```',
  usage: { input_tokens: 10, output_tokens: 5 },
});

async function settle(store, predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Timed out waiting for Space runs');
}

test('a Space links teammates, members, pinned folders, and SPACE.md notes, and shares through Team permissions', async () => {
  const { dir, store, root, spaces } = await workspace('convoke-spaces-');
  try {
    const research = createTeammate(store.data, root, { name: 'Research Lead' }).teammate;
    const scout = createTeammate(store.data, root, { name: 'Release Scout' }).teammate;
    store.data.folders.push({ id: 'fld_convoke', name: 'Convoke' });
    store.data.team = { members: [{ id: 'mem_ana', name: 'Ana', role: 'member' }, { id: 'mem_bo', name: 'Bo', role: 'member' }] };

    assert.throws(() => createSpace(store.data, spaces, { name: ' ' }), /name/);
    assert.throws(() => createSpace(store.data, spaces, { name: 'X', teammateIds: ['tm_ghost'] }), /Unknown teammate/);
    assert.throws(() => createSpace(store.data, spaces, { name: 'X', access: 'agents' }), error => error.status === 409, 'agents access needs the shared-use confirmation');

    const { space, conversation } = createSpace(store.data, spaces, {
      name: 'convoke-v0.2',
      teammateIds: [research.id, scout.id],
      memberIds: ['mem_ana'],
      pinnedFolderIds: ['fld_convoke'],
      notes: 'Release target: Friday. Keep experimental flags gated.',
      access: 'chat',
    });
    assert.match(space.id, /^spc_convoke-v0-2/);
    assert.equal(conversation.spaceId, space.id);
    assert.equal(readSpaceNotes(spaces, space.id), 'Release target: Friday. Keep experimental flags gated.');
    assert.ok(fs.existsSync(path.join(spaces, space.id, SPACE_NOTES_FILE)));
    assert.deepEqual(conversation.team.memberIds, ['mem_ana']);
    assert.equal(publicSpacesState(store.data)[0].access, 'chat');

    // Only the Space's members see its room.
    const [ana, bo] = store.data.team.members;
    assert.ok(teamRoom(store.data, conversation.id, ana));
    assert.equal(teamRoom(store.data, conversation.id, bo), null);
    assert.deepEqual(teamRooms(store.data, bo).map(room => room.id), []);

    assert.throws(() => updateSpace(store.data, spaces, space.id, { name: 'Renamed' }, { revision: 99 }), error => error.stale);
    assert.throws(() => updateSpace(store.data, spaces, space.id, { access: 'agents' }), error => error.status === 409);
    setSharedAgentUse(store.data, true);
    updateSpace(store.data, spaces, space.id, { name: 'convoke-v0.3', access: 'agents', memberIds: [], notes: '# New notes' }, { revision: 1 });
    assert.equal(conversation.title, 'convoke-v0.3');
    assert.equal(conversation.team.access, 'agents');
    assert.equal(conversation.team.memberIds, undefined, 'a Space without members is open to every Team member');
    assert.ok(teamRoom(store.data, conversation.id, bo));
    assert.equal(readSpaceNotes(spaces, space.id), '# New notes');

    // Removing a teammate or folder drops it from Spaces.
    deleteTeammate(store.data, root, scout.id);
    store.data.folders = [];
    migrateSpaces(store.data);
    assert.deepEqual(store.data.spaces[0].teammateIds, [research.id]);
    assert.deepEqual(store.data.spaces[0].pinnedFolderIds, []);

    deleteSpace(store.data, spaces, space.id);
    assert.equal(store.data.spaces.length, 0);
    assert.equal(store.data.conversations.some(room => room.id === conversation.id), false, 'an empty Space room is removed');
    assert.equal(fs.existsSync(path.join(spaces, space.id)), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('@mentions name teammates in the Space by name or slug and never self-route', async () => {
  const { dir, store, root, spaces } = await workspace('convoke-space-mentions-');
  try {
    const research = createTeammate(store.data, root, { name: 'Research Lead' }).teammate;
    const scout = createTeammate(store.data, root, { name: 'Release Scout' }).teammate;
    const outsider = createTeammate(store.data, root, { name: 'Outsider' }).teammate;
    const { space } = createSpace(store.data, spaces, { name: 'v0.2', teammateIds: [research.id, scout.id] });

    assert.deepEqual(spaceMentions(store.data, space, '@release-scout then @Research Lead please').ids, [scout.id, research.id]);
    assert.deepEqual(spaceMentions(store.data, space, '@ReleaseScout ok').ids, [scout.id]);
    assert.deepEqual(spaceMentions(store.data, space, 'mail scout@release-scout.dev or @Outsider').ids, [], 'emails and teammates outside the Space are ignored');
    assert.deepEqual(spaceMentions(store.data, space, '@Release Scouting').ids, []);
    assert.equal(spaceMentions(store.data, space, 'hey @all').all, true);

    assert.deepEqual(planHandoffs(store.data, space, '@all').targets, [research.id, scout.id], 'people may ask everyone');
    assert.deepEqual(planHandoffs(store.data, space, '@all @Research Lead', { fromTeammateId: scout.id }).targets, [research.id], 'teammates hand off only by name');
    assert.deepEqual(planHandoffs(store.data, space, '@Research Lead', { fromTeammateId: research.id }).targets, []);
    const limited = planHandoffs(store.data, space, '@Research Lead', { fromTeammateId: scout.id, hop: MAX_SPACE_HOPS });
    assert.deepEqual(limited.blocked, [{ teammateId: research.id, reason: 'hop-limit' }]);
    const busy = planHandoffs(store.data, space, '@Research Lead', { fromTeammateId: scout.id, chainRuns: MAX_CHAIN_RUNS });
    assert.deepEqual(busy.blocked, [{ teammateId: research.id, reason: 'run-limit' }]);
    store.data.teammates.find(item => item.id === research.id).paused = true;
    assert.deepEqual(planHandoffs(store.data, space, '@Research Lead').blocked, [{ teammateId: research.id, reason: 'paused' }]);
    assert.ok(outsider);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('two teammates collaborate in one Space and their handoff chain stops after the hop limit', async () => {
  const { dir, store, root, spaces } = await workspace('convoke-space-chain-');
  try {
    const research = createTeammate(store.data, root, { name: 'Research Lead', routing: { defaultRuntimeId: 'codex' } }).teammate;
    const scout = createTeammate(store.data, root, { name: 'Release Scout', routing: { defaultRuntimeId: 'claude' } }).teammate;
    const { space, conversation } = createSpace(store.data, spaces, {
      name: 'convoke-v0.2', teammateIds: [research.id, scout.id], notes: 'Release target: Friday.',
    });
    store.save();
    const prompts = [];
    let router;
    const runner = createTeammateRunner({
      store, root, env: { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k' },
      detectRuntimes: async () => ({ runtimes: RUNTIMES }),
      spaces: { context: info => router.context(info), afterReply: info => router.afterReply(info) },
      run: async options => {
        prompts.push({ runtime: options.runtime.id, conversationId: options.conversationId, system: options.messages[0].content, user: options.messages[1].content });
        // Each teammate keeps handing the work back to the other, which would loop forever without a limit.
        return options.runtime.id === 'codex'
          ? reply('PR #12 changes the Brief layout. @Release Scout please update the release draft.')
          : reply('Draft updated. @Research Lead can you double-check the wording?');
      },
    });
    router = createSpaceRouter({ store, root: spaces, runner });

    const posted = router.post(space.id, { body: '@Research Lead analyse PR #12 for the release.' });
    assert.equal(posted.runIds.length, 1);
    await settle(store, () => store.data.messages.some(message => message.conversationId === conversation.id && message.kind === 'info'));
    await settle(store, () => !runner.isBusy?.() && store.data.teammateRuns.every(run => !['queued', 'running'].includes(run.status)));

    const spaceRuns = store.data.teammateRuns.filter(run => run.space?.id === space.id);
    assert.equal(spaceRuns.length, MAX_SPACE_HOPS + 1, 'the first request plus three handoffs');
    assert.deepEqual(spaceRuns.map(run => run.space.hop), [0, 1, 2, 3]);
    assert.deepEqual(spaceRuns.map(run => run.teammateId), [research.id, scout.id, research.id, scout.id]);
    assert.equal(new Set(spaceRuns.map(run => run.space.chainId)).size, 1);
    assert.ok(spaceRuns.every(run => run.assignmentId === null && run.quiet === false));

    const roomMessages = store.data.messages.filter(message => message.conversationId === conversation.id);
    assert.equal(roomMessages.filter(message => message.teammateId).length, 4, 'every reply lands in the Space');
    assert.match(roomMessages.at(-1).body, /Handoff limit reached \(3 hops\)\. Research Lead was not asked/);
    assert.equal(roomMessages[0].teamNote, true, 'a person’s Space message has no chat-agent prompt actions');

    // Teammates see the shared notes, the conversation so far, and who else they can hand off to.
    assert.ok(prompts.every(prompt => prompt.conversationId === conversation.id));
    assert.match(prompts[0].system, /=== SPACE\.md \(shared notes for the "convoke-v0\.2" Space\) ===\nRelease target: Friday\./);
    assert.match(prompts[0].user, /Other teammates in this Space: @Release Scout\./);
    assert.match(prompts[0].user, /Instruction: @Research Lead analyse PR #12/);
    assert.match(prompts[1].user, /You were asked by Research Lead/);
    assert.match(prompts[1].user, /Recent Space conversation:[\s\S]*Research Lead: PR #12 changes the Brief layout/);
    assert.match(prompts[3].user, /reached the handoff limit/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('people post in a Space through the host API and Team members ask teammates only when allowed', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-space-api-'));
  const stateFile = path.join(dir, 'state.json');
  const token = 'space-host-token';
  const asked = [];
  const server = createApp({
    env: { DATA_FILE: stateFile, ANTHROPIC_API_KEY: 'k' },
    accessToken: token,
    detectRuntimesImpl: async () => ({ runtimes: RUNTIMES }),
    runLocalAgentImpl: async options => {
      asked.push(options.messages.map(message => message.content).join('\n'));
      return reply('On it.');
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (route, init = {}) => {
    const res = await fetch(base + route, { ...init, headers: { 'Content-Type': 'application/json', 'X-Convoke-Token': token } });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    const created = await api('/api/teammates', { method: 'POST', body: JSON.stringify({ name: 'Release Scout', routing: { defaultRuntimeId: 'claude' } }) });
    assert.equal(created.status, 201);
    const teammateId = created.data.teammate.id;
    const made = await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Launch', teammateIds: [teammateId], notes: 'Ship Friday.' }) });
    assert.equal(made.status, 201);
    const { space, conversation } = made.data;
    assert.ok(made.data.state.spaces.some(item => item.id === space.id));

    const detail = await api(`/api/spaces/${space.id}`);
    assert.equal(detail.data.notes, 'Ship Friday.');
    assert.equal((await api(`/api/spaces/${space.id}/notes`, { method: 'PUT', body: JSON.stringify({ notes: 'Ship Monday.' }) })).status, 200);
    assert.equal((await api(`/api/spaces/${space.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Launch 2', revision: 7 }) })).status, 409);

    // The ordinary chat composer routes a Space message to the teammates it names.
    const sent = await api(`/api/conversations/${conversation.id}/messages`, { method: 'POST', body: JSON.stringify({ body: '@Release Scout draft the notes', mode: 'ask', runtimeId: 'auto' }) });
    assert.equal(sent.status, 202);
    assert.equal(sent.data.runIds.length, 1);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !asked.length) await new Promise(resolve => setTimeout(resolve, 15));
    assert.match(asked[0], /Ship Monday\./, 'teammates read the latest SPACE.md');
    const retry = await api(`/api/conversations/${conversation.id}/messages/${sent.data.message.id}/retry`, { method: 'POST', body: '{}' });
    assert.equal(retry.status, 409);
    const note = await api(`/api/spaces/${space.id}/messages`, { method: 'POST', body: JSON.stringify({ body: 'Status check, no mentions.' }) });
    assert.deepEqual(note.data.runIds, [], 'a message without a mention is a note to the room');

    // A member's ask reaches teammates only after the host's shared-agent confirmation and agents access.
    assert.equal((await api(`/api/spaces/${space.id}`, { method: 'PATCH', body: JSON.stringify({ access: 'agents' }) })).status, 409);
    assert.equal((await api('/api/team/agent-use', { method: 'PUT', body: JSON.stringify({ allowed: true }) })).status, 200);
    const shared = await api(`/api/spaces/${space.id}`, { method: 'PATCH', body: JSON.stringify({ access: 'agents' }) });
    assert.equal(shared.data.space.access, 'agents');
    const room = (await api('/api/state')).data.conversations.find(item => item.id === conversation.id);
    assert.equal(room.team.access, 'agents');

    assert.equal((await api(`/api/spaces/${space.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await api(`/api/spaces/${space.id}`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Team server routes a member’s Space ask through the same gate', async () => {
  const { dir, store, root, spaces } = await workspace('convoke-space-member-');
  try {
    const scout = createTeammate(store.data, root, { name: 'Release Scout' }).teammate;
    store.data.team = { members: [{ id: 'mem_ana', name: 'Ana', role: 'member' }] };
    const { space, conversation } = createSpace(store.data, spaces, { name: 'Launch', teammateIds: [scout.id], access: 'chat' });
    const queued = [];
    const router = createSpaceRouter({ store, root: spaces, runner: { enqueueRun: (id, options) => { queued.push({ id, options }); return { run: { id: `run_${queued.length}` } }; } } });
    const ana = store.data.team.members[0];

    assert.throws(() => router.post(space.id, { body: '@Release Scout hi', author: { kind: 'member', member: ana }, ask: true }), error => error.status === 403);
    const noteOnly = router.post(space.id, { body: '@Release Scout fyi', author: { kind: 'member', member: ana }, ask: false });
    assert.deepEqual(noteOnly.runIds, []);
    assert.equal(noteOnly.message.member.name, 'Ana');

    setSharedAgentUse(store.data, true);
    conversation.team.access = 'agents';
    const askedNow = router.post(space.id, { body: '@Release Scout please draft', author: { kind: 'member', member: ana }, ask: true });
    assert.equal(askedNow.runIds.length, 1);
    assert.equal(queued[0].options.space.from, 'Ana');
    assert.equal(queued[0].options.triggerReason, 'space');

    // A member not listed in space.memberIds is refused directly by spaceRouter.post as defense in depth.
    updateSpace(store.data, spaces, space.id, { memberIds: ['mem_ana'] });
    assert.throws(
      () => router.post(space.id, { body: '@Release Scout hi', author: { kind: 'member', member: { id: 'mem_bo', name: 'Bo' } }, ask: false }),
      error => error.status === 403,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pinned folders inject project brief, repositories, open tasks, and active features into Space teammate context', async () => {
  const { dir, store, root, spaces } = await workspace('convoke-space-pinned-');
  try {
    store.data.folders.push(
      { id: 'fld_pinned', name: 'Convoke Core', brief: 'Keep local-first guarantees and zero credential scraping.' },
      { id: 'fld_secret', name: 'Private Finance', brief: 'Unpinned folder secret brief.' },
    );
    store.data.conversations.push(
      { id: 'conv_1', type: 'chat', title: 'Core repo', folderId: 'fld_pinned', project: { path: '/repos/convoke-core' }, createdAt: '2026-01-02T00:00:00Z' },
      { id: 'conv_2', type: 'chat', title: 'Private repo', folderId: 'fld_secret', project: { path: '/repos/private-finance' }, createdAt: '2026-01-02T00:00:00Z' },
    );
    store.data.projectTasks.push(
      { id: 'tsk_open_1234', folderId: 'fld_pinned', title: 'Add multi-repo diff', status: 'queued' },
      { id: 'tsk_done_5678', folderId: 'fld_pinned', title: 'Completed legacy task', status: 'done' },
      { id: 'tsk_priv_9999', folderId: 'fld_secret', title: 'Unpinned secret task', status: 'queued' },
    );
    store.data.features.push(
      { id: 'feat_acc', folderId: 'fld_pinned', title: 'Shared Spaces', decision: 'accepted', stage: 'implementing' },
      { id: 'feat_dec', folderId: 'fld_pinned', title: 'Declined idea', decision: 'declined', stage: null },
      { id: 'feat_sec', folderId: 'fld_secret', title: 'Secret roadmap item', decision: 'accepted', stage: 'queued' },
    );
    const scout = createTeammate(store.data, root, {
      name: 'Release Scout',
      routing: { defaultRuntimeId: 'claude', stepOverrides: { observe: 'codex', draft: 'claude' } },
    }).teammate;
    const { space } = createSpace(store.data, spaces, {
      name: 'Launch',
      teammateIds: [scout.id],
      pinnedFolderIds: ['fld_pinned'],
      notes: 'Ship Friday.',
    });
    store.save();

    const prompts = [];
    let router;
    const runner = createTeammateRunner({
      store, root, env: { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k' },
      detectRuntimes: async () => ({ runtimes: RUNTIMES }),
      spaces: { context: info => router.context(info), afterReply: info => router.afterReply(info) },
      run: async options => {
        prompts.push({ runtime: options.runtime.id, system: options.messages[0].content });
        return options.turnId.endsWith(':observe') ? { content: 'Observed.', usage: { input_tokens: 5, output_tokens: 3 } } : reply('Checked.');
      },
    });
    router = createSpaceRouter({ store, root: spaces, runner });

    router.post(space.id, { body: '@Release Scout summarize our pinned work.' });
    await settle(store, () => prompts.length === 2 && store.data.teammateRuns.every(run => run.status === 'completed'));

    // Both observe and draft steps receive the pinned folder context and never the unpinned folder.
    for (const p of prompts) {
      assert.match(p.system, /Pinned folders in the "Launch" Space/);
      assert.match(p.system, /Folder: Convoke Core/);
      assert.match(p.system, /Keep local-first guarantees/);
      assert.match(p.system, /\/repos\/convoke-core/);
      assert.match(p.system, /\[queued\] Add multi-repo diff/);
      assert.match(p.system, /\[accepted · implementing\] Shared Spaces/);
      assert.doesNotMatch(p.system, /Completed legacy task/);
      assert.doesNotMatch(p.system, /Declined idea/);
      assert.doesNotMatch(p.system, /Private Finance/);
      assert.doesNotMatch(p.system, /private-finance/);
      assert.doesNotMatch(p.system, /Unpinned secret task/);
      assert.doesNotMatch(p.system, /Secret roadmap item/);
    }

    // Unpinning removes the pinned folder block from future runs.
    updateSpace(store.data, spaces, space.id, { pinnedFolderIds: [] });
    prompts.length = 0;
    router.post(space.id, { body: '@Release Scout check again.' });
    await settle(store, () => prompts.length === 2 && store.data.teammateRuns.every(run => run.status === 'completed'));
    for (const p of prompts) {
      assert.doesNotMatch(p.system, /Pinned folders in the "Launch" Space/);
      assert.doesNotMatch(p.system, /Convoke Core/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
