#!/usr/bin/env node
// `room` command for the Convoke Agent Room, for apps that can run commands on this computer but
// cannot load a local MCP server, such as Grok Bot through its local command runner.
//
//   room info                 who is in the room, and the Space notes
//   room read                 messages you have not read yet
//   room history              the recent conversation
//   room send [--listen] <text...>   post once and optionally listen for the next message
//   room wait [seconds]       wait for someone else to post (default 45, at most 600)
//   room listen               wait indefinitely for the next message (Ctrl+C to stop)
//
// Convoke writes a launcher (.cmd) for each app that sets CONVOKE_ROOM_FILE and CONVOKE_ROOM_TOKEN.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { postRoom } from './agent-room-client.js';

export const ROOM_USAGE = `Usage:
  room info                 who is in the room
  room read                 new messages
  room check                read only when auto-wake needs this app
  room history              the recent conversation
  room send [--listen] <text>  post once (or --file <path>, or pipe text in) and optionally listen
  room listen               get new messages or wait indefinitely (Ctrl+C to stop)
  room wait [seconds]       wait for replies (default 45, at most 600)`;

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

// Turns command-line arguments into a room tool call, or an error message.
export async function toolCall(argv, { readFile = path => readFileSync(path, 'utf8'), stdin = readStdin } = {}) {
  const [command, ...rest] = argv;
  if (command === 'info') return { name: 'room_info', arguments: {} };
  if (command === 'read') return { name: 'room_read', arguments: {} };
  if (command === 'check') return { name: 'room_read', arguments: { if_needed: true } };
  if (command === 'history') return { name: 'room_read', arguments: { history: true } };
  if (command === 'listen') return { name: 'room_wait', arguments: { indefinite: true } };
  if (command === 'wait') {
    const seconds = rest.length ? Number(rest[0]) : 45;
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 600) return { error: 'Wait between 5 and 600 seconds.' };
    return { name: 'room_wait', arguments: { timeout_seconds: seconds } };
  }
  if (command === 'send') {
    const listen = rest[0] === '--listen';
    if (listen) rest.shift();
    let text;
    if (rest[0] === '--file') {
      if (!rest[1]) return { error: 'Give the file to send: room send --file <path>' };
      try { text = readFile(rest[1]); } catch (error) { return { error: `Could not read ${rest[1]}: ${error.message}` }; }
    } else {
      text = rest.length ? rest.join(' ') : await stdin();
    }
    if (!text.trim()) return { error: 'Write a message: room send <text>' };
    return { name: 'room_send', arguments: { text, ...(listen ? { listen_seconds: 0 } : {}) } };
  }
  return { error: ROOM_USAGE };
}

export async function main(argv = process.argv.slice(2), env = process.env, out = process.stdout, err = process.stderr, post = postRoom) {
  if (!env.CONVOKE_ROOM_FILE || !env.CONVOKE_ROOM_TOKEN) {
    err.write('Set CONVOKE_ROOM_FILE and CONVOKE_ROOM_TOKEN, or run the launcher Convoke saved for this app.\n');
    return 2;
  }
  const call = await toolCall(argv);
  if (call.error) { err.write(call.error + '\n'); return 2; }
  let answer;
  try {
    // Older running runtimes can still return a timed wait. Only renew a confirmed
    // idle timeout, never a disconnect, an error or a message that looks like one.
    for (let id = 1; ; id++) {
      answer = null;
      await post({ roomFile: env.CONVOKE_ROOM_FILE, token: env.CONVOKE_ROOM_TOKEN, client: 'launcher', message: { jsonrpc: '2.0', id, method: 'tools/call', params: call }, onMessage: message => { answer = message; } });
      if (!answer) throw new Error('Convoke stopped responding. Check the room and try again.');
      if (argv[0] !== 'listen' || answer.error || answer.result?.isError || answer.result?._meta?.timedOut !== true) break;
    }
  } catch (error) {
    err.write(`${error.message}\n`);
    return 1;
  }
  if (answer?.error) { err.write(`${answer.error.message}\n`); return 1; }
  const text = answer?.result?.content?.map(item => item.text).join('\n') || '';
  (answer?.result?.isError ? err : out).write(text + '\n');
  return answer?.result?.isError ? 1 : 0;
}

const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && same(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}
