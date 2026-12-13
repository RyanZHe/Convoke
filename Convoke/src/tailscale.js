import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_TAILSCALE_PORT = 8443;
const TAILSCALE_TIMEOUT_MS = 8000;

function candidateBinaries(env = process.env, platform = process.platform) {
  const list = [];
  if (env.CONVOKE_TAILSCALE_BIN) list.push(env.CONVOKE_TAILSCALE_BIN);
  list.push('tailscale');
  if (platform === 'win32') {
    list.push('C:\\Program Files\\Tailscale\\tailscale.exe');
    if (env.ProgramFiles) list.push(`${env.ProgramFiles}\\Tailscale\\tailscale.exe`);
  } else if (platform === 'darwin') {
    list.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  }
  return [...new Set(list)];
}

export function tailscaleHttpsPort(env = process.env) {
  const raw = env.CONVOKE_MOBILE_TAILSCALE_PORT;
  if (raw === undefined || raw === '') return DEFAULT_TAILSCALE_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('CONVOKE_MOBILE_TAILSCALE_PORT must be a valid TCP port (1-65535).');
  }
  return port;
}

export function formatTailscaleHost(dnsName, port) {
  const clean = String(dnsName || '').trim().replace(/\.$/, '').toLowerCase();
  if (!clean || !/^[a-z0-9.-]+$/.test(clean)) return '';
  return port === 443 ? clean : `${clean}:${port}`;
}

export function parseTailscaleStatus(raw, port = DEFAULT_TAILSCALE_PORT) {
  let data;
  try { data = JSON.parse(raw); }
  catch { return { installed: true, running: false, httpsReady: false, dnsName: null, port, reason: 'Could not read Tailscale status.' }; }
  const running = data?.BackendState === 'Running';
  if (!running) {
    return { installed: true, running: false, httpsReady: false, dnsName: null, port, reason: 'Sign in and connect Tailscale on this PC to use Tailscale HTTPS.' };
  }
  const dnsName = String(data?.Self?.DNSName || '').trim().replace(/\.$/, '').toLowerCase() || null;
  const certDomains = Array.isArray(data?.CertDomains)
    ? data.CertDomains.map(domain => String(domain || '').trim().replace(/\.$/, '').toLowerCase()).filter(Boolean)
    : [];
  const httpsReady = Boolean(dnsName && certDomains.includes(dnsName));
  let reason = '';
  if (!dnsName) reason = 'Enable MagicDNS in Tailscale Admin → DNS to use Tailscale HTTPS.';
  else if (!httpsReady) reason = 'Enable HTTPS Certificates in Tailscale Admin → DNS, then reopen this dialog.';
  return {
    installed: true,
    running: true,
    httpsReady,
    dnsName,
    port,
    host: dnsName ? formatTailscaleHost(dnsName, port) : null,
    origin: dnsName ? `https://${formatTailscaleHost(dnsName, port)}` : null,
    ...(reason ? { reason } : {}),
  };
}

async function resolveBinary(env = process.env, platform = process.platform, accessImpl = access) {
  for (const bin of candidateBinaries(env, platform)) {
    if (bin === 'tailscale') return bin;
    try {
      await accessImpl(bin, constants.X_OK);
      return bin;
    } catch { /* try next */ }
  }
  return 'tailscale';
}

export function createTailscaleController({ env = process.env, platform = process.platform, execImpl = execFileAsync, accessImpl = access } = {}) {
  let resolvedBin = null;
  let cachedStatus = null;
  let cachedAt = 0;

  async function run(args) {
    const candidates = resolvedBin ? [resolvedBin] : candidateBinaries(env, platform);
    let lastError;
    for (const bin of candidates) {
      if (bin !== 'tailscale' && !resolvedBin) {
        try { await accessImpl(bin, constants.F_OK); }
        catch { continue; }
      }
      try {
        const result = await execImpl(bin, args, { timeout: TAILSCALE_TIMEOUT_MS, windowsHide: true });
        resolvedBin = bin;
        return result;
      } catch (error) {
        lastError = error;
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
    }
    throw lastError || Object.assign(new Error('Tailscale is not installed.'), { code: 'ENOENT' });
  }

  async function detect({ force = false } = {}) {
    const port = tailscaleHttpsPort(env);
    if (!force && cachedStatus && cachedStatus.port === port && Date.now() - cachedAt < 10_000) {
      return cachedStatus;
    }
    let result;
    try {
      const { stdout } = await run(['status', '--json']);
      result = parseTailscaleStatus(stdout, port);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        result = { installed: false, running: false, httpsReady: false, dnsName: null, port, reason: 'Install Tailscale on this PC and your phone for automatic HTTPS.' };
      } else {
        const detail = String(error?.stderr || error?.message || '').trim().split(/\r?\n/)[0];
        result = { installed: true, running: false, httpsReady: false, dnsName: null, port, reason: detail || 'Could not reach Tailscale on this PC.' };
      }
    }
    cachedStatus = result;
    cachedAt = Date.now();
    return result;
  }

  async function startServe({ localPort, httpsPort = tailscaleHttpsPort(env) }) {
    const info = await detect({ force: true });
    if (!info.installed) throw new Error('Install Tailscale on this PC to use Tailscale HTTPS.');
    if (!info.running || !info.httpsReady || !info.dnsName) {
      throw new Error(info.reason || 'Tailscale HTTPS is not ready on this PC.');
    }
    const target = `http://127.0.0.1:${localPort}`;
    try {
      await run(['serve', '--bg', `--https=${httpsPort}`, target]);
    } catch (error) {
      const detail = String(error?.stderr || error?.stdout || error?.message || '').trim().split(/\r?\n/)[0];
      throw new Error(detail ? `Could not start Tailscale Serve: ${detail}` : 'Could not start Tailscale Serve.');
    }
    const host = formatTailscaleHost(info.dnsName, httpsPort);
    return { dnsName: info.dnsName, port: httpsPort, host, origin: `https://${host}` };
  }

  async function stopServe({ httpsPort = tailscaleHttpsPort(env) } = {}) {
    try {
      await run(['serve', `--https=${httpsPort}`, 'off']);
    } catch { /* best-effort cleanup when stopping */ }
  }

  return { detect, startServe, stopServe, resolveBinary: async () => resolvedBin || resolveBinary(env, platform, accessImpl) };
}
