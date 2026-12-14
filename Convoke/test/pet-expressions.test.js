import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarInstructions, readAvatarExpression, SAY_LENGTH } from '../src/pet-expressions.js';
import { createPetInteractions } from '../src/pet-interactions.js';
import { avatarMood, REACTION_MS } from '../public/pet-mood.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';
import { RUNTIMES } from '../src/runtimes.js';

test('an ending avatar line is removed from the reply and checked', () => {
  const read = readAvatarExpression('All fixed.\n<!--avatar look=cheer move=wiggle mark=🎉 say="Nailed it!" to=@codex-->', { self: 'claude' });
  assert.equal(read.content, 'All fixed.');
  assert.deepEqual(read.expression, { pose: 'done', motion: 'wiggle', mark: '🎉', say: 'Nailed it!', to: 'codex' });
});

test('unknown values, self-address and long words are dropped or trimmed', () => {
  const read = readAvatarExpression(`Hi <!--avatar look=evil move=teleport mark=abc say="${'x'.repeat(60)}" to=claude-->`, { self: 'claude' });
  assert.equal(read.content, 'Hi');
  assert.deepEqual(Object.keys(read.expression), ['say']);
  assert.equal([...read.expression.say].length, SAY_LENGTH);
  assert.deepEqual(readAvatarExpression('Plain <!--avatar look=nope-->'), { content: 'Plain', expression: null });
});

test('only a final line counts; quoted syntax and plain replies are untouched', () => {
  const quoted = 'Use `<!--avatar look=cheer-->` at the end.\nThat is all.';
  assert.deepEqual(readAvatarExpression(quoted), { content: quoted, expression: null });
  assert.deepEqual(readAvatarExpression('Just text'), { content: 'Just text', expression: null });
  // A cut-off line is never shown as text.
  assert.equal(readAvatarExpression('Done <!--avatar look=che').content, 'Done');
});

test('a described face is read as numbers held to their ranges', () => {
  const read = readAvatarExpression('Wow.\n<!--avatar look=alert face="brow=-2 eyes=0.7 mouth=.8 open=+0.25 blush=1 grin=5" say="Whoa"-->');
  assert.equal(read.content, 'Wow.');
  assert.deepEqual(read.expression, { pose: 'alert', face: { brow: -1, eyes: 0.7, mouth: 0.8, open: 0.25, blush: 1 }, say: 'Whoa' });
  // Unquoted, with other separators, and rounded to two places.
  assert.deepEqual(readAvatarExpression('Hm <!--avatar face=eyes:0.333,mouth:-0.5-->').expression, { face: { eyes: 0.33, mouth: -0.5 } });
  // A face with no readable part is left out.
  for (const face of ['"smile=1"', '"eyes=wide mouth=NaN"', '"eyes= mouth=-"', '""']) {
    assert.equal(readAvatarExpression(`Hm <!--avatar face=${face}-->`).expression, null, face);
  }
});

test('in a discussion an @mention picks who the avatar turns to', () => {
  assert.equal(readAvatarExpression('@cursor what do you think? <!--avatar look=wave-->', { self: 'claude', mentions: true }).expression.to, 'cursor-agent');
  assert.equal(readAvatarExpression('@cursor what do you think? <!--avatar look=wave-->', { self: 'claude' }).expression.to, undefined);
});

test('instructions name the other avatars', () => {
  const text = avatarInstructions(['codex', 'unknown']);
  assert.match(text, /to=@NAME/);
  assert.match(text, /@codex\./);
  assert.doesNotMatch(avatarInstructions([]), /to=/);
});

test('only an avatar drawn as a face is told it may describe one', () => {
  assert.match(avatarInstructions([], { face: true }), /face="brow=N eyes=N mouth=N open=N blush=N"[\s\S]*brow -1 \(cross\) to 1 \(worried\)/);
  assert.doesNotMatch(avatarInstructions(['codex']), /face=|brow/);
});

test('a chosen expression replaces the default finish reaction', () => {
  const now = 50000;
  const mood = avatarMood({ reaction: { outcome: 'done', title: 'Alpha', at: now, expression: { pose: 'petted', motion: 'nod', mark: '✨', say: 'Happy!' } }, lastActiveAt: now }, now);
  assert.deepEqual(mood, { pose: 'petted', motion: 'nod', mark: '✨', bubble: { text: 'Happy!', detail: 'Finished in “Alpha”: Happy!', sticky: false } });
  assert.equal(avatarMood({ reaction: { outcome: 'done', title: 'A', at: now }, lastActiveAt: now }, now).bubble.text, 'Done!');
  const face = { eyes: 1, mouth: 1, open: 0.6 };
  assert.deepEqual(avatarMood({ reaction: { outcome: 'done', title: 'A', at: now, expression: { pose: 'done', face } }, lastActiveAt: now }, now).face, face);
  assert.equal(avatarMood({ reaction: { outcome: 'done', title: 'A', at: now, expression: { pose: 'done', face } }, lastActiveAt: now }, now + REACTION_MS).face, undefined, 'the face lasts as long as the reaction');
  assert.equal(avatarMood({ reaction: { outcome: 'failed', title: 'A', at: now, expression: { face } }, lastActiveAt: now }, now).face, undefined);
});

test('an avatar turned to by another answers even when far away or working', () => {
  const now = 100000;
  const avatars = {
    claude: { name: 'Claude', x: 0, y: 0, width: 134, height: 190, display: 1 },
    codex: { name: 'Codex', x: 3000, y: 0, width: 134, height: 190, display: 2 },
  };
  const director = createPetInteractions();
  director.update({ agents: {}, outcomes: {} }, avatars, now);
  const activity = { agents: { codex: { state: 'working', conversationId: 'a' } }, outcomes: { claude: { seq: 1, outcome: 'done', expression: { pose: 'done', to: 'codex' } } } };
  const [cue] = director.update(activity, avatars, now + 1);
  assert.equal(cue.id, 'codex');
  assert.equal(cue.priority, true);
  assert.equal(cue.mark, '🎉');
  assert.equal(cue.direction, -1);
  // The answer shows over the working pose, but not over a request for the user's approval.
  assert.equal(avatarMood({ activity: { state: 'working', title: 'A' }, interaction: cue, lastActiveAt: now }, now + 2).pose, 'done');
  assert.equal(avatarMood({ activity: { state: 'waiting', title: 'A' }, interaction: cue, lastActiveAt: now }, now + 2).pose, 'alert');
});

test('replies keep no avatar line and the outcome carries the expression only when enabled', async () => {
  const store = { data: seededData(), save() {} };
  const prompts = [];
  const app = createApp({ store, env: {}, desktopAvatars: true,
    detectRuntimesImpl: async () => ({ runtimes: RUNTIMES.map(runtime => ({ ...runtime, enabled: ['codex', 'claude'].includes(runtime.id), installed: true, executablePath: process.execPath })) }),
    runLocalAgentImpl: async ({ runtime, messages }) => {
      prompts.push(messages[0].content);
      return { content: 'Reply\n<!--avatar look=happy mark=🌟 to=@codex-->', runtimeId: runtime.id, runtimeName: runtime.name };
    } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const json = { 'Content-Type': 'application/json' };
  const send = () => fetch(base + '/api/conversations/test-chat/messages', { method: 'POST', headers: json, body: JSON.stringify({ body: 'Hello', mode: 'ask', runtimeId: 'claude', model: '', effort: '', webSearch: false }) });
  try {
    assert.equal((await send()).status, 200);
    assert.match(prompts.at(-1), /<!--avatar look=LOOK[\s\S]*@codex/);
    assert.doesNotMatch(prompts.at(-1), /@claude\b/);
    assert.equal(store.data.messages.findLast(message => message.senderId === 'local:claude').body, 'Reply');
    assert.deepEqual(app.avatars.activity().outcomes.claude.expression, { pose: 'petted', mark: '🌟', to: 'codex' });

    app.avatars.update({ expressions: false });
    assert.equal((await send()).status, 200);
    assert.doesNotMatch(prompts.at(-1), /avatar/);
    assert.equal(store.data.messages.findLast(message => message.senderId === 'local:claude').body, 'Reply');
    assert.equal(app.avatars.activity().outcomes.claude.expression, undefined);
  } finally { await new Promise(resolve => app.close(resolve)); }
});

test('agents learn about faces only where their avatar is the built-in picture', async () => {
  const prompts = [];
  const start = async env => {
    const app = createApp({ store: { data: seededData(), save() {} }, env, desktopAvatars: true,
      detectRuntimesImpl: async () => ({ runtimes: RUNTIMES.map(runtime => ({ ...runtime, enabled: ['codex', 'claude'].includes(runtime.id), installed: true, executablePath: process.execPath })) }),
      runLocalAgentImpl: async ({ runtime, messages }) => {
        prompts.push(messages[0].content);
        return { content: 'Reply\n<!--avatar look=cheer face="eyes=0 mouth=1 blush=0.5"-->', runtimeId: runtime.id, runtimeName: runtime.name };
      } });
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/conversations/test-chat/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Hello', mode: 'ask', runtimeId: 'claude', model: '', effort: '', webSearch: false }) });
    assert.equal(response.status, 200);
    await new Promise(resolve => app.close(resolve));
    return app.avatars.activity().outcomes.claude.expression;
  };
  // Claude's character art has only its drawn poses.
  const character = await start({});
  assert.match(prompts.at(-1), /<!--avatar look=LOOK/);
  assert.doesNotMatch(prompts.at(-1), /face=/);
  // A face is still kept from the reply, for an avatar whose character art fails to load.
  assert.deepEqual(character.face, { eyes: 0, mouth: 1, blush: 0.5 });
  const builtin = await start({ CONVOKE_AVATAR_ART: 'builtin' });
  assert.match(prompts.at(-1), /face="brow=N eyes=N mouth=N open=N blush=N"/);
  assert.deepEqual(builtin, { pose: 'done', face: { eyes: 0, mouth: 1, blush: 0.5 } });
});
