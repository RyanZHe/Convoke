import assert from 'node:assert/strict';
import test from 'node:test';
import { createTailscaleController, formatTailscaleHost, parseTailscaleStatus, tailscaleHttpsPort } from '../src/tailscale.js';

test('parseTailscaleStatus detects ready HTTPS nodes and surfaces actionable hints', () => {
  const ready = parseTailscaleStatus(JSON.stringify({
    BackendState: 'Running',
    Self: { DNSName: 'My-PC.tail123.ts.net.' },
    CertDomains: ['my-pc.tail123.ts.net'],
  }), 8443);
  assert.equal(ready.installed, true);
  assert.equal(ready.running, true);
  assert.equal(ready.httpsReady, true);
  assert.equal(ready.dnsName, 'my-pc.tail123.ts.net');
  assert.equal(ready.host, 'my-pc.tail123.ts.net:8443');
  assert.equal(ready.origin, 'https://my-pc.tail123.ts.net:8443');

  const noCert = parseTailscaleStatus(JSON.stringify({
    BackendState: 'Running',
    Self: { DNSName: 'my-pc.tail123.ts.net.' },
    CertDomains: [],
  }), 443);
  assert.equal(noCert.running, true);
  assert.equal(noCert.httpsReady, false);
  assert.equal(noCert.host, 'my-pc.tail123.ts.net');
  assert.match(noCert.reason, /HTTPS Certificates/);

  const stopped = parseTailscaleStatus(JSON.stringify({ BackendState: 'Stopped' }));
  assert.equal(stopped.running, false);
  assert.equal(stopped.httpsReady, false);
});

test('formatTailscaleHost and tailscaleHttpsPort validate port configuration', () => {
  assert.equal(tailscaleHttpsPort({}), 8443);
  assert.equal(tailscaleHttpsPort({ CONVOKE_MOBILE_TAILSCALE_PORT: '443' }), 443);
  assert.throws(() => tailscaleHttpsPort({ CONVOKE_MOBILE_TAILSCALE_PORT: '99999' }), /valid TCP port/);
  assert.equal(formatTailscaleHost('my-pc.tail.ts.net.', 443), 'my-pc.tail.ts.net');
  assert.equal(formatTailscaleHost('my-pc.tail.ts.net.', 8443), 'my-pc.tail.ts.net:8443');
});

test('createTailscaleController manages serve start, stop, caching, and missing CLI', async () => {
  const calls = [];
  const controller = createTailscaleController({
    env: {},
    platform: 'linux',
    execImpl: async (bin, args) => {
      calls.push([bin, ...args]);
      if (args[0] === 'status') {
        return {
          stdout: JSON.stringify({
            BackendState: 'Running',
            Self: { DNSName: 'desk.tail42.ts.net.' },
            CertDomains: ['desk.tail42.ts.net'],
          }),
        };
      }
      return { stdout: '' };
    },
  });

  const first = await controller.detect();
  const second = await controller.detect();
  assert.equal(first.httpsReady, true);
  assert.equal(second.dnsName, 'desk.tail42.ts.net');
  assert.equal(calls.length, 1);

  const served = await controller.startServe({ localPort: 54321 });
  assert.equal(served.origin, 'https://desk.tail42.ts.net:8443');
  assert.deepEqual(calls.at(-1), ['tailscale', 'serve', '--bg', '--https=8443', 'http://127.0.0.1:54321']);

  await controller.stopServe({ httpsPort: 8443 });
  assert.deepEqual(calls.at(-1), ['tailscale', 'serve', '--https=8443', 'off']);

  const missing = createTailscaleController({
    env: {},
    platform: 'linux',
    execImpl: async () => { throw Object.assign(new Error('not found'), { code: 'ENOENT' }); },
  });
  const missingStatus = await missing.detect();
  assert.equal(missingStatus.installed, false);
  assert.equal(missingStatus.httpsReady, false);
});
