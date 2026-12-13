// Only the verified public address is used for the socket. Keep the original name for TLS and Host.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import https from 'node:https';

const blocked = new BlockList();
for (const subnet of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
]) {
  const [ip, prefix] = subnet.split('/');
  blocked.addSubnet(ip, Number(prefix), isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}

export function publicAddress(address) {
  if (isIP(address) === 4) return !blocked.check(address);
  return isIP(address) === 6 && /^[23]/i.test(address) && !blocked.check(address, 'ipv6');
}

export function publicUrl(value) {
  const url = typeof value === 'string' && value.length <= 2048 && URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      isIP(url.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) || /[\\\s#@]/.test(value)) {
    throw new Error('Use a public HTTPS hostname on port 443.');
  }
  return url;
}

export async function publicRequest(value, { body, headers, signal } = {}) {
  const url = publicUrl(value);
  signal?.throwIfAborted();
  const results = await lookup(url.hostname, { all: true });
  if (!results.length || results.some(entry => !publicAddress(entry.address))) throw new Error('Expected a public address.');
  const { address, family } = results.find(entry => entry.family === 4) || results[0];
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: body ? 'POST' : 'GET', headers, signal, agent: false, family, autoSelectFamily: false,
      lookup: (_name, _options, done) => done(null, address, family),
    }, res => {
      const chunks = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 16384) res.destroy(new Error('Response too large.'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        let json;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
