const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function projectPreviewUrl(value, appUrl) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const url = URL.parse(value.trim());
  if (!url || !['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password) return null;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (port === URL.parse(appUrl)?.port) return null;
  return url;
}

export function projectPreviewPartition(url) {
  return 'convoke-preview-' + encodeURIComponent(url.origin);
}
