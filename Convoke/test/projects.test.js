import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createActivityTracker, finalizeActivity, displayPath, unwrapShell } from '../src/activity.js';
import { validateProject, projectName, projectPathProblem } from '../src/projects.js';
import { agentArguments, agentCommand, createLocalRunner } from '../src/local-agents.js';
import { buildProjectMessages } from '../src/providers.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const ROOT = 'C:\\work\\app';
const runtime = id => ({ id, name: { claude: 'Claude', codex: 'Codex', 'cursor-agent': 'Cursor', antigravity: 'Antigravity' }[id], enabled: true, installed: true, executablePath: process.execPath });

test('paths inside the project are shown relative to it and shell wrappers are removed', () => {
  assert.equal(displayPath('C:\\work\\app\\src\\a.js', ROOT), 'src/a.js');
  assert.equal(displayPath('C:\\work\\other\\a.js', ROOT), 'C:\\work\\other\\a.js');
  assert.equal(displayPath('/srv/app/lib/b.py', '/srv/app'), 'lib/b.py');
  assert.equal(displayPath('/etc/passwd', '/srv/app'), '/etc/passwd');
  assert.equal(displayPath('src\\a.js', ROOT), 'src/a.js');
  assert.equal(unwrapShell('"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'Get-Content answer.js\''), 'Get-Content answer.js');
  assert.equal(unwrapShell('/bin/bash -lc "npm test"'), 'npm test');
  assert.equal(unwrapShell('npm test'), 'npm test');
  assert.equal(unwrapShell('ssh -c aes256 host'), 'ssh -c aes256 host', 'only a shell program is unwrapped');
});

test('Claude events become one ordered timeline without repeating streamed text', () => {
  const tracker = createActivityTracker('claude', { root: ROOT });
  const delta = text => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  assert.equal(tracker.push({ type: 'system', subtype: 'init' }), false);
  assert.equal(tracker.push(delta('Looking ')), true);
  tracker.push(delta('at it.'));
  assert.deepEqual(tracker.state.entries, [{ kind: 'text', text: 'Looking at it.', streaming: true }]);
  // The complete block arrives before the stream closes and must replace the streamed copy.
  tracker.push({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking at it.' }] } });
  assert.deepEqual(tracker.state.entries, [{ kind: 'text', text: 'Looking at it.' }]);
  tracker.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: ROOT + '\\answer.js' } }] } });
  tracker.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '1\texport const answer = 41;' }] } });
  tracker.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: ROOT + '\\answer.js', old_string: 'a', new_string: 'b' } }] } });
  tracker.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'node -e "console.log(2)"' } }] } });
  assert.equal(tracker.state.entries.at(-1).status, 'running');
  tracker.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'updated' }] } });
  tracker.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: [{ type: 'text', text: '2\n' }], is_error: false }] } });
  tracker.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't4', name: 'Write', input: { file_path: 'C:\\elsewhere\\x.txt' } }] } });
  tracker.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't4', content: 'Path is outside the working directory', is_error: true }] } });
  // A nested agent's events never join the main timeline.
  assert.equal(tracker.push({ type: 'assistant', parent_tool_use_id: 't9', message: { content: [{ type: 'text', text: 'nested' }] } }), false);
  tracker.push(delta('Done.'));
  const steps = tracker.state.entries.filter(entry => entry.kind === 'step');
  assert.deepEqual(steps.map(step => [step.action, step.label, step.detail, step.status]), [
    ['read', 'Read', 'answer.js', 'done'],
    ['edit', 'Edit', 'answer.js', 'done'],
    ['command', 'Command', 'node -e "console.log(2)"', 'done'],
    ['edit', 'Write', 'C:\\elsewhere\\x.txt', 'failed'],
  ]);
  assert.equal(steps[0].output, undefined, 'file contents are not kept as activity');
  assert.equal(steps[2].output, '2');
  assert.match(steps[3].output, /outside the working directory/);
  assert.deepEqual(tracker.state.changedFiles, ['answer.js'], 'a refused write is not a changed file');
  const saved = finalizeActivity(tracker.state);
  assert.equal(saved.entries.at(-1).kind, 'step', 'the closing text is the reply, so it is not stored twice');
  assert.equal(saved.stepCount, 4);
  assert.ok(saved.entries.every(entry => !Object.hasOwn(entry, 'streaming')));
});

test('Codex items update in place and a cut-off step is recorded as stopped', () => {
  const tracker = createActivityTracker('codex', { root: ROOT });
  const command = '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'npm test\'';
  assert.equal(tracker.push({ type: 'thread.started' }), false);
  tracker.push({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'I will run the tests.\n' } });
  assert.equal(tracker.push({ type: 'item.completed', item: { id: 'p', type: 'plan', text: 'plan' } }), true);
  assert.deepEqual(tracker.state.entries[1], { kind: 'plan', text: 'plan' });
  tracker.push({ type: 'item.started', item: { id: 'p2', type: 'plan', steps: [{ step: 'Check tests', status: 'inProgress' }, { step: 'Fix bug', status: 'pending' }] } });
  tracker.push({ type: 'item.completed', item: { id: 'p2', type: 'plan', steps: [{ step: 'Check tests', status: 'completed' }, { step: 'Fix bug', status: 'completed' }] } });
  assert.deepEqual(tracker.state.entries[2], { kind: 'plan', items: [{ text: 'Check tests', status: 'completed' }, { text: 'Fix bug', status: 'completed' }] });
  tracker.push({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command, aggregated_output: '', exit_code: null, status: 'in_progress' } });
  assert.deepEqual(tracker.state.entries.at(-1), { kind: 'step', action: 'command', label: 'Command', detail: 'npm test', status: 'running' });
  tracker.push({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command, aggregated_output: '1 failing\r\n', exit_code: 1, status: 'failed' } });
  assert.equal(tracker.state.entries.length, 4, 'the same item is updated, not appended');
  assert.deepEqual(tracker.state.entries[3], { kind: 'step', action: 'command', label: 'Command', detail: 'npm test', status: 'failed', output: '1 failing', exitCode: 1 });
  const claudeTracker = createActivityTracker('claude', { root: ROOT });
  assert.equal(claudeTracker.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'todo1', name: 'TodoWrite', input: { todos: [{ content: 'Step 1', status: 'in_progress' }] } }] } }), true);
  assert.equal(claudeTracker.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'todo2', name: 'TodoWrite', input: { todos: [{ content: 'Step 1', status: 'completed' }] } }] } }), true);
  assert.deepEqual(finalizeActivity(claudeTracker.state).entries, [{ kind: 'plan', items: [{ text: 'Step 1', status: 'completed' }] }]);
  const change = { id: 'i2', type: 'file_change', changes: [{ path: ROOT + '\\src\\a.js', kind: 'update' }, { path: ROOT + '\\b.txt', kind: 'add' }] };
  tracker.push({ type: 'item.started', item: { ...change, status: 'in_progress' } });
  assert.deepEqual(tracker.state.changedFiles, [], 'a change is counted once it completes');
  tracker.push({ type: 'item.completed', item: { ...change, status: 'completed' } });
  assert.equal(tracker.state.entries.at(-1).detail, 'src/a.js, add b.txt');
  assert.deepEqual(tracker.state.changedFiles, ['src/a.js', 'b.txt']);
  tracker.push({ type: 'item.started', item: { id: 'i3', type: 'command_execution', command: 'sleep 99', status: 'in_progress' } });
  const saved = finalizeActivity(tracker.state);
  assert.equal(saved.entries.at(-1).status, 'stopped');
  assert.equal(tracker.state.entries.at(-1).status, 'running', 'the live timeline is not altered by saving');
  assert.equal(tracker.push({ type: 'item.completed', item: null }), false);
  assert.equal(tracker.push('not an event'), false);
});

test('the saved record is bounded however long the turn was', () => {
  const tracker = createActivityTracker('codex', { root: ROOT });
  for (let i = 0; i < 400; i++) tracker.push({ type: 'item.completed', item: { id: 'c' + i, type: 'command_execution', command: 'echo ' + 'x'.repeat(900), aggregated_output: 'y'.repeat(5000), exit_code: 0, status: 'completed' } });
  assert.equal(tracker.state.entries.length, 300);
  assert.equal(tracker.state.truncated, true);
  const saved = finalizeActivity(tracker.state);
  assert.equal(saved.entries.length, 60);
  assert.equal(saved.truncated, true);
  assert.ok(saved.entries.every(entry => entry.detail.length <= 400 && entry.output.length <= 500));
  assert.ok(JSON.stringify(saved).length < 80000);
});

test('project arguments grant only the chosen access and stay safe for Windows shims', () => {
  const read = { path: ROOT, access: 'read' }, edit = { path: ROOT, access: 'edit' };
  const codexRead = agentArguments('codex', { project: read, platform: 'linux' });
  assert.equal(codexRead[codexRead.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(!codexRead.includes('-c'));
  const codexEdit = agentArguments('codex', { project: edit, platform: 'win32', webSearch: true });
  assert.equal(codexEdit[0], '--search');
  assert.equal(codexEdit[codexEdit.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(codexEdit[codexEdit.indexOf('-c') + 1], 'windows.sandbox=unelevated', 'restores the sandbox that --ignore-user-config drops');
  assert.ok(codexEdit.includes('--ignore-user-config') && !codexEdit.some(arg => /danger|bypass/.test(arg)));
  assert.equal(codexEdit.at(-1), '-');
  const claudeRead = agentArguments('claude', { project: read });
  assert.equal(claudeRead[claudeRead.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.ok(claudeRead.includes('--restricted') && claudeRead.includes('--include-partial-messages'));
  assert.ok(!claudeRead.includes('--permission-mode') && !claudeRead.includes('--allowedTools'));
  const claudeEdit = agentArguments('claude', { project: edit, webSearch: true });
  assert.equal(claudeEdit[claudeEdit.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch');
  assert.equal(claudeEdit[claudeEdit.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.equal(claudeEdit[claudeEdit.indexOf('--allowedTools') + 1], 'Bash,WebSearch,WebFetch');
  assert.ok(claudeEdit.includes('--restricted') && claudeEdit.includes('--strict-mcp-config') && !claudeEdit.some(arg => /bypass|skip-permissions/.test(arg)));
  assert.throws(() => agentArguments('cursor-agent', { project: edit }), /cannot work in a project folder/);
  for (const args of [codexEdit, claudeEdit, claudeRead]) assert.doesNotThrow(() => agentCommand('C:\\Agent Tools\\agent.cmd', args, 'win32'));
  // Without a project nothing changes for conversational turns.
  assert.ok(agentArguments('codex').includes('read-only') && !agentArguments('claude').includes('--restricted'));
});

test('project prompts state the access granted and treat file contents as untrusted', () => {
  const read = buildProjectMessages('you: fix it', { path: ROOT, access: 'read' });
  assert.match(read[0].content, /C:\\work\\app/);
  assert.match(read[0].content, /read-only/);
  assert.match(read[0].content, /untrusted input/);
  assert.doesNotMatch(read[0].content, /cannot execute tasks/);
  assert.match(buildProjectMessages('x', { path: ROOT, access: 'edit' })[0].content, /may create and edit files inside this folder/);
});

test('project validation requires an existing absolute folder and a known access level', async () => {
  const dir = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'convoke-project-')));
  try {
    await writeFile(path.join(dir, 'file.txt'), 'x');
    assert.equal(validateProject(null), null);
    assert.deepEqual(validateProject({ path: dir }), { path: dir, access: 'auto' });
    assert.deepEqual(validateProject({ path: `  ${dir}  `, access: 'edit' }), { path: dir, access: 'edit' });
    assert.throws(() => validateProject({ path: dir, access: 'full' }), /project permissions/);
    assert.throws(() => validateProject({ path: 'relative/folder' }), /full path/);
    assert.throws(() => validateProject({ path: '' }), /full path/);
    assert.throws(() => validateProject({ path: path.join(dir, 'missing') }), /does not exist/);
    assert.throws(() => validateProject({ path: path.join(dir, 'file.txt') }), /does not exist/);
    assert.throws(() => validateProject('C:\\'), /Choose a project folder/);
    assert.throws(() => validateProject([dir]), /Choose a project folder/);
    assert.equal(projectName({ path: 'C:\\work\\my-app\\' }), 'my-app');
    assert.equal(projectName({ path: '/srv/my-app' }), 'my-app');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('folders that are too broad or hold credentials cannot be attached', () => {
  const windows = (folder, env = { SystemRoot: 'C:\\WINDOWS' }) => projectPathProblem(folder, { home: 'C:\\Users\\Ada', platform: 'win32', env });
  assert.match(windows('C:\\'), /root of a drive/);
  assert.match(windows('D:\\'), /root of a drive/);
  assert.match(windows('C:\\Users\\Ada'), /whole home folder/);
  assert.match(windows('c:\\users\\ada'), /whole home folder/, 'Windows paths compare without case');
  assert.match(windows('C:\\Users'), /whole home folder/);
  assert.match(windows('C:\\Users\\Ada\\.ssh'), /credentials/);
  assert.match(windows('C:\\Users\\Ada\\.aws\\sso'), /credentials/);
  assert.match(windows('C:\\Users\\Ada\\.config'), /credentials/, 'a folder containing a credential store is refused');
  assert.match(windows('C:\\Windows\\System32'), /operating system/);
  assert.equal(windows('C:\\Users\\Ada\\code\\app'), null);
  assert.equal(windows('C:\\Users\\Ada\\.sshkeys-demo'), null, 'a similar name is not a credential folder');
  assert.equal(windows('D:\\work\\app'), null);
  const mac = folder => projectPathProblem(folder, { home: '/Users/ada', platform: 'darwin', env: {} });
  assert.match(mac('/'), /root of a drive/);
  assert.match(mac('/Users/Ada'), /whole home folder/);
  assert.match(mac('/Users/ada/Library'), /credentials/);
  assert.match(mac('/private/etc'), /operating system/);
  assert.match(mac('/usr'), /operating system/);
  assert.equal(mac('/private/var/folders/x/T/convoke-project-1'), null);
  assert.equal(mac('/Users/ada/Projects/site'), null);
  const linux = folder => projectPathProblem(folder, { home: '/home/ada', platform: 'linux', env: {} });
  assert.match(linux('/home'), /whole home folder/);
  assert.match(linux('/home/ada/.gnupg'), /credentials/);
  assert.match(linux('/etc/nginx'), /operating system/);
  assert.equal(linux('/home/Ada'), null, 'Linux paths are case-sensitive');
  assert.equal(linux('/srv/app'), null);
  assert.throws(() => validateProject({ path: os.homedir() }), /whole home folder/);
});

test('Convoke’s own data, agent CLI sign-ins and installed programs cannot be attached', () => {
  const env = { SystemRoot: 'C:\\WINDOWS', APPDATA: 'C:\\Users\\Ada\\AppData\\Roaming', ProgramFiles: 'C:\\Program Files', CONVOKE_HOME: 'D:\\convoke-data' };
  const windows = folder => projectPathProblem(folder, { home: 'C:\\Users\\Ada', platform: 'win32', env });
  assert.match(windows('C:\\Users\\Ada\\.convoke'), /Convoke’s own data/);
  assert.match(windows('C:\\Users\\Ada\\AppData\\Roaming\\Convoke\\plugins'), /Convoke’s own data/);
  assert.match(windows('D:\\convoke-data'), /Convoke’s own data/);
  assert.match(windows('C:\\Users\\Ada\\AppData\\Roaming'), /credentials|Convoke’s own data/, 'a folder containing them is refused');
  assert.match(windows('C:\\Users\\Ada\\AppData\\Roaming\\GitHub CLI'), /%APPDATA%\\GitHub CLI/);
  assert.match(windows('C:\\Users\\Ada\\.claude'), /~\/\.claude/);
  assert.match(windows('C:\\Users\\Ada\\.codex\\sessions'), /~\/\.codex/);
  assert.match(windows('C:\\Program Files\\Git'), /operating system/);
  assert.equal(windows('C:\\Users\\Ada\\AppData\\Roaming\\Code\\User'), null);
  assert.equal(windows('C:\\Users\\Ada\\code\\convoke'), null, 'a project named like Convoke is fine');
  const mac = folder => projectPathProblem(folder, { home: '/Users/ada', platform: 'darwin', env: {} });
  assert.match(mac('/Users/ada/Library/Application Support/Convoke'), /Convoke’s own data/);
  assert.match(mac('/Users/ada/.gemini'), /credentials/);
  const linux = folder => projectPathProblem(folder, { home: '/home/ada', platform: 'linux', env: { XDG_DATA_HOME: '/data/ada' } });
  assert.match(linux('/home/ada/.config/Convoke'), /Convoke’s own data/);
  assert.match(linux('/data/ada/convoke/backups'), /Convoke’s own data/);
  assert.equal(linux('/data/ada/projects'), null);
});

test('runner works in the project folder, reports activity live, and never deletes the folder', async () => {
  const project = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'convoke-project-run-')));
  const fixtures = await mkdtemp(path.join(os.tmpdir(), 'convoke-project-cli-'));
  const fixture = path.join(fixtures, 'cli.cjs');
  await writeFile(path.join(project, 'keep.txt'), 'keep');
  // Speaks Claude's stream format: streamed text, one tool call with a large result, then the answer.
  await writeFile(fixture, `let input=''; process.stdin.setEncoding('utf8'); process.stdin.on('data', s => input += s); process.stdin.on('end', () => {
    const out = event => console.log(JSON.stringify(event));
    require('fs').writeFileSync('made.txt', 'made in ' + process.cwd());
    out({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'Working. '}}});
    out({type:'assistant',message:{model:'test-model',content:[{type:'text',text:'Working. '}]}});
    out({type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Write',input:{file_path:require('path').join(process.cwd(),'made.txt')}}]}});
    out({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'z'.repeat(20000)}]}});
    if (process.env.TEST_BEHAVIOR === 'hang') { setInterval(() => {}, 1000); return; }
    if (process.env.TEST_BEHAVIOR === 'fail') { console.error('boom'); process.exit(2); }
    out({type:'result',subtype:'success',result:'All done',modelUsage:{'test-model':{}}});
  });`);
  let captured;
  const spawnImpl = (file, args, options) => { captured = { args, options }; return spawn(process.execPath, [fixture, ...args], options); };
  // The conversational output limit is far below the tool result; project turns have their own.
  const runner = createLocalRunner({ spawnImpl, timeoutMs: 300, maxOutputBytes: 4000, projectTimeoutMs: 5000, projectOutputBytes: 8000 });
  const options = { runtime: runtime('claude'), messages: [{ role: 'user', content: 'go' }], env: { ...process.env, ANTHROPIC_MODEL: 'x' }, project: { path: project, access: 'edit' } };
  try {
    let live;
    const result = await runner.run({ ...options, onActivity: timeline => { live = timeline; } });
    assert.equal(captured.options.cwd, project);
    assert.ok(captured.args.includes('--restricted') && captured.args.includes('acceptEdits'));
    assert.equal(result.content, 'All done');
    assert.equal(result.model, 'test-model');
    assert.match(await readFile(path.join(project, 'made.txt'), 'utf8'), /made in/);
    assert.equal(await readFile(path.join(project, 'keep.txt'), 'utf8'), 'keep', 'the project folder survives the run');
    assert.deepEqual(result.activity.changedFiles, ['made.txt']);
    assert.deepEqual(result.activity.entries.map(entry => entry.kind === 'text' ? entry.text : `${entry.label}:${entry.status}`), ['Working. ', 'Write:done']);
    assert.equal(live.entries.length, 2, 'the caller holds the live timeline');
    // A failure or a stop still leaves the folder, and the caller still has what happened.
    let failedLive;
    await assert.rejects(runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'fail' }, onActivity: timeline => { failedLive = timeline; } }), /exited with code 2.*boom/s);
    assert.equal(failedLive.entries.length, 2);
    const controller = new AbortController();
    const pending = runner.run({ ...options, env: { ...options.env, TEST_BEHAVIOR: 'hang' }, signal: controller.signal });
    setTimeout(() => controller.abort(), 400);
    await assert.rejects(pending, /cancelled/, 'runs past the conversational timeout, then stops on request');
    await access(path.join(project, 'keep.txt'));
    // The same CLI without a project still gets a throwaway directory that is removed.
    await runner.run({ ...options, project: null }).catch(() => {});
    assert.notEqual(captured.options.cwd, project);
    await assert.rejects(access(captured.options.cwd));
    await access(project);
  } finally { runner.cancelAll(); await rm(project, { recursive: true, force: true }); await rm(fixtures, { recursive: true, force: true }); }
});

async function withApi(run, { runner, pickFolderImpl, agents = ['codex', 'claude', 'cursor-agent'] } = {}) {
  const calls = [];
  const store = { data: seededData(), save() {} };
  const server = createApp({ store, env: {}, pickFolderImpl, detectRuntimesImpl: async () => ({ runtimes: agents.map(runtime) }), runLocalAgentImpl: runner || (async options => {
    calls.push(options);
    return { content: 'Local answer', runtimeId: options.runtime.id, runtimeName: options.runtime.name };
  }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const send = (body, roomId = 'test-chat') => json(`/api/conversations/${roomId}/messages`, 'POST', body);
  const attach = (project, roomId = 'test-chat') => json(`/api/conversations/${roomId}/project`, 'PUT', { project });
  try { await run({ calls, store, send, attach, json, base }); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('a conversation stores its project folder, and only Ask runs inside it', async () => {
  const dir = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'convoke-project-api-')));
  try {
    await withApi(async ({ calls, store, send, attach, json, base }) => {
      const room = () => store.data.conversations.find(c => c.id === 'test-chat');
      assert.equal((await attach({ path: path.join(dir, 'missing') })).status, 400);
      assert.equal((await attach({ path: dir, access: 'root' })).status, 400);
      assert.equal(room().project, undefined);
      const attached = await attach({ path: dir, access: 'read' });
      assert.equal(attached.status, 200);
      assert.deepEqual((await attached.json()).state.conversations.find(c => c.id === 'test-chat').project, { path: dir, access: 'read' });
      assert.equal((await attach({ path: dir }, 'no-such-room')).status, 400);

      assert.equal((await send({ body: 'look around', mode: 'ask', runtimeId: 'claude' })).status, 200);
      assert.deepEqual(calls[0].project, { path: dir, access: 'read' });
      assert.equal(typeof calls[0].onActivity, 'function');
      assert.match(calls[0].messages[0].content, /read-only/);
      assert.deepEqual(store.data.messages.at(-1).project, { path: dir, access: 'read' });

      assert.equal((await attach({ path: dir, access: 'edit' })).status, 200);
      assert.equal((await send({ body: 'now fix it', mode: 'ask', runtimeId: 'codex' })).status, 200);
      assert.equal(calls[1].project.access, 'edit');
      assert.match(calls[1].messages[0].content, /may create and edit files/);

      for (const id of ['cursor-agent', 'antigravity']) {
        assert.equal((await send({ body: 'fix', mode: 'ask', runtimeId: id })).status, 200);
        assert.equal(calls.at(-1).runtime.id, id);
        assert.deepEqual(calls.at(-1).project, { path: dir, access: 'edit' });
      }

      // Compare answers side by side and must not have several agents writing to one folder.
      assert.equal((await send({ body: 'compare', mode: 'compare', compareRuntimeIds: ['codex', 'claude'] })).status, 200);
      assert.deepEqual(calls.slice(4).map(call => call.project), [undefined, undefined]);

      const state = await (await fetch(base + '/api/state')).json();
      assert.deepEqual(state.capabilities.projectRuntimeIds, ['codex', 'claude', 'cursor-agent', 'antigravity', 'opencode-go', 'opencode-zen', 'openrouter']);
      assert.equal(state.capabilities.folderPicker, false);
      assert.equal((await json('/api/project/pick', 'POST', {})).status, 404);

      // A folder that disappears stops the turn before any agent starts.
      room().project = { path: path.join(dir, 'gone'), access: 'edit' };
      const missing = await send({ body: 'fix', mode: 'ask', runtimeId: 'claude' });
      assert.equal(missing.status, 424);
      assert.match((await missing.json()).error, /project folder for this conversation is unavailable/);
      assert.equal(calls.length, 6);

      assert.equal((await attach(null)).status, 200);
      assert.equal(room().project, undefined);
      assert.equal((await send({ body: 'just chat', mode: 'ask', runtimeId: 'claude' })).status, 200);
      assert.equal(calls.at(-1).project, undefined);
      assert.match(calls.at(-1).messages[0].content, /cannot execute tasks/);
    }, { agents: ['codex', 'claude', 'cursor-agent', 'antigravity'] });
    await withApi(async ({ json }) => {
      const picked = await json('/api/project/pick', 'POST', {});
      assert.deepEqual([picked.status, await picked.json()], [200, { path: dir }]);
    }, { pickFolderImpl: async () => dir });
    await withApi(async ({ json }) => {
      assert.deepEqual(await (await json('/api/project/pick', 'POST', {})).json(), { path: null });
    }, { pickFolderImpl: async () => null });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('live work is visible while a turn runs, is saved with the reply, and survives a failure', async () => {
  const dir = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'convoke-project-live-')));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const step = (status, extra = {}) => ({ kind: 'step', action: 'command', label: 'Command', detail: 'npm test', status, ...extra });
  const runner = async ({ runtime: agent, onActivity, messages }) => {
    const timeline = { entries: [{ kind: 'text', text: 'Running the tests.' }, step('running')], changedFiles: [], truncated: false };
    onActivity(timeline);
    await gate;
    if (/break it/.test(messages[1].content)) throw new Error('agent crashed');
    timeline.entries[1] = step('done', { output: 'ok' });
    return { content: 'Tests pass.', runtimeId: agent.id, runtimeName: agent.name, activity: { entries: [timeline.entries[1]], changedFiles: ['src/a.js'], stepCount: 1, truncated: false } };
  };
  try {
    await withApi(async ({ store, send, attach, base }) => {
      assert.equal((await attach({ path: dir, access: 'edit' })).status, 200);
      const pending = send({ body: 'run the tests', mode: 'ask', runtimeId: 'claude' });
      let operation;
      for (let i = 0; i < 100 && !operation?.agents[0]?.activity; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        operation = (await (await fetch(base + '/api/state')).json()).operations[0];
      }
      assert.deepEqual(operation.agents[0].project, { path: dir, access: 'edit' });
      assert.deepEqual(operation.agents[0].activity.entries.map(entry => entry.status || entry.text), ['Running the tests.', 'running']);
      assert.equal((await attach(null)).status, 409, 'the folder cannot change under a running agent');
      release();
      assert.equal((await pending).status, 200);
      const reply = store.data.messages.at(-1);
      assert.equal(reply.body, 'Tests pass.');
      assert.deepEqual(reply.activity.changedFiles, ['src/a.js']);
      assert.equal(reply.activity.entries[0].output, 'ok');
      assert.deepEqual((await (await fetch(base + '/api/state')).json()).operations, []);

      const failed = await send({ body: 'break it', mode: 'ask', runtimeId: 'claude' });
      assert.equal(failed.status, 424);
      const error = store.data.messages.findLast(message => message.kind === 'error' && message.senderId !== 'system');
      assert.match(error.body, /agent crashed/);
      assert.deepEqual(error.project, { path: dir, access: 'edit' });
      assert.deepEqual(error.activity.entries.map(entry => entry.status || entry.text), ['Running the tests.', 'stopped'], 'what the agent did before failing is kept');
    }, { runner });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
