// Client side of the Convoke Agent Network, shared by the stdio bridge and the `network` command.
// Uses only Node built-ins, so it also runs as Convoke.exe with ELECTRON_RUN_AS_NODE=1.

import { setTimeout as delay } from 'node:timers/promises';
import { readNetworkDiscovery } from './agent-network-discovery.js';

export class NetworkUnavailable extends Error {}
export class NetworkAuthError extends Error {}
export class NetworkRequestError extends Error {}
class Interrupted extends NetworkUnavailable {}

export function networkEndpoint(discoveryFile) {
  let info;
  try {
    info = readNetworkDiscovery(discoveryFile);
  } catch (error) {
    throw new Interrupted(error.message);
  }
  return new URL('/mcp/network', info.url).href;
}

function isWrite(message) {
  return message?.method === 'tools/call' && ['message_send', 'message_reply'].includes(message.params?.name);
}

function interruptedText(message) {
  if (isWrite(message)) return 'Convoke connection interrupted. The message may be saved; check history or retry with the same client_message_id.';
  if (message?.method === 'tools/call' && message.params?.name === 'inbox_ack') {
    return 'Convoke connection interrupted. The acknowledgement may be saved; check the inbox before retrying.';
  }
  return 'Could not reach Convoke. Open Convoke, then try again.';
}

async function postOnce({ discoveryFile, token, client, message, onMessage, fetchImpl = fetch, signal }) {
  const url = networkEndpoint(discoveryFile);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        ...(client && { 'X-Convoke-Client': client }),
      },
      body: JSON.stringify(message),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Interrupted(interruptedText(message));
  }
  if (response.status === 202) return;
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail = typeof body.error === 'string' ? body.error : body.error?.message || body.message;
    if (response.status === 401) throw new NetworkAuthError(detail || 'Agent Network authorization required.');
    if ([502, 503, 504].includes(response.status)) throw new Interrupted(interruptedText(message));
    throw new NetworkRequestError(detail || `Convoke answered ${response.status}.`);
  }
  if (!/text\/event-stream/i.test(response.headers.get('content-type') || '')) {
    let parsed;
    try {
      parsed = await response.json();
    } catch {
      if (signal?.aborted) throw new Error('Canceled.');
      throw new Interrupted(interruptedText(message));
    }
    onMessage(parsed);
    return;
  }
  let answered = false;
  let buffer = '';
  const decoder = new TextDecoder();
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data) {
          onMessage(JSON.parse(data));
          answered = true;
        }
      }
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Interrupted(interruptedText(message));
  }
  if (!answered) {
    if (signal?.aborted) throw new Error('Canceled.');
    throw new Interrupted(interruptedText(message));
  }
}

async function waitForNetwork(options) {
  const { message, signal } = options;
  const args = message.params?.arguments || {};
  const indefinite = args.indefinite === true;
  const requested = Number.isInteger(args.timeout_seconds) ? Math.min(600, Math.max(5, args.timeout_seconds)) : 45;
  const deadline = indefinite ? Infinity : Date.now() + requested * 1000;
  let pause = 500;
  let reconnecting = false;
  for (;;) {
    signal?.throwIfAborted();
    const remaining = indefinite ? null : Math.floor((deadline - Date.now()) / 1000);
    if (reconnecting && !indefinite && remaining < 5) {
      throw new NetworkUnavailable('Convoke is still offline. Start another wait to reconnect.');
    }
    const nextMessage = reconnecting && !indefinite
      ? { ...message, params: { ...message.params, arguments: { ...args, timeout_seconds: remaining } } }
      : message;
    let answer;
    try {
      await postOnce({ ...options, message: nextMessage, onMessage: value => { answer = value; } });
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof Interrupted)) throw error;
    }
    signal?.throwIfAborted();
    if (answer && answer.result?._meta?.reconnect !== true) return answer;
    if (answer && answer.error) return answer;
    reconnecting = true;
    const waitMs = indefinite ? pause : Math.max(0, deadline - Date.now() - 5000);
    if (!indefinite && waitMs === 0) throw new NetworkUnavailable('Convoke is still offline. Start another wait to reconnect.');
    await delay(Math.min(pause, waitMs), undefined, { signal });
    pause = Math.min(10_000, pause * 2);
  }
}

export async function postNetwork(options) {
  const { message, onMessage } = options;
  if (message?.method === 'tools/call' && message.params?.name === 'inbox_wait' && message.id !== undefined && message.id !== null) {
    return onMessage(await waitForNetwork(options));
  }
  return postOnce(options);
}
