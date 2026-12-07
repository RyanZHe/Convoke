import { spawn } from 'node:child_process';

export const ACP_TIMEOUT = 'CONVOKE_ANTIGRAVITY_TIMEOUT';

const timeoutMessages = {
  initialize: 'Antigravity timed out starting its ACP runtime. Check the runtime in Settings and retry.',
  authenticate: 'Antigravity timed out verifying sign-in. Check sign-in in Settings and retry.',
  'session/new': 'Antigravity timed out opening a session. Retry the request.',
  'session/resume': 'Antigravity timed out resuming its session. Retry the request.',
  'session/prompt': 'Antigravity timed out waiting for a reply. Retry the agent or try a shorter request.',
};

// ACP uses newline-delimited JSON-RPC over stdio, with requests in both directions.
export function openAcp({ executablePath, args = [], cwd, env, spawnImpl = spawn, signal, timeoutMs = 180000, maxBytes = 2 * 1024 * 1024, onUpdate, onAuthorizationUrl, onPermission = () => ({ outcome: { outcome: 'cancelled' } }) }) {
  const child = spawnImpl(executablePath, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let sequence = 0, buffer = '', bytes = 0, closed = false, stopped, waiting = 0, remaining = 0;
  let resolveExit;
  const exited = new Promise(resolve => { resolveExit = resolve; });
  const send = value => { if (!closed) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n'); };
  function fail(error) {
    if (closed) return;
    closed = true;
    stopped = error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    clearTimeout(deadline);
    signal?.removeEventListener('abort', abort);
    if (child.pid && process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => child.kill());
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
    }
  }
  function abort() { fail(new Error('Antigravity request cancelled.')); }
  const timedOut = () => {
    const method = pending.values().next().value?.method;
    const message = timeoutMessages[method] || 'Antigravity timed out. Retry the request.';
    fail(Object.assign(new Error(message), { code: ACP_TIMEOUT, method }));
  };
  let deadlineAt = Date.now() + timeoutMs;
  let deadline = setTimeout(timedOut, timeoutMs);
  // Time spent waiting for the user's permission answer does not count toward the turn deadline.
  function pauseDeadline() { if (waiting++ === 0) { clearTimeout(deadline); remaining = Math.max(0, deadlineAt - Date.now()); } }
  function resumeDeadline() { if (--waiting === 0 && !closed) { deadlineAt = Date.now() + remaining; deadline = setTimeout(timedOut, remaining); } }
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  function authorization(line) {
    const match = line.match(/Open the following link to authenticate the ACP server:\s*(https:\/\/\S+)/);
    if (!match) return false;
    const url = match[1];
    try {
      if (!onAuthorizationUrl) throw new Error('Sign in to Antigravity in Settings before chatting.');
      onAuthorizationUrl(url);
    } catch (error) { fail(error); }
    return true;
  }
  function consume(line) {
    if (authorization(line)) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.method) {
      if (message.method === 'session/update') {
        // Streaming progress shows the agent is alive, so the deadline only counts time without any activity.
        if (!closed) {
          if (waiting === 0) { clearTimeout(deadline); deadlineAt = Date.now() + timeoutMs; deadline = setTimeout(timedOut, timeoutMs); }
          else remaining = timeoutMs;
        }
        try { onUpdate?.(message.params); } catch (error) { fail(error); }
      }
      if (message.id !== undefined) {
        // Never expose client file or terminal operations to the agent.
        // A permission answer may wait for the user, so it is resolved asynchronously.
        if (message.method === 'session/request_permission') {
          pauseDeadline();
          Promise.resolve().then(() => onPermission(message.params)).finally(resumeDeadline).then(result => send({ id: message.id, result }), fail);
        } else send({ id: message.id, error: { code: -32601, message: 'Client operation unavailable' } });
      }
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) {
      const error = new Error(String(message.error.message || 'Antigravity request failed').slice(0, 700));
      error.code = message.error.code;
      request.reject(error);
    } else request.resolve(message.result);
  }
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maxBytes) return fail(new Error('Antigravity output exceeded the limit. Try a smaller request.'));
    buffer += chunk;
    const lines = buffer.split(/\r?\n/); buffer = lines.pop();
    for (const line of lines) consume(line);
  });
  let stderr = '';
  child.stderr.on('data', chunk => {
    stderr += chunk;
    const lines = stderr.split(/\r?\n/); stderr = lines.pop().slice(-20000);
    for (const line of lines) authorization(line);
  });
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') fail(new Error('Could not send a request to Antigravity.')); });
  child.on('error', () => fail(new Error('Could not start Antigravity ACP. Check its runtime path in Settings.')));
  child.once('close', code => { fail(new Error(`Antigravity ACP exited (${code ?? 'unknown'}). Check its installation and sign-in in Settings.`)); resolveExit(); });
  return {
    request(method, params = {}) {
      if (closed) return Promise.reject(stopped);
      const id = ++sequence;
      return new Promise((resolve, reject) => { pending.set(id, { method, resolve, reject }); send({ id, method, params }); });
    },
    notify(method, params) { send({ method, params }); },
    async close() { fail(new Error('Antigravity connection closed.')); await exited; },
  };
}
