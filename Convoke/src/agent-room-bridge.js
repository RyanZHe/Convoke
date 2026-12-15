#!/usr/bin/env node
// Stdio MCP bridge for the Convoke Agent Room (see agent-room.js).
//
// Desktop AI apps (the ChatGPT app, the Claude app, or any app that runs local MCP servers) start
// this script as a local MCP server. It forwards each JSON-RPC message from stdin to Convoke's
// /mcp/room endpoint and writes the answers to stdout. CONVOKE_ROOM_FILE says where Convoke writes
// its current address; CONVOKE_ROOM_TOKEN identifies this app in the room.

import { createInterface } from 'node:readline';
import { postRoom } from './agent-room-client.js';

const roomFile = process.env.CONVOKE_ROOM_FILE;
const token = process.env.CONVOKE_ROOM_TOKEN;

const write = message => process.stdout.write(JSON.stringify(message) + '\n');
function listTools(message) {
  // The bridge combines two ordinary server calls so only the wait is retried.
  const send = message.result?.tools?.find(tool => tool.name === 'room_send');
  if (send) send.inputSchema.properties.listen_seconds = {
    type: 'integer', minimum: 0, maximum: 600,
    description: 'Automatically listen after posting. Use 0 for indefinite or 5 to 600 seconds for a timed wait. Omit to post only.',
  };
  write(message);
}
const fail = (id, text) => { if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message: text } }); };

if (!roomFile || !token) {
  process.stderr.write('Set CONVOKE_ROOM_FILE and CONVOKE_ROOM_TOKEN. Copy the setup from the Space in Convoke.\n');
  process.exit(2);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const waits = new Map();
lines.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); }
  catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  // A client timeout must release the wait. Otherwise it still shows as listening and
  // can consume the next message on behalf of a chat that is no longer there.
  if (message?.method === 'notifications/cancelled') {
    waits.get(message.params?.requestId)?.abort();
    return;
  }
  const waiting = message?.method === 'tools/call' && (message.params?.name === 'room_wait' ||
    (message.params?.name === 'room_send' && message.params.arguments?.listen_seconds !== undefined));
  const controller = waiting ? new AbortController() : null;
  if (controller) waits.set(message.id, controller);
  postRoom({ roomFile, token, client: 'mcp', message, onMessage: message?.method === 'tools/list' ? listTools : write, signal: controller?.signal })
    .catch(error => { if (!controller?.signal.aborted) fail(message?.id, String(error.message || error)); })
    .finally(() => { if (controller && waits.get(message.id) === controller) waits.delete(message.id); });
});
// The app closes stdin to stop the server; a pending room_wait is abandoned.
lines.on('close', () => process.exit(0));
