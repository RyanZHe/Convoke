#!/usr/bin/env node
// Stdio MCP bridge for the Convoke Agent Room (see agent-room.js).
//
// Desktop AI apps (the ChatGPT app, the Claude app, Grok Bot) start this script as a local MCP server.
// It forwards each JSON-RPC message from stdin to Convoke's /mcp/room endpoint and writes the answers
// to stdout. Convoke picks a new port each time it starts, so the bridge reads the current address
// from CONVOKE_ROOM_FILE on every request. CONVOKE_ROOM_TOKEN identifies this app in the room.
// Uses only Node built-ins, so it also runs as `Convoke.exe` with ELECTRON_RUN_AS_NODE=1.

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const roomFile = process.env.CONVOKE_ROOM_FILE;
const token = process.env.CONVOKE_ROOM_TOKEN;

const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const fail = (id, text) => { if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message: text } }); };

function endpoint() {
  const { url } = JSON.parse(readFileSync(roomFile, 'utf8'));
  const parsed = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new Error('Convoke room address is not on this computer.');
  return new URL('/mcp/room', parsed).href;
}

async function forward(message) {
  let url;
  try { url = endpoint(); }
  catch { return fail(message.id, 'Convoke is not running. Open Convoke, then try again.'); }
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
      body: JSON.stringify(message),
    });
  } catch {
    return fail(message.id, 'Could not reach Convoke. Open Convoke, then try again.');
  }
  if (response.status === 202) return;
  const type = response.headers.get('content-type') || '';
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    return fail(message.id, body.error || `Convoke answered ${response.status}.`);
  }
  if (!/text\/event-stream/i.test(type)) return write(await response.json());
  // Server-sent events: forward each `data:` payload, ignore keepalive comments.
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (data) write(JSON.parse(data));
    }
  }
}

if (!roomFile || !token) {
  process.stderr.write('Set CONVOKE_ROOM_FILE and CONVOKE_ROOM_TOKEN. Copy the setup from the Space in Convoke.\n');
  process.exit(2);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); }
  catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  // Requests run concurrently, so a long room_wait does not hold up other calls.
  forward(message).catch(error => fail(message?.id, String(error.message || error)));
});
// The app closes stdin to stop the server; a pending room_wait is abandoned.
lines.on('close', () => process.exit(0));
