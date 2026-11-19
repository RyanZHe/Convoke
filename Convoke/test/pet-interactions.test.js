import test from 'node:test';
import assert from 'node:assert/strict';
import { createPetInteractions, SCENE_COOLDOWN_MS } from '../src/pet-interactions.js';
import { avatarMood } from '../public/pet-mood.js';

const idle = () => ({ agents: {}, outcomes: {} });
const cast = () => ({
  claude: { name: 'Claude', x: 0, y: 0, width: 134, height: 190, display: 1 },
  codex: { name: 'Codex', x: 134, y: 0, width: 134, height: 190, display: 1 },
});
const now = 100000;

test('director ignores history, cheers new outcomes once and respects cooldown', () => {
  const director = createPetInteractions();
  const activity = { agents: {}, outcomes: { claude: { seq: 1, outcome: 'done' } } };
  assert.deepEqual(director.update(activity, cast(), now), []);
  const next = { agents: {}, outcomes: { claude: { seq: 2, outcome: 'done' } } };
  const cues = director.update(next, cast(), now + 1);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].id, 'codex');
  assert.equal(cues[0].direction, -1);
  assert.equal(cues[0].bubble.text, 'Nice work!');
  assert.deepEqual(director.update(next, cast(), now + SCENE_COOLDOWN_MS + 2), []);
  assert.deepEqual(director.gesture('petted', 'claude', next, cast(), now + 2), []);
});

test('busy, distant and other-display peers do not join scenes', () => {
  for (const mode of ['busy', 'distant', 'display']) {
    const director = createPetInteractions();
    const avatars = cast();
    const activity = idle();
    if (mode === 'busy') activity.agents.codex = { state: 'working' };
    if (mode === 'distant') avatars.codex.x = 1000;
    if (mode === 'display') avatars.codex.display = 2;
    assert.deepEqual(director.gesture('greeting', 'claude', activity, avatars, now), []);
  }
});

test('greetings involve both free avatars and disabled events are not replayed', () => {
  const director = createPetInteractions();
  assert.equal(director.gesture('greeting', 'claude', idle(), cast(), now).length, 2);
  director.update(idle(), cast(), now);
  const working = { agents: { claude: { state: 'working', conversationId: 'a' } }, outcomes: {} };
  assert.deepEqual(director.update(working, cast(), now + 20000, false), []);
  assert.deepEqual(director.update(working, cast(), now + 21000, true), []);
});

test('working and failed events give a free neighbor the appropriate reaction', () => {
  for (const [activity, text] of [
    [{ agents: { claude: { state: 'working' } }, outcomes: {} }, 'You got this!'],
    [{ agents: {}, outcomes: { claude: { seq: 1, outcome: 'failed' } } }, 'Here for you'],
  ]) {
    const director = createPetInteractions();
    director.update(idle(), cast(), now);
    assert.equal(director.update(activity, cast(), now + 1)[0].bubble.text, text);
  }
});

test('simultaneous finishes keep both agents in their own result poses', () => {
  const director = createPetInteractions();
  director.update(idle(), cast(), now);
  const activity = { agents: {}, outcomes: {
    claude: { seq: 1, outcome: 'done' }, codex: { seq: 2, outcome: 'failed' },
  } };
  assert.deepEqual(director.update(activity, cast(), now + 1), []);
});

test('real status and petting override scenes; scenes expire', () => {
  const interaction = { pose: 'greeting', motion: 'wave', until: now + 3500 };
  const state = { interaction, lastActiveAt: now };
  assert.equal(avatarMood(state, now).motion, 'wave');
  assert.equal(avatarMood({ ...state, activity: { state: 'working' } }, now).pose, 'working');
  assert.equal(avatarMood({ ...state, activity: { state: 'waiting' } }, now).pose, 'alert');
  assert.equal(avatarMood({ ...state, reaction: { outcome: 'failed', at: now } }, now).pose, 'failed');
  assert.equal(avatarMood({ ...state, pettedAt: now }, now).pose, 'petted');
  assert.equal(avatarMood(state, now + 3500).pose, 'idle');
});
