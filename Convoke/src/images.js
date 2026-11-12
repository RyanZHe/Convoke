import path from 'node:path';
import { realpath, open } from 'node:fs/promises';

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon' };
const MAX_BYTES = 20 * 1024 * 1024;

export async function readProjectImage(project, requested) {
  if (!project?.path || typeof requested !== 'string' || !requested || /[\u0000-\u001f\u007f]/.test(requested) || /^[\\/]{2}/.test(requested)) throw new Error('Image unavailable');
  const root = await realpath(project.path);
  const file = await realpath(path.resolve(root, requested));
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Image unavailable');
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type) throw new Error('Unsupported image format');
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Image unavailable');
    // Bounded even if the file grows while an agent is writing it.
    const buffer = Buffer.alloc(stat.size);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return { type, body: buffer.subarray(0, length) };
  } finally { await handle.close(); }
}
