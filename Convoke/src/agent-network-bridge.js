#!/usr/bin/env node
// Stdio MCP bridge for Convoke Agent Network (see agent-network-service.js / agent-network-mcp.js).
// AI apps start this script as a local MCP server. It forwards each JSON-RPC message from stdin to
// Convoke's /mcp/network endpoint and writes the answers to stdout. CONVOKE_NETWORK_FILE is the
// loopback discovery file; CONVOKE_NETWORK_TOKEN is this agent identity's network credential.

import { createInterface } from 'node:readline';
import { postNetwork } from './agent-network-client.js';

const networkFile = process.env.CONVOKE_NETWORK_FILE;
const token = process.env.CONVOKE_NETWORK_TOKEN;

const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const fail = (id, text) => {
  if (id !== undefined && id !== null) {
    write({ jsonrpc: '2.0', id, error: { code: -32000, message: String(text || 'Agent Network unavailable.').slice(0, 500) } });
  }
};

if (!networkFile || !token) {
  process.stderr.write('Set CONVOKE_NETWORK_FILE and CONVOKE_NETWORK_TOKEN. Copy the setup from Agent Network in Convoke.\n');
  process.exit(2);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const waits = new Map();
lines.on('line', line => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  if (message?.method === 'notifications/cancelled') {
    waits.get(message.params?.requestId)?.abort();
    return;
  }
  const waiting = message?.method === 'tools/call' && message.params?.name === 'inbox_wait';
  const controller = waiting ? new AbortController() : null;
  if (controller && message.id !== undefined) waits.set(message.id, controller);
  postNetwork({
    discoveryFile: networkFile, token, client: 'mcp', message, onMessage: write, signal: controller?.signal,
  }).catch(error => {
    if (!controller?.signal.aborted) fail(message?.id, error.message || error);
  }).finally(() => {
    if (controller && waits.get(message.id) === controller) waits.delete(message.id);
  });
});
lines.on('close', () => {
  for (const controller of waits.values()) controller.abort();
  process.exit(0);
});
