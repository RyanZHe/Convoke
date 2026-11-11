import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killProcessTree } from './json-rpc.js';
import { createActivityTracker, finalizeActivity } from './activity.js';
import { readClaudeDefaultModel } from './local-agents.js';

export function createSdkProvider({ spawnImpl = spawn } = {}) {
  const active = new Set();
  async function execute(packet, options = {}) {
    const tracker = createActivityTracker('claude', { root: packet.project?.path });
    options.onActivity?.(tracker.state);
    const rateLimitEvents = [];
    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) return reject(new Error('Provider request cancelled.'));
      const workerPath = fileURLToPath(new URL('./sdk-worker.js', import.meta.url)).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
      const child = spawnImpl(process.execPath, [workerPath], { cwd: packet.cwd, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1' }, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
      active.add(child);
      let pending = '', bytes = 0, result, failure;
      const stop = message => { if (!failure) { failure = new Error(message); killProcessTree(child); } };
      const abort = () => stop('Provider request cancelled.');
      const timer = setTimeout(() => stop('Provider timed out. Check sign-in and try a smaller request.'), options.timeoutMs || (packet.project ? 20 * 60000 : 180000));
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      const consume = line => {
        let value; try { value = JSON.parse(line); } catch { return; }
        if (value.type === 'result') result = value.result;
        else if (value.type === 'error') failure = Object.assign(new Error(value.message), { code: value.code, accountKey: value.accountKey });
        else if (value.type === 'metadata') options.onMetadata?.({ model: value.model });
        else if (value.type === 'login-url') options.onLoginUrl?.(value.url);
        else if (value.type === 'rate-limit') { rateLimitEvents.push(value.event); options.onMetadata?.({ rateLimitEvent: value.event }); }
        else if (value.type === 'activity') tracker.push(value.event);
        else if (value.type === 'cursor-delta') {
          const thinking = value.update.type === 'thinking-delta';
          tracker.push({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: thinking ? { type: 'thinking_delta', thinking: value.update.text } : { type: 'text_delta', text: value.update.text } } });
        }
        else if (value.type === 'cursor-activity') {
          const event = value.event;
          if (event.type === 'assistant') tracker.push(event);
          else if (event.type === 'thinking') tracker.push({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: event.text }] } });
          else if (event.type === 'system' && event.model?.id) options.onMetadata?.({ model: event.model.id });
        }
      };
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > (packet.project ? 32 : 8) * 1024 * 1024) return stop('Provider output exceeded the limit.');
        pending += chunk; const lines = pending.split(/\r?\n/); pending = lines.pop();
        for (const line of lines) { try { consume(line); } catch { stop('Invalid provider event.'); } }
      });
      child.stderr.on('data', () => {});
      child.once('error', () => { failure = new Error('Could not start the provider SDK worker.'); });
      child.stdin.on('error', error => { if (error.code !== 'EPIPE') stop('Could not send SDK input.'); });
      child.once('close', code => {
        clearTimeout(timer); active.delete(child); options.signal?.removeEventListener('abort', abort);
        if (pending) { try { consume(pending); } catch {} }
        if (failure || code !== 0 || !result) { const error = failure || new Error('Provider SDK returned no result. Check its installation and sign-in.'); error.activity = finalizeActivity(tracker.state); reject(error); }
        else resolve({ ...result, ...(packet.action === 'run' ? { activity: finalizeActivity(tracker.state), rateLimitEvents } : {}) });
      });
      child.stdin.end(JSON.stringify(packet));
    });
  }
  return {
    async sendTurn(options) {
      const model = options.runtime.id === 'claude' && !options.runtime.model ? await readClaudeDefaultModel({ env: options.env }) : null;
      const runtime = model ? { ...options.runtime, model: model.id } : options.runtime;
      return execute({ ...options, runtime, action: 'run', env: undefined, signal: undefined, onActivity: undefined, onMetadata: undefined }, options);
    },
    async listModels(options) { return (await execute({ ...options, action: 'models', env: undefined }, { ...options, timeoutMs: 30000 })).models; },
    execute,
    async close() { for (const child of active) killProcessTree(child); },
  };
}
