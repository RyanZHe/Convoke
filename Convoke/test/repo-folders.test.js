import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, newFolder, setConversationFolder, deleteFolder, fileUnderRepoFolder, branchConversation } from '../src/core.js';
import { repoNameForFolder } from '../src/git-projects.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('conversations are filed under a folder named after their repository', () => {
  const data = seededData();
  const [first, second] = data.conversations;
  const folder = fileUnderRepoFolder(data, first, 'demo-app');
  assert.equal(folder.name, 'demo-app');
  assert.equal(first.folderId, folder.id);
  assert.equal(first.repoFolder, true);
  // An existing folder with the same name (ignoring case) is reused.
  assert.equal(fileUnderRepoFolder(data, second, 'Demo-App').id, folder.id);
  assert.equal(data.folders.length, 1);

  // Automatically filed conversations follow a new repository.
  const other = fileUnderRepoFolder(data, first, 'api');
  assert.equal(first.folderId, other.id);

  // Nothing happens without a repository name.
  assert.equal(fileUnderRepoFolder(data, first, null), null);
  assert.equal(first.folderId, other.id);
});

test('a folder the user chose is never overridden by repository filing', () => {
  const data = seededData();
  const room = data.conversations[0];
  const mine = newFolder(data, 'Mine');
  setConversationFolder(data, room, mine.id);
  assert.equal(fileUnderRepoFolder(data, room, 'demo-app'), null);
  assert.equal(room.folderId, mine.id);
  assert.equal(data.folders.length, 1);

  // Moving an auto-filed conversation by hand also makes the placement manual.
  const other = data.conversations[1];
  fileUnderRepoFolder(data, other, 'demo-app');
  setConversationFolder(data, other, mine.id);
  assert.equal(other.repoFolder, undefined);
  assert.equal(fileUnderRepoFolder(data, other, 'api'), null);

  // Deleting the repo folder clears the automatic marker; branches keep it.
  const filed = data.conversations[0];
  setConversationFolder(data, filed, null);
  const repo = fileUnderRepoFolder(data, filed, 'demo-app');
  const branch = branchConversation(data, filed, [], 'Branch');
  assert.equal(branch.folderId, repo.id);
  assert.equal(branch.repoFolder, true);
  deleteFolder(data, repo.id);
  assert.equal(filed.folderId, undefined);
  assert.equal(filed.repoFolder, undefined);
});

test('repository names come from the origin remote, else the work tree, else nothing', async () => {
  const fake = responses => async (file, args) => {
    assert.equal(file, 'git');
    assert.deepEqual(args.slice(0, 2), ['-c', 'core.fsmonitor=false']);
    const key = args.slice(args.indexOf('-C') + 2).join(' ');
    if (!(key in responses)) throw new Error('not a repo');
    return { stdout: responses[key] + '\n', stderr: '' };
  };
  assert.equal(await repoNameForFolder('/x/demo-app-1a2b3c4d', { execFileImpl: fake({ 'rev-parse --show-toplevel': '/x/demo-app-1a2b3c4d', 'config --get remote.origin.url': 'https://github.com/org/demo-app.git' }) }), 'demo-app');
  assert.equal(await repoNameForFolder('/x/tool/src', { execFileImpl: fake({ 'rev-parse --show-toplevel': '/x/tool' }) }), 'tool');
  assert.equal(await repoNameForFolder('/x/plain', { execFileImpl: fake({}) }), null);
  assert.equal(await repoNameForFolder('', { execFileImpl: fake({}) }), null);
});

test('repository names work against a real Git work tree', async t => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { return t.skip('git not installed'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-repo-name-'));
  const repo = path.join(dir, 'widget');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  try {
    execFileSync('git', ['init', '-q', repo]);
    assert.equal(await repoNameForFolder(path.join(repo, 'src')), 'widget');
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:org/gadget.git']);
    assert.equal(await repoNameForFolder(repo), 'gadget');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('attaching a repository files the conversation, and existing ones are backfilled once', async () => {
  // Attached projects are stored resolved, and macOS and Windows temp paths may not be.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-repo-folders-')));
  const filename = path.join(dir, 'state.json');
  const store = new Store(filename);
  store.data = seededData();
  // An existing conversation with a repository attached before this feature existed.
  store.data.conversations.push({ id: 'old', type: 'chat', title: 'Old', project: { path: dir, access: 'read' } });
  store.save();
  const names = new Map([[fs.realpathSync.native(dir), 'legacy-repo']]);
  const repoNameImpl = async folder => names.get(folder) ?? null;
  const app = createApp({ store, env: {}, repoNameImpl });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port;
  const put = (id, project) => fetch(`${base}/api/conversations/${id}/project`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project }) });
  try {
    await new Promise(resolve => setImmediate(resolve));
    const old = store.data.conversations.find(c => c.id === 'old');
    assert.equal(store.data.folders.find(f => f.id === old.folderId)?.name, 'legacy-repo');
    assert.equal(store.data.repoFoldersBackfilled, true);

    const response = await put('test-room', { path: dir, access: 'read' });
    assert.equal(response.status, 200);
    const room = (await response.json()).state.conversations.find(c => c.id === 'test-room');
    assert.equal(room.folderId, old.folderId);

    const create = body => fetch(base + '/api/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const folder = newFolder(store.data, 'My project chats');
    const project = { path: dir, access: 'edit' };
    const nested = await create({ title: 'New chat', autoTitle: true, folderId: folder.id, project });
    assert.equal(nested.status, 201);
    const { room: newChat, state } = await nested.json();
    assert.equal(newChat.folderId, folder.id);
    assert.equal(newChat.autoTitle, true);
    assert.deepEqual(newChat.project, { path: fs.realpathSync.native(dir), access: 'edit' });
    assert.ok(!state.messages.some(message => message.conversationId === newChat.id));
    assert.deepEqual(new Store(filename).data.conversations.find(c => c.id === newChat.id), newChat);
    const autoFiled = await create({ title: 'Repository chat', project });
    assert.equal(autoFiled.status, 201);
    assert.equal((await autoFiled.json()).room.folderId, old.folderId);
    const count = store.data.conversations.length;
    assert.equal((await create({ title: 'Invalid project', folderId: folder.id, project: { ...project, path: path.join(dir, 'missing') } })).status, 400);
    assert.equal(store.data.conversations.length, count);

    // A folder that is not a repository leaves the conversation where it is.
    names.clear();
    assert.equal((await put('test-chat', { path: dir, access: 'read' })).status, 200);
    assert.equal(store.data.conversations.find(c => c.id === 'test-chat').folderId, undefined);
    assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8')).folders.length, 2);
  } finally {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
