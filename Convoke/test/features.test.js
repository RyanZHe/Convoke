import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, newFolder, newConversation, addMessage, deleteFolder } from '../src/core.js';
import {
  FEATURE_MCP_SERVER,
  FEATURE_MCP_TOOL_IDS,
  MAX_AGENT_PROPOSALS_PER_TURN,
  StaleRevisionError,
  createFeature,
  editFeature,
  decideFeature,
  reorderRoadmap,
  roadmapFeatures,
  featureNeedsApproval,
  unlinkConversationFeatures,
  migrateFeatures,
  createFeatureBroker,
  folderRepositories,
} from '../src/features.js';
import { createProjectTask, updateProjectTask, migrateProjectTasks } from '../src/project-tasks.js';
import { codexFeatureConfig } from '../src/native-codex.js';
import { claudeSdkOptions } from '../src/sdk-worker.js';
import { createApp } from '../src/server.js';
import {
  parseWorkbenchHash,
  workbenchHash,
  moveInOrder,
  decisionActions,
  historyText,
  featureCounts,
  formPayload,
  featureFormValues,
  folderRepositoryPaths,
} from '../public/features.js';
import { seededData } from './fixtures.js';

const proposal = (folderId, title, extra = {}) => ({
  folderId,
  title,
  problem: `People need ${title.toLowerCase()}.`,
  scope: `Build the smallest version of ${title.toLowerCase()}.`,
  criteria: ['It works from the project page.'],
  ...extra,
});

test('proposals validate input, keep criterion IDs stable, and start as proposed for every submitter', () => {
  const data = seededData();
  const folder = newFolder(data, 'Convoke');

  assert.throws(() => createFeature(data, { folderId: 'missing', title: 'Nope' }), /Folder not found/);
  assert.throws(() => createFeature(data, { folderId: folder.id, title: '   ' }), /title/);
  assert.throws(() => createFeature(data, { folderId: folder.id, title: 'x'.repeat(161) }), /160/);
  assert.throws(() => createFeature(data, { folderId: folder.id, title: 'Bad effort', effort: 'huge' }), /Effort/);
  assert.throws(() => createFeature(data, { folderId: folder.id, title: 'Bad source', sources: [{ kind: 'url', url: 'javascript:alert(1)' }] }), /http/);

  const feature = createFeature(data, {
    ...proposal(folder.id, 'Resume unfinished work'),
    decision: 'accepted',
    criteria: ['Shows the last active task', { text: '  ' }, 'Survives a restart'],
    effort: 'medium',
  });
  assert.equal(feature.decision, 'proposed', 'a submitter cannot choose the decision');
  assert.equal(feature.stage, null);
  assert.equal(feature.revision, 1);
  assert.equal(feature.scopeRevision, 1);
  assert.deepEqual(feature.criteria.map(item => item.id), ['AC-1', 'AC-2']);
  assert.deepEqual(feature.proposedBy, { kind: 'owner' });
  assert.equal(feature.history[0].action, 'proposed');

  // Editing keeps known IDs, drops removed ones, and never reuses a number.
  const edited = editFeature(data, feature.id, {
    criteria: [{ id: 'AC-2', text: 'Survives a restart' }, { text: 'Opens from the sidebar' }],
  }, { revision: 1 });
  assert.deepEqual(edited.criteria, [
    { id: 'AC-2', text: 'Survives a restart' },
    { id: 'AC-3', text: 'Opens from the sidebar' },
  ]);
  assert.equal(edited.scopeRevision, 2, 'criteria are material');
  assert.equal(edited.revision, 2);
  assert.equal(edited.history.at(-1).action, 'revised');

  // Non-material edits change the record revision but not the scope revision.
  editFeature(data, feature.id, { title: 'Resume unfinished project work', effort: 'small' }, { revision: 2 });
  assert.equal(feature.scopeRevision, 2);
  assert.equal(feature.revision, 3);
  assert.equal(feature.history.at(-1).action, 'edited');

  // A no-op edit records nothing.
  editFeature(data, feature.id, { title: 'Resume unfinished project work' }, { revision: 3 });
  assert.equal(feature.revision, 3);

  assert.throws(() => editFeature(data, feature.id, { title: 'Late' }, { revision: 1 }), StaleRevisionError);
  assert.throws(() => editFeature(data, feature.id, { title: 'No revision' }), /revision/);
  assert.equal(editFeature(data, 'missing', { title: 'x' }, { revision: 1 }), null);
});

test('owner decisions follow the allowed transitions and keep the roadmap equal to accepted features', () => {
  const data = seededData();
  const folder = newFolder(data, 'Convoke');
  const other = newFolder(data, 'Other');
  const a = createFeature(data, proposal(folder.id, 'Alpha'));
  const b = createFeature(data, proposal(folder.id, 'Beta'));
  const c = createFeature(data, proposal(folder.id, 'Gamma'));
  const bare = createFeature(data, { folderId: folder.id, title: 'Idea without scope' });
  const elsewhere = createFeature(data, proposal(other.id, 'Elsewhere'));

  assert.throws(() => decideFeature(data, bare.id, { action: 'accept', revision: 1 }), /scope.*acceptance criterion/);
  assert.throws(() => decideFeature(data, a.id, { action: 'approve', revision: 1 }), /accept, defer, decline, or reopen/);
  assert.throws(() => decideFeature(data, a.id, { action: 'reopen', revision: 1 }), /cannot be reopened/);

  decideFeature(data, a.id, { action: 'accept', revision: 1 });
  decideFeature(data, b.id, { action: 'accept', revision: 1 });
  decideFeature(data, elsewhere.id, { action: 'accept', revision: 1 });
  assert.equal(a.decision, 'accepted');
  assert.equal(a.stage, 'queued');
  assert.equal(a.approval.scopeRevision, 1);
  assert.equal(a.approval.snapshot.criteria[0].text, 'It works from the project page.');
  assert.deepEqual(roadmapFeatures(data, folder.id).map(item => item.title), ['Alpha', 'Beta']);
  assert.deepEqual(roadmapFeatures(data, other.id).map(item => item.title), ['Elsewhere']);
  assert.throws(() => decideFeature(data, a.id, { action: 'accept', revision: 2 }), /already accepted/);

  // Stale decisions are refused.
  assert.throws(() => decideFeature(data, c.id, { action: 'defer', revision: 0 }), err => err.stale === true && err.status === 409);
  decideFeature(data, c.id, { action: 'defer', revision: 1, note: '  Not this quarter  ' });
  assert.equal(c.decision, 'deferred');
  assert.equal(c.history.at(-1).note, 'Not this quarter');
  assert.deepEqual(c.history.at(-1).actor, { kind: 'owner' });

  // Reorder needs the current roadmap revision and an exact permutation.
  const roadmap = data.featureRoadmaps[folder.id];
  assert.throws(() => reorderRoadmap(data, folder.id, { order: [b.id, a.id], revision: roadmap.revision - 1 }), StaleRevisionError);
  assert.throws(() => reorderRoadmap(data, folder.id, { order: [b.id], revision: roadmap.revision }), /exactly once/);
  assert.throws(() => reorderRoadmap(data, folder.id, { order: [b.id, b.id], revision: roadmap.revision }), /exactly once/);
  assert.throws(() => reorderRoadmap(data, folder.id, { order: [b.id, c.id], revision: roadmap.revision }), /exactly once/);
  const before = roadmap.revision;
  reorderRoadmap(data, folder.id, { order: [b.id, a.id], revision: before });
  assert.equal(data.featureRoadmaps[folder.id].revision, before + 1);
  assert.deepEqual(roadmapFeatures(data, folder.id).map(item => item.title), ['Beta', 'Alpha']);
  assert.match(historyText(b.history.at(-1)), /moved this from #2 to #1/);

  assert.equal(a.history.at(-1).action, 'accepted', 'a feature that only shifted gets no history entry');

  // Deferring or declining an accepted feature takes it off the roadmap; accepting again appends it.
  decideFeature(data, b.id, { action: 'decline', revision: b.revision });
  assert.deepEqual(roadmapFeatures(data, folder.id).map(item => item.title), ['Alpha']);
  assert.throws(() => decideFeature(data, b.id, { action: 'accept', revision: b.revision }), /Reopen this declined feature/);
  decideFeature(data, b.id, { action: 'reopen', revision: b.revision });
  assert.equal(b.decision, 'proposed');
  assert.equal(b.stage, 'queued', 'delivery progress is kept while the decision changes');
  decideFeature(data, c.id, { action: 'accept', revision: c.revision });
  decideFeature(data, b.id, { action: 'accept', revision: b.revision });
  assert.deepEqual(roadmapFeatures(data, folder.id).map(item => item.title), ['Alpha', 'Gamma', 'Beta']);

  // Only the feature the owner moved records the move, whether or not the client names it.
  const historyLengths = () => [a, b, c].map(item => item.history.length);
  let lengths = historyLengths();
  reorderRoadmap(data, folder.id, { order: [b.id, a.id, c.id], revision: data.featureRoadmaps[folder.id].revision });
  assert.deepEqual(historyLengths(), [lengths[0], lengths[1] + 1, lengths[2]]);
  assert.match(historyText(b.history.at(-1)), /moved this from #3 to #1/);
  lengths = historyLengths();
  reorderRoadmap(data, folder.id, { order: [a.id, c.id, b.id], revision: data.featureRoadmaps[folder.id].revision, featureId: b.id });
  assert.deepEqual(historyLengths(), [lengths[0], lengths[1] + 1, lengths[2]]);
  assert.match(historyText(b.history.at(-1)), /moved this from #1 to #3/);
  lengths = historyLengths();
  reorderRoadmap(data, folder.id, { order: [a.id, b.id, c.id], revision: data.featureRoadmaps[folder.id].revision });
  assert.equal(historyLengths().reduce((sum, value) => sum + value, 0), lengths.reduce((sum, value) => sum + value, 0) + 1, 'a swap records one move');

  // The owner's scope edit on an accepted feature is a new revision the owner has approved.
  editFeature(data, a.id, { scope: 'A narrower scope' }, { revision: a.revision });
  assert.equal(a.scopeRevision, 2);
  assert.equal(a.approval.scopeRevision, 2);
  assert.equal(a.approval.snapshot.scope, 'A narrower scope');
  assert.equal(featureNeedsApproval(a), false);
  assert.equal(a.history.at(-1).approved, true);

  // A revision recorded some other way waits for the owner's approval in place.
  a.scopeRevision = 3;
  assert.equal(featureNeedsApproval(a), true);
  decideFeature(data, a.id, { action: 'accept', revision: a.revision });
  assert.equal(a.approval.scopeRevision, 3);
  assert.equal(a.history.at(-1).action, 'approved-revision');
  assert.deepEqual(roadmapFeatures(data, folder.id).map(item => item.title), ['Alpha', 'Beta', 'Gamma'], 'approving a revision keeps its place');
});

test('sources snapshot chats, survive chat deletion, and repositories must belong to the folder', () => {
  const data = seededData();
  const folder = newFolder(data, 'Convoke');
  const outside = newConversation(data, 'Outside chat');
  const chat = newConversation(data, 'Users keep losing their place', { folderId: folder.id });
  chat.project = { path: '/repo/convoke', access: 'ask' };
  const message = addMessage(data, chat.id, 'you', 'I reopen the project and cannot find what I was doing.');

  assert.throws(() => createFeature(data, { folderId: folder.id, title: 'Wrong chat', sources: [{ kind: 'conversation', conversationId: outside.id }] }), /this project folder/);
  assert.throws(() => createFeature(data, { folderId: folder.id, title: 'Wrong repo', repository: '/elsewhere' }), /repository attached/);
  assert.deepEqual(folderRepositories(data, folder.id), ['/repo/convoke']);

  const feature = createFeature(data, {
    folderId: folder.id,
    title: 'Resume work',
    repository: '/repo/convoke',
    sources: [
      { kind: 'message', conversationId: chat.id, messageId: message.id },
      { kind: 'url', url: 'https://example.com/feedback' },
      { kind: 'note', label: 'Three people mentioned this in standup.' },
    ],
  });
  assert.deepEqual(feature.repository, { path: '/repo/convoke' });
  assert.equal(feature.sources[0].label, 'Users keep losing their place');
  assert.match(feature.sources[0].excerpt, /cannot find what I was doing/);
  assert.equal(feature.sources[1].url, 'https://example.com/feedback');

  // Existing sources are kept as recorded when an edit refers to them by ID.
  editFeature(data, feature.id, { sources: [{ id: feature.sources[0].id, label: 'tampered' }, { id: feature.sources[2].id }] }, { revision: 1 });
  assert.equal(feature.sources.length, 2);
  assert.equal(feature.sources[0].label, 'Users keep losing their place');

  assert.equal(unlinkConversationFeatures(data, chat.id), true);
  assert.ok(feature.sources[0].removedAt);
  assert.equal(feature.sources[0].label, 'Users keep losing their place', 'the label stays readable');
  assert.equal(unlinkConversationFeatures(data, chat.id), false);
});

test('implementation tasks can link to accepted features, and old tasks stay usable', () => {
  const data = seededData();
  const folder = newFolder(data, 'Convoke');
  const other = newFolder(data, 'Other');
  const accepted = createFeature(data, proposal(folder.id, 'Accepted'));
  decideFeature(data, accepted.id, { action: 'accept', revision: 1 });
  const pending = createFeature(data, proposal(folder.id, 'Pending'));
  const foreign = createFeature(data, proposal(other.id, 'Foreign'));
  decideFeature(data, foreign.id, { action: 'accept', revision: 1 });

  assert.throws(() => createProjectTask(data, { folderId: folder.id, title: 'Too early', featureId: pending.id }), /Accept this feature/);
  assert.throws(() => createProjectTask(data, { folderId: folder.id, title: 'Wrong folder', featureId: foreign.id }), /not found in this folder/);
  const linked = createProjectTask(data, { folderId: folder.id, title: 'Build it', featureId: accepted.id });
  assert.equal(linked.featureId, accepted.id);
  const plain = createProjectTask(data, { folderId: folder.id, title: 'Unrelated' });
  assert.equal(Object.hasOwn(plain, 'featureId'), false);

  updateProjectTask(data, plain.id, { featureId: accepted.id });
  assert.equal(plain.featureId, accepted.id);
  updateProjectTask(data, plain.id, { featureId: null });
  assert.equal(Object.hasOwn(plain, 'featureId'), false);

  // Links to features that disappeared are dropped on load; the task itself remains.
  linked.featureId = 'gone';
  migrateProjectTasks(data);
  assert.equal(data.projectTasks.find(task => task.id === linked.id).title, 'Build it');
  assert.equal(Object.hasOwn(linked, 'featureId'), false);

  // Deleting a folder removes its features and roadmap.
  deleteFolder(data, other.id);
  assert.equal(data.features.some(feature => feature.folderId === other.id), false);
  assert.equal(Object.hasOwn(data.featureRoadmaps, other.id), false);
});

test('migration gives old profiles empty collections and repairs stored roadmaps', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-features-migrate-'));
  try {
    const filename = path.join(dir, 'state.json');
    // A profile saved before features existed.
    fs.writeFileSync(filename, JSON.stringify({
      version: 1,
      starterConversationsRemoved: true,
      folders: [{ id: 'f1', name: 'Convoke', createdAt: '2026-01-01T00:00:00.000Z' }],
      conversations: [{ id: 'c1', type: 'chat', title: 'Chat', folderId: 'f1' }],
      messages: [],
      tasks: [],
      projectTasks: [{ id: 't1', folderId: 'f1', title: 'Old task', status: 'queued', recipe: { mode: 'ask' } }],
    }));
    const store = new Store(filename);
    assert.deepEqual(store.data.features, []);
    assert.deepEqual(store.data.featureRoadmaps, {});
    assert.equal(store.data.projectTasks[0].title, 'Old task');
    assert.equal(Object.hasOwn(store.data.projectTasks[0], 'featureId'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const data = seededData();
  data.folders = [{ id: 'f1', name: 'Convoke' }];
  data.features = [
    { id: 'a', folderId: 'f1', title: 'A', decision: 'accepted', decidedAt: '2026-01-02T00:00:00.000Z', criteria: [{ id: 'AC-4', text: 'x' }] },
    { id: 'b', folderId: 'f1', title: 'B', decision: 'accepted', decidedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'c', folderId: 'f1', title: 'C', decision: 'deferred' },
    { id: 'd', folderId: 'gone', title: 'Orphan', decision: 'accepted' },
    { id: 'a', folderId: 'f1', title: 'Duplicate' },
    null,
  ];
  data.featureRoadmaps = { f1: { order: ['c', 'a', 'missing', 'a'], revision: 7 }, gone: { order: ['d'], revision: 2 } };
  migrateFeatures(data);
  assert.deepEqual(data.features.map(feature => feature.id), ['a', 'b', 'c']);
  assert.deepEqual(data.featureRoadmaps, { f1: { order: ['a', 'b'], revision: 7, updatedAt: null } });
  const a = data.features[0];
  assert.equal(a.stage, 'queued');
  assert.equal(a.criterionSeq, 4, 'new criteria never reuse a stored ID');
  assert.equal(a.approval.scopeRevision, 1);
  assert.deepEqual(a.proposedBy, { kind: 'owner' });
});

test('the agent capability lists and proposes, but cannot decide, and closes with the turn', async t => {
  const data = seededData();
  const folder = newFolder(data, 'Convoke');
  const other = newFolder(data, 'Other');
  const room = newConversation(data, 'Planning chat', { folderId: folder.id });
  createFeature(data, proposal(other.id, 'Other folder idea'));
  let saves = 0;
  const store = { data, save() { saves++; } };
  const broker = createFeatureBroker({ store });
  const session = broker.open({ baseUrl: 'http://127.0.0.1:1', folderId: folder.id, roomId: room.id, runtimeId: 'claude' });
  assert.match(session.url, /^http:\/\/127\.0\.0\.1:1\/mcp\/features\/[a-f0-9]{48}$/);
  const pathname = new URL(session.url).pathname;

  const call = async (message, method = 'POST') => {
    let status = 0;
    let body = '';
    const res = {
      writeHead(code) { status = code; },
      end(text) { body = text; },
    };
    const req = { method };
    await broker.handle(req, res, pathname, async () => message);
    return { status, json: body ? JSON.parse(body) : null };
  };

  const tools = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(tools.json.result.tools.map(tool => tool.name), ['feature_list', 'feature_propose']);

  const refused = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'feature_decide', arguments: { action: 'accept' } } });
  assert.equal(refused.json.error.code, -32602);

  const missingScope = await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'feature_propose', arguments: { title: 'Vague', problem: 'Something' } } });
  assert.equal(missingScope.json.result.isError, true);
  assert.match(missingScope.json.result.content[0].text, /proposed scope/);

  const proposed = await call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'feature_propose', arguments: {
    title: 'Resume unfinished work',
    problem: 'Returning users cannot find what they left unfinished.',
    scope: 'Show the last active task on the project page.',
    acceptance_criteria: ['Shows the last active task'],
    evidence: 'Two chats describe reopening several conversations to find their place.',
    decision: 'accepted',
    folderId: other.id,
  } } });
  assert.match(proposed.json.result.content[0].text, /Filed proposal/);
  const feature = data.features.find(item => item.title === 'Resume unfinished work');
  assert.equal(feature.folderId, folder.id, 'the capability is scoped to its folder');
  assert.equal(feature.decision, 'proposed', 'agents cannot approve their own proposals');
  assert.deepEqual(feature.proposedBy, { kind: 'agent', runtimeId: 'claude', conversationId: room.id });
  assert.deepEqual(feature.sources.map(source => source.kind), ['conversation', 'note']);
  assert.equal(data.featureRoadmaps[folder.id], undefined, 'nothing entered the roadmap');
  assert.deepEqual(session.proposals, [feature.id]);
  assert.equal(saves, 1);

  const duplicate = await call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'feature_propose', arguments: { title: 'resume UNFINISHED work', problem: 'p', scope: 's' } } });
  assert.match(duplicate.json.result.content[0].text, /already exists/);

  const list = await call({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'feature_list', arguments: {} } });
  assert.match(list.json.result.content[0].text, /Resume unfinished work/);
  assert.doesNotMatch(list.json.result.content[0].text, /Other folder idea/);

  for (let index = 1; index < MAX_AGENT_PROPOSALS_PER_TURN; index++) {
    await call({ jsonrpc: '2.0', id: 10 + index, method: 'tools/call', params: { name: 'feature_propose', arguments: { title: `Idea ${index}`, problem: 'p', scope: 's' } } });
  }
  const capped = await call({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'feature_propose', arguments: { title: 'One too many', problem: 'p', scope: 's' } } });
  assert.match(capped.json.result.content[0].text, /already filed/);

  session.close();
  assert.equal((await call({ jsonrpc: '2.0', id: 30, method: 'ping' })).status, 404);
  t.after(() => broker.close());
});

test('Codex and Claude attach the feature server only for loopback capability URLs', () => {
  const url = 'http://127.0.0.1:4321/mcp/features/' + 'ab'.repeat(24);
  assert.deepEqual(codexFeatureConfig({ url }), {
    [`mcp_servers.${FEATURE_MCP_SERVER}.url`]: url,
    [`mcp_servers.${FEATURE_MCP_SERVER}.startup_timeout_sec`]: 15,
    [`mcp_servers.${FEATURE_MCP_SERVER}.tool_timeout_sec`]: 30,
    [`mcp_servers.${FEATURE_MCP_SERVER}.default_tools_approval_mode`]: 'approve',
  });
  assert.deepEqual(codexFeatureConfig({ url: 'https://example.com/mcp/features/abc' }), {});
  assert.deepEqual(codexFeatureConfig({ url: 'http://127.0.0.1:1/mcp/todos/abc' }), {});

  const base = { runtime: { id: 'claude' }, cwd: process.cwd(), systemPrompt: 'x' };
  const withFeatures = claudeSdkOptions({ ...base, featureMcp: { url } }, {});
  assert.equal(withFeatures.mcpServers[FEATURE_MCP_SERVER].url, url);
  for (const id of FEATURE_MCP_TOOL_IDS) assert.ok(withFeatures.allowedTools.includes(id));
  const rejected = claudeSdkOptions({ ...base, featureMcp: { url: 'http://evil.example/mcp/features/abc' } }, {});
  assert.equal(rejected.mcpServers?.[FEATURE_MCP_SERVER], undefined);
});

test('Proposal Inbox and Roadmap API: decisions and order survive a restart, stale writes are refused, and only the host decides', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-features-api-'));
  const filename = path.join(dir, 'state.json');
  // Start from an existing profile with a project folder and a chat in it.
  const seed = new Store(filename);
  const folder = newFolder(seed.data, 'Convoke');
  const room = newConversation(seed.data, 'Project chat', { folderId: folder.id });
  seed.save();

  const token = 'feature-host-session';
  let agentResult = null;
  const start = store => createApp({
    store,
    env: {},
    accessToken: token,
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'claude', name: 'Claude', enabled: true, executablePath: process.execPath }] }),
    runLocalAgentImpl: async ({ runtime, featureMcp, messages }) => {
      agentResult = { url: featureMcp?.url || null, prompt: messages[0].content };
      if (featureMcp?.url) {
        const rpc = async body => (await fetch(featureMcp.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
        agentResult.propose = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'feature_propose', arguments: { title: 'Agent idea', problem: 'p', scope: 's', acceptance_criteria: ['c'] } } });
        const filed = (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'feature_list', arguments: {} } })).result.content[0].text;
        const shortId = /\(([a-f0-9]{8})\) Agent idea/.exec(filed)[1];
        const full = store.data.features.find(item => item.id.startsWith(shortId));
        // The capability URL does not authenticate the owner's API.
        const base = new URL(featureMcp.url).origin;
        agentResult.decision = await fetch(`${base}/api/features/${full.id}/decision`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'accept', revision: full.revision }),
        });
      }
      return { content: 'Filed it.', runtimeId: runtime.id };
    },
  });

  let app = start(seed);
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = () => 'http://127.0.0.1:' + app.address().port;
  const api = (url, method = 'GET', body, headers = { 'X-Convoke-Token': token }) => fetch(base() + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  const asset = await fetch(base() + '/features.js', { headers: { 'X-Convoke-Token': token } });
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /export function renderProposalInbox/);

  // Create three proposals.
  assert.equal((await api('/api/folders/missing/features', 'POST', { title: 'x' })).status, 404);
  assert.equal((await api(`/api/folders/${folder.id}/features`, 'POST', { title: '' })).status, 400);
  const ids = [];
  for (const title of ['Alpha', 'Beta', 'Gamma']) {
    const res = await api(`/api/folders/${folder.id}/features`, 'POST', proposal(folder.id, title, { sources: [{ kind: 'conversation', conversationId: room.id }] }));
    assert.equal(res.status, 201);
    const json = await res.json();
    assert.equal(json.feature.decision, 'proposed');
    assert.ok(json.state.features.some(item => item.id === json.feature.id));
    ids.push(json.feature.id);
  }
  const [alpha, beta, gamma] = ids;

  // Requests without the host session are refused.
  const anonymous = await api(`/api/features/${alpha}/decision`, 'POST', { action: 'accept', revision: 1 }, {});
  assert.equal(anonymous.status, 403);

  // Defer one; accept two; reorder.
  assert.equal((await api(`/api/features/${gamma}/decision`, 'POST', { action: 'defer', revision: 1, note: 'Later' })).status, 200);
  assert.equal((await api(`/api/features/${alpha}/decision`, 'POST', { action: 'accept', revision: 1 })).status, 200);
  const accepted = await (await api(`/api/features/${beta}/decision`, 'POST', { action: 'accept', revision: 1 })).json();
  assert.deepEqual(accepted.state.featureRoadmaps[folder.id].order, [alpha, beta]);
  const roadmapRevision = accepted.state.featureRoadmaps[folder.id].revision;

  // A second window that still holds the old revision gets a stale response, not a silent overwrite.
  const reordered = await api(`/api/folders/${folder.id}/roadmap`, 'PUT', { order: [beta, alpha], revision: roadmapRevision });
  assert.equal(reordered.status, 200);
  const staleReorder = await api(`/api/folders/${folder.id}/roadmap`, 'PUT', { order: [alpha, beta], revision: roadmapRevision });
  assert.equal(staleReorder.status, 409);
  const staleBody = await staleReorder.json();
  assert.equal(staleBody.stale, true);
  assert.match(staleBody.error, /Reload/);
  const staleDecision = await api(`/api/features/${alpha}/decision`, 'POST', { action: 'decline', revision: 1 });
  assert.equal(staleDecision.status, 409);
  assert.equal((await staleDecision.json()).stale, true);
  const staleEdit = await api(`/api/features/${alpha}`, 'PATCH', { revision: 1, title: 'Overwrite' });
  assert.equal(staleEdit.status, 409);
  const invalidTransition = await api(`/api/features/${gamma}/decision`, 'POST', { action: 'defer', revision: 2 });
  assert.equal(invalidTransition.status, 409);
  assert.doesNotMatch(JSON.stringify(await invalidTransition.json()), /"stale"/);
  assert.equal((await api('/api/features/missing/decision', 'POST', { action: 'accept', revision: 1 })).status, 404);

  // Link an implementation task to an accepted feature.
  const taskRes = await api(`/api/folders/${folder.id}/tasks`, 'POST', { title: 'Build Beta', featureId: beta });
  assert.equal(taskRes.status, 201);
  assert.equal((await taskRes.json()).task.featureId, beta);

  // An agent turn in the folder chat can file a proposal but cannot accept it.
  const turn = await api(`/api/conversations/${room.id}/messages`, 'POST', { mode: 'ask', runtimeId: 'claude', body: 'Propose a feature for this.' });
  assert.equal(turn.status, 200);
  const turnState = (await turn.json()).state;
  assert.ok(agentResult.url, 'the turn received a feature capability');
  assert.match(agentResult.prompt, /Proposal Inbox/);
  assert.match(agentResult.propose.result.content[0].text, /Filed proposal/);
  assert.equal(agentResult.decision.status, 403);
  const agentIdea = turnState.features.find(item => item.title === 'Agent idea');
  assert.equal(agentIdea.decision, 'proposed');
  assert.deepEqual(agentIdea.proposedBy, { kind: 'agent', runtimeId: 'claude', conversationId: room.id });
  const reply = turnState.messages.findLast(message => message.conversationId === room.id && message.senderId === 'local:claude');
  assert.deepEqual(reply.featureProposals, [{ featureId: agentIdea.id, folderId: folder.id, title: 'Agent idea' }]);
  const closed = await fetch(agentResult.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }) });
  assert.equal(closed.status, 404, 'the capability ends with the turn');

  // Deleting the chat leaves the feature history readable.
  assert.equal((await api(`/api/conversations/${room.id}`, 'DELETE')).status, 200);

  // Restart from disk: decisions, order, links, and history survive.
  await new Promise(resolve => app.close(resolve));
  const reloaded = new Store(filename);
  app = start(reloaded);
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const state = await (await api('/api/state')).json();
  const byId = new Map(state.features.map(item => [item.id, item]));
  assert.deepEqual(state.featureRoadmaps[folder.id].order, [beta, alpha]);
  assert.equal(byId.get(alpha).decision, 'accepted');
  assert.equal(byId.get(beta).decision, 'accepted');
  assert.equal(byId.get(gamma).decision, 'deferred');
  assert.equal(byId.get(gamma).history.at(-1).note, 'Later');
  assert.equal(byId.get(agentIdea.id).decision, 'proposed');
  assert.ok(byId.get(alpha).sources[0].removedAt);
  assert.equal(byId.get(alpha).sources[0].label, 'Project chat');
  assert.equal(state.projectTasks.find(task => task.title === 'Build Beta').featureId, beta);
});

test('workbench helpers route views, reorder lists, and describe decisions', () => {
  assert.deepEqual(parseWorkbenchHash('#tasks/f1'), { folderId: 'f1', view: 'tasks', featureId: null });
  assert.deepEqual(parseWorkbenchHash('#tasks/f1/proposals'), { folderId: 'f1', view: 'proposals', featureId: null });
  assert.deepEqual(parseWorkbenchHash('#tasks/f1/roadmap'), { folderId: 'f1', view: 'roadmap', featureId: null });
  assert.deepEqual(parseWorkbenchHash('#tasks/f1/feature/x%201'), { folderId: 'f1', view: 'feature', featureId: 'x 1' });
  assert.deepEqual(parseWorkbenchHash('#tasks/f1/feature'), { folderId: 'f1', view: 'proposals', featureId: null });
  assert.equal(parseWorkbenchHash('#tasks/f1/unknown'), null);
  assert.equal(parseWorkbenchHash('#chat'), null);
  for (const [view, featureId] of [['tasks', null], ['proposals', null], ['roadmap', null], ['feature', 'a b']]) {
    const hash = workbenchHash('f1', view, featureId);
    assert.deepEqual(parseWorkbenchHash(hash), { folderId: 'f1', view, featureId });
  }

  assert.deepEqual(moveInOrder(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveInOrder(['a', 'b', 'c'], 'a', 1), ['b', 'a', 'c']);
  assert.deepEqual(moveInOrder(['a', 'b', 'c'], 'a', 99), ['b', 'c', 'a']);
  assert.deepEqual(moveInOrder(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(moveInOrder(['a'], 'missing', 0), ['a']);

  assert.deepEqual(decisionActions({ decision: 'proposed' }), ['accept', 'defer', 'decline']);
  assert.deepEqual(decisionActions({ decision: 'deferred' }), ['accept', 'reopen', 'decline']);
  assert.deepEqual(decisionActions({ decision: 'declined' }), ['reopen']);
  assert.deepEqual(decisionActions({ decision: 'accepted', scopeRevision: 1, approval: { scopeRevision: 1 } }), ['defer', 'decline']);
  assert.deepEqual(decisionActions({ decision: 'accepted', scopeRevision: 2, approval: { scopeRevision: 1 } }), ['accept', 'defer', 'decline']);

  assert.equal(historyText({ action: 'proposed', actor: { kind: 'agent', runtimeId: 'codex' } }), 'Codex proposed this');
  assert.equal(historyText({ action: 'accepted', actor: { kind: 'owner' }, scopeRevision: 2 }), 'You accepted revision 2');
  assert.equal(historyText({ action: 'revised', actor: { kind: 'owner' }, scopeRevision: 3, fields: ['scope', 'criteria'], approved: true }), 'You revised the scope to revision 3 (scope, criteria) and approved it');

  const state = {
    conversations: [
      { id: 'c1', folderId: 'f1', project: { path: '/old' }, createdAt: '2026-01-01' },
      { id: 'c2', folderId: 'f1', project: { path: '/new' }, createdAt: '2026-02-01' },
      { id: 'c3', folderId: 'f2', project: { path: '/other' }, createdAt: '2026-03-01' },
    ],
    features: [
      { folderId: 'f1', decision: 'proposed' },
      { folderId: 'f1', decision: 'accepted', scopeRevision: 2, approval: { scopeRevision: 1 } },
      { folderId: 'f2', decision: 'declined' },
    ],
  };
  assert.deepEqual(folderRepositoryPaths(state, 'f1'), ['/new', '/old']);
  assert.deepEqual(featureCounts(state, 'f1'), { proposed: 1, accepted: 1, deferred: 0, declined: 0, needsApproval: 1 });

  const values = featureFormValues({ title: ' T ', criteria: [{ id: 'AC-1', text: 'kept' }], sources: [{ id: 's1', kind: 'note', label: 'n' }] });
  values.criteria.push({ text: 'new' }, { text: '   ' });
  values.sources.push({ kind: 'url', url: 'https://example.com' });
  const payload = formPayload(values);
  assert.equal(payload.title, 'T');
  assert.deepEqual(payload.criteria, [{ id: 'AC-1', text: 'kept' }, { text: 'new' }]);
  assert.deepEqual(payload.sources, [{ id: 's1' }, { kind: 'url', url: 'https://example.com' }]);
  assert.equal(payload.effort, null);
  assert.equal(payload.repository, null);
});
