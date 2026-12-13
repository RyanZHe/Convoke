// Use a foreground Funnel owned by this runtime. Never reset the user's Serve configuration,
// take over the phone-sharing port or leave a persistent --bg mapping to a recycled local port.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createTailscaleController } from './tailscale.js';

export function hasPort443(config) {
  return Boolean(config?.TCP?.['443'] || Object.keys(config?.Web || {}).some(key => key.endsWith(':443')) ||
    Object.keys(config?.AllowFunnel || {}).some(key => key.endsWith(':443')) ||
    Object.values(config?.Foreground || {}).some(hasPort443));
}

export async function startRoomFunnel({ env, port, expectedOrigin, signal, onExit }) {
  const controller = createTailscaleController({ env });
  const status = await controller.detect({ force: true });
  if (!status.httpsReady || !/^[a-z0-9.-]+\.ts\.net$/.test(status.dnsName)) {
    throw new Error('Connect Tailscale and enable MagicDNS, HTTPS and Funnel for this computer.');
  }
  const origin = 'https://' + status.dnsName;
  if (expectedOrigin && expectedOrigin !== origin) throw new Error('Tailscale hostname changed. Disable the gateway and pair again.');
  const binary = await controller.resolveBinary();
  const inspect = async () => {
    try {
      const { stdout } = await promisify(execFile)(binary, ['serve', 'status', '--json'], { timeout: 5000, windowsHide: true, signal });
      return JSON.parse(stdout);
    } catch { throw new Error('Could not check Tailscale Serve. Check Tailscale permissions.'); }
  };
  if (hasPort443(await inspect())) throw new Error('Tailscale already uses port 443. Use a separate HTTPS proxy or free that port first.');
  signal.throwIfAborted();
  const target = 'http://127.0.0.1:' + port;
  const child = spawn(binary, ['funnel', '--https=443', target], { windowsHide: true, stdio: 'ignore' });
  let ready = false;
  let ended = false;
  const stop = () => { if (!ended) child.kill(); };
  const end = () => {
    if (ended) return;
    ended = true;
    process.removeListener('exit', stop);
    signal.removeEventListener('abort', stop);
    if (ready && !signal.aborted) onExit();
  };
  child.once('error', end);
  child.once('exit', end);
  process.once('exit', stop);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const host = status.dnsName + ':443';
    for (let attempt = 0; attempt < 12 && !ended; attempt++) {
      await delay(500, undefined, { signal });
      const config = await inspect();
      if (!config) continue;
      const routes = [config, ...Object.values(config.Foreground || {})];
      const matches = routes.some(route => route.AllowFunnel?.[host] &&
        route.Web?.[host]?.Handlers?.['/']?.Proxy?.replace(/\/$/, '') === target);
      if (matches && !ended && !signal.aborted) {
        ready = true;
        return origin;
      }
    }
    throw new Error('Funnel did not start. Enable Funnel for this computer in Tailscale or use a dedicated HTTPS proxy.');
  } finally {
    if (!ready) stop();
  }
}
