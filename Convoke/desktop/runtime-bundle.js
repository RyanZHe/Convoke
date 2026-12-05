import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

// Reading through Electron's virtual Asar filesystem would copy extracted
// contents instead of the signed archive and its unpacked native dependencies.
const { access, cp, mkdir, mkdtemp, rename, rm, stat } = createRequire(import.meta.url)('original-fs').promises;

export async function runtimeExecutable(app, directory) {
  const executable = process.execPath;
  if (!app.isPackaged || !['win32', 'darwin'].includes(process.platform)) return executable;
  const windows = process.platform === 'win32';
  const source = windows ? path.dirname(executable) : path.resolve(executable, '../../..');
  const archive = await stat(app.getAppPath());
  const fingerprint = createHash('sha256').update([source, app.getVersion(), archive.size, archive.mtimeMs].join('\n')).digest('hex').slice(0, 24);
  const cache = path.join(directory, 'background-bundles');
  const destination = path.join(cache, fingerprint);
  const relativeExecutable = windows ? 'Convoke Runtime.exe' : path.join(path.basename(source), path.relative(source, executable));
  const cached = path.join(destination, relativeExecutable);
  if (await access(cached).then(() => true, () => false)) return cached;

  await mkdir(cache, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(path.join(cache, '.copy-'));
  try {
    await cp(source, windows ? staging : path.join(staging, path.basename(source)), {
      recursive: true, verbatimSymlinks: true,
      ...(windows ? { filter: filename => {
        const relative = path.relative(source, filename);
        const first = relative.split(path.sep)[0];
        return !relative || ['resources', 'locales', path.basename(executable)].includes(first)
          || /\.(dll|pak|dat|bin|json)$/i.test(first);
      } } : {}),
    });
    if (windows) await rename(path.join(staging, path.basename(executable)), path.join(staging, relativeExecutable));
    await rename(staging, destination);
  } finally {
    // Only the copy created by this invocation can be removed here.
    await rm(staging, { recursive: true, force: true });
  }
  return cached;
}
