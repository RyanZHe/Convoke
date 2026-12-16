import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createActivityTracker, finalizeActivity } from './activity.js';
import { killProcessTree } from './json-rpc.js';
import { agentCommand } from './local-agents.js';
import { formatOpenCodeModelId, openCodeModel, openCodeModelRef, openCodeProviderId } from './opencode.js';
import { approveProjectAction, canEditProject, needsProjectApproval } from './projects.js';
import { withoutControlSecrets } from './child-env.js';

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TURN_EVENT_TYPES = Object.freeze([
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.step.started',
  'session.step.ended',
  'session.step.failed',
  'session.text.started',
  'session.text.delta',
  'session.text.ended',
  'session.reasoning.started',
  'session.reasoning.delta',
  'session.reasoning.ended',
  'session.tool.input.started',
  'session.tool.called',
  'session.tool.progress',
  'session.tool.success',
  'session.tool.failed',
  'session.usage.updated',
  'permission.asked',
  'form.created',
]);

// Explicit deny-by-default rules applied on top of OpenCode's build agent.
// Rules evaluate last-match-wins, so external_directory stays denied in every mode.
export function openCodePermissions({ project = null, webSearch = false } = {}) {
  const rules = [{ action: '*', resource: '*', effect: 'deny' }];
  if (project) {
    for (const action of ['read', 'glob', 'grep', 'list']) rules.push({ action, resource: '*', effect: 'allow' });
    if (canEditProject(project)) {
      if (project.access === 'ask') {
        rules.push({ action: 'edit', resource: '*', effect: 'ask' });
        rules.push({ action: 'shell', resource: '*', effect: 'ask' });
      } else if (project.access === 'auto') {
        rules.push({ action: 'edit', resource: '*', effect: 'allow' });
        rules.push({ action: 'shell', resource: '*', effect: 'ask' });
      } else {
        rules.push({ action: 'edit', resource: '*', effect: 'allow' });
        rules.push({ action: 'shell', resource: '*', effect: 'allow' });
      }
    }
    rules.push({ action: 'external_directory', resource: '*', effect: 'deny' });
  }
  if (webSearch) {
    rules.push({ action: 'websearch', resource: '*', effect: 'allow' });
    rules.push({ action: 'webfetch', resource: '*', effect: 'allow' });
  }
  return rules;
}

export function canApproveOpenCodeAction(action, { project = null } = {}) {
  if (!project || !needsProjectApproval(project)) return false;
  if (action === 'shell' || action === 'read') return true;
  if (action === 'edit' && project.access === 'ask') return true;
  return false;
}

export function openCodePermissionPrompt(request = {}) {
  const resources = Array.isArray(request.resources) ? request.resources.filter(value => typeof value === 'string' && value.trim()) : [];
  const command = typeof request.metadata?.command === 'string' && request.metadata.command.trim() ? request.metadata.command.trim() : '';
  const detail = (command || resources.join(', ') || request.message || '').slice(0, 400);
  if (request.action === 'shell') return { title: 'Run command', detail };
  if (request.action === 'edit') return { title: 'Edit file', detail };
  if (request.action === 'read') return { title: 'Read file', detail };
  return { title: `Allow ${String(request.action || 'action').slice(0, 60)}`, detail };
}

function redactText(value, secrets = []) {
  let text = String(value ?? '');
  for (const secret of secrets) if (typeof secret === 'string' && secret.length > 4) text = text.split(secret).join('[redacted]');
  return text;
}

function sanitizeEnv(env = process.env) {
  const childEnv = { ...withoutControlSecrets(env), NO_COLOR: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.CLAUDECODE;
  return childEnv;
}

function envSecrets(env = {}, extra = []) {
  const list = [...extra];
  for (const [key, value] of Object.entries(env)) {
    if (/(KEY|TOKEN|SECRET|PASSWORD)$/i.test(key) && typeof value === 'string' && value.length > 8) list.push(value);
  }
  return list;
}

function parseStartupInfo(buffer) {
  let url = null;
  let password = null;
  for (const line of buffer.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed.url === 'string' && /^https?:\/\/127\.0\.0\.1:\d+/.test(parsed.url)) url = parsed.url.replace(/\/$/, '');
        if (typeof parsed.password === 'string' && parsed.password) password = parsed.password;
      } catch { /* Ignore non-JSON log lines. */ }
    }
    const urlMatch = trimmed.match(/server listening on (https?:\/\/127\.0\.0\.1:\d+)/i);
    if (urlMatch) url = urlMatch[1].replace(/\/$/, '');
    const pwMatch = trimmed.match(/server password\s+(\S+)/i);
    if (pwMatch) password = pwMatch[1];
  }
  return { url, password };
}

async function readImageFiles(images, readFileImpl = readFile) {
  const list = Array.isArray(images) ? images.slice(0, 8) : [];
  return Promise.all(list.map(async image => {
    if (!IMAGE_MIME_TYPES.has(image?.type) || typeof image.path !== 'string') throw new Error('Unsupported image attachment.');
    const data = (await readFileImpl(image.path)).toString('base64');
    return { uri: `data:${image.type};base64,${data}`, ...(image.name ? { name: String(image.name).slice(0, 200) } : {}) };
  }));
}

async function* parseSseStream(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      for (const frame of frames) {
        const dataLines = [];
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
        }
        if (!dataLines.length) continue;
        const payload = dataLines.join('\n').trim();
        if (!payload) continue;
        try { yield JSON.parse(payload); } catch { /* Ignore malformed frames. */ }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const dataLines = buffer.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''));
      const payload = dataLines.join('\n').trim();
      if (payload) {
        try { yield JSON.parse(payload); } catch { /* Ignore trailing incomplete frame. */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function serverPoolKey(executablePath, env = {}) {
  const relevant = Object.entries(env)
    .filter(([key]) => /^(XDG_DATA_HOME|XDG_CONFIG_HOME|XDG_STATE_HOME|XDG_CACHE_HOME|OPENCODE_.*|OPENROUTER_.*)$/i.test(key))
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([path.resolve(executablePath), relevant]);
}

export function createOpenCodeProvider({ spawnImpl = spawn, fetchImpl = fetch, readFileImpl = readFile, startupTimeoutMs = 15000 } = {}) {
  const servers = new Map();
  let closed = false;

  async function startServer(key, executablePath, env) {
    if (process.versions.electron && path.resolve(executablePath || '') === path.resolve(process.execPath)) {
      throw new Error('Choose the OpenCode CLI executable, not the Convoke application.');
    }
    if (!executablePath) throw new Error('OpenCode executable path is required. Check Settings.');
    const command = agentCommand(executablePath, ['serve', '--hostname', '127.0.0.1', '--port', '0']);
    const childEnv = sanitizeEnv(env);
    const child = spawnImpl(command.file, command.args, {
      cwd: os.tmpdir(),
      env: childEnv,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: command.windowsVerbatimArguments,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '', resolved = false, exitResolve;
    const exited = new Promise(resolve => { exitResolve = resolve; });
    const stopChild = () => {
      if (child.pid > 0) killProcessTree(child);
      else child.kill?.();
    };
    const entry = { child, url: null, password: null, headers: {}, alive: true, exited, close: async () => {
      if (!entry.alive) { await exited; return; }
      entry.alive = false;
      stopChild();
      await exited;
    } };
    const removeIfCurrent = () => {
      entry.alive = false;
      if (servers.get(key) === pending) servers.delete(key);
    };
    const pending = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        removeIfCurrent();
        stopChild();
        reject(new Error('OpenCode server did not start in time. Update OpenCode 2 CLI and retry.'));
      }, startupTimeoutMs);
      const check = chunk => {
        output = (output + chunk.toString('utf8')).slice(-8000);
        if (resolved) return;
        const { url, password } = parseStartupInfo(output);
        if (url && password) {
          resolved = true;
          clearTimeout(timer);
          entry.url = url;
          entry.password = password;
          entry.headers = { Authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') };
          resolve(entry);
        }
      };
      child.stdout?.on('data', check);
      child.stderr?.on('data', check);
      child.once('error', error => {
        removeIfCurrent();
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          reject(new Error(`Could not start OpenCode server: ${error.message}`));
        }
      });
      child.once('close', code => {
        removeIfCurrent();
        exitResolve();
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          reject(new Error(`OpenCode server exited before becoming ready (${code ?? 'unknown'}). Update OpenCode 2 CLI and check its sign-in.`));
        }
      });
    });
    servers.set(key, pending);
    pending.catch(() => {});
    return pending;
  }

  async function ensureServer(runtime, env) {
    if (closed) throw new Error('OpenCode provider is closed.');
    const key = serverPoolKey(runtime.executablePath || '', env);
    const existing = servers.get(key);
    if (existing) {
      try {
        const server = await existing;
        if (server.alive) return server;
      } catch { /* Start a fresh instance below. */ }
      if (servers.get(key) === existing) servers.delete(key);
    }
    return startServer(key, runtime.executablePath, env);
  }

  async function requestJson(server, method, endpoint, { body, signal, env } = {}) {
    const headers = { ...server.headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
    const response = await fetchImpl(server.url + endpoint, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal,
    });
    if (response.status === 204) return null;
    const text = await response.text();
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { /* Non-JSON error body. */ }
    }
    if (!response.ok) {
      const raw = parsed?.message || parsed?.error?.message || parsed?.error || text || `HTTP ${response.status}`;
      const clean = redactText(raw, envSecrets(env, [server.password])).slice(0, 500);
      const error = new Error(clean || `OpenCode request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return parsed;
  }

  return {
    async listModels(options) {
      const server = await ensureServer(options.runtime, options.env);
      const providerId = openCodeProviderId(options.runtime.id);
      const response = await requestJson(server, 'GET', '/api/model', { signal: options.signal, env: options.env });
      const items = Array.isArray(response?.data) ? response.data : [];
      return items
        .filter(model => model?.providerID === providerId && model.enabled !== false && typeof model.id === 'string' && model.id)
        .map(model => ({
          id: `${providerId}/${model.id}`,
          label: String(model.name || model.id).slice(0, 120),
          ...(Number.isFinite(model.limit?.context) ? { contextWindow: model.limit.context } : {}),
        }));
    },

    async sendTurn(options) {
      const tracker = createActivityTracker(options.runtime.id, { root: options.project?.path });
      options.onActivity?.(tracker.state);
      const modelRef = openCodeModelRef(options.runtime.id, options.runtime.model);
      const requestedModelId = openCodeModel(options.runtime.id, options.runtime.model);
      const permissions = openCodePermissions({ project: options.project, webSearch: Boolean(options.runtime.webSearch) });
      const deadline = options.timeoutMs || (options.project ? 20 * 60000 : 180000);
      const files = await readImageFiles(options.images, readFileImpl);
      const server = await ensureServer(options.runtime, options.env);

      let sessionId = options.sessionId || null;
      let createdSessionId = null;
      let sseController = null;
      let timer = null;
      let aborted = false;
      let timedOut = false;
      let interruptSent = false;
      let onAbort = null;
      const pendingApprovals = new Set();

      const interruptSession = () => {
        if (!sessionId || interruptSent || !server.alive) return;
        interruptSent = true;
        void requestJson(server, 'POST', `/api/session/${encodeURIComponent(sessionId)}/interrupt`, { env: options.env }).catch(() => {});
      };

      try {
        if (options.signal?.aborted) throw new Error('Stopped');
        if (sessionId) {
          try {
            await requestJson(server, 'GET', `/api/session/${encodeURIComponent(sessionId)}`, { signal: options.signal, env: options.env });
          } catch (error) {
            if (options.signal?.aborted) throw new Error('Stopped');
            throw new Error('OpenCode did not resume the expected session. Reset agent memory to start again.');
          }
          await requestJson(server, 'POST', `/api/session/${encodeURIComponent(sessionId)}/model`, { body: { model: modelRef }, signal: options.signal, env: options.env });
        } else {
          const created = await requestJson(server, 'POST', '/api/session', {
            body: {
              title: options.project ? `Convoke · ${path.basename(options.cwd)}` : 'Convoke chat',
              agent: 'build',
              model: modelRef,
              location: { directory: options.cwd },
              permissions,
            },
            signal: options.signal,
            env: options.env,
          });
          sessionId = created?.data?.id || null;
          if (!sessionId) throw new Error('OpenCode did not create a session.');
          createdSessionId = sessionId;
        }

        let promptText = options.prompt;
        if (options.systemPrompt) {
          try {
            await requestJson(server, 'PUT', `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/convoke`, {
              body: { value: options.systemPrompt },
              signal: options.signal,
              env: options.env,
            });
          } catch {
            if (!options.sessionId) promptText = `${options.systemPrompt}\n\n${options.prompt}`;
          }
        }

        sseController = new AbortController();
        const triggerAbort = () => {
          aborted = true;
          interruptSession();
          sseController.abort();
        };
        onAbort = triggerAbort;
        options.signal?.addEventListener('abort', onAbort, { once: true });
        if (options.signal?.aborted) triggerAbort();

        timer = setTimeout(() => {
          timedOut = true;
          interruptSession();
          sseController.abort();
        }, deadline);

        const params = new URLSearchParams();
        for (const type of TURN_EVENT_TYPES) params.append('types', type);
        const eventResponse = await fetchImpl(`${server.url}/api/event?${params.toString()}`, {
          headers: { ...server.headers, Accept: 'text/event-stream' },
          signal: sseController.signal,
        });
        if (!eventResponse.ok || !eventResponse.body) {
          throw new Error(`Could not subscribe to OpenCode events (HTTP ${eventResponse.status}).`);
        }

        const stream = parseSseStream(eventResponse.body);
        const firstEvent = await stream.next();
        if (firstEvent.done) throw new Error('OpenCode event stream closed before starting the turn.');

        let reportedModel = requestedModelId;
        options.onMetadata?.({ model: reportedModel });

        let usage = null;
        let costSum = 0;
        let hasCost = false;
        let allCostsFinite = true;
        let context = null;
        let stepError = null;
        let executionDone = false;
        let executionError = null;

        // Track text parts per assistantMessageID so the final reply comes from the last text-bearing step.
        const messageTexts = new Map();
        const messageOrder = [];
        const setPartText = (messageId, ordinal, text, append = false) => {
          if (!messageId) return;
          let parts = messageTexts.get(messageId);
          if (!parts) {
            parts = new Map();
            messageTexts.set(messageId, parts);
            messageOrder.push(messageId);
          }
          parts.set(ordinal ?? 0, append ? (parts.get(ordinal ?? 0) || '') + text : text);
        };

        const handlePermission = data => {
          const task = (async () => {
            let decision = 'reject';
            let message = 'This action is not allowed in the current Convoke mode.';
            if (canApproveOpenCodeAction(data.action, { project: options.project }) && options.onApproval) {
              const { title, detail } = openCodePermissionPrompt(data);
              const allowed = await approveProjectAction(options.onApproval, title, detail).catch(() => false);
              decision = allowed ? 'once' : 'reject';
              message = allowed ? null : 'This action was not approved.';
            }
            await requestJson(server, 'POST', `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(data.id)}/reply`, {
              body: { decision, ...(decision === 'reject' && message ? { message } : {}) },
              env: options.env,
            }).catch(() => {});
          })();
          pendingApprovals.add(task);
          task.finally(() => pendingApprovals.delete(task));
        };

        const handleEvent = event => {
          if (!event || typeof event !== 'object') return;
          if (event.type === 'form.created') {
            const form = event.data?.form;
            if (form?.sessionID === sessionId && form.id) {
              void requestJson(server, 'DELETE', `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(form.id)}?message=${encodeURIComponent('Interactive forms are not available in Convoke.')}`, { env: options.env }).catch(() => {});
            }
            return;
          }
          const data = event.data;
          if (!data || data.sessionID !== sessionId) return;

          if (event.type === 'permission.asked') {
            handlePermission(data);
            return;
          }
          if (event.type === 'session.step.started') {
            const nextModel = formatOpenCodeModelId(data.model);
            if (nextModel) {
              reportedModel = nextModel;
              options.onMetadata?.({ model: reportedModel });
            }
            return;
          }
          if (event.type === 'session.text.delta' && typeof data.delta === 'string') {
            setPartText(data.assistantMessageID, data.ordinal, data.delta, true);
          } else if (event.type === 'session.text.ended' && typeof data.text === 'string') {
            setPartText(data.assistantMessageID, data.ordinal, data.text, false);
          } else if (event.type === 'session.step.ended') {
            if (data.tokens && typeof data.tokens === 'object') {
              usage ||= { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
              const input = Number.isFinite(data.tokens.input) ? data.tokens.input : 0;
              const output = Number.isFinite(data.tokens.output) ? data.tokens.output : 0;
              const reasoning = Number.isFinite(data.tokens.reasoning) ? data.tokens.reasoning : 0;
              const cacheRead = Number.isFinite(data.tokens.cache?.read) ? data.tokens.cache.read : 0;
              const cacheWrite = Number.isFinite(data.tokens.cache?.write) ? data.tokens.cache.write : 0;
              usage.input_tokens += input;
              usage.output_tokens += output;
              usage.reasoning_tokens += reasoning;
              usage.cache_read_input_tokens += cacheRead;
              usage.cache_creation_input_tokens += cacheWrite;
              const used = input + output + cacheRead + cacheWrite;
              if (used > 0) context = { used, size: null };
            }
            if (Number.isFinite(data.cost)) {
              hasCost = true;
              costSum += data.cost;
            } else if (data.cost !== undefined) {
              allCostsFinite = false;
            }
          } else if (event.type === 'session.step.failed') {
            stepError = data.error?.message || stepError;
          } else if (event.type === 'session.execution.succeeded') {
            executionDone = true;
            return;
          } else if (event.type === 'session.execution.failed') {
            executionError = new Error(redactText(data.error?.message || stepError || 'OpenCode request failed.', envSecrets(options.env, [server.password])).slice(0, 500));
            return;
          } else if (event.type === 'session.execution.interrupted') {
            executionError = new Error(aborted ? 'Stopped' : 'OpenCode turn was interrupted.');
            return;
          }

          if (tracker.push(event)) options.onActivity?.(tracker.state);
        };

        // Process the first event in case it was already a session event, then submit the prompt.
        handleEvent(firstEvent.value);

        await requestJson(server, 'POST', `/api/session/${encodeURIComponent(sessionId)}/prompt`, {
          body: { text: promptText, ...(files.length ? { files } : {}) },
          signal: sseController.signal,
          env: options.env,
        });

        while (!executionDone && !executionError) {
          const next = await stream.next();
          if (next.done) break;
          handleEvent(next.value);
        }

        if (pendingApprovals.size) await Promise.allSettled([...pendingApprovals]);

        if (timedOut) {
          const minutes = Math.max(1, Math.round(deadline / 60000));
          throw new Error(`OpenCode timed out after ${minutes} minute${minutes === 1 ? '' : 's'}. ${options.project ? 'Check the folder for partial changes, then try a smaller request.' : 'Check its sign-in and try again.'}`);
        }
        if (aborted || options.signal?.aborted) throw new Error('Stopped');
        if (executionError) throw executionError;
        if (!executionDone) throw new Error('OpenCode event stream ended before the reply completed.');

        let content = '';
        for (let index = messageOrder.length - 1; index >= 0; index -= 1) {
          const parts = messageTexts.get(messageOrder[index]);
          const combined = [...parts.entries()].sort(([a], [b]) => a - b).map(([, text]) => text).join('');
          if (combined.trim()) { content = combined; break; }
        }
        if (!content.trim()) throw new Error('OpenCode returned no readable answer. Check the CLI version and provider sign-in.');

        return {
          content,
          model: reportedModel || requestedModelId,
          usage,
          costUsd: hasCost && allCostsFinite ? costSum : null,
          ...(context ? { context } : {}),
          sessionId,
          activity: finalizeActivity(tracker.state),
        };
      } catch (error) {
        if (timedOut) {
          const minutes = Math.max(1, Math.round(deadline / 60000));
          const timeoutError = new Error(`OpenCode timed out after ${minutes} minute${minutes === 1 ? '' : 's'}. ${options.project ? 'Check the folder for partial changes, then try a smaller request.' : 'Check its sign-in and try again.'}`);
          timeoutError.activity = finalizeActivity(tracker.state);
          throw timeoutError;
        }
        if (aborted || options.signal?.aborted) {
          const cancelError = new Error('Stopped');
          cancelError.activity = finalizeActivity(tracker.state);
          throw cancelError;
        }
        const safe = new Error(redactText(error?.message || 'OpenCode request failed.', envSecrets(options.env, [server.password])).slice(0, 700));
        safe.activity = finalizeActivity(tracker.state);
        throw safe;
      } finally {
        clearTimeout(timer);
        if (onAbort) options.signal?.removeEventListener('abort', onAbort);
        sseController?.abort();
        if (!options.persistent && createdSessionId && server.alive) {
          void requestJson(server, 'DELETE', `/api/session/${encodeURIComponent(createdSessionId)}`, { env: options.env }).catch(() => {});
        }
      }
    },

    async close() {
      closed = true;
      const running = [...servers.values()];
      servers.clear();
      await Promise.allSettled(running.map(async pending => {
        const server = await pending.catch(() => null);
        await server?.close();
      }));
    },
  };
}
