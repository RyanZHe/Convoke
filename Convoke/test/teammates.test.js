import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../src/core.js';
import {
  StaleRevisionError,
  TEAMMATE_FILES,
  appendRunLineage,
  appendTeammateRule,
  createAssignment,
  createTeammate,
  deleteAssignment,
  deleteTeammate,
  deleteTeammatePfp,
  readRunLineage,
  readTeammateDraft,
  readTeammateFile,
  readTeammatePfp,
  saveTeammatePfp,
  stripImageMetadata,
  teammatesRoot,
  updateAssignment,
  updateTeammate,
  writeTeammateDraft,
  writeTeammateFile,
} from '../src/teammates.js';

// Minimal valid 1x1 PNG plus an injected tEXt metadata chunk to verify metadata stripping.
const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

function pngWithTextChunk(png, keyword, text) {
  const iendOffset = png.indexOf(Buffer.from('IEND', 'latin1')) - 4;
  const payload = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]);
  const chunk = Buffer.alloc(12 + payload.length);
  chunk.writeUInt32BE(payload.length, 0);
  chunk.write('tEXt', 4, 'latin1');
  payload.copy(chunk, 8);
  // CRC placeholder (sufficient for structural chunk stripping check).
  chunk.writeUInt32BE(0x12345678, 8 + payload.length);
  return Buffer.concat([png.subarray(0, iendOffset), chunk, png.subarray(iendOffset)]);
}

function jpegWithExif() {
  const soi = Buffer.from([0xff, 0xd8]);
  const exifData = Buffer.from('Exif\0\0GPS_SECRET_LOCATION', 'latin1');
  const app1 = Buffer.alloc(4 + exifData.length);
  app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(2 + exifData.length, 2);
  exifData.copy(app1, 4);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9]);
  return Buffer.concat([soi, app1, sos]);
}

test('teammate CRUD, revision conflicts, markdown workspace, and persistence across restart', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-teammates-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate, conversation, assignment } = createTeammate(store.data, root, {
      name: 'Release Scout',
      summary: 'Tracks user-visible changes and drafts release notes.',
      instruction: 'Check commits since last reported tag and draft release notes.',
      trigger: { kind: 'cron', expr: '30 8 * * 1-5', timezone: 'local' },
      routing: { defaultRuntimeId: 'codex', stepOverrides: { observe: 'codex', draft: 'claude' } },
    });

    assert.equal(teammate.id, 'tm_release_scout');
    assert.equal(teammate.slug, 'release-scout');
    assert.equal(teammate.revision, 1);
    assert.equal(teammate.permissions.externalAct, 'always-ask');
    assert.equal(teammate.conversationId, conversation.id);
    assert.equal(conversation.teammateId, teammate.id);
    assert.equal(assignment.trigger.kind, 'cron');
    assert.ok(assignment.nextAt);

    // Markdown files initialized on disk.
    for (const file of TEAMMATE_FILES) {
      const content = readTeammateFile(root, teammate.id, file);
      assert.ok(content.length > 0, `${file} should be initialized`);
    }
    assert.match(readTeammateFile(root, teammate.id, 'SOUL.md'), /Release Scout/);

    // Allowlist rejects arbitrary paths.
    assert.throws(() => readTeammateFile(root, teammate.id, '../state.json'), /Only SOUL\.md/);
    assert.throws(() => writeTeammateFile(root, teammate.id, 'EVIL.md', 'nope'), /Only SOUL\.md/);

    // Rule append is atomic and deduplicates case-insensitively.
    const r1 = appendTeammateRule(root, teammate.id, 'Leave experimental flags out until enabled by default.');
    assert.equal(r1.added, true);
    const r2 = appendTeammateRule(root, teammate.id, 'leave experimental flags out until enabled by default.');
    assert.equal(r2.added, false);
    assert.match(readTeammateFile(root, teammate.id, 'RULES.md'), /- Leave experimental flags out until enabled by default\./);

    // Draft and lineage files work cleanly.
    const draftPath = writeTeammateDraft(root, teammate.id, 'v0.2.4.md', '# v0.2.4\n- Better brief');
    assert.equal(draftPath, 'drafts/v0.2.4.md');
    assert.equal(readTeammateDraft(root, teammate.id, draftPath), '# v0.2.4\n- Better brief');
    appendRunLineage(root, teammate.id, 'run_test_001', { stepIndex: 1, tier: 1, toolName: 'git.log', status: 'ok' });
    const lineage = readRunLineage(root, teammate.id, 'run_test_001');
    assert.equal(lineage.length, 1);
    assert.equal(lineage[0].toolName, 'git.log');

    // Optimistic revision check: valid update bumps revision, stale revision throws 409 StaleRevisionError.
    const updated = updateTeammate(store.data, root, teammate.id, { paused: true, summary: 'Updated summary' }, { revision: 1 });
    assert.equal(updated.revision, 2);
    assert.equal(updated.paused, true);
    assert.throws(
      () => updateTeammate(store.data, root, teammate.id, { paused: false }, { revision: 1 }),
      err => err instanceof StaleRevisionError && err.status === 409 && err.stale === true,
    );

    // Tier 3 externalAct cannot be weakened to auto.
    assert.throws(
      () => updateTeammate(store.data, root, teammate.id, { permissions: { externalAct: 'auto' } }, { revision: 2 }),
      /always require host approval/i,
    );

    store.save();

    // Restart: reload Store from disk and confirm everything survives intact.
    const reloaded = new Store(stateFile);
    assert.equal(reloaded.data.teammates.length, 1);
    assert.equal(reloaded.data.teammates[0].id, 'tm_release_scout');
    assert.equal(reloaded.data.teammates[0].revision, 2);
    assert.equal(reloaded.data.teammateAssignments.length, 1);
    assert.match(readTeammateFile(root, teammate.id, 'RULES.md'), /experimental flags/);

    // Assignment update & delete.
    const asg2 = createAssignment(reloaded.data, teammate.id, { title: 'Hourly check', instruction: 'Scan PRs', trigger: { kind: 'interval', everyMinutes: 60 } });
    assert.equal(updateAssignment(reloaded.data, asg2.id, { enabled: false }, { revision: 1 }).nextAt, null);
    assert.throws(() => updateAssignment(reloaded.data, asg2.id, { enabled: true }, { revision: 1 }), StaleRevisionError);
    deleteAssignment(reloaded.data, asg2.id);

    // Delete cleans up state and workspace directory.
    deleteTeammate(reloaded.data, root, teammate.id);
    assert.equal(reloaded.data.teammates.length, 0);
    assert.equal(reloaded.data.teammateAssignments.length, 0);
    assert.equal(fs.existsSync(path.join(root, teammate.id)), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('custom Pfp validates magic bytes, enforces size cap, strips metadata, and cleans up on delete', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-pfp-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const { teammate } = createTeammate(store.data, root, { name: 'Design Lead' });

    // Rejects non-image, SVG, and oversized files.
    assert.throws(() => saveTeammatePfp(store.data, root, teammate.id, Buffer.from('<svg></svg>')), /Only PNG, JPEG, and WebP/);
    assert.throws(() => saveTeammatePfp(store.data, root, teammate.id, Buffer.alloc(2 * 1024 * 1024 + 1)), /2 MB or smaller/);

    // PNG with tEXt chunk gets metadata stripped.
    const dirtyPng = pngWithTextChunk(BASE_PNG, 'Author', 'SECRET_METADATA_TEXT');
    assert.ok(dirtyPng.includes(Buffer.from('SECRET_METADATA_TEXT')));
    const saved = saveTeammatePfp(store.data, root, teammate.id, dirtyPng);
    assert.equal(saved.type, 'image/png');
    assert.equal(teammate.pfp.kind, 'custom');
    assert.equal(teammate.pfp.customAsset, 'avatar.png');

    const stored = readTeammatePfp(store.data, root, teammate.id);
    assert.equal(stored.type, 'image/png');
    assert.equal(stored.body.includes(Buffer.from('SECRET_METADATA_TEXT')), false, 'PNG tEXt metadata must be stripped');

    // JPEG with EXIF APP1 gets metadata stripped.
    const dirtyJpeg = jpegWithExif();
    assert.ok(dirtyJpeg.includes(Buffer.from('GPS_SECRET_LOCATION')));
    const strippedJpeg = stripImageMetadata(dirtyJpeg, 'image/jpeg');
    assert.equal(strippedJpeg.includes(Buffer.from('GPS_SECRET_LOCATION')), false, 'JPEG EXIF metadata must be stripped');
    saveTeammatePfp(store.data, root, teammate.id, dirtyJpeg);
    assert.equal(teammate.pfp.customAsset, 'avatar.jpg');
    assert.equal(fs.existsSync(path.join(root, teammate.id, 'avatar.png')), false, 'old avatar extension removed');

    // Clearing Pfp resets to builtin and removes file.
    deleteTeammatePfp(store.data, root, teammate.id);
    assert.equal(teammate.pfp.kind, 'builtin');
    assert.equal(teammate.pfp.customAsset, null);
    assert.equal(fs.existsSync(path.join(root, teammate.id, 'avatar.jpg')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a teammate repository is checked like a project folder and a new one starts read-only', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-teammate-repo-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  const first = path.join(dir, 'first');
  const second = path.join(dir, 'second');
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  try {
    const store = new Store(stateFile);
    assert.throws(() => createTeammate(store.data, root, { name: 'Gone', workspace: { repoPath: path.join(dir, 'missing') } }), /does not exist/);
    assert.throws(() => createTeammate(store.data, root, { name: 'Keys', workspace: { repoPath: path.join(os.homedir(), '.ssh') } }), error => error.status === 400);
    // A remote host's folder lives on that machine, so it is stored as given.
    const remote = createTeammate(store.data, root, { name: 'Remote', host: { kind: 'remote', machineId: 'box' }, workspace: { repoPath: '/srv/app' } }).teammate;
    assert.equal(remote.workspace.repoPath, '/srv/app');

    const { teammate, conversation } = createTeammate(store.data, root, { name: 'Builder', workspace: { repoPath: first } });
    assert.equal(teammate.workspace.repoPath, fs.realpathSync.native(first));
    assert.deepEqual(conversation.project, { path: fs.realpathSync.native(first), access: 'read' });
    conversation.project.access = 'auto';

    let updated = updateTeammate(store.data, root, teammate.id, { workspace: { repoPath: second } });
    assert.deepEqual(conversation.project, { path: fs.realpathSync.native(second), access: 'read' }, 'auto access is not carried to a different folder');
    conversation.project.access = 'auto';
    updated = updateTeammate(store.data, root, teammate.id, { summary: 'Same folder' });
    assert.equal(conversation.project.access, 'auto', 'other edits keep the permission');
    assert.throws(() => updateTeammate(store.data, root, teammate.id, { workspace: { repoPath: os.homedir() } }), /home folder/);

    updated = updateTeammate(store.data, root, teammate.id, { workspace: { repoPath: null } });
    assert.equal(updated.workspace.repoPath, null);
    assert.equal(conversation.project, undefined, 'clearing the repository detaches it');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
