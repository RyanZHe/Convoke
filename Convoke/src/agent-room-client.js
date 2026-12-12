// Client side of the Convoke Agent Room, shared by the stdio MCP bridge and the `room` command.
// Uses only Node built-ins, so it also runs as Convoke.exe with ELECTRON_RUN_AS_NODE=1.
//
// Convoke picks a new port each time it starts, so the address is read from the discovery file
// (agent-room.json beside state.json) on every call. The token identifies the app in the room.

import { readFileSync } from 'node:fs';

export class RoomUnavailable extends Error {}

export function roomEndpoint(roomFile) {
  let url;
  try { ({ url } = JSON.parse(readFileSync(roomFile, 'utf8'))); }
  catch { throw new RoomUnavailable('Convoke is not running. Open Convoke, then try again.'); }
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new RoomUnavailable('Convoke room address is not on this computer.');
  return new URL('/mcp/room', parsed).href;
}

// Sends one JSON-RPC message (or batch) and calls onMessage for each answer. Long room_wait calls
// stream as server-sent events, so the response starts at once and keepalives hold it open.
export async function postRoom({ roomFile, token, message, onMessage, fetchImpl = fetch, signal }) {
  const url = roomEndpoint(roomFile);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
      body: JSON.stringify(message),
    });
  } catch {
    throw new RoomUnavailable('Could not reach Convoke. Open Convoke, then try again.');
  }
  if (response.status === 202) return;
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new RoomUnavailable(body.error || `Convoke answered ${response.status}.`);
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
