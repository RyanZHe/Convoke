import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarInstructions, readAvatarExpression, SAY_LENGTH } from '../src/pet-expressions.js';
import { createPetInteractions } from '../src/pet-interactions.js';
import { avatarMood } from '../public/pet-mood.js';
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

test('a chosen expression replaces the default finish reaction', () => {
  const now = 50000;
  const mood = avatarMood({ reaction: { outcome: 'done', title: 'Alpha', at: now, expression: { pose: 'petted', motion: 'nod', mark: '✨', say: 'Happy!' } }, lastActiveAt: now }, now);
  assert.deepEqual(mood, { pose: 'petted', motion: 'nod', mark: '✨', bubble: { text: 'Happy!', detail: 'Finished in “Alpha”: Happy!', sticky: false } });
  assert.equal(avatarMood({ reaction: { outcome: 'done', title: 'A', at: now }, lastActiveAt: now }, now).bubble.text, 'Done!');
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
