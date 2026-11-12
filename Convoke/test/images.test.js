import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, truncate } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { imageSource } from '../public/images.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('image sources allow web/raster data and scope local files to a conversation', () => {
  const options = { conversationId: 'test-chat', project: { path: '/project' } };
  assert.equal(imageSource('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(imageSource('http://localhost:8000/chart.png'), 'http://localhost:8000/chart.png');
  assert.equal(imageSource('data:image/png;base64,aGVsbG8='), 'data:image/png;base64,aGVsbG8=');
  for (const source of ['charts/a%20b.png', '/project/a.png', 'C:/project/a.png', 'file:///C:/project/a.png']) {
    const result = new URL(imageSource(source, options), 'http://localhost');
    assert.equal(result.pathname, '/api/conversations/test-chat/image');
    assert.match(result.searchParams.get('path'), /\.png$/);
  }
  assert.equal(new URL(imageSource('file:///C:/project/a.png', options), 'http://localhost').searchParams.get('path'), 'C:/project/a.png');
  for (const source of ['javascript:alert(1)', 'data:text/html;base64,aGVsbG8=', 'data:image/svg+xml;base64,aGVsbG8=', '//example.com/a.png', '\\\\server\\a.png', 'file://server/a.png', '/api/state', 'a.svg', 'https://user:secret@example.com/a.png', 'bad%00.png', 'bad%zz.png']) {
    assert.equal(imageSource(source, options), null, source);
  }
  assert.equal(imageSource('chart.png'), null);
});

test('project image endpoint requires authentication and confines reads to attached project', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'convoke-images-'));
  const project = path.join(temp, 'project');
  await mkdir(project);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  await writeFile(path.join(project, 'a b.png'), png);
  await writeFile(path.join(temp, 'outside.png'), png);
  await writeFile(path.join(project, 'secret.txt'), 'private');
  await writeFile(path.join(project, 'large.png'), '');
  await truncate(path.join(project, 'large.png'), 21 * 1024 * 1024);
  // A directory junction needs no developer-mode symlink privileges on Windows.
  await symlink(temp, path.join(project, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  const store = { data: seededData(), save() {} };
  store.data.conversations.find(room => room.id === 'test-chat').project = { path: project, access: 'read' };
  const server = createApp({ store, env: {}, accessToken: 'image-test-token' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const route = (file, room = 'test-chat') => `${base}/api/conversations/${room}/image?path=${encodeURIComponent(file)}`;
  const headers = { 'X-Convoke-Token': 'image-test-token' };
  assert.equal((await fetch(route('a b.png'))).status, 403);
  for (const file of ['a b.png', path.join(project, 'a b.png')]) {
    const response = await fetch(route(file), { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  }
  for (const file of ['../outside.png', path.join(temp, 'outside.png'), 'escape/outside.png', 'secret.txt', 'large.png', 'missing.png']) {
    assert.equal((await fetch(route(file), { headers })).status, 404, file);
  }
  assert.equal((await fetch(route('a b.png', 'test-room'), { headers })).status, 404);
  assert.equal((await fetch(route('a b.png', 'unknown'), { headers })).status, 404);
  store.data.conversations.find(room => room.id === 'test-chat').project = null;
  assert.equal((await fetch(route('a b.png'), { headers })).status, 404);
});
