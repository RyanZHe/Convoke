import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { goalCommand, finishGoalStep } from '../src/goals.js';

test('goals persist their lifecycle and respect between-turn budgets and no-tool pauses', () => {
  const room = {};
  goalCommand(room, '--budget 12 verify results', {});
  room.goal.turns = 1;
  finishGoalStep(room.goal, { content: 'Test ran.\nGOAL_STATUS: continue', usage: { total_tokens: 13 } });
  assert.equal(room.goal.status, 'budget-limited');
  goalCommand(room, 'compare results', {});
  room.goal.turns = 2;
  finishGoalStep(room.goal, { content: 'Need another step.\nGOAL_STATUS: continue' });
  assert.equal(room.goal.status, 'paused');
  goalCommand(room, 'resume', {});
  assert.equal(room.goal.status, 'active');
  goalCommand(room, 'clear', {});
  assert.equal(room.goal, undefined);
});

test('an active goal continues from its prior report and stops on verified completion', async t => {
  const room = { id: 'room', type: 'chat', title: 'Tasks' };
  const store = { data: { conversations: [room], messages: [], tasks: [] }, save() {} };
  let calls = 0;
  const app = createApp({ store, env: {},
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async ({ messages }) => {
      assert.match(messages[1].content, /Find both items/);
      calls++;
      if (calls === 2) assert.match(messages[1].content, /Located the first item/);
      return { content: calls === 1 ? 'Located the first item.\nGOAL_STATUS: continue' : 'Verified both items: A and B.\nGOAL_STATUS: complete', runtimeId: 'codex' };
    },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => app.close(resolve)));
  const post = async body => {
    const res = await fetch('http://127.0.0.1:' + app.address().port + '/api/conversations/room/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body, runtimeId: 'codex' }) });
    assert.equal(res.status, 200, await res.text());
  };
  await post('/goal Find both items');
  await post('/goal pause');
  assert.equal(room.goal.status, 'paused');
  await post('/goal resume');
  for (let i = 0; i < 80 && room.goal.status === 'active'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(room.goal.status, 'complete');
  assert.equal(calls, 2);
  assert.equal(room.goal.inFlight, false);
  assert.match(store.data.messages.at(-1).body, /Verified both items/);
});
