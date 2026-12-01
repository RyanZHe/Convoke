import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';

const RELEASES = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';
export function supportsNativeAcp(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 1)));
}
// Convoke records each Antigravity sign-in and sign-out here, so account changes are detected without reading
// the runtime's OAuth token, which only the official runtime may use.
export const SIGN_IN_MARKER = 'sign-in.json';
export async function markAntigravitySignIn(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temporary = path.join(root, `sign-in-${randomUUID()}.json`);
  await writeFile(temporary, JSON.stringify({ id: randomUUID() }), { mode: 0o600 });
  await rename(temporary, path.join(root, SIGN_IN_MARKER));
}
export async function antigravitySignInVersion(root) {
  try { const id = JSON.parse(await readFile(path.join(root, SIGN_IN_MARKER), 'utf8')).id; return typeof id === 'string' ? id : null; }
  catch { return null; }
}
export const nativeFilename = (platform = process.platform) => platform === 'win32' ? 'agy.exe' : 'agy';
export const acpFilename = (platform = process.platform) => platform === 'win32' ? 'agy_acp_server.exe' : 'agy_acp_server.par';
export const harnessFilename = (platform = process.platform) => platform === 'win32' ? 'localharness_external.exe' : 'localharness_external';

export async function installAntigravity(root, { fetchImpl = fetch, platform = process.platform, arch = process.arch, signal, onProgress = () => {} } = {}) {
  const os = platform === 'win32' ? 'windows' : platform;
  const cpu = arch === 'x64' ? 'amd64' : arch;
  if (!['windows', 'linux', 'darwin'].includes(os) || !['amd64', 'arm64'].includes(cpu)) throw new Error('Google does not publish an Antigravity CLI for this platform.');
  onProgress('Reading the official Antigravity CLI release…');
  const manifest = await fetchImpl(`${RELEASES}/${os}_${cpu}.json`, { signal, redirect: 'error' });
  if (!manifest.ok) throw new Error('Could not read the Antigravity CLI release manifest.');
  const release = await manifest.json();
  if (typeof release.version !== 'string' || !supportsNativeAcp(release.version) || !/^[a-f0-9]{128}$/i.test(release.sha512)) throw new Error('The release manifest does not describe a supported Antigravity CLI.');
  const url = new URL(release.url);
  if (url.origin !== 'https://storage.googleapis.com' || url.username || url.password || !url.pathname.startsWith('/antigravity-public/antigravity-cli/')) throw new Error('Unexpected runtime download source.');
  onProgress('Downloading Google Antigravity CLI…');
  const response = await fetchImpl(url.href, { signal, redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Could not download Google Antigravity CLI.');
  const hash = createHash('sha512'), chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 400 * 1024 * 1024) throw new Error('Runtime download exceeded the size limit.');
    hash.update(chunk);
    chunks.push(chunk);
  }
  signal?.throwIfAborted();
  if (hash.digest('hex') !== release.sha512.toLowerCase()) throw new Error('Runtime checksum did not match Google’s manifest. Nothing was installed.');
  const directory = `${release.version}-${randomUUID()}`;
  const target = path.join(root, 'runtime', directory);
  const executablePath = path.join(target, nativeFilename(platform));
  const marker = path.join(root, `installed-${randomUUID()}.json`);
  await mkdir(target, { recursive: true });
  try {
    await writeFile(executablePath, Buffer.concat(chunks, bytes), { mode: 0o755 });
    await writeFile(marker, JSON.stringify({ directory, version: release.version, native: true }));
    signal?.throwIfAborted();
    await rename(marker, path.join(root, 'installed.json'));
  } catch (error) {
    await rm(marker, { force: true }).catch(() => {});
    await rm(executablePath, { force: true }).catch(() => {});
    await rmdir(target).catch(() => {});
    throw error;
  }
  return { executablePath, version: release.version, native: true };
}

export async function installedAntigravity(root, platform = process.platform) {
  try {
    const saved = JSON.parse(await readFile(path.join(root, 'installed.json'), 'utf8'));
    if (typeof saved.directory !== 'string' || !/^[\w-][\w.-]*$/.test(saved.directory)) return null;
    const directory = path.join(root, 'runtime', saved.directory);
    const names = saved.native === true ? [nativeFilename(platform)] : [acpFilename(platform), harnessFilename(platform)];
    for (const name of names) if (!(await stat(path.join(directory, name))).isFile()) return null;
    return { executablePath: path.join(directory, names[0]), version: saved.version, native: saved.native === true };
  } catch { return null; }
}
