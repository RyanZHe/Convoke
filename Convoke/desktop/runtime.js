import { app, safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { mkdir, mkdtemp, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { runtimeFile } from '../src/runtime-connection.js';

const argument = process.argv[process.argv.indexOf('--convoke-runtime') + 1];
if (!argument || !path.isAbsolute(argument)) throw new Error('Choose an absolute runtime profile directory.');
const dataDir = path.resolve(argument);
app.setName('Convoke');
app.setPath('userData', path.join(dataDir, 'background'));
await mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 });

function listen(listener, ...address) {
  return new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(...address, () => { listener.removeListener('error', reject); resolve(); });
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  await app.dock?.hide();
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  let stopping = false;
  let bridge, socketDirectory;
  const descriptor = runtimeFile(dataDir);
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await server.cancelRuns();
    if (bridge) {
      bridge.close();
      bridge.closeAllConnections();
    }
    const stopped = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await stopped;
    await rm(descriptor, { force: true });
    if (socketDirectory) await rmdir(socketDirectory).catch(() => {});
    app.quit();
  };
  const server = createApp({
    desktopAvatars: true,
    env: { ...process.env, DATA_FILE: path.join(dataDir, 'state.json') },
    accessToken: token,
    backgroundRuntime: { stop },
    decryptCursorTokenImpl: process.platform === 'win32' ? bytes => safeStorage.decryptString(bytes) : undefined,
  });
  await listen(server, 0, '127.0.0.1');
  const port = server.address().port;
  if (process.platform !== 'win32') socketDirectory = await mkdtemp(path.join(app.getPath('temp'), 'convoke-'));
  const socket = socketDirectory ? path.join(socketDirectory, 'control.sock') : '\\\\.\\pipe\\convoke-' + randomBytes(24).toString('hex');
  bridge = createServer((req, res) => {
    if (req.headers['x-convoke-token'] !== token) { res.writeHead(403); res.end(); return; }
    const upstream = request({ hostname: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, host: '127.0.0.1:' + port } }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await listen(bridge, socket);
  const temp = descriptor + '.' + process.pid;
  await writeFile(temp, JSON.stringify({ url: 'http://127.0.0.1:' + port, token, socket, pid: process.pid, protocol: 1 }), { mode: 0o600 });
  await rename(temp, descriptor);
  app.on('before-quit', event => {
    if (!stopping) { event.preventDefault(); void stop(); }
  });
  process.on('SIGTERM', () => void stop());
}).catch(error => {
  console.error('Convoke background runtime failed:', error.message);
  app.exit(1);
});
