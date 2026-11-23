// Composer attachments: files picked, pasted or dropped, uploaded before the message is sent.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_BYTES = 256 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 8;
export const LARGE_PASTE_CHARS = 6000;
export const LARGE_PASTE_LINES = 80;

export function shouldAttachPastedText(text) {
  if (typeof text !== 'string' || !text.length) return false;
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_TEXT_ATTACHMENT_BYTES) return false;
  return text.length >= LARGE_PASTE_CHARS || text.split(/\r?\n/).length >= LARGE_PASTE_LINES;
}

export function pastedTextFileName(now = new Date()) {
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}.${String(now.getMinutes()).padStart(2, '0')}.${String(now.getSeconds()).padStart(2, '0')}`;
  return `Pasted text ${stamp}.txt`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

// Drags from the sidebar carry text, not files; only real files open the drop zone.
export function draggingFiles(dataTransfer) {
  return Boolean(dataTransfer && [...(dataTransfer.types || [])].includes('Files'));
}

// A pasted screenshot arrives as a file. When the clipboard also has text (a spreadsheet range,
// a rich-text selection) the text is what the person meant to paste, so files are left alone.
export function pastedFiles(clipboardData) {
  if (!clipboardData) return [];
  const types = [...(clipboardData.types || [])];
  if (types.includes('text/plain')) return [];
  return [...(clipboardData.files || [])];
}

// Screenshots paste as "image.png"; give them a name that tells several apart.
export function attachmentFileName(file, now = new Date()) {
  const name = String(file?.name || '').trim();
  if (name && !/^image\.(png|jpe?g|gif|webp)$/i.test(name)) return name;
  const extension = (name.match(/\.(\w+)$/)?.[1] || (file?.type || '').split('/')[1] || 'png').toLowerCase().replace('jpeg', 'jpg');
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}.${String(now.getMinutes()).padStart(2, '0')}.${String(now.getSeconds()).padStart(2, '0')}`;
  return `Pasted image ${stamp}.${extension}`;
}

// Splits files the composer can take from those it must refuse, with a reason for each refusal.
export function acceptFiles(files, existingCount) {
  const accepted = [], rejected = [];
  for (const file of files) {
    if (existingCount + accepted.length >= MAX_ATTACHMENTS_PER_MESSAGE) rejected.push({ file, reason: `Attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.` });
    else if (!file.size) rejected.push({ file, reason: `${file.name || 'The file'} is empty.` });
    else if (file.size > MAX_ATTACHMENT_BYTES) rejected.push({ file, reason: `${file.name || 'The file'} is larger than 10 MB.` });
    else accepted.push(file);
  }
  return { accepted, rejected };
}

export const attachmentUrl = id => `/api/attachments/${encodeURIComponent(id)}`;
