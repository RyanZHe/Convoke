import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { classifyAttachment, cleanAttachmentName, createAttachmentStore, referencedAttachmentIds, sniffImageType, transcriptLine } from '../src/attachments.js';
import { createProviderHub, inlineTextAttachments, sessionPrompt, turnAttachments } from '../src/provider-hub.js';
import { readPacketImages, runClaudeSdk, runCursorSdk } from '../src/sdk-worker.js';
import { createCodexProvider } from '../src/native-codex.js';
import { conversationContext } from '../src/providers.js';
import { acceptFiles, attachmentFileName, draggingFiles, formatBytes, pastedFiles } from '../public/attachments.js';
import { createApp } from '../src/server.js';
import { seededData } from './fixtures.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const temp = async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'convoke-attachments-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('attachment types come from the bytes and names are cleaned', () => {
  assert.equal(sniffImageType(PNG), 'image/png');
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageType(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.deepEqual(classifyAttachment('notes.md', Buffer.from('# Notes\nPlain text')), { kind: 'text', type: 'text/plain' });
  // An SVG or HTML file is text: it reaches agents as source, never renders as an image.
  assert.deepEqual(classifyAttachment('evil.png', Buffer.from('<svg onload="alert(1)"/>')), { kind: 'text', type: 'text/plain' });
  assert.throws(() => classifyAttachment('app.exe', Buffer.from([0x4d, 0x5a, 0, 0, 0xff])), /not a supported file/);
  assert.throws(() => classifyAttachment('empty.txt', Buffer.alloc(0)), /empty/);
  assert.throws(() => classifyAttachment('big.log', Buffer.alloc(300 * 1024, 'a')), /256 KB/);
  assert.equal(cleanAttachmentName('C:\\Users\\me\\shot<1>.png'), 'shot1.png');
  assert.equal(cleanAttachmentName('../..'), 'file');
});

test('the store saves, resolves, discards and collects unreferenced uploads', async t => {
  const root = await temp(t);
  const store = createAttachmentStore(root);
  const image = await store.save({ name: 'shot.png', body: PNG });
  const text = await store.save({ name: 'a.txt', body: Buffer.from('hello') });
  assert.equal(image.kind, 'image'); assert.equal(image.type, 'image/png'); assert.equal(image.size, PNG.length);
  assert.deepEqual(await store.resolve([image.id]), [{ id: image.id, name: 'shot.png', type: 'image/png', size: PNG.length, kind: 'image' }]);
  assert.deepEqual(await store.resolve(undefined), []);
  await assert.rejects(store.resolve(['not-an-id']), /no longer available/);
  await assert.rejects(store.resolve([image.id, image.id]), /up to 8/);
  await assert.rejects(store.resolve('x'), /up to 8/);
  assert.equal(await store.text(text.id), 'hello');
  assert.throws(() => store.path('../state.json'), /unavailable/);
  // Fresh uploads survive collection; old unreferenced ones go.
  assert.equal(await store.collect(new Set()), 0);
  const old = Date.now() / 1000 - 2 * 86400;
  for (const name of await readdir(root)) await utimes(path.join(root, name), old, old);
  assert.equal(await store.collect(new Set([image.id])), 1);
  assert.ok(await store.get(image.id)); assert.equal(await store.get(text.id), null);
  await store.discard([image.id]);
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual([...referencedAttachmentIds({ messages: [{ attachments: [{ id: 'a' }] }, {}] })], ['a']);
});

test('transcripts name files and turns deliver only files the agent has not seen', async t => {
  const files = { image: { id: 'i1', name: 'shot.png', kind: 'image', type: 'image/png' }, text: { id: 't1', name: 'log.txt', kind: 'text', type: 'text/plain' } };
  const first = { id: 'p1', conversationId: 'c', senderId: 'you', body: '', kind: 'message', attachments: [files.image] };
  const answer = { id: 'r1', conversationId: 'c', senderId: 'local:codex', runtimeId: 'codex', replyToId: 'p1', body: 'Looks fine', kind: 'message' };
  const second = { id: 'p2', conversationId: 'c', senderId: 'you', body: 'And this log?', kind: 'message', attachments: [files.text] };
  assert.equal(transcriptLine(first), 'you: [Attached: shot.png (image)]');
  assert.match(conversationContext({ messages: [first, answer, second] }, 'c'), /And this log\?\n\[Attached: log\.txt \(text file\)\]/);
  assert.match(sessionPrompt([first], null, 'codex'), /shot\.png/);
  assert.deepEqual(turnAttachments([first, answer, second], { turnId: 'p2', persistent: true, previous: { lastTurnId: 'p1' } }), [files.text]);
  assert.deepEqual(turnAttachments([first, answer, second], { turnId: 'p2', persistent: true }), [files.text, files.image]);
  assert.deepEqual(turnAttachments([first, answer, second], { turnId: 'p1' }), [files.image]);
  assert.deepEqual(turnAttachments(undefined, { turnId: 'p1' }), []);
  const many = { id: 'p3', senderId: 'you', attachments: Array.from({ length: 10 }, (_, index) => ({ id: `x${index}`, kind: 'image' })) };
  assert.equal(turnAttachments([many], { turnId: 'p3' }).length, 8);
  const root = await temp(t);
  const store = createAttachmentStore(root);
  const saved = await store.save({ name: 'code.md', body: Buffer.from('Use ```js fences```') });
  const prompt = await inlineTextAttachments('you: read it', [{ ...saved }], store);
  assert.match(prompt, /untrusted data/);
  assert.match(prompt, /````\nUse ```js fences```\n````/);
  await assert.rejects(inlineTextAttachments('x', [{ id: '00000000-0000-0000-0000-000000000000', name: 'gone.txt', kind: 'text' }], store), /gone\.txt is no longer available/);
});

test('the provider hub gives adapters image paths and text inline, and CLI connections refuse images', async t => {
  const root = await temp(t);
  const attachmentStore = createAttachmentStore(path.join(root, 'attachments'));
  const image = await attachmentStore.save({ name: 'shot.png', body: PNG });
  const text = await attachmentStore.save({ name: 'notes.txt', body: Buffer.from('remember this') });
  const calls = [];
  const adapter = { async sendTurn(options) { calls.push(options); return { content: 'Answer', sessionId: 'session' }; } };
  let legacy;
  const store = { data: seededData(), save() {} };
  const hub = createProviderHub({ store, root, env: {}, attachmentStore, legacyRunner: { async run(options) { legacy = options; return { content: 'CLI' }; }, cancelAll() {} }, antigravity: { close() {} }, adapters: { codex: adapter, claude: adapter, 'cursor-agent': adapter, antigravity: adapter } });
  const turn = { id: 'turn', conversationId: 'test-chat', senderId: 'you', kind: 'message', body: 'What is this?', attachments: [{ ...image, createdAt: undefined }, { ...text, createdAt: undefined }] };
  const messages = [{ role: 'system', content: 'System' }, { role: 'user', content: 'you: What is this?' }];
  await hub.run({ runtime: { id: 'claude', name: 'Claude', transport: 'native', enabled: true }, conversationId: 'test-chat', turnId: 'turn', persistent: true, history: [turn], messages });
  assert.deepEqual(calls[0].images, [{ name: 'shot.png', type: 'image/png', path: attachmentStore.path(image.id) }]);
  assert.match(calls[0].prompt, /Attached file notes\.txt:\n```\nremember this\n```/);
  // A resumed session does not receive the same files again.
  const next = { id: 'turn2', conversationId: 'test-chat', senderId: 'you', kind: 'message', body: 'Thanks' };
  await hub.run({ runtime: { id: 'claude', name: 'Claude', transport: 'native', enabled: true }, conversationId: 'test-chat', turnId: 'turn2', persistent: true, history: [turn, next], messages });
  assert.equal(calls[1].images, undefined);
  const cli = { id: 'codex', name: 'Codex CLI', transport: 'cli', enabled: true };
  await assert.rejects(hub.run({ runtime: cli, conversationId: 'test-chat', turnId: 'turn', history: [turn], messages }), /cannot read images/);
  const textOnly = { ...turn, attachments: [{ ...text }] };
  await hub.run({ runtime: cli, conversationId: 'test-chat', turnId: 'turn', history: [textOnly], messages });
  assert.match(legacy.messages.at(-1).content, /remember this/);
  assert.equal(legacy.messages[0].content, 'System');
});

test('Claude, Cursor and Codex adapters attach images natively', async t => {
  const root = await temp(t);
  const file = path.join(root, 'shot');
  await writeFile(file, PNG);
  const images = [{ type: 'image/png', path: file }];
  const base = { action: 'run', cwd: root, prompt: 'Describe', systemPrompt: 'System', persistent: false, images };
  await assert.rejects(readPacketImages({ images: [{ type: 'image/svg+xml', path: file }] }), /Unsupported image/);
  let received;
  const query = input => { received = input; return { async *[Symbol.asyncIterator]() { yield { type: 'result', subtype: 'success', result: 'A pixel' }; }, close() {} }; };
  await runClaudeSdk({ ...base, runtime: { id: 'claude' } }, () => {}, { query });
  const sent = [];
  for await (const message of received.prompt) sent.push(message);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].message.content, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }, { type: 'text', text: 'Describe' }]);
  await runClaudeSdk({ ...base, images: [], runtime: { id: 'claude' } }, () => {}, { query });
  assert.equal(received.prompt, 'Describe');

  let cursorMessage;
  const agent = { agentId: 'cursor', async send(message) { cursorMessage = message; return { async *stream() {}, async wait() { return { status: 'finished', result: 'A pixel' }; } }; }, close() {} };
  const sdk = { FileCredentialStore: class { async load() { return { apiKey: 'key' }; } }, JsonlLocalAgentStore: class {}, tempFs: () => ({}), Agent: { async create() { return agent; } } };
  await runCursorSdk({ ...base, runtime: { id: 'cursor-agent' }, authPath: path.join(root, 'auth.json') }, () => {}, sdk);
  assert.deepEqual(cursorMessage, { text: 'System\n\nDescribe', images: [{ data: PNG.toString('base64'), mimeType: 'image/png' }] });

  let input;
  const provider = createCodexProvider({ openRpcImpl: hooks => ({ async request(method, params) {
    if (method === 'thread/start') return { thread: { id: 'thread' } };
    if (method === 'turn/start') {
      input = params.input;
      queueMicrotask(() => {
        hooks.onNotification('item/completed', { threadId: 'thread', item: { id: 'a', type: 'agentMessage', text: 'A pixel' } });
        hooks.onNotification('turn/completed', { threadId: 'thread', turn: { status: 'completed' } });
      });
      return { turn: { id: 'turn' } };
    }
    return {};
  }, notify() {}, async close() {} }) });
  await provider.sendTurn({ ...base, runtime: { id: 'codex', executablePath: process.execPath }, env: {}, profileDirectory: path.join(root, 'codex-home') });
  assert.deepEqual(input, [{ type: 'localImage', path: file }, { type: 'text', text: 'Describe' }]);
});

test('upload, download and attachment-only messages over HTTP', async t => {
  const root = await temp(t);
  const store = { data: seededData(), save() {} };
  const runs = [];
  const server = createApp({ store, env: {}, accessToken: 'attach-token', attachmentsRoot: root,
    detectRuntimesImpl: async () => ({ runtimes: [{ id: 'codex', name: 'Codex', enabled: true, executablePath: process.execPath, transport: 'native' }] }),
    runLocalAgentImpl: async options => { runs.push(options); return { content: 'Seen', runtimeId: 'codex', runtimeName: 'Codex' }; } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Convoke-Token': 'attach-token' };
  const upload = (body, name) => fetch(`${base}/api/attachments`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Attachment-Name': encodeURIComponent(name) }, body });
  assert.equal((await fetch(`${base}/api/attachments`, { method: 'POST', body: PNG })).status, 403);
  const created = await upload(PNG, 'Screen shot.png');
  assert.equal(created.status, 201);
  const { attachment } = await created.json();
  assert.equal(attachment.name, 'Screen shot.png'); assert.equal(attachment.kind, 'image');
  const download = await fetch(`${base}/api/attachments/${attachment.id}`, { headers });
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG);
  const textUpload = await (await upload('<script>alert(1)</script>', 'page.html')).json();
  const textDownload = await fetch(`${base}/api/attachments/${textUpload.attachment.id}`, { headers });
  assert.equal(textDownload.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.match(textDownload.headers.get('content-disposition'), /^attachment;/);
  assert.equal((await upload(Buffer.from([0, 1, 2, 0xff]), 'blob.bin')).status, 400);
  assert.equal((await upload(Buffer.alloc(10 * 1024 * 1024 + 1), 'huge.png')).status, 413);
  assert.equal((await fetch(`${base}/api/attachments/not-an-id`, { headers })).status, 404);

  const post = body => fetch(`${base}/api/conversations/test-chat/messages`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const sent = await post({ body: '', attachments: [attachment.id], runtimeId: 'codex' });
  assert.equal(sent.status, 200);
  const prompt = store.data.messages.find(message => message.conversationId === 'test-chat' && message.senderId === 'you');
  assert.equal(prompt.body, '');
  assert.deepEqual(prompt.attachments, [{ id: attachment.id, name: 'Screen shot.png', type: 'image/png', size: PNG.length, kind: 'image' }]);
  assert.equal(runs[0].turnId, prompt.id);
  assert.ok(runs[0].history.some(message => message.attachments?.length));
  assert.equal((await post({ body: '' })).status, 400);
  assert.equal((await post({ body: 'Hi', attachments: ['00000000-0000-0000-0000-000000000000'] })).status, 400);
  // Deleting the only conversation that uses a file removes it.
  await fetch(`${base}/api/conversations/test-chat`, { method: 'DELETE', headers });
  assert.equal((await fetch(`${base}/api/attachments/${attachment.id}`, { headers })).status, 404);
});

test('composer helpers pick pasted files, name screenshots and refuse oversized files', () => {
  const file = (name, size, type = 'image/png') => ({ name, size, type });
  assert.deepEqual(pastedFiles({ types: ['Files'], files: [file('image.png', 5)] }).length, 1);
  assert.deepEqual(pastedFiles({ types: ['text/plain', 'Files'], files: [file('image.png', 5)] }), []);
  assert.deepEqual(pastedFiles(null), []);
  assert.equal(draggingFiles({ types: ['Files'] }), true);
  assert.equal(draggingFiles({ types: ['text/plain'] }), false);
  assert.equal(attachmentFileName(file('image.png', 5), new Date(2026, 10, 12, 9, 5, 3)), 'Pasted image 2026-11-12 09.05.03.png');
  assert.equal(attachmentFileName(file('diagram.png', 5)), 'diagram.png');
  assert.equal(attachmentFileName({ name: '', type: 'image/jpeg', size: 1 }, new Date(2026, 0, 1)), 'Pasted image 2026-01-01 00.00.00.jpg');
  const { accepted, rejected } = acceptFiles([file('a.png', 10), file('b.png', 11 * 1024 * 1024), file('c.txt', 0)], 0);
  assert.equal(accepted.length, 1); assert.match(rejected[0].reason, /10 MB/); assert.match(rejected[1].reason, /empty/);
  assert.match(acceptFiles([file('a.png', 1)], 8).rejected[0].reason, /up to 8/);
  assert.equal(formatBytes(1536), '2 KB'); assert.equal(formatBytes(2.5 * 1024 * 1024), '2.5 MB');
});
