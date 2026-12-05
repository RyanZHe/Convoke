import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

// Files added in the composer. Bytes live on disk next to the state file; messages keep only
// { id, name, type, size, kind }, so polled state stays small.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_BYTES = 256 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 8;
// Images delivered to an agent in one turn; older ones are named in the prompt but not resent.
export const MAX_IMAGES_PER_TURN = 8;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// Image types every native runtime accepts. The type comes from the bytes, never the client.
export function sniffImageType(body) {
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  if (body.length >= 6 && /^GIF8[79]a$/.test(body.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (body.length >= 12 && body.subarray(0, 4).toString('latin1') === 'RIFF' && body.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// UTF-8 text without NUL bytes is accepted as a text file and given to agents inline.
function readableText(body) {
  if (body.length > MAX_TEXT_ATTACHMENT_BYTES || body.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { return null; }
}

export function cleanAttachmentName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120);
  return base && !/^\.+$/.test(base) ? base : 'file';
}

export function classifyAttachment(name, body) {
  if (!body.length) throw new Error('The file is empty.');
  if (body.length > MAX_ATTACHMENT_BYTES) throw new Error('Files must be 10 MB or smaller.');
  const image = sniffImageType(body);
  if (image) return { kind: 'image', type: image };
  if (readableText(body) !== null) return { kind: 'text', type: 'text/plain' };
  if (body.length > MAX_TEXT_ATTACHMENT_BYTES && readableText(body.subarray(0, 8192)) !== null) throw new Error('Text files must be 256 KB or smaller.');
  throw new Error(`${cleanAttachmentName(name)} is not a supported file. Attach PNG, JPEG, GIF or WebP images, or UTF-8 text files.`);
}

export function createAttachmentStore(root) {
  const blob = id => path.join(root, id);
  const meta = id => path.join(root, `${id}.json`);
  const valid = id => typeof id === 'string' && ID.test(id);
  return {
    root,
    async save({ name, body }) {
      const { kind, type } = classifyAttachment(name, body);
      const attachment = { id: randomUUID(), name: cleanAttachmentName(name), type, size: body.length, kind, createdAt: new Date().toISOString() };
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(blob(attachment.id), body, { mode: 0o600 });
      const temporary = `${meta(attachment.id)}.tmp`;
      await writeFile(temporary, JSON.stringify(attachment), { mode: 0o600 });
      await rename(temporary, meta(attachment.id));
      return attachment;
    },
    async get(id) {
      if (!valid(id)) return null;
      try { return JSON.parse(await readFile(meta(id), 'utf8')); } catch { return null; }
    },
    async read(id) {
      const attachment = await this.get(id);
      if (!attachment) throw new Error('Attachment unavailable');
      return { attachment, body: await readFile(blob(id)) };
    },
    path(id) { if (!valid(id)) throw new Error('Attachment unavailable'); return blob(id); },
    async text(id) { const { body } = await this.read(id); return readableText(body) ?? ''; },
    // Validates ids sent with a message and returns the public records to store on it.
    async resolve(ids) {
      if (ids === undefined) return [];
      if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS_PER_MESSAGE || new Set(ids).size !== ids.length) throw new Error(`Attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`);
      const records = [];
      for (const id of ids) {
        const attachment = await this.get(id);
        if (!attachment) throw new Error('An attached file is no longer available. Remove it and attach it again.');
        const { createdAt, ...record } = attachment;
        records.push(record);
      }
      return records;
    },
    async discard(ids) {
      for (const id of ids) if (valid(id)) await Promise.all([rm(blob(id), { force: true }), rm(meta(id), { force: true })]);
    },
    // Removes files no message refers to. Fresh uploads are kept while they wait in a composer.
    async collect(referenced, { olderThanMs = 24 * 60 * 60000, now = Date.now() } = {}) {
      let names;
      try { names = await readdir(root); } catch { return 0; }
      let removed = 0;
      for (const name of names) {
        const id = name.replace(/\.json(\.tmp)?$/, '');
        if (!valid(id) || referenced.has(id)) continue;
        const info = await stat(path.join(root, name)).catch(() => null);
        if (!info || now - info.mtimeMs < olderThanMs) continue;
        await rm(path.join(root, name), { force: true });
        if (name === id) removed++;
      }
      return removed;
    },
  };
}

export function referencedAttachmentIds(data) {
  return new Set((data.messages || []).flatMap(message => (message.attachments || []).map(item => item.id)));
}

// How a message reads in a text transcript sent to agents.
export function attachmentNote(message) {
  const items = message.attachments || [];
  if (!items.length) return '';
  return `[Attached: ${items.map(item => `${item.name} (${item.kind === 'image' ? 'image' : 'text file'})`).join(', ')}]`;
}
export function transcriptLine(message) {
  const note = attachmentNote(message);
  // Team members post as the user, under their own name.
  const sender = message.member?.name ? `${message.member.name} (teammate)` : message.senderId;
  return `${sender}: ${[message.body, note].filter(Boolean).join('\n')}`;
}
