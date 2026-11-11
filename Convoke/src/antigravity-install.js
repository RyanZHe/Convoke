import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, rename, rm, chmod, stat } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import path from 'node:path';

const REGISTRY = 'https://raw.githubusercontent.com/agentclientprotocol/registry/main/antigravity-acp/agent.json';
export const acpFilename = (platform = process.platform) => platform === 'win32' ? 'agy_acp_server.exe' : 'agy_acp_server.par';
export const harnessFilename = (platform = process.platform) => platform === 'win32' ? 'localharness_external.exe' : 'localharness_external';

// Extract only the two known runtime members. Never resolve archive paths on disk.
export function runtimeMembers(zip, names) {
  let end = zip.length - 22;
  for (; end >= Math.max(0, zip.length - 65557); end--) if (zip.readUInt32LE(end) === 0x06054b50) break;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) throw new Error('Invalid runtime archive');
  const members = new Map();
  let offset = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid archive directory');
    const method = zip.readUInt16LE(offset + 10), size = zip.readUInt32LE(offset + 20), unpacked = zip.readUInt32LE(offset + 24);
    const length = zip.readUInt16LE(offset + 28), extra = zip.readUInt16LE(offset + 30), comment = zip.readUInt16LE(offset + 32);
    const name = zip.subarray(offset + 46, offset + 46 + length).toString();
    const leaf = name.split('/').at(-1);
    if (names.includes(leaf)) {
      if (members.has(leaf) || unpacked > 1024 * 1024 * 1024) throw new Error('Invalid runtime member');
      const local = zip.readUInt32LE(offset + 42);
      if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('Invalid archive member');
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const compressed = zip.subarray(start, start + size);
      const data = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed, { maxOutputLength: unpacked + 1 }) : null;
      if (!data || data.length !== unpacked) throw new Error('Invalid runtime compression');
      members.set(leaf, data);
    }
    offset += 46 + length + extra + comment;
  }
  if (members.size !== names.length) throw new Error('The archive is missing the ACP executable or its matching helper.');
  return members;
}

export async function installAntigravity(root, { fetchImpl = fetch, platform = process.platform, arch = process.arch, signal, onProgress = () => {} } = {}) {
  onProgress('Reading the official ACP Registry…');
  const registryResponse = await fetchImpl(REGISTRY, { signal, redirect: 'error' });
  if (!registryResponse.ok) throw new Error('Could not read the official ACP Registry.');
  const registry = await registryResponse.json();
  const key = `${platform === 'win32' ? 'windows' : platform}-${arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch}`;
  const release = registry.distribution?.binary?.[key];
  if (!release || !/^[a-f0-9]{64}$/i.test(release.sha256) || !/^[\w.-]+$/.test(registry.version)) throw new Error('Google does not publish an ACP runtime for this platform. Configure a compatible executable manually.');
  const url = new URL(release.archive);
  if (url.protocol !== 'https:' || url.hostname !== 'dl.google.com' || !url.pathname.startsWith('/agy-extensions/releases/')) throw new Error('Unexpected runtime download source.');
  onProgress('Downloading Google Antigravity ACP…');
  const response = await fetchImpl(url.href, { signal, redirect: 'error' });
  if (!response.ok) throw new Error('Could not download Google Antigravity ACP.');
  const chunks = []; let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 400 * 1024 * 1024) throw new Error('Runtime download exceeded the size limit.');
    chunks.push(chunk);
  }
  const zip = Buffer.concat(chunks);
  signal?.throwIfAborted();
  if (createHash('sha256').update(zip).digest('hex') !== release.sha256.toLowerCase()) throw new Error('Runtime checksum did not match the official registry. Nothing was installed.');
  onProgress('Verifying and extracting the runtime…');
  const members = runtimeMembers(zip, [acpFilename(platform), harnessFilename(platform)]);
  const runtimeRoot = path.join(root, 'runtime');
  await mkdir(runtimeRoot, { recursive: true });
  const target = path.join(runtimeRoot, `${registry.version}-${randomUUID()}`);
  await mkdir(target);
  try {
    for (const [name, data] of members) { await writeFile(path.join(target, name), data, { mode: 0o755 }); if (platform !== 'win32') await chmod(path.join(target, name), 0o755); }
    signal?.throwIfAborted();
    const marker = path.join(root, `installed-${randomUUID()}.json`);
    await writeFile(marker, JSON.stringify({ directory: path.basename(target), version: registry.version }));
    await rename(marker, path.join(root, 'installed.json'));
  } catch (error) { await rm(target, { recursive: true, force: true }); throw error; }
  return { executablePath: path.join(target, acpFilename(platform)), version: registry.version };
}

export async function installedAntigravity(root, platform = process.platform) {
  try {
    const saved = JSON.parse(await readFile(path.join(root, 'installed.json'), 'utf8'));
    if (!/^[\w.-]+$/.test(saved.directory)) return null;
    const directory = path.join(root, 'runtime', saved.directory);
    for (const name of [acpFilename(platform), harnessFilename(platform)]) if (!(await stat(path.join(directory, name))).isFile()) return null;
    return { executablePath: path.join(directory, acpFilename(platform)), version: saved.version };
  } catch { return null; }
}
