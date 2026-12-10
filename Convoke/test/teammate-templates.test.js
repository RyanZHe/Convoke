import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { Store } from '../src/core.js';
import { createTeammate, teammatesRoot } from '../src/teammates.js';
import {
  TEAMMATE_TEMPLATES, deriveTeammateSummary, findTeammateTemplate, folderRepoPath, uniqueTeammateName,
} from '../public/teammate-templates.js';

const SCHEDULE_PRESET_KEYS = ['manual', 'weekday-morning', 'daily', 'hourly'];

test('every role template is complete and creates a valid teammate', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-templates-'));
  const stateFile = path.join(dir, 'state.json');
  const root = teammatesRoot({}, stateFile);
  try {
    const store = new Store(stateFile);
    const keys = new Set();
    for (const template of TEAMMATE_TEMPLATES) {
      assert.ok(!keys.has(template.key), `duplicate template key ${template.key}`);
      keys.add(template.key);
      assert.match(template.key, /^[a-z-]+$/);
      assert.ok(template.label && template.name && template.summary && template.instruction, template.key);
      assert.ok(template.name.length <= 80 && template.summary.length <= 240, template.key);
      assert.ok(SCHEDULE_PRESET_KEYS.includes(template.schedulePreset), template.key);
      assert.equal(findTeammateTemplate(template.key), template);

      const { teammate, assignment } = createTeammate(store.data, root, {
        name: template.name,
        summary: template.summary,
        instruction: template.instruction,
        trigger: { kind: 'manual' },
      });
      assert.equal(teammate.name, template.name);
      assert.equal(assignment.instruction, template.instruction);
    }
    assert.equal(findTeammateTemplate(''), null);
    assert.equal(findTeammateTemplate('nope'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an empty role is taken from the first sentence of the instruction', () => {
  assert.equal(deriveTeammateSummary(''), '');
  assert.equal(deriveTeammateSummary('  Check CI.  Then draft a note. '), 'Check CI.');
  assert.equal(deriveTeammateSummary('Watch v1.2 releases and\n report back'), 'Watch v1.2 releases and report back');
  const long = deriveTeammateSummary(`${'a'.repeat(300)}.`);
  assert.equal(long.length, 240);
  assert.ok(long.endsWith('…'));
});

test('template names get a number when a teammate already has that name', () => {
  assert.equal(uniqueTeammateName('Release Scout', []), 'Release Scout');
  assert.equal(uniqueTeammateName('Release Scout', ['release scout']), 'Release Scout 2');
  assert.equal(uniqueTeammateName('Release Scout', ['Release Scout', 'Release Scout 2']), 'Release Scout 3');
  assert.equal(uniqueTeammateName('  ', ['x']), '');
});

test('a project folder suggests the repository most recently attached to one of its chats', () => {
  const conversations = [
    { folderId: 'f1', createdAt: '2026-01-01', project: { path: 'C:/old' } },
    { folderId: 'f1', createdAt: '2026-03-01', project: { path: 'C:/new' } },
    { folderId: 'f2', createdAt: '2026-09-01', project: { path: 'C:/other' } },
    { folderId: 'f1', createdAt: '2026-12-01' },
  ];
  assert.equal(folderRepoPath(conversations, 'f1'), 'C:/new');
  assert.equal(folderRepoPath(conversations, 'f3'), null);
  assert.equal(folderRepoPath(conversations, null), null);
  assert.equal(folderRepoPath(undefined, 'f1'), null);
});

test('the New teammate dialog has every field the script looks up, and the server serves the module', async () => {
  const [html, script, server] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/teammates.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/server.js', import.meta.url), 'utf8'),
  ]);
  const ids = [...script.matchAll(/\$d\('([A-Za-z]+)'\)/g)].map(match => match[1]);
  assert.ok(ids.length > 10);
  for (const id of new Set(ids)) assert.match(html, new RegExp(`id="${id}"`), `index.html is missing #${id}`);
  assert.match(server, /allowedAssets\.set\('\/teammate-templates\.js'/);
  assert.match(server, /allowedAssets\.set\('\/teammate-draft-card\.js'/);
});
