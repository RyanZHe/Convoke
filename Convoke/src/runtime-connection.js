import { readFile } from 'node:fs/promises';
import { createHmac, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { request as requestTls } from 'node:https';
import path from 'node:path';

export const runtimeFile = directory => path.join(directory, 'runtime.json');
export const browserPassword = token => createHmac('sha256', token).update('convoke/browser-login').digest('hex');
export const runtimeProof = (token, port, pid, challenge) =>
  createHmac('sha256', token).update(`convoke/runtime/1/${port}/${pid}/${challenge}`).digest('hex');

export async function readRuntime(directory) {
  try {
    const result = JSON.parse(await readFile(runtimeFile(directory), 'utf8'));
    const url = URL.parse(result.url);
    if (url?.hostname !== '127.0.0.1' || url?.protocol !== 'http:' || url.origin !== result.url || !/^\d+$/.test(url.port) ||
      !/^[a-f0-9]{64}$/.test(result.token) || !Number.isInteger(result.pid) || result.protocol !== 1) return null;
    // A stale descriptor can point at a recycled port. Authenticate the listener before sending credentials.
    const challenge = randomBytes(32).toString('hex');
    const response = await fetch(result.url + '/api/runtime/identity', { headers: { 'X-Convoke-Challenge': challenge }, signal: AbortSignal.timeout(1200), redirect: 'error' });
    await response.body?.cancel();
    return response.status === 204 && response.headers.get('X-Convoke-Proof') === runtimeProof(result.token, url.port, result.pid, challenge) ? result : null;
  } catch { return null; }
}

export function runtimeRequest(runtime, route, { method = 'GET', body, timeout = 10000, useSocket = false } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(runtime.url);
    const data = body === undefined ? undefined : JSON.stringify(body);
    // A remote host (`convoke serve` behind `tailscale serve`) is reached over HTTPS.
    const tls = url.protocol === 'https:';
    const transport = useSocket && runtime.socket ? { socketPath: runtime.socket } : { hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || (tls ? 443 : 80) };
    const req = (tls && !transport.socketPath ? requestTls : request)({
      ...transport, path: route, method,
      headers: { Host: url.host, 'X-Convoke-Token': runtime.token, ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }) },
      signal: AbortSignal.timeout(timeout),
    }, async res => {
      try {
        const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
        const chunks = [];
        let bytes = 0;
        for await (const chunk of res) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buf.length;
          if (bytes > MAX_RESPONSE_BYTES) {
            res.destroy();
            throw new Error('Runtime response exceeded maximum size.');
          }
          chunks.push(buf);
        }
        const text = Buffer.concat(chunks).toString('utf8');
        const result = JSON.parse(text);
        if (res.statusCode < 200 || res.statusCode >= 300) throw Object.assign(new Error(result.error || 'Local runtime request failed.'), { statusCode: res.statusCode });
        resolve(result);
      } catch (error) { reject(error); }
    });
    req.once('error', reject);
    req.end(data);
  });
}
