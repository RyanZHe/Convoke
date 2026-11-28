import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';

test('Ask schedules, runs an overdue loop after restart, and removes its recurrence', async t => {
  const store = { data: { conversations: [{ id: 'room', type: 'chat', title: 'Tasks' }], messages: [], tasks: [] }, save() {} };
  let calls = 0;
  const open = async () => {
    const app = createApp({ store, env: {},
      detectRuntimesImpl: async () => ({ runtimes: ['codex','claude'].map(id => ({ id, name: id, enabled: true, executablePath: process.execPath })) }),
      runLocalAgentImpl: async ({ runtime }) => {
        calls++;
        return { runtimeId: runtime.id, content: runtime.id === 'claude' ? '{"accepted":true}' : 'Checklist ready.' };
      },
    });
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    return app;
  };
  let app = await open();
  t.after(() => new Promise(resolve => app.close(resolve)));
  const command = async body => {
    const res = await fetch('http://127.0.0.1:' + app.address().port + '/api/conversations/room/messages', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body, runtimeId: 'codex' }) });
    return res.status;
  };
  assert.equal(await command('/loop --every 0m make a checklist'), 400);
  assert.equal(await command('/loop --every 2h --reviewer claude make a checklist'), 200);
  assert.equal(await command('/loop --schedule'), 200);
  assert.match(store.data.messages.at(-1).body, /Next due/);
  assert.equal(calls, 0);
  await new Promise(resolve => app.close(resolve));
  store.data.conversations[0].loopSchedule.nextAt = 0;
  app = await open();
  for (let i = 0; i < 50 && calls < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(calls, 2);
  assert.equal(store.data.messages.at(-1).body, 'Checklist ready.');
  assert.ok(store.data.conversations[0].loopSchedule.nextAt > Date.now());
  assert.equal(await command('/loop --unschedule'), 200);
  assert.equal(store.data.conversations[0].loopSchedule, undefined);
});
