import { spawn } from 'node:child_process';
import { agentCommand } from './local-agents.js';

export function killProcessTree(child) {
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => child.kill());
  } else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); } }
}

export function openJsonRpc({ executablePath, args, cwd, env, signal, timeoutMs = 180000, maxBytes = 32 * 1024 * 1024, onNotification, onFailure = () => {}, onRequest = () => { throw new Error('This operation is unavailable in Convoke.'); }, spawnImpl = spawn }) {
  const command = agentCommand(executablePath, args);
  const child = spawnImpl(command.file, command.args, { cwd, env, shell: false, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
  let seq = 0, buffer = '', bytes = 0, failure;
  const pending = new Map();
  let resolveExit;
  const exited = new Promise(resolve => { resolveExit = resolve; });
  const send = value => { if (!failure) child.stdin.write(JSON.stringify(value) + '\n'); };
  const stop = error => {
    if (failure) return;
    failure = error; clearTimeout(timer); signal?.removeEventListener('abort', abort);
    for (const request of pending.values()) request.reject(error);
    pending.clear(); onFailure(error); killProcessTree(child);
  };
  const abort = () => stop(new Error('Provider request cancelled.'));
  const timer = setTimeout(() => stop(new Error('Provider timed out. Check its sign-in and try a smaller request.')), timeoutMs);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maxBytes) return stop(new Error('Provider output exceeded the limit.'));
    buffer += chunk; const lines = buffer.split(/\r?\n/); buffer = lines.pop();
    for (const line of lines) {
      let value; try { value = JSON.parse(line); } catch { continue; }
      if (!value || typeof value !== 'object') continue;
      if (value.method) {
        if (value.id !== undefined) {
          Promise.resolve().then(() => onRequest(value.method, value.params)).then(result => send({ id: value.id, result }), () => send({ id: value.id, error: { code: -32601, message: 'Operation unavailable in Convoke' } }));
        } else { try { onNotification?.(value.method, value.params); } catch (error) { stop(error); } }
      } else if (pending.has(value.id)) {
        const request = pending.get(value.id); pending.delete(value.id);
        if (value.error) { const error = new Error(String(value.error.message || 'Provider request failed').slice(0, 700)); error.code = value.error.code; request.reject(error); }
        else request.resolve(value.result);
      }
    }
  });
  // Provider stderr may include credentials, filenames and diagnostics; never forward it to clients.
  child.stderr.on('data', () => {});
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') stop(new Error('Could not send provider input.')); });
  child.once('error', () => stop(new Error('Could not start the provider. Check its executable path.')));
  child.once('close', code => { stop(new Error(`Provider exited (${code ?? 'unknown'}). Check its installation and sign-in.`)); resolveExit(); });
  return {
    request(method, params = {}) {
      if (failure) return Promise.reject(failure);
      const id = ++seq;
      return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); send({ id, method, params }); });
    },
    notify(method, params = {}) { send({ method, params }); },
    async close() { stop(new Error('Provider connection closed.')); await exited; },
  };
}
