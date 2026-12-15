// Loopback discovery file for local Agent Network connectors. Holds the current port only,
// never a credential; the connector's network token lives in its own MCP config or launcher.

import fs from 'node:fs';
import path from 'node:path';
import { NETWORK_DISCOVERY_FILE } from './agent-network-contract.js';

export function networkDiscoveryPath(stateFilename) {
  return path.join(path.dirname(path.resolve(stateFilename)), NETWORK_DISCOVERY_FILE);
}

export function writeNetworkDiscovery(file, url) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(temp, JSON.stringify({ url, pid: process.pid }), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function readNetworkDiscovery(file) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Convoke is not running. Open Convoke, then try again.');
    throw new Error('Could not read the Convoke Agent Network address.');
  }
  const raw = typeof value?.url === 'string' ? value.url : '';
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error('Could not read the Convoke Agent Network address.'); }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Convoke Agent Network address is not on this computer.');
  }
  return { url: parsed.origin, pid: Number.isInteger(value.pid) ? value.pid : null };
}

export function removeNetworkDiscovery(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.pid === process.pid) fs.rmSync(file, { force: true });
  } catch {}
}
