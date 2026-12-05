import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readRuntime, runtimeRequest } from '../src/runtime-connection.js';
import { petSettings } from '../src/pet.js';
import { runtimeExecutable } from './runtime-bundle.js';

export async function attachRuntime(app, directory) {
  const live = await readRuntime(directory);
  if (live) return live;
  const args = [...(process.defaultApp ? [app.getAppPath()] : []), '--convoke-runtime', directory];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = await runtimeExecutable(app, directory);
  const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.unref();
  let failure;
  child.once('error', error => { failure = error; });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (failure) throw failure;
    await delay(200);
    const session = await readRuntime(directory);
    if (session) return session;
    if (child.exitCode && child.exitCode !== 0) throw new Error('The background runtime exited during startup.');
  }
  throw new Error('The background runtime did not provide a connection.');
}

export async function runtimeAvatarClient(runtime) {
  const client = new EventEmitter();
  let latest = await runtimeRequest(runtime, '/api/runtime/avatars');
  let pending = false;
  let stopped = false;
  const timer = setInterval(async () => {
    if (pending || stopped) return;
    pending = true;
    try {
      const data = await runtimeRequest(runtime, '/api/runtime/avatars', { timeout: 1500 });
      if (stopped) return;
      const changed = data.revision !== latest.revision;
      latest = data;
      if (changed) client.emit('avatars-changed');
    } catch { /* An interrupted request must not clear current settings. */ }
    finally { pending = false; }
  }, 500);
  timer.unref();
  const update = (route, body) => runtimeRequest(runtime, route, { method: 'PUT', body }).catch(() => {});
  client.avatars = {
    settings: () => latest.settings || petSettings(),
    activity: () => latest.activity || {},
    agents: async () => (await runtimeRequest(runtime, '/api/runtime/avatar-agents')).agents,
    update: body => update('/api/runtime/avatars', body),
    setPosition: (id, { x, y }) => {
      latest.settings.positions[id] = { x, y };
      return update('/api/runtime/avatar-position', { id, x, y });
    },
  };
  client.dispose = () => { stopped = true; clearInterval(timer); client.emit('close'); };
  return client;
}
