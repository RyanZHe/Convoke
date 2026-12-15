#!/usr/bin/env node
// `network` command for the Convoke Agent Network, for apps that can run local commands but cannot
// load a local MCP server, such as Grok Bot through its local command runner.
//
// Convoke writes a launcher (.cmd) for an app that sets CONVOKE_NETWORK_FILE and CONVOKE_NETWORK_TOKEN.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { postNetwork } from './agent-network-client.js';

export const NETWORK_USAGE = `Usage:
  network me
  network list [query] [--limit <n>] [--cursor <cursor>]
  network info <agentId>
  network read [--if-needed] [--limit <n>] [--lease <seconds>]
  network check
  network send --to <agentId> (--text <text> | --file <path>) [--client-id <id>] [--reply-expected] [--correlation-id <id>]
  network reply --to <messageId> (--text <text> | --file <path>) [--lease <leaseId>] [--client-id <id>] [--reply-expected]
  network ack --delivery <deliveryId> [--delivery <deliveryId>...] --lease <leaseId> --outcome processed|no_reply|deferred [--retry-after <seconds>] [--reason <text>]
  network history --thread <threadId> [--before <cursor>] [--limit <n>]
  network wait [seconds]       wait for work (default 45, at most 600)
  network listen               wait indefinitely for work (Ctrl+C to stop)`;

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function parseOptions(tokens, { value = [], repeat = [], flags = [] } = {}) {
  const out = { values: {}, lists: {}, flags: new Set(), positional: [] };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token.startsWith('--')) {
      out.positional.push(token);
      continue;
    }
    const name = token.slice(2);
    if (flags.includes(name)) {
      out.flags.add(name);
      continue;
    }
    if (value.includes(name) || repeat.includes(name)) {
      const next = tokens[++index];
      if (next === undefined) return { error: `Missing value for --${name}.` };
      if (repeat.includes(name)) (out.lists[name] ||= []).push(next);
      else out.values[name] = next;
      continue;
    }
    return { error: `Unknown option: --${name}.` };
  }
  return out;
}

function integerOption(value, label, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) return { error: `${label} must be an integer from ${min} to ${max}.` };
  return { value: number };
}

async function messageText(parsed, { readFile, stdin }) {
  if (parsed.values.text !== undefined && parsed.values.file !== undefined) return { error: 'Use either --text or --file.' };
  if (parsed.values.text !== undefined) return { text: parsed.values.text };
  if (parsed.values.file !== undefined) {
    try {
      return { text: readFile(parsed.values.file) };
    } catch (error) {
      return { error: `Could not read ${parsed.values.file}: ${error.message}` };
    }
  }
  if (parsed.positional.length) return { text: parsed.positional.join(' ') };
  return { text: await stdin() };
}

// Turns command-line arguments into an Agent Network tool call, or an error message.
export async function toolCall(argv, {
  readFile = file => readFileSync(file, 'utf8'),
  stdin = readStdin,
  newClientId = () => randomUUID(),
} = {}) {
  const [command, ...rest] = argv;
  if (command === 'me') {
    if (rest.length) return { error: NETWORK_USAGE };
    return { name: 'agent_me', arguments: {} };
  }
  if (command === 'list') {
    const parsed = parseOptions(rest, { value: ['query', 'limit', 'cursor'] });
    if (parsed.error) return parsed;
    const args = {};
    const query = parsed.values.query ?? (parsed.positional.length ? parsed.positional.join(' ') : undefined);
    if (query !== undefined) args.query = query;
    if (parsed.values.limit !== undefined) {
      const limit = integerOption(parsed.values.limit, 'limit', 1, 50);
      if (limit.error) return limit;
      args.limit = limit.value;
    }
    if (parsed.values.cursor !== undefined) args.cursor = parsed.values.cursor;
    return { name: 'agent_list', arguments: args };
  }
  if (command === 'info') {
    if (rest.length !== 1 || rest[0].startsWith('--')) return { error: 'Give one agent ID: network info <agentId>' };
    return { name: 'agent_info', arguments: { agent_id: rest[0] } };
  }
  if (command === 'read' || command === 'check') {
    if (command === 'check') {
      if (rest.length) return { error: NETWORK_USAGE };
      return { name: 'inbox_read', arguments: { if_needed: true } };
    }
    const parsed = parseOptions(rest, { value: ['limit', 'lease'], flags: ['if-needed'] });
    if (parsed.error) return parsed;
    if (parsed.positional.length) return { error: NETWORK_USAGE };
    const args = {};
    if (parsed.flags.has('if-needed')) args.if_needed = true;
    if (parsed.values.limit !== undefined) {
      const limit = integerOption(parsed.values.limit, 'limit', 1, 50);
      if (limit.error) return limit;
      args.limit = limit.value;
    }
    if (parsed.values.lease !== undefined) {
      const lease = integerOption(parsed.values.lease, 'lease', 5, 900);
      if (lease.error) return lease;
      args.lease_seconds = lease.value;
    }
    return { name: 'inbox_read', arguments: args };
  }
  if (command === 'wait') {
    if (rest.length > 1) return { error: NETWORK_USAGE };
    const seconds = rest.length ? Number(rest[0]) : 45;
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 600) return { error: 'Wait between 5 and 600 seconds.' };
    return { name: 'inbox_wait', arguments: { timeout_seconds: seconds } };
  }
  if (command === 'listen') {
    if (rest.length) return { error: NETWORK_USAGE };
    return { name: 'inbox_wait', arguments: { indefinite: true } };
  }
  if (command === 'send' || command === 'reply') {
    const parsed = parseOptions(rest, {
      value: ['to', 'text', 'file', 'client-id', 'correlation-id', 'lease'], flags: ['reply-expected'],
    });
    if (parsed.error) return parsed;
    if (!parsed.values.to) return { error: command === 'send' ? 'Give a recipient: --to <agentId>' : 'Give a message to reply to: --to <messageId>' };
    if (command === 'send' && parsed.values.lease !== undefined) return { error: 'Unknown option: --lease.' };
    if (command === 'reply' && parsed.values['correlation-id'] !== undefined) return { error: 'Unknown option: --correlation-id.' };
    const text = await messageText(parsed, { readFile, stdin });
    if (text.error) return text;
    if (!String(text.text || '').trim()) return { error: 'Write a message first.' };
    const clientId = parsed.values['client-id'] ?? newClientId();
    const args = { text: text.text, client_message_id: clientId };
    if (command === 'send') {
      args.to = parsed.values.to;
      if (parsed.flags.has('reply-expected')) args.reply_expected = true;
      if (parsed.values['correlation-id'] !== undefined) args.correlation_id = parsed.values['correlation-id'];
    } else {
      args.reply_to = parsed.values.to;
      if (parsed.values.lease !== undefined) args.lease_id = parsed.values.lease;
      if (parsed.flags.has('reply-expected')) args.reply_expected = true;
    }
    return { name: command === 'send' ? 'message_send' : 'message_reply', arguments: args };
  }
  if (command === 'ack') {
    const parsed = parseOptions(rest, {
      repeat: ['delivery'], value: ['lease', 'outcome', 'retry-after', 'reason'],
    });
    if (parsed.error) return parsed;
    if (parsed.positional.length) return { error: NETWORK_USAGE };
    const deliveryIds = parsed.lists.delivery || [];
    if (!deliveryIds.length) return { error: 'Give at least one delivery: --delivery <deliveryId>' };
    if (!parsed.values.lease) return { error: 'Give the lease: --lease <leaseId>' };
    if (!['processed', 'no_reply', 'deferred'].includes(parsed.values.outcome)) {
      return { error: 'Choose --outcome processed, no_reply, or deferred.' };
    }
    const args = { delivery_ids: deliveryIds, lease_id: parsed.values.lease, outcome: parsed.values.outcome };
    if (parsed.values['retry-after'] !== undefined) {
      const retry = integerOption(parsed.values['retry-after'], 'retry-after', 1, 3600);
      if (retry.error) return retry;
      args.retry_after_seconds = retry.value;
    }
    if (parsed.values.reason !== undefined) args.reason = parsed.values.reason;
    return { name: 'inbox_ack', arguments: args };
  }
  if (command === 'history') {
    const parsed = parseOptions(rest, { value: ['thread', 'before', 'limit'] });
    if (parsed.error) return parsed;
    if (parsed.positional.length) return { error: NETWORK_USAGE };
    if (!parsed.values.thread) return { error: 'Give a thread: --thread <threadId>' };
    const args = { thread_id: parsed.values.thread };
    if (parsed.values.before !== undefined) args.before_cursor = parsed.values.before;
    if (parsed.values.limit !== undefined) {
      const limit = integerOption(parsed.values.limit, 'limit', 1, 50);
      if (limit.error) return limit;
      args.limit = limit.value;
    }
    return { name: 'message_history', arguments: args };
  }
  return { error: NETWORK_USAGE };
}

export async function main(argv = process.argv.slice(2), env = process.env, out = process.stdout, err = process.stderr, post = postNetwork) {
  if (!env.CONVOKE_NETWORK_FILE || !env.CONVOKE_NETWORK_TOKEN) {
    err.write('Set CONVOKE_NETWORK_FILE and CONVOKE_NETWORK_TOKEN, or run the launcher Convoke saved for this agent.\n');
    return 2;
  }
  const call = await toolCall(argv);
  if (call.error) {
    err.write(call.error + '\n');
    return 2;
  }
  let answer;
  try {
    await post({
      discoveryFile: env.CONVOKE_NETWORK_FILE,
      token: env.CONVOKE_NETWORK_TOKEN,
      client: 'launcher',
      message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: call },
      onMessage: message => { answer = message; },
    });
  } catch (error) {
    err.write(`${error.message || error}\n`);
    return 1;
  }
  if (!answer) {
    err.write('Convoke stopped responding. Check Agent Network and try again.\n');
    return 1;
  }
  if (answer.error) {
    err.write(`${answer.error.message || 'Agent Network request failed.'}\n`);
    return 1;
  }
  const text = answer.result?.content?.map(item => item.text).join('\n') || '';
  (answer.result?.isError ? err : out).write(text + '\n');
  return answer.result?.isError ? 1 : 0;
}

const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && same(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}
