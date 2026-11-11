import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeGitUrl, normalizeGitBranch, projectsRoot, cloneGitProject } from '../src/git-projects.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

test('Git URLs accept https, http, git@, and ssh remotes', () => {
  assert.equal(normalizeGitUrl('  https://github.com/org/repo.git  '), 'https://github.com/org/repo.git');
  assert.equal(normalizeGitUrl('http://example.com/repo'), 'http://example.com/repo');
  assert.equal(normalizeGitUrl('git@github.com:org/repo.git'), 'git@github.com:org/repo.git');
  assert.equal(normalizeGitUrl('ssh://git@github.com/org/repo.git'), 'ssh://git@github.com/org/repo.git');
  assert.throws(() => normalizeGitUrl(''), /Git repository URL/);
  assert.throws(() => normalizeGitUrl('file:///tmp/repo'), /Local file URLs/);
  assert.throws(() => normalizeGitUrl('ftp://example.com/repo'), /https, http, git@, or ssh/);
  assert.throws(() => normalizeGitUrl('not a url'), /valid Git repository URL/);
  assert.throws(() => normalizeGitUrl('https://example.com/repo\n.git'), /not valid/);
});

test('branch names reject option-like and escaping values', () => {
  assert.equal(normalizeGitBranch(''), null);
  assert.equal(normalizeGitBranch('  feature/login  '), 'feature/login');
  assert.throws(() => normalizeGitBranch('-b'), /valid branch name/);
  assert.throws(() => normalizeGitBranch('main..evil'), /valid branch name/);
  assert.throws(() => normalizeGitBranch('has space'), /valid branch name/);
});

test('managed projects root sits beside state.json', () => {
  const dataFile = path.join(os.tmpdir(), 'convoke-data', 'state.json');
  assert.equal(projectsRoot({ DATA_FILE: dataFile }), path.join(os.tmpdir(), 'convoke-data', 'projects'));
  assert.equal(projectsRoot({}, dataFile), path.join(os.tmpdir(), 'convoke-data', 'projects'));
});

test('clone helper shallow-clones into a unique managed folder and cleans up on failure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'convoke-git-root-'));
  try {
    let captured;
    const ok = await cloneGitProject({
      url: 'https://github.com/org/demo-app.git',
      branch: 'main',
      root,
      execFileImpl: async (file, args, options) => {
        captured = { file, args, options };
        await writeFile(path.join(args.at(-1), 'README.md'), 'ok');
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(captured.file, 'git');
    assert.deepEqual(captured.args.slice(0, 6), ['clone', '--depth', '1', '--branch', 'main', '--']);
    assert.equal(captured.args[6], 'https://github.com/org/demo-app.git');
    assert.match(path.basename(ok.path), /^demo-app-[a-f0-9]{8}$/);
    assert.equal(ok.url, 'https://github.com/org/demo-app.git');
    assert.equal(ok.branch, 'main');
    await access(path.join(ok.path, 'README.md'));

    await assert.rejects(cloneGitProject({
      url: 'https://github.com/org/broken.git',
      root,
      execFileImpl: async (_file, args) => {
        await writeFile(path.join(args.at(-1), 'partial.txt'), 'x');
        const error = new Error('clone failed');
        error.stderr = 'fatal: repository not found\n';
        throw error;
      },
    }), /repository not found/);
    const leftover = (await fs.promises.readdir(root)).filter(name => name.startsWith('broken-'));
    assert.deepEqual(leftover, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('clone API returns a path that can be attached as a project folder', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'convoke-git-api-'));
  const store = { filename: path.join(dataDir, 'state.json'), data: seededData(), save() {} };
  let cloneCalls = 0;
  const clonedPath = fs.realpathSync.native(await mkdtemp(path.join(dataDir, 'cloned-')));
  const server = createApp({
    store,
    env: {},
    cloneGitProjectImpl: async ({ url, branch, root }) => {
      if (!url) throw new Error('Enter a Git repository URL.');
      cloneCalls++;
      assert.equal(url, 'https://github.com/org/app.git');
      assert.equal(branch, 'dev');
      assert.equal(root, path.join(dataDir, 'projects'));
      return { path: clonedPath, url, branch };
    },
    detectRuntimesImpl: async () => ({ runtimes: [] }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await json('/api/project/clone', 'POST', { url: '' })).status, 400);
    const cloned = await json('/api/project/clone', 'POST', { url: 'https://github.com/org/app.git', branch: 'dev' });
    assert.equal(cloned.status, 200);
    assert.deepEqual(await cloned.json(), { path: clonedPath });
    assert.equal(cloneCalls, 1);

    const attached = await json('/api/conversations/test-chat/project', 'PUT', { project: { path: clonedPath, access: 'edit' } });
    assert.equal(attached.status, 200);
    assert.deepEqual(store.data.conversations.find(c => c.id === 'test-chat').project, { path: clonedPath, access: 'edit' });
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});
