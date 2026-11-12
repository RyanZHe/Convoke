// Resolve image destinations without allowing arbitrary local-file or API reads.
export function imageSource(value, { conversationId, project } = {}) {
  const source = String(value || '').trim();
  if (!source || /[\u0000-\u001f\u007f]/.test(source)) return null;
  if (/^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,[a-z0-9+/=\s]+$/i.test(source)) return source;
  if (/^https?:\/\//i.test(source)) {
    try {
      const url = new URL(source);
      return url.username || url.password ? null : url.href;
    } catch { return null; }
  }
  let file = source;
  if (/^file:/i.test(file)) {
    try {
      const url = new URL(file);
      if (url.hostname) return null;
      file = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1');
    } catch { return null; }
  } else {
    if (/^[a-z][a-z\d+.-]*:/i.test(file) && !/^[a-z]:[\\/]/i.test(file)) return null;
    try { file = decodeURIComponent(file); } catch { return null; }
  }
  if (!conversationId || !project?.path || /^[\\/]{2}/.test(file) || /[\u0000-\u001f\u007f]/.test(file)) return null;
  if (!/\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(file)) return null;
  return `/api/conversations/${encodeURIComponent(conversationId)}/image?path=${encodeURIComponent(file)}`;
}
