import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, session } from 'electron';
import { attachRuntime } from './runtime-client.js';
import { probeRemoteHost, readHostConfig, validHostConfig, writeHostConfig } from './host.js';
import { LOCK_FILE, TOKEN_FILE } from '../src/headless.js';
import { browserPassword, readRuntime, runtimeFile, runtimeRequest } from '../src/runtime-connection.js';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export async function verifyHeadlessAttach() {
  const headlessDir = mkdtempSync(path.join(app.getPath('temp'), 'convoke-headless-smoke-'));
  const clientProfile = mkdtempSync(path.join(app.getPath('temp'), 'convoke-headless-client-'));
  const port = await freeLoopbackPort();
  const child = spawn(process.execPath, [cliPath, 'serve', '--port', String(port), '--data', headlessDir, '--label', 'Smoke VPS'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CONVOKE_HOME: headlessDir, CONVOKE_PROFILE: headlessDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let attachedWindow = null;
  try {
    const started = await new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for convoke serve: ${err}`)), 15_000);
      child.stdout.on('data', chunk => {
        out += chunk;
        if (out.includes('\n')) {
          clearTimeout(timer);
          try { resolve(JSON.parse(out.split('\n')[0])); }
          catch (error) { reject(new Error(`Invalid convoke serve output: ${out} (${error.message})`)); }
        }
      });
      child.stderr.on('data', chunk => { err += chunk; });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`convoke serve exited early (${code}): ${err}`)); });
    });

    const token = (await readFile(path.join(headlessDir, TOKEN_FILE), 'utf8')).trim();
    const config = validHostConfig({ url: started.serving, token, label: started.label });
    if (!config) throw new Error('convoke serve did not produce a valid remote host config');

    // Verify the desktop host config round-trip and live probe against the real headless process.
    const health = await probeRemoteHost(config);
    if (health.host?.mode !== 'headless' || health.host?.label !== 'Smoke VPS' || health.host?.alwaysOn !== true) {
      throw new Error('Unexpected headless health payload: ' + JSON.stringify(health));
    }
    let badTokenRejected = false;
    try { await probeRemoteHost({ ...config, token: '0'.repeat(64) }); } catch { badTokenRejected = true; }
    if (!badTokenRejected) throw new Error('convoke serve accepted an invalid token');

    await writeHostConfig(clientProfile, config);
    const saved = await readHostConfig(clientProfile);
    if (saved.kind !== 'remote' || saved.url !== config.url || saved.token !== config.token || saved.label !== 'Smoke VPS') {
      throw new Error('Desktop host config did not round-trip: ' + JSON.stringify(saved));
    }

    // Open a real Electron BrowserWindow attached to the live `convoke serve` instance.
    const partition = `convoke-headless-attach-${process.pid}`;
    const attachSession = session.fromPartition(partition);
    attachSession.webRequest.onBeforeSendHeaders({ urls: [`${saved.url}/*`] }, (details, callback) => {
      if (URL.parse(details.url)?.origin !== saved.url) return callback({ requestHeaders: details.requestHeaders });
      callback({ requestHeaders: { ...details.requestHeaders, 'X-Convoke-Token': saved.token } });
    });

    attachedWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      show: false,
      webPreferences: {
        partition,
        preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    await attachedWindow.loadURL(saved.url);

    const uiCheck = await attachedWindow.webContents.executeJavaScript(`(async () => {
      const wait = async (test, label) => {
        const deadline = Date.now() + 8000;
        while (!test()) {
          if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      };
      const json = async (route, options = {}) => {
        const res = await fetch(route, { headers: { 'Content-Type': 'application/json' }, ...options });
        const body = await res.json();
        if (!res.ok) throw new Error(route + ': ' + body.error);
        return body;
      };
      await wait(() => !document.getElementById('briefPage').hidden && document.querySelector('.brief-host-badge')?.textContent?.includes('Smoke VPS'), 'headless host badge in Brief');
      const badge = document.querySelector('.brief-host-badge');
      const badgeText = badge?.textContent || '';
      const alwaysOnClass = Boolean(badge?.classList.contains('always-on'));

      // Create a teammate on the remote headless host through the attached desktop renderer.
      const created = await json('/api/teammates', { method: 'POST', body: JSON.stringify({ name: 'VPS Scout', instruction: 'Watch headless checks.', trigger: { kind: 'manual' }, routing: { defaultRuntimeId: 'codex' } }) });
      const brief = await json('/api/brief');
      const briefOk = Array.isArray(brief.pendingDecisions) && typeof brief.quietSummary?.count === 'number';

      // Verify Settings -> Network & Team renders the Two-way channels card against the live headless server.
      location.hash = '#settings/network';
      await wait(() => !document.getElementById('settingsPage').hidden && !document.getElementById('settingsPane-network').hidden && document.querySelectorAll('#channelsStatusList .channel-status-row').length === 3, 'Channels Settings card');
      const channelNames = [...document.querySelectorAll('#channelsStatusList .channel-status-left strong')].map(el => el.textContent);
      const state = await json('/api/state');
      const hasTeammate = (state.teammates || []).some(item => item.id === created.teammate.id);
      return { badgeText, alwaysOnClass, hasTeammate, briefOk, channelNames, host: state.runtimeHost };
    })()`);

    if (uiCheck.badgeText !== 'Smoke VPS · always on' || !uiCheck.alwaysOnClass || !uiCheck.hasTeammate || !uiCheck.briefOk || uiCheck.host?.mode !== 'headless' || uiCheck.channelNames.join(',') !== 'Telegram,Slack,Discord') {
      throw new Error('Desktop attach to convoke serve check failed: ' + JSON.stringify(uiCheck));
    }

    attachedWindow.close();
    attachedWindow = null;

    const exited = new Promise(resolve => child.once('exit', resolve));
    await runtimeRequest(saved, '/api/runtime/stop', { method: 'POST', body: {} });
    await exited;
    if (existsSync(runtimeFile(headlessDir)) || existsSync(path.join(headlessDir, LOCK_FILE))) {
      throw new Error('convoke serve left runtime or lock files behind after stop');
    }
    console.log('Desktop attach to live convoke serve and Channels Settings card passed');
  } finally {
    if (attachedWindow && !attachedWindow.isDestroyed()) attachedWindow.destroy();
    if (child.exitCode === null) child.kill();
    await rm(headlessDir, { recursive: true, force: true }).catch(() => {});
    await rm(clientProfile, { recursive: true, force: true }).catch(() => {});
  }
}

export async function verifyBackgroundRuntime(repo) {
  const runtimeProfile = mkdtempSync(path.join(app.getPath('temp'), 'convoke-runtime-smoke-'));
  const background = await attachRuntime(app, runtimeProfile);
  try {
    const call = (route, body) => runtimeRequest(background, route, { method: body === undefined ? 'GET' : 'POST', body, useSocket: true });
    const health = await call('/api/runtime/health');
    if (health.pid === process.pid || health.pid !== background.pid) throw new Error('Runtime did not start in a separate process');
    const { room } = await call('/api/conversations', { title: 'Runtime smoke', project: { path: repo, access: 'read' } });
    const { terminal } = await call(`/api/conversations/${room.id}/terminals`, {});
    const secondConnection = await attachRuntime(app, runtimeProfile);
    if (secondConnection.pid !== background.pid) throw new Error('The second client started another runtime');
    const { terminals } = await runtimeRequest(secondConnection, `/api/conversations/${room.id}/terminals`, { useSocket: true });
    if (!terminals.some(item => item.id === terminal.id && !item.exited)) throw new Error('Terminal did not survive runtime reattachment');
    const authorized = 'Basic ' + Buffer.from('convoke:' + browserPassword(background.token)).toString('base64');
    const browser = await fetch(background.url + '/api/state', { headers: { Authorization: authorized } });
    if (!browser.ok) throw new Error('Browser could not authenticate to the runtime');
  } finally {
    await runtimeRequest(background, '/api/runtime/stop', { method: 'POST', body: {}, useSocket: true });
    for (let i = 0; i < 60 && await readRuntime(runtimeProfile); i++) await delay(100);
    if (await readRuntime(runtimeProfile)) throw new Error('The background runtime did not stop');
  }
  console.log('Background runtime, socket, terminal reattachment and browser login passed');
}

if (process.argv.includes('--smoke-runtime') || process.argv.includes('--smoke-headless')) {
  app.on('window-all-closed', () => {});
  app.setPath('userData', mkdtempSync(path.join(app.getPath('temp'), 'convoke-runtime-test-client-')));
  app.whenReady().then(async () => {
    if (process.argv.includes('--smoke-runtime')) {
      const repo = mkdtempSync(path.join(app.getPath('temp'), 'convoke-runtime-test-repo-'));
      execFileSync('git', ['init', '-q', repo], { windowsHide: true });
      await verifyBackgroundRuntime(repo);
    }
    await verifyHeadlessAttach();
    app.quit();
  }).catch(error => {
    console.error(error);
    app.exit(1);
  });
}
