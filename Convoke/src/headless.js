// Headless host: `convoke serve` runs the same server and teammate runner as the desktop runtime, with
// no Electron, so teammates keep their schedules on a Linux box, in Docker, or under systemd while the
// laptop is closed. It listens on loopback, plus a Tailscale address when one is given; reach it from
// elsewhere through an SSH tunnel or `tailscale serve` (see docs/HEADLESS.md).

import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { runtimeFile } from './runtime-connection.js';

export const HEADLESS_DEFAULT_PORT = 3789;
export const TOKEN_FILE = 'headless.token';
export const LOCK_FILE = 'headless.lock';

export function headlessDataDir(env = process.env) {
  if (env.CONVOKE_HOME?.trim()) return path.resolve(env.CONVOKE_HOME.trim());
  if (process.platform !== 'win32' && env.XDG_DATA_HOME?.trim()) return path.join(path.resolve(env.XDG_DATA_HOME.trim()), 'convoke');
  return path.join(os.homedir(), '.convoke');
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

function ipv4Number(address) {
  return address.split('.').reduce((total, part) => total * 256 + Number(part), 0);
}

// Tailscale addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48. Traffic to them is end-to-end encrypted.
export function isTailscaleAddress(address) {
  const value = String(address || '').toLowerCase();
  if (isIP(value) === 4) {
    const number = ipv4Number(value);
    return number >= ipv4Number('100.64.0.0') && number <= ipv4Number('100.127.255.255');
  }
  return isIP(value) === 6 && /^fd7a:115c:a1e0:/.test(value);
}

// The runtime gives agents your files and provider accounts, so it never listens on a LAN or public
// address. Loopback is always on; a Tailscale address can be added.
export function listenAddress(host) {
  const value = String(host || '127.0.0.1').trim().toLowerCase();
  if (LOOPBACK.has(value)) return '127.0.0.1';
  if (isTailscaleAddress(value)) return value;
  throw new Error(`Convoke listens only on loopback or a Tailscale address, not ${host}. Use an SSH tunnel or \`tailscale serve\` to reach it from another machine.`);
}

function cleanHostName(value) {
  const name = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9.-]{1,253}$/.test(name) || name.startsWith('.') || name.includes('..')) throw new Error(`Invalid --allow-host value: ${value}`);
  return name;
}

export function parseServeArgs(argv = [], env = process.env) {
  const options = { host: '127.0.0.1', port: HEADLESS_DEFAULT_PORT, dataDir: headlessDataDir(env), label: os.hostname(), allowHosts: [] };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const value = argv[index + 1];
    const take = () => {
      if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
      index++;
      return value;
    };
    if (flag === '--host') options.host = take();
    else if (flag === '--port') {
      const port = Number(take());
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a port from 1 to 65535.');
      options.port = port;
    } else if (flag === '--data') options.dataDir = path.resolve(take());
    else if (flag === '--label') options.label = take().replace(/\s+/g, ' ').trim().slice(0, 40) || options.label;
    else if (flag === '--allow-host') options.allowHosts.push(cleanHostName(take()));
    else throw new Error(`Unknown option ${flag}. Run convoke serve --help.`);
  }
  options.host = listenAddress(options.host);
  return options;
}

export const SERVE_HELP = `convoke serve [--host 127.0.0.1] [--port ${HEADLESS_DEFAULT_PORT}] [--data DIR] [--label NAME] [--allow-host NAME]
  --host        127.0.0.1 (default) or this machine's Tailscale address
  --data        state, teammates, and the access token (default: $CONVOKE_HOME or ~/.convoke)
  --label       the name the desktop app shows for this host
  --allow-host  a host name requests may use, such as the name \`tailscale serve\` gives this machine
convoke token [--data DIR]   prints the access token the desktop app needs to attach`;

// The access token survives restarts so an attached desktop keeps working; it is stored 0600.
export async function loadOrCreateToken(dataDir) {
  const file = path.join(dataDir, TOKEN_FILE);
  try {
    const token = (await readFile(file, 'utf8')).trim();
    if (/^[a-f0-9]{64}$/.test(token)) return token;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const token = randomBytes(32).toString('hex');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  await writeFile(file, token + '\n', { mode: 0o600 });
  return token;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function acquireLock(dataDir) {
  const file = path.join(dataDir, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return file;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim());
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) throw new Error(`Convoke is already serving from ${dataDir} (process ${pid}).`);
      await rm(file, { force: true });
    }
  }
  throw new Error(`Could not lock ${dataDir}.`);
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
  });
}

export async function startHeadless({ dataDir, host = '127.0.0.1', port = HEADLESS_DEFAULT_PORT, label = os.hostname(), allowHosts = [], env = process.env, createAppImpl, appOptions = {}, handleSignals = false } = {}) {
  const createApp = createAppImpl || (await import('./server.js')).createApp;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const lock = await acquireLock(dataDir);
  const descriptor = runtimeFile(dataDir);
  let server, remote;
  let stopping = null;
  const stop = () => stopping ||= (async () => {
    if (server) {
      await server.cancelRuns?.();
      remote?.close();
      remote?.closeAllConnections?.();
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections?.();
      await closed;
    }
    await rm(descriptor, { force: true });
    await rm(lock, { force: true });
  })();
  try {
    const token = await loadOrCreateToken(dataDir);
    const hostInfo = { mode: 'headless', label, alwaysOn: true };
    server = createAppImpl ? createAppImpl({ dataDir, token, hostInfo, allowHosts, stop }) : createApp({
      ...appOptions,
      env: { ...env, DATA_FILE: path.join(dataDir, 'state.json') },
      accessToken: token,
      backgroundRuntime: { stop },
      hostInfo,
      // Direct requests to the Tailscale address carry it as their Host.
      allowedHosts: [...allowHosts, ...(host !== '127.0.0.1' ? [host.includes(':') ? `[${host}]` : host] : [])],
    });
    await listen(server, port, '127.0.0.1');
    const boundPort = server.address().port;
    if (host !== '127.0.0.1') {
      // A second listener on the Tailscale address hands requests to the same app.
      remote = createServer((req, res) => server.emit('request', req, res));
      await listen(remote, boundPort, host);
    }
    const url = `http://127.0.0.1:${boundPort}`;
    const temp = `${descriptor}.${process.pid}`;
    await writeFile(temp, JSON.stringify({ url, token, pid: process.pid, protocol: 1, mode: 'headless', label }), { mode: 0o600 });
    await rename(temp, descriptor);
    if (handleSignals) {
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void stop().finally(() => process.exit(0)); });
    }
    return { server, url, remoteUrl: remote ? `http://${host.includes(':') ? `[${host}]` : host}:${boundPort}` : null, token, label, dataDir, stop };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
}
