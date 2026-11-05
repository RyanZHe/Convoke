import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { seededData } from '../src/core.js';
import { get } from 'node:http';

test('desktop server requires its session token for assets and API access', async () => {
  const server = createApp({ store: { data: seededData(), save() {} }, env: {}, accessToken: 'private-session' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const untrustedStatus = await new Promise((resolve, reject) => {
      get(base + '/api/state', { headers: { Host: 'untrusted.example', 'X-Convoke-Token': 'private-session' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
    });
    assert.equal(untrustedStatus, 403);
    for (const route of ['/', '/api/state']) {
      assert.equal((await fetch(base + route)).status, 403);
      assert.equal((await fetch(base + route, { headers: { 'X-Convoke-Token': 'wrong' } })).status, 403);
      const response = await fetch(base + route, { headers: { 'X-Convoke-Token': 'private-session' } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});
