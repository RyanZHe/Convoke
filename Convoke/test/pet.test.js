import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';
import { RUNTIMES } from '../src/runtimes.js';
import { PET_SIZES, petActivity, petHomePosition, petSettings, petWindowSize, placePetWindow, validatePetSettings } from '../src/pet.js';
import { avatarMood, POSES, REACTION_MS, SLEEP_AFTER_MS } from '../public/pet-mood.js';

test('avatar settings fall back to defaults and keep only valid positions', () => {
  assert.deepEqual(petSettings(undefined), { enabled: true, size: 'medium', interactions: true, expressions: true, positions: {} });
  assert.deepEqual(petSettings({ enabled: 'yes', size: 'huge', positions: { claude: { x: 10.4, y: 20 }, codex: { x: 'left' }, '../x': { x: 1, y: 1 } } }),
    { enabled: true, size: 'medium', interactions: true, expressions: true, positions: { claude: { x: 10, y: 20 } } });
});

test('avatar setting changes are validated and lining up forgets dragged positions', () => {
  const saved = { enabled: true, size: 'small', positions: { claude: { x: 5, y: 6 } } };
  assert.deepEqual(validatePetSettings({ size: 'large' }, saved), { enabled: true, size: 'large', interactions: true, expressions: true, positions: { claude: { x: 5, y: 6 } } });
  assert.deepEqual(validatePetSettings({ lineUp: true, enabled: false }, saved), { enabled: false, size: 'small', interactions: true, expressions: true, positions: {} });
  assert.equal(validatePetSettings({ expressions: false }, saved).expressions, false);
  assert.throws(() => validatePetSettings({ expressions: 1 }, saved), /Invalid avatar expressions/);
  assert.throws(() => validatePetSettings({ size: 'giant' }, saved), /Invalid avatar size/);
  assert.throws(() => validatePetSettings({ positions: {} }, saved), /Unknown avatar setting/);
  assert.throws(() => validatePetSettings([], saved), /must be an object/);
  assert.equal(petSettings(validatePetSettings({ interactions: false }, saved)).interactions, false);
  assert.throws(() => validatePetSettings({ interactions: 'yes' }, saved), /Invalid avatar interactions/);
});

test('activity reports each working agent and prefers the conversation waiting on the user', () => {
  const conversations = [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }];
  const operations = [
    { conversationId: 'a', agents: [{ runtimeId: 'codex', approvals: [] }, { runtimeId: 'claude', approvals: [] }] },
    { conversationId: 'b', agents: [{ runtimeId: 'claude', approvals: [{ id: 'request' }] }] },
  ];
  const activity = petActivity({ operations, conversations, outcomes: { codex: { seq: 3, outcome: 'done', conversationId: 'gone' } } });
  assert.deepEqual(activity.agents, {
    codex: { state: 'working', conversationId: 'a', title: 'Alpha' },
    claude: { state: 'waiting', conversationId: 'b', title: 'Beta' },
  });
  assert.deepEqual(activity.outcomes.codex, { seq: 3, outcome: 'done', conversationId: 'gone', title: 'Chat' });
});

test('avatars line up from the bottom-right corner and stay on a display', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const size = petWindowSize('medium');
  assert.equal(size.height, PET_SIZES.medium + 40);
  const first = petHomePosition(0, 'medium', area), second = petHomePosition(1, 'medium', area);
  assert.equal(first.y + size.height, 1040);
  assert.equal(first.x + size.width, 1920 - 16);
  assert.equal(first.x - second.x, size.width);
  const secondDisplay = { x: 1920, y: 0, width: 1280, height: 720 };
  assert.deepEqual(placePetWindow(size, { x: -500, y: 5000 }, [area, secondDisplay]), { x: 0, y: 1040 - size.height });
  assert.deepEqual(placePetWindow(size, { x: 3000, y: 900 }, [area, secondDisplay]), { x: 3000, y: 720 - size.height });
});

test('mood follows the agent: approval, work, the result, then rest', () => {
  const now = 1_000_000;
  const mood = (state, at = now) => avatarMood({ lastActiveAt: now, ...state }, at);
  assert.equal(POSES.length, 8);
  assert.deepEqual(mood({ activity: { state: 'waiting', title: 'Alpha' }, pettedAt: now }), { pose: 'alert', bubble: { text: 'Needs you!', detail: 'Waiting for your approval in “Alpha”', sticky: true } });
  assert.equal(mood({ activity: { state: 'working', title: 'Alpha' }, pettedAt: now }).pose, 'petted');
  assert.equal(mood({ activity: { state: 'working', title: 'Alpha' } }).bubble.detail, 'Working on “Alpha”');
  assert.equal(mood({ reaction: { outcome: 'done', title: 'Alpha', at: now - 1000 } }).pose, 'done');
  const long = mood({ reaction: { outcome: 'failed', title: 'x'.repeat(60), at: now - 1000 } });
  assert.equal(long.pose, 'failed');
  assert.ok(long.bubble.detail.endsWith('…”') && long.bubble.detail.length < 70);
  assert.equal(mood({ reaction: { outcome: 'done', title: 'Alpha', at: now - REACTION_MS - 1 }, hovering: true }).pose, 'greeting');
  assert.equal(mood({}).pose, 'idle');
  assert.equal(mood({}, now + SLEEP_AFTER_MS + 1).pose, 'sleeping');
});

test('avatar API saves settings, lists enabled agents and reports how each reply ended', async () => {
  const store = { data: seededData(), save() {} };
  const enabled = ['codex', 'claude'];
  let failing = false;
  const app = createApp({ store, env: {}, desktopAvatars: true,
    detectRuntimesImpl: async () => ({ runtimes: RUNTIMES.map(runtime => ({ ...runtime, enabled: enabled.includes(runtime.id), installed: true, executablePath: process.execPath })) }),
    runLocalAgentImpl: async ({ runtime }) => {
      if (failing) throw new Error('boom');
      return { content: 'Reply', runtimeId: runtime.id, runtimeName: runtime.name };
    } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const json = { 'Content-Type': 'application/json' };
  try {
    assert.equal((await (await fetch(base + '/api/state')).json()).capabilities.desktopAvatars, true);
    for (const asset of ['/pet?agent=claude', '/pet.css', '/pet.js', '/pet-mood.js', '/pet/codex.webp', '/pet/claude.webp', '/pet/cursor-agent.webp', '/pet/antigravity.webp']) {
      assert.equal((await fetch(base + asset)).status, 200, asset);
    }
    assert.deepEqual((await app.avatars.agents()).map(agent => agent.id), ['codex', 'claude']);
    let changes = 0;
    app.on('avatars-changed', () => { changes++; });
    const saved = await fetch(base + '/api/settings/pet', { method: 'PUT', headers: json, body: JSON.stringify({ size: 'large' }) });
    assert.deepEqual(await saved.json(), { settings: { enabled: true, size: 'large', interactions: true, expressions: true } });
    assert.equal((await fetch(base + '/api/settings/pet', { method: 'PUT', headers: json, body: JSON.stringify({ size: 'vast' }) })).status, 400);
    assert.equal(changes, 1);
    app.avatars.setPosition('claude', { x: 40, y: 50 });
    assert.deepEqual(app.avatars.settings().positions, { claude: { x: 40, y: 50 } });
    assert.deepEqual(await (await fetch(base + '/api/pet')).json(), { settings: { enabled: true, size: 'large', interactions: true, expressions: true }, activity: { agents: {}, outcomes: {} } });

    const send = () => fetch(base + '/api/conversations/test-chat/messages', { method: 'POST', headers: json, body: JSON.stringify({ body: 'Hello', mode: 'ask', runtimeId: 'claude', model: '', effort: '', webSearch: false }) });
    assert.equal((await send()).status, 200);
    const first = (await (await fetch(base + '/api/pet')).json()).activity.outcomes.claude;
    assert.equal(first.outcome, 'done');
    assert.equal(first.conversationId, 'test-chat');
    failing = true;
    assert.equal((await send()).status, 424);
    const second = (await (await fetch(base + '/api/pet')).json()).activity.outcomes.claude;
    assert.equal(second.outcome, 'failed');
    assert.ok(second.seq > first.seq);
  } finally { await new Promise(resolve => app.close(resolve)); }
});

test('built-in avatar art serves no character sprites and gives every enabled agent a picture', async () => {
  const enabled = ['claude', 'opencode-go'];
  const detectRuntimesImpl = async () => ({ runtimes: RUNTIMES.map(runtime => ({ ...runtime, enabled: enabled.includes(runtime.id), installed: true, executablePath: process.execPath })) });
  const start = async (env, extra = {}) => {
    const app = createApp({ store: { data: seededData(), save() {} }, env, desktopAvatars: true, detectRuntimesImpl, ...extra });
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    return { app, base: `http://127.0.0.1:${app.address().port}` };
  };
  const builtin = await start({ CONVOKE_AVATAR_ART: 'builtin' }, { backgroundRuntime: { stop() {} } });
  const characters = await start({});
  try {
    for (const asset of ['/teammate-pfp.js', '/teammate-pfp.css']) assert.equal((await fetch(builtin.base + asset)).status, 200, asset);
    for (const id of ['codex', 'claude', 'cursor-agent', 'antigravity']) assert.equal((await fetch(`${builtin.base}/pet/${id}.webp`)).status, 404, id);
    assert.deepEqual(await builtin.app.avatars.agents(), [{ id: 'claude', name: 'Claude', art: 'builtin' }, { id: 'opencode-go', name: 'OpenCode Go', art: 'builtin' }]);
    // Where the sprites ship, agents with a character use it and the rest get the built-in picture.
    assert.deepEqual((await characters.app.avatars.agents()).map(agent => [agent.id, agent.art]), [['claude', 'character'], ['opencode-go', 'builtin']]);
    assert.equal((await fetch(`${characters.base}/pet/opencode-go.webp`)).status, 404);
    assert.equal((await fetch(`${characters.base}/pet/..%2Fpet.js.webp`)).status, 404);
    const json = { 'Content-Type': 'application/json' };
    const place = body => fetch(builtin.base + '/api/runtime/avatar-position', { method: 'PUT', headers: json, body: JSON.stringify(body) });
    assert.equal((await place({ id: 'opencode-go', x: 1, y: 2 })).status, 200, 'any chat agent can be placed');
    assert.equal((await place({ id: 'gemini-cli', x: 1, y: 2 })).status, 400);
  } finally {
    await Promise.all([builtin, characters].map(({ app }) => new Promise(resolve => app.close(resolve))));
  }
});
