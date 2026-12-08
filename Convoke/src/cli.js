#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopProfilePath } from './desktop-profile.js';
import { SERVE_HELP, headlessDataDir, loadOrCreateToken, parseServeArgs, startHeadless } from './headless.js';
import { browserPassword, readRuntime, runtimeRequest } from './runtime-connection.js';

const help = `Convoke local runtime
  serve [options]   run Convoke without the desktop app (see serve --help)
  token [--data DIR]
  list
  inspect CONVERSATION
  launch CONVERSATION '{"mode":"compare","body":"Review the implementation"}'
  spawn PARENT '{"title":"Candidate","runtimeId":"codex","body":"Implement the change"}'
  wait CONVERSATION TURN
  browser
  stop

Use CONVOKE_PROFILE to select a different desktop profile. Without a desktop runtime, commands use a
running \`convoke serve\` from $CONVOKE_HOME or ~/.convoke.`;
const segment = value => {
  if (!value || !/^[\w-]+$/.test(value)) throw new Error('Supply a valid conversation or turn ID.');
  return encodeURIComponent(value);
};

async function inputJson(argument) {
  let source = argument;
  if (argument === '-') {
    source = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      source += chunk;
      if (source.length > 200000) throw new Error('CLI input exceeds 200,000 characters.');
    }
  }
  try { return JSON.parse(source); }
  catch { throw new Error('Supply a JSON object with the prompt as body. Use - to read JSON from stdin.'); }
}

async function cli([command, target, argument]) {
  if (!command || command === 'help' || command === '--help') return { help };
  const appData = process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const runtime = await readRuntime(process.env.CONVOKE_PROFILE || desktopProfilePath(appData))
    || (process.env.CONVOKE_PROFILE ? null : await readRuntime(headlessDataDir(process.env)));
  if (!runtime) throw new Error('Open Convoke or run `convoke serve` to start a runtime.');
  const call = (route, body) => runtimeRequest(runtime, route, { method: body === undefined ? 'GET' : 'POST', body, useSocket: true, timeout: 30000 });

  if (command === 'stop') return call('/api/runtime/stop', {});
  if (command === 'browser') return { url: runtime.url, username: 'convoke', password: browserPassword(runtime.token) };
  if (command === 'list') {
    const state = await call('/api/state');
    return { conversations: state.conversations.map(({ id, title, archivedAt, project }) => ({ id, title, archived: Boolean(archivedAt), project: project?.path || null })), operations: state.operations };
  }
  if (command === 'launch' || command === 'spawn') {
    let payload = await inputJson(argument);
    if (typeof payload?.body !== 'string' || !payload.body.trim()) throw new Error('Supply a nonempty prompt.');
    let id = segment(target);
    if (command === 'spawn') {
      const { room } = await call('/api/conversations/' + id + '/isolated-agent', { title: payload.title });
      id = segment(room.id);
      payload = { ...payload, mode: 'ask', worktrees: true };
    }
    return { conversationId: id, ...await call('/api/conversations/' + id + '/messages', { ...payload, background: true }) };
  }
  if (command === 'inspect' || command === 'wait') {
    segment(target);
    if (command === 'wait') segment(argument);
    for (;;) {
      const state = await call('/api/state');
      const room = state.conversations.find(item => item.id === target);
      if (!room) throw new Error('Conversation not found.');
      const messages = state.messages.filter(message => message.conversationId === target);
      const operation = state.operations.find(item => item.conversationId === target) || null;
      if (command === 'inspect') return { room, operation, messages };
      const turn = messages.find(message => message.id === argument);
      if (!turn) throw new Error('Turn not found.');
      if (operation?.replyToId !== argument) return { conversationId: target, turnId: argument, replies: messages.filter(message => message.replyToId === argument) };
      await delay(750);
    }
  }
  throw new Error('Unknown command. Run with --help for available commands.');
}

// `serve` keeps running; it reports where it listens and stops on SIGINT or SIGTERM.
async function serve(argv) {
  if (argv.includes('--help')) return { help: SERVE_HELP };
  const options = parseServeArgs(argv);
  const host = await startHeadless({ ...options, handleSignals: true });
  return { serving: host.url, ...(host.remoteUrl ? { tailnet: host.remoteUrl } : {}), label: host.label, data: host.dataDir, token: 'convoke token' + (argv.includes('--data') ? ` --data ${JSON.stringify(host.dataDir)}` : '') };
}

async function token(argv) {
  const options = parseServeArgs(argv.filter((_, index) => argv[index] === '--data' || argv[index - 1] === '--data'));
  return { token: await loadOrCreateToken(options.dataDir), data: options.dataDir };
}

const argv = process.argv.slice(2);
try { console.log(JSON.stringify(argv[0] === 'serve' ? await serve(argv.slice(1)) : argv[0] === 'token' ? await token(argv.slice(1)) : await cli(argv))); }
catch (error) { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; }
