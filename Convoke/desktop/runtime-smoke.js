import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app } from 'electron';
import { attachRuntime } from './runtime-client.js';
import { browserPassword, readRuntime, runtimeRequest } from '../src/runtime-connection.js';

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

if (process.argv.includes('--smoke-runtime')) {
  app.setPath('userData', mkdtempSync(path.join(app.getPath('temp'), 'convoke-runtime-test-client-')));
  app.whenReady().then(async () => {
    const repo = mkdtempSync(path.join(app.getPath('temp'), 'convoke-runtime-test-repo-'));
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    await verifyBackgroundRuntime(repo);
    app.quit();
  }).catch(error => {
    console.error(error);
    app.exit(1);
  });
}
