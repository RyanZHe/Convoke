import test from 'node:test';
import assert from 'node:assert/strict';
import { runRevisionLoop } from '../src/revision-loop.js';

const reject = async () => ({ accepted: false, feedback: 'Correct source 2.' });
test('stops repeated drafts before paying for another evaluation', async () => {
  let checks = 0;
  await assert.rejects(runRevisionLoop({ propose: () => ({ key: 'same' }), evaluate: () => { checks++; return reject(); } }), /repeated candidate.*Correct source 2/);
  assert.equal(checks, 1);
});
test('bounds unsuccessful attempts and preserves the last issue', async () => {
  let calls = 0;
  await assert.rejects(runRevisionLoop({ propose: () => ({ key: ++calls }), evaluate: reject }), /3 attempts: Correct source 2/);
  assert.equal(calls, 3);
});
test('cancellation between stages prevents evaluation', async () => {
  const controller = new AbortController();
  await assert.rejects(runRevisionLoop({ signal: controller.signal, propose: () => {
    controller.abort(); return { key: 'draft' };
  }, evaluate: () => assert.fail('evaluation ran after cancellation') }), { name: 'AbortError' });
});
