// Client side of the Convoke Agent Room, shared by the stdio MCP bridge and the `room` command.
// Uses only Node built-ins, so it also runs as Convoke.exe with ELECTRON_RUN_AS_NODE=1.
//
// Convoke picks a new port each time it starts, so the address is read from the discovery file
// (agent-room.json beside state.json) on every call. The token identifies the app in the room.

import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export class RoomUnavailable extends Error {}
class Interrupted extends RoomUnavailable {}

export function roomEndpoint(roomFile) {
  let url;
  try { ({ url } = JSON.parse(readFileSync(roomFile, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Interrupted('Convoke is not running. Open Convoke, then try again.');
    throw new RoomUnavailable('Could not read the Convoke room address.');
  }
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new RoomUnavailable('Convoke room address is not on this computer.');
  return new URL('/mcp/room', parsed).href;
}

// Sends one JSON-RPC message (or batch) and calls onMessage for each answer. Long room_wait calls
// stream as server-sent events, so the response starts at once and keepalives hold it open.
async function postOnce({ roomFile, token, client, message, onMessage, fetchImpl = fetch, signal }) {
  const url = roomEndpoint(roomFile);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(client && { 'X-Convoke-Client': client }) },
      body: JSON.stringify(message),
    });
  } catch {
    throw new Interrupted('Could not reach Convoke. Open Convoke, then try again.');
  }
  if (response.status === 202) return;
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const ErrorType = [502, 503, 504].includes(response.status) ? Interrupted : RoomUnavailable;
    throw new ErrorType(body.error || `Convoke answered ${response.status}.`);
  }
  if (!/text\/event-stream/i.test(response.headers.get('content-type') || '')) return onMessage(await response.json());
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (data) onMessage(JSON.parse(data));
    }
  }
}

// Waits can move to a new port after a runtime restart. Retry only the read side,
// and preserve the original deadline for clients with a per-tool time limit.
async function waitForRoom(options) {
  const { message, signal } = options;
  const waitId = randomUUID();
  const args = message.params.arguments || {};
  const seconds = Number.isInteger(args.timeout_seconds) ? Math.min(600, Math.max(5, args.timeout_seconds)) : 45;
  const deadline = args.indefinite === true ? Infinity : Date.now() + seconds * 1000;
  let pause = 500;
  let reconnecting = false;
  for (;;) {
    signal?.throwIfAborted();
    const remaining = Math.floor((deadline - Date.now()) / 1000);
    if (reconnecting && remaining < 5) throw new RoomUnavailable('Convoke is still offline. Start another wait to reconnect.');
    const params = {
      ...message.params,
      _meta: { ...message.params._meta, 'convoke/waitId': waitId, 'convoke/reconnecting': reconnecting },
      arguments: reconnecting && Number.isFinite(deadline) ? { ...args, timeout_seconds: remaining } : args,
    };
    let answer;
    try {
      await postOnce({ ...options, message: { ...message, params }, onMessage: value => { answer = value; } });
    } catch (error) {
      signal?.throwIfAborted();
      // Undici reports a dropped response stream as a TypeError with a socket cause.
      if (!answer && !(error instanceof Interrupted) && !['UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT'].includes(error.cause?.code)) throw error;
    }
    signal?.throwIfAborted();
    if (answer && answer.result?._meta?.reconnect !== true) return answer;
    reconnecting = true;
    await delay(Math.min(pause, Math.max(0, deadline - Date.now() - 5000)), undefined, { signal });
    pause = Math.min(10000, pause * 2);
  }
}

export async function postRoom(options) {
  const { message, onMessage } = options;
  if (message?.method !== 'tools/call' || message.id == null) return postOnce(options);
  if (message.params?.name === 'room_wait') return onMessage(await waitForRoom(options));
  const listen = message.params?.arguments?.listen_seconds;
  if (message.params?.name !== 'room_send' || listen === undefined) return postOnce(options);
  if (listen !== 0 && (!Number.isInteger(listen) || listen < 5 || listen > 600)) {
    throw new RoomUnavailable('Use 0 to listen indefinitely or choose 5 to 600 seconds.');
  }

  // Send exactly once. After confirmation, automatic recovery can only issue room_wait.
  let sent;
  const spaceArg = message.params.arguments.space !== undefined ? { space: message.params.arguments.space } : {};
  const params = { ...message.params, arguments: { text: message.params.arguments.text, ...spaceArg } };
  await postOnce({ ...options, message: { ...message, params }, onMessage: value => { sent = value; } });
  if (!sent) throw new RoomUnavailable('Post status unknown. Read the room before sending again.');
  if (!sent.result || sent.result.isError) return onMessage(sent);
  const wait = { name: 'room_wait', arguments: { ...(listen ? { timeout_seconds: listen } : { indefinite: true }), ...spaceArg } };
  let next;
  try {
    next = await waitForRoom({ ...options, message: { ...message, params: wait } });
  } catch (error) {
    options.signal?.throwIfAborted();
    throw new RoomUnavailable(`Posted successfully. Do not resend. ${error.message}`);
  }
  if (next.result) next.result.content.unshift({ type: 'text', text: 'Posted successfully.' });
  return onMessage(next);
}
