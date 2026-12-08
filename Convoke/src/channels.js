// Two-way channels: the owner gets teammate Decision Cards and Brief summaries in Telegram, Slack, or
// Discord and answers them there. Every transport dials out (Telegram long polling, Slack Socket Mode,
// the Discord gateway), so Convoke never opens a public port.
//
// Security: a channel answers only its configured owner, in its configured chat; anyone else is
// ignored without a reply. Approving takes two taps: the card's Approve button returns a one-time
// confirmation button bound to the decision, the payload hash, the channel, and a ten-minute expiry.
// Approvals and revisions go through the same resolveDecision path as the desktop Brief.

import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { nextCronTime } from './loop-schedule.js';
import { buildBrief } from './teammate-decisions.js';
import { createProjectRelays } from './project-relays.js';

export const CHANNEL_KINDS = Object.freeze(['telegram', 'slack', 'discord']);
export const CONFIRM_TTL_MS = 10 * 60_000;
export const REVISE_TTL_MS = 30 * 60_000;
const MAX_TOKENS = 100;
const PREVIEW_CHARS = 600;
const TEXT_LIMITS = { telegram: 3800, slack: 2900, discord: 1900 };
const DISCORD_API = 'https://discord.com/api/v10';
const DISCORD_INTENTS = (1 << 9) | (1 << 12); // guild and direct messages
const DISCORD_MESSAGE_CONTENT = 1 << 15;

const valid = (value, pattern) => typeof value === 'string' && pattern.test(value.trim()) ? value.trim() : null;

const DEFAULT_DAILY_BRIEF_CRON = '30 8 * * 1-5';

export function normalizeChannelSettings(raw = {}, { now = Date.now() } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const preview = src.preview === 'hidden' ? 'hidden' : 'preview';
  const telegram = {
    token: valid(src.telegram?.token, /^\d+:[A-Za-z0-9_-]+$/),
    chatId: valid(src.telegram?.chatId, /^-?\d+$/),
    ownerId: valid(src.telegram?.ownerId, /^\d+$/),
  };
  const slack = {
    appToken: valid(src.slack?.appToken, /^xapp-[A-Za-z0-9-]+$/),
    botToken: valid(src.slack?.botToken, /^xoxb-[A-Za-z0-9-]+$/),
    chatId: valid(src.slack?.chatId, /^[CDG][A-Z0-9]{2,}$/),
    ownerId: valid(src.slack?.ownerId, /^[UW][A-Z0-9]{2,}$/),
  };
  const discord = {
    token: valid(src.discord?.token, /^[A-Za-z0-9._-]{20,}$/),
    chatId: valid(src.discord?.chatId, /^\d{15,25}$/),
    ownerId: valid(src.discord?.ownerId, /^\d{15,25}$/),
  };
  const rawBrief = src.dailyBrief && typeof src.dailyBrief === 'object' ? src.dailyBrief : {};
  let cron = typeof rawBrief.cron === 'string' && rawBrief.cron.trim() ? rawBrief.cron.trim().slice(0, 120) : DEFAULT_DAILY_BRIEF_CRON;
  try { nextCronTime(cron, now); } catch { cron = DEFAULT_DAILY_BRIEF_CRON; }
  const enabled = Boolean(rawBrief.enabled);
  const skipWhenQuiet = rawBrief.skipWhenQuiet !== false;
  const savedNext = typeof rawBrief.nextAt === 'string' && Number.isFinite(Date.parse(rawBrief.nextAt)) ? rawBrief.nextAt : null;
  const nextAt = enabled ? (savedNext || new Date(nextCronTime(cron, now)).toISOString()) : null;
  const lastSentAt = typeof rawBrief.lastSentAt === 'string' ? rawBrief.lastSentAt : null;
  return {
    preview,
    telegram,
    slack,
    discord,
    dailyBrief: { enabled, cron, skipWhenQuiet, nextAt, lastSentAt },
  };
}

export function validateChannelSettingsUpdate(input, current, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Provide channel settings.');
  const base = normalizeChannelSettings(current, { now });
  const next = structuredClone(base);

  if (input.preview !== undefined) {
    if (!['preview', 'hidden'].includes(input.preview)) throw new Error('Preview mode must be "preview" or "hidden".');
    next.preview = input.preview;
  }

  if (input.clear !== undefined) {
    if (!CHANNEL_KINDS.includes(input.clear)) throw new Error('Choose telegram, slack, or discord to clear.');
    if (input.clear === 'telegram') next.telegram = { token: null, chatId: null, ownerId: null };
    if (input.clear === 'slack') next.slack = { appToken: null, botToken: null, chatId: null, ownerId: null };
    if (input.clear === 'discord') next.discord = { token: null, chatId: null, ownerId: null };
  }

  const mergeFields = (kind, fields, patterns, labels) => {
    const patch = input[kind];
    if (!patch || typeof patch !== 'object') return;
    for (const key of fields) {
      if (patch[key] === undefined) continue;
      const raw = typeof patch[key] === 'string' ? patch[key].trim() : '';
      if (!raw) continue; // Blank leaves existing saved credential intact; use `clear` to remove.
      const checked = valid(raw, patterns[key]);
      if (!checked) throw new Error(`Invalid ${kind} ${labels[key]}.`);
      next[kind][key] = checked;
    }
    const vals = fields.map(k => next[kind][k]);
    if (vals.some(Boolean) && !vals.every(Boolean)) {
      throw new Error(`Fill in all ${kind} fields (${fields.map(k => labels[k]).join(', ')}).`);
    }
  };

  mergeFields('telegram', ['token', 'chatId', 'ownerId'],
    { token: /^\d+:[A-Za-z0-9_-]+$/, chatId: /^-?\d+$/, ownerId: /^\d+$/ },
    { token: 'bot token', chatId: 'chat ID', ownerId: 'owner user ID' });
  mergeFields('slack', ['appToken', 'botToken', 'chatId', 'ownerId'],
    { appToken: /^xapp-[A-Za-z0-9-]+$/, botToken: /^xoxb-[A-Za-z0-9-]+$/, chatId: /^[CDG][A-Z0-9]{2,}$/, ownerId: /^[UW][A-Z0-9]{2,}$/ },
    { appToken: 'app token (xapp-...)', botToken: 'bot token (xoxb-...)', chatId: 'channel ID', ownerId: 'owner user ID' });
  mergeFields('discord', ['token', 'chatId', 'ownerId'],
    { token: /^[A-Za-z0-9._-]{20,}$/, chatId: /^\d{15,25}$/, ownerId: /^\d{15,25}$/ },
    { token: 'bot token', chatId: 'channel ID', ownerId: 'owner user ID' });

  if (input.dailyBrief && typeof input.dailyBrief === 'object') {
    const b = input.dailyBrief;
    let recompute = false;
    if (b.cron !== undefined) {
      const expr = typeof b.cron === 'string' ? b.cron.trim() : '';
      if (!expr || expr.length > 120) throw new Error('Enter a valid five-field cron expression for the daily Brief.');
      nextCronTime(expr, now); // validates syntax
      if (expr !== next.dailyBrief.cron) recompute = true;
      next.dailyBrief.cron = expr;
    }
    if (b.enabled !== undefined) {
      const nextEnabled = Boolean(b.enabled);
      if (nextEnabled !== next.dailyBrief.enabled) recompute = true;
      next.dailyBrief.enabled = nextEnabled;
    }
    if (b.skipWhenQuiet !== undefined) next.dailyBrief.skipWhenQuiet = Boolean(b.skipWhenQuiet);
    if (recompute) {
      next.dailyBrief.nextAt = next.dailyBrief.enabled ? new Date(nextCronTime(next.dailyBrief.cron, now)).toISOString() : null;
    }
  }
  return next;
}

// Each channel is enabled only when every value is present, including the owner's user ID.
// Environment variables override saved Settings when configured.
export function channelConfig(env = process.env, saved = null) {
  const stored = saved ? normalizeChannelSettings(saved) : null;
  const preview = env.CONVOKE_CHANNEL_PAYLOAD === 'hidden' ? 'hidden' : (env.CONVOKE_CHANNEL_PAYLOAD === 'preview' ? 'preview' : (stored?.preview || 'preview'));
  const pick = (envVal, pattern, savedVal) => valid(envVal, pattern) || valid(savedVal, pattern);
  const telegram = {
    token: pick(env.CONVOKE_TELEGRAM_BOT_TOKEN, /^\d+:[A-Za-z0-9_-]+$/, stored?.telegram?.token),
    chatId: pick(env.CONVOKE_TELEGRAM_CHAT_ID, /^-?\d+$/, stored?.telegram?.chatId),
    ownerId: pick(env.CONVOKE_TELEGRAM_OWNER_ID, /^\d+$/, stored?.telegram?.ownerId),
  };
  const slack = {
    appToken: pick(env.CONVOKE_SLACK_APP_TOKEN, /^xapp-[A-Za-z0-9-]+$/, stored?.slack?.appToken),
    botToken: pick(env.CONVOKE_SLACK_BOT_TOKEN, /^xoxb-[A-Za-z0-9-]+$/, stored?.slack?.botToken),
    chatId: pick(env.CONVOKE_SLACK_CHANNEL_ID, /^[CDG][A-Z0-9]{2,}$/, stored?.slack?.chatId),
    ownerId: pick(env.CONVOKE_SLACK_OWNER_ID, /^[UW][A-Z0-9]{2,}$/, stored?.slack?.ownerId),
  };
  const discord = {
    token: pick(env.CONVOKE_DISCORD_BOT_TOKEN, /^[A-Za-z0-9._-]{20,}$/, stored?.discord?.token),
    chatId: pick(env.CONVOKE_DISCORD_CHANNEL_ID, /^\d{15,25}$/, stored?.discord?.chatId),
    ownerId: pick(env.CONVOKE_DISCORD_OWNER_ID, /^\d{15,25}$/, stored?.discord?.ownerId),
  };
  const envComplete = obj => Object.values(obj).every(Boolean);
  const envFlags = {
    telegram: envComplete({ a: valid(env.CONVOKE_TELEGRAM_BOT_TOKEN, /^\d+:[A-Za-z0-9_-]+$/), b: valid(env.CONVOKE_TELEGRAM_CHAT_ID, /^-?\d+$/), c: valid(env.CONVOKE_TELEGRAM_OWNER_ID, /^\d+$/) }),
    slack: envComplete({ a: valid(env.CONVOKE_SLACK_APP_TOKEN, /^xapp-[A-Za-z0-9-]+$/), b: valid(env.CONVOKE_SLACK_BOT_TOKEN, /^xoxb-[A-Za-z0-9-]+$/), c: valid(env.CONVOKE_SLACK_CHANNEL_ID, /^[CDG][A-Z0-9]{2,}$/), d: valid(env.CONVOKE_SLACK_OWNER_ID, /^[UW][A-Z0-9]{2,}$/) }),
    discord: envComplete({ a: valid(env.CONVOKE_DISCORD_BOT_TOKEN, /^[A-Za-z0-9._-]{20,}$/), b: valid(env.CONVOKE_DISCORD_CHANNEL_ID, /^\d{15,25}$/), c: valid(env.CONVOKE_DISCORD_OWNER_ID, /^\d{15,25}$/) }),
  };
  const complete = (config, kind) => Object.values(config).every(Boolean) ? { ...config, preview, source: envFlags[kind] ? 'env' : 'saved' } : null;
  return { telegram: complete(telegram, 'telegram'), slack: complete(slack, 'slack'), discord: complete(discord, 'discord') };
}

const clip = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const oneLine = value => String(value || '').replace(/\s+/g, ' ').trim();
const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,256}$/;

export function sanitizeChannelError(error, config) {
  let text = String(error?.message || error || 'Channel request failed.');
  for (const key of ['token', 'appToken', 'botToken']) {
    const secret = config?.[key];
    if (typeof secret === 'string' && secret.length >= 8) text = text.split(secret).join('[redacted]');
  }
  return clip(oneLine(text), 240);
}

export function validGatewaySocketUrl(raw) {
  const url = URL.parse(String(raw || '').trim());
  if (!url || url.protocol !== 'wss:' || url.username || url.password) return null;
  return url.href;
}

export function decisionCard(decision, teammateName = 'A teammate', { preview = 'preview' } = {}) {
  const lines = [
    `Convoke · ${oneLine(teammateName)} needs your call`,
    oneLine(decision.title) || 'Approve external action?',
  ];
  if (decision.question) lines.push(String(decision.question).trim());
  if (decision.destination) lines.push(`To: ${oneLine(decision.destination)}`);
  if (preview !== 'hidden' && decision.payloadPreview) lines.push('', clip(String(decision.payloadPreview).trim(), PREVIEW_CHARS));
  lines.push('', `Payload ${String(decision.payloadSha256 || '').slice(0, 12)}`);
  return {
    text: lines.join('\n'),
    buttons: [
      { label: 'Approve…', data: `cv:ap:${decision.id}`, style: 'primary' },
      { label: 'Revise', data: `cv:rv:${decision.id}` },
      { label: 'Dismiss', data: `cv:dm:${decision.id}`, style: 'danger' },
    ],
  };
}

export function briefSummary(data, { now = Date.now() } = {}) {
  const brief = buildBrief(data, { now });
  const pending = brief.pendingDecisions || [];
  const lines = ['Convoke · Today’s Brief'];
  lines.push(pending.length ? `${pending.length} decision${pending.length === 1 ? '' : 's'} waiting:` : 'No decisions waiting.');
  for (const item of pending.slice(0, 8)) lines.push(`• ${oneLine(item.teammateName)} — ${oneLine(item.title)}`);
  const recent = (brief.recentRuns || []).filter(run => Date.parse(run.finishedAt || run.startedAt || '') >= now - 24 * 3600_000);
  const quiet = brief.quietSummary?.count ?? (brief.quietRuns || []).length;
  if (recent.length || quiet) lines.push(`Last 24 hours: ${recent.length} update${recent.length === 1 ? '' : 's'}${quiet ? `, ${quiet} quiet check${quiet === 1 ? '' : 's'}` : ''}.`);
  for (const run of recent.slice(0, 5)) if (run.summary) lines.push(`• ${oneLine(run.teammateName)}: ${clip(oneLine(run.summary), 140)}`);
  return { text: lines.join('\n'), pending, recentCount: recent.length, quietCount: quiet };
}

const HELP = 'Convoke answers only you here. Tap a button on a decision card, send “brief” for today’s summary, or after tapping Revise, reply with what to change (start with “Remember:” to keep it as a rule).';

// The platform-neutral part: who may talk, what each button does, and how a decision is resolved.
export function createChannelCore({ getData, resolve, now = Date.now, token = () => randomBytes(9).toString('base64url') }) {
  const confirmations = new Map(); // token -> { channel, decisionId, sha, expiresAt }
  const revising = new Map(); // channel -> { decisionId, expiresAt }

  const decisionById = id => (getData().teammateDecisions || []).find(item => item.id === id) || null;
  const teammateName = decision => (getData().teammates || []).find(item => item.id === decision.teammateId)?.name || 'A teammate';

  function authorized(config, event) {
    return Boolean(config && event && String(event.senderId ?? '') === config.ownerId && String(event.chatId ?? '') === config.chatId);
  }

  function pendingDecision(id) {
    const decision = decisionById(id);
    if (!decision) return { error: 'That decision no longer exists.' };
    if (decision.status !== 'pending') return { error: `That decision was already ${decision.status}.` };
    return { decision };
  }

  async function settle(channel, event, decision, input) {
    try {
      const result = await resolve(decision.id, input, { actor: { kind: 'channel-owner', channel, userId: String(event.senderId) } });
      return result;
    } catch (error) {
      return { error: error.hashMismatch ? 'The draft changed after this card was sent. Review the new version in Convoke before approving.' : error.message || 'Convoke could not resolve that decision.' };
    }
  }

  function prune() {
    const time = now();
    for (const [key, item] of confirmations) if (item.expiresAt <= time) confirmations.delete(key);
    while (confirmations.size > MAX_TOKENS) confirmations.delete(confirmations.keys().next().value);
    for (const [key, item] of revising) if (item.expiresAt <= time) revising.delete(key);
  }

  async function button(channel, event) {
    const match = /^cv:(ap|ok|no|rv|dm):([A-Za-z0-9_-]{4,40})$/.exec(String(event.data || ''));
    if (!match) return [{ text: HELP }];
    const [, verb, ref] = match;
    if (verb === 'ok' || verb === 'no') {
      const pending = confirmations.get(ref);
      confirmations.delete(ref);
      if (!pending || pending.channel !== channel || pending.expiresAt <= now()) return [{ text: 'That confirmation expired. Tap Approve on the card again.' }];
      if (verb === 'no') return [{ text: 'Cancelled. Nothing was approved.' }];
      const { decision, error } = pendingDecision(pending.decisionId);
      if (error) return [{ text: error }];
      const result = await settle(channel, event, decision, { action: 'approve', expectedSha256: pending.sha });
      return [{ text: result.error || `Approved: ${oneLine(decision.title)}` }];
    }
    const { decision, error } = pendingDecision(ref);
    if (error) return [{ text: error }];
    if (verb === 'ap') {
      const key = token();
      confirmations.set(key, { channel, decisionId: decision.id, sha: decision.payloadSha256, expiresAt: now() + CONFIRM_TTL_MS });
      return [{
        text: `Confirm: ${oneLine(decision.title)}${decision.destination ? `\nTo: ${oneLine(decision.destination)}` : ''}\nPayload ${decision.payloadSha256.slice(0, 12)}. Approving runs this external action.`,
        buttons: [{ label: 'Confirm approve', data: `cv:ok:${key}`, style: 'primary' }, { label: 'Cancel', data: `cv:no:${key}` }],
      }];
    }
    if (verb === 'rv') {
      revising.set(channel, { decisionId: decision.id, expiresAt: now() + REVISE_TTL_MS });
      return [{ text: `What should ${teammateName(decision)} change? Reply here. Start with “Remember:” to also save it as a standing rule.` }];
    }
    const result = await settle(channel, event, decision, { action: 'dismiss' });
    return [{ text: result.error || `Dismissed: ${oneLine(decision.title)}` }];
  }

  async function text(channel, config, event) {
    const body = String(event.text || '').trim();
    if (!body) return [];
    const waiting = revising.get(channel);
    if (waiting && waiting.expiresAt > now()) {
      revising.delete(channel);
      const { decision, error } = pendingDecision(waiting.decisionId);
      if (error) return [{ text: error }];
      const rule = /^(?:remember|rule)\s*:\s*/i.exec(body);
      const feedback = rule ? body.slice(rule[0].length).trim() : body;
      if (!feedback) return [{ text: 'Write what to change after “Remember:”.' }];
      const result = await settle(channel, event, decision, { action: 'revise', feedback, ...(rule ? { rememberRule: feedback } : {}) });
      if (result.error) return [{ text: result.error }];
      return [{ text: `${teammateName(decision)} is revising.${result.rememberedRule ? ` Saved rule: ${oneLine(result.rememberedRule)}` : ''}` }];
    }
    if (/^\/?brief\b/i.test(body)) {
      const summary = briefSummary(getData(), { now: now() });
      return [{ text: summary.text }, ...summary.pending.slice(0, 5).map(item => decisionCard(item, item.teammateName, config))];
    }
    return [{ text: HELP }];
  }

  // Returns the replies to send, or null when the sender is not the owner (ignored entirely).
  async function handle(channel, config, event) {
    if (!authorized(config, event)) return null;
    prune();
    return event.kind === 'button' ? button(channel, event) : text(channel, config, event);
  }

  return { handle, authorized, pendingConfirmations: () => confirmations.size };
}

async function json(response) {
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.description || body?.error || body?.message || `HTTP ${response.status}`);
  return body;
}

function telegramTransport({ config, fetchImpl, onEvent, setStatus, wait, cursor }) {
  const base = `https://api.telegram.org/bot${config.token}/`;
  let stopped = false;
  let controller = null;
  const call = async (method, body, timeoutMs = 10_000) => {
    const result = await json(await fetchImpl(base + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(controller ? [controller.signal] : [])]), body: JSON.stringify(body),
    }));
    if (result?.ok === false) throw new Error(result.description || 'Telegram request failed.');
    return result?.result;
  };
  async function send({ text, buttons }) {
    await call('sendMessage', {
      chat_id: config.chatId, text: clip(text, TEXT_LIMITS.telegram), disable_web_page_preview: true,
      ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons.map(item => ({ text: item.label, callback_data: item.data }))] } } : {}),
    });
  }
  async function loop() {
    let failures = 0;
    while (!stopped) {
      controller = new AbortController();
      try {
        const updates = await call('getUpdates', { offset: cursor.get(), timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35_000);
        setStatus({ connected: true, lastError: null });
        failures = 0;
        for (const update of updates || []) {
          cursor.set(update.update_id + 1);
          const query = update.callback_query;
          if (query) {
            const event = { kind: 'button', senderId: query.from?.id, chatId: query.message?.chat?.id, data: query.data };
            await onEvent(event, () => call('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {}));
          } else if (update.message?.text) {
            const message = update.message;
            await onEvent({ kind: 'text', senderId: message.from?.id, chatId: message.chat?.id, text: message.text });
          }
        }
      } catch (error) {
        if (stopped) break;
        failures++;
        setStatus({ connected: false, lastError: sanitizeChannelError(error, config) });
        await wait(Math.min(60_000, 2000 * 2 ** Math.min(failures, 5)));
      }
    }
  }
  return {
    send,
    start() { void loop(); },
    stop() { stopped = true; controller?.abort(); },
  };
}

function socketTransport({ name, connect, wait, setStatus }) {
  let stopped = false;
  let socket = null;
  let failures = 0;
  async function run() {
    while (!stopped) {
      try {
        socket = await connect();
        const closed = new Promise(resolve => socket.addEventListener('close', event => resolve(event), { once: true }));
        const event = await closed;
        socket = null;
        if (stopped) break;
        if (event?.code === 1000) failures = 0;
        else failures++;
      } catch (error) {
        if (stopped) break;
        failures++;
        setStatus({ connected: false, lastError: error.message || `${name} connection failed.` });
      }
      if (!stopped) await wait(Math.min(60_000, 1000 * 2 ** Math.min(failures, 6)));
    }
  }
  return {
    start() { void run(); },
    stop() { stopped = true; try { socket?.close(1000); } catch {} },
  };
}

function slackTransport({ config, fetchImpl, WebSocketImpl, onEvent, setStatus, wait }) {
  const api = async (method, tokenValue, body) => {
    const result = await json(await fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${tokenValue}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body || {}),
    }));
    if (!result?.ok) throw new Error(result?.error || 'Slack request failed.');
    return result;
  };
  async function send({ text, buttons }) {
    const body = clip(text, TEXT_LIMITS.slack);
    await api('chat.postMessage', config.botToken, {
      channel: config.chatId, text: body, unfurl_links: false, unfurl_media: false,
      blocks: [
        { type: 'section', text: { type: 'plain_text', text: body, emoji: false } },
        ...(buttons?.length ? [{ type: 'actions', elements: buttons.map((item, index) => ({
          type: 'button', action_id: `convoke_${index}`, value: item.data, text: { type: 'plain_text', text: item.label },
          ...(item.style ? { style: item.style } : {}),
        })) }] : []),
      ],
    });
  }
  const connect = async () => {
    const { url } = await api('apps.connections.open', config.appToken);
    const socketUrl = validGatewaySocketUrl(url);
    if (!socketUrl) throw new Error('Slack returned an invalid Socket Mode URL.');
    const socket = new WebSocketImpl(socketUrl);
    socket.addEventListener('message', async message => {
      let envelope;
      try { envelope = JSON.parse(String(message.data)); } catch { return; }
      // Slack redelivers anything not acknowledged within three seconds.
      if (envelope.envelope_id) socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
      if (envelope.type === 'hello') setStatus({ connected: true, lastError: null });
      else if (envelope.type === 'disconnect') socket.close(1000);
      else if (envelope.type === 'interactive' && envelope.payload?.type === 'block_actions') {
        const payload = envelope.payload;
        await onEvent({ kind: 'button', senderId: payload.user?.id, chatId: payload.channel?.id || payload.container?.channel_id, data: payload.actions?.[0]?.value });
      } else if (envelope.type === 'events_api') {
        const event = envelope.payload?.event;
        if (event?.type === 'message' && !event.bot_id && !event.subtype && typeof event.text === 'string') {
          await onEvent({ kind: 'text', senderId: event.user, chatId: event.channel, text: event.text });
        }
      }
    });
    return socket;
  };
  return { send, ...socketTransport({ name: 'Slack', connect, wait, setStatus }) };
}

function discordTransport({ config, fetchImpl, WebSocketImpl, onEvent, setStatus, wait, schedule = setInterval, unschedule = clearInterval }) {
  let intents = DISCORD_INTENTS | DISCORD_MESSAGE_CONTENT;
  const api = async (route, { method = 'GET', body } = {}) => json(await fetchImpl(DISCORD_API + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bot ${config.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const STYLE = { primary: 1, danger: 4 };
  async function send({ text, buttons }) {
    await api(`/channels/${config.chatId}/messages`, { method: 'POST', body: {
      content: clip(text, TEXT_LIMITS.discord), allowed_mentions: { parse: [] },
      ...(buttons?.length ? { components: [{ type: 1, components: buttons.map(item => ({ type: 2, style: STYLE[item.style] || 2, label: item.label, custom_id: item.data })) }] } : {}),
    } });
  }
  const connect = async () => {
    const { url } = await api('/gateway/bot');
    const gatewayUrl = validGatewaySocketUrl(url);
    if (!gatewayUrl) throw new Error('Discord returned an invalid gateway URL.');
    const socket = new WebSocketImpl(`${gatewayUrl.replace(/\/$/, '')}/?v=10&encoding=json`);
    let sequence = null;
    let heartbeat = null;
    const beat = () => { try { socket.send(JSON.stringify({ op: 1, d: sequence })); } catch {} };
    socket.addEventListener('close', event => {
      if (heartbeat) unschedule(heartbeat);
      // 4014: the Message Content intent is not enabled for this bot. Direct messages still work without it.
      if (event?.code === 4014 && intents & DISCORD_MESSAGE_CONTENT) intents &= ~DISCORD_MESSAGE_CONTENT;
      setStatus({ connected: false, lastError: event?.code && event.code !== 1000 ? `Discord closed the connection (${event.code}).` : null });
    });
    socket.addEventListener('message', async message => {
      let packet;
      try { packet = JSON.parse(String(message.data)); } catch { return; }
      if (packet.s !== null && packet.s !== undefined) sequence = packet.s;
      if (packet.op === 10) {
        heartbeat = schedule(beat, packet.d?.heartbeat_interval || 41_250);
        heartbeat?.unref?.();
        socket.send(JSON.stringify({ op: 2, d: { token: config.token, intents, properties: { os: process.platform, browser: 'convoke', device: 'convoke' } } }));
      } else if (packet.op === 1) beat();
      else if (packet.op === 7 || packet.op === 9) socket.close(4000);
      else if (packet.op === 0 && packet.t === 'READY') setStatus({ connected: true, lastError: null });
      else if (packet.op === 0 && packet.t === 'INTERACTION_CREATE' && packet.d?.type === 3) {
        const interaction = packet.d;
        const event = { kind: 'button', senderId: interaction.member?.user?.id || interaction.user?.id, chatId: interaction.channel_id, data: interaction.data?.custom_id };
        const ack = SAFE_SEGMENT.test(String(interaction.id || '')) && SAFE_SEGMENT.test(String(interaction.token || ''))
          ? () => api(`/interactions/${encodeURIComponent(interaction.id)}/${encodeURIComponent(interaction.token)}/callback`, { method: 'POST', body: { type: 6 } }).catch(() => {})
          : undefined;
        await onEvent(event, ack);
      } else if (packet.op === 0 && packet.t === 'MESSAGE_CREATE' && !packet.d?.author?.bot) {
        await onEvent({ kind: 'text', senderId: packet.d.author?.id, chatId: packet.d.channel_id, text: packet.d.content });
      }
    });
    return socket;
  };
  return { send, ...socketTransport({ name: 'Discord', connect, wait, setStatus }) };
}

// Wires the channels to Convoke: Decision Cards go out as teammates create them, and owner replies come
// back through `resolve`. `publishProjectRun` keeps the one-way project relays (src/project-relays.js).
export function createChannels({
  env = process.env, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, getData, resolve,
  now = Date.now, wait = ms => delay(ms, undefined, { ref: false }), saveCursor = () => {}, loadCursor = () => 0,
  getSettings = () => getData?.()?.channelSettings || null,
  saveSettings = () => {},
  transports = {},
}) {
  let configs = channelConfig(env, getSettings());
  const core = createChannelCore({ getData, resolve, now });
  const status = Object.fromEntries(CHANNEL_KINDS.map(kind => [kind, {
    configured: Boolean(configs[kind]),
    connected: false,
    lastError: null,
  }]));
  const active = new Map();
  const announced = new Set();
  let started = false;

  const make = { telegram: telegramTransport, slack: slackTransport, discord: discordTransport };
  function transport(kind) {
    const config = configs[kind];
    const setStatus = patch => Object.assign(status[kind], {
      ...patch,
      ...(patch.lastError ? { lastError: sanitizeChannelError(patch.lastError, config) } : {}),
    });
    const onEvent = async (event, acknowledge) => {
      const replies = await core.handle(kind, config, event);
      if (replies === null) return; // not the owner: no acknowledgement, no reply
      await acknowledge?.();
      for (const reply of replies) await active.get(kind)?.send(reply).catch(error => setStatus({ lastError: error }));
    };
    let cursor = Number(loadCursor(kind)) || 0;
    return (transports[kind] || make[kind])({
      config, fetchImpl, WebSocketImpl, onEvent, setStatus, wait,
      cursor: { get: () => cursor, set: value => { if (value > cursor) { cursor = value; saveCursor(kind, value); } } },
    });
  }

  function start() {
    if (started) return;
    started = true;
    for (const kind of CHANNEL_KINDS) {
      if (!configs[kind]) continue;
      if (kind !== 'telegram' && typeof WebSocketImpl !== 'function') { status[kind].lastError = 'This runtime has no WebSocket support.'; continue; }
      const item = transport(kind);
      active.set(kind, item);
      item.start();
    }
  }

  function stop() {
    for (const item of active.values()) item.stop();
    active.clear();
    for (const kind of CHANNEL_KINDS) status[kind].connected = false;
    started = false;
  }

  function reload(nextSettings = getSettings()) {
    const wasStarted = started;
    stop();
    configs = channelConfig(env, nextSettings);
    for (const kind of CHANNEL_KINDS) {
      status[kind] = {
        configured: Boolean(configs[kind]),
        connected: false,
        lastError: null,
      };
    }
    if (wasStarted) start();
  }

  function broadcast(message) {
    for (const [kind, item] of active) void item.send(message).catch(error => { status[kind].lastError = sanitizeChannelError(error, configs[kind]); });
  }

  async function sendBrief({ now: at = now(), skipWhenQuiet = false } = {}) {
    if (!active.size) return { sent: 0, skipped: 'no_channels' };
    const summary = briefSummary(getData(), { now: at });
    if (skipWhenQuiet && summary.pending.length === 0 && summary.recentCount === 0) {
      return { sent: 0, skipped: 'quiet' };
    }
    let sent = 0;
    for (const [kind, item] of active) {
      try {
        await item.send({ text: summary.text });
        for (const decision of summary.pending.slice(0, 5)) {
          await item.send(decisionCard(decision, decision.teammateName, configs[kind]));
        }
        sent++;
      } catch (error) {
        status[kind].lastError = sanitizeChannelError(error, configs[kind]);
      }
    }
    return { sent, pending: summary.pending.length };
  }

  function dispatchDue(at = now()) {
    if (!started || !active.size) return false;
    const saved = getSettings();
    const brief = saved?.dailyBrief;
    if (!brief?.enabled || !brief.nextAt) return false;
    const dueMs = Date.parse(brief.nextAt);
    if (!Number.isFinite(dueMs) || dueMs > at) return false;
    // Claim next occurrence before sending so sleep/restart sends at most one catch-up Brief.
    const next = normalizeChannelSettings(saved, { now: at });
    try {
      next.dailyBrief.nextAt = new Date(nextCronTime(next.dailyBrief.cron, at)).toISOString();
    } catch {
      next.dailyBrief.enabled = false;
      next.dailyBrief.nextAt = null;
    }
    next.dailyBrief.lastSentAt = new Date(at).toISOString();
    saveSettings(next);
    void sendBrief({ now: at, skipWhenQuiet: next.dailyBrief.skipWhenQuiet });
    return true;
  }

  function publicInfo() {
    const saved = normalizeChannelSettings(getSettings() || {}, { now: now() });
    const preview = env.CONVOKE_CHANNEL_PAYLOAD === 'hidden' ? 'hidden' : (env.CONVOKE_CHANNEL_PAYLOAD === 'preview' ? 'preview' : saved.preview);
    const sources = Object.fromEntries(CHANNEL_KINDS.map(kind => [kind, configs[kind]?.source || null]));
    return {
      channels: structuredClone(status),
      sources,
      preview,
      dailyBrief: saved.dailyBrief,
    };
  }

  // Called with every app event; only decisions leave Convoke.
  function notify(event, payload) {
    if (!active.size) return;
    if (event === 'decision:created' && payload?.decision?.status === 'pending' && !announced.has(payload.decision.id)) {
      announced.add(payload.decision.id);
      const name = payload.teammate?.name || (getData().teammates || []).find(item => item.id === payload.decision.teammateId)?.name;
      for (const [kind, item] of active) void item.send(decisionCard(payload.decision, name, configs[kind])).catch(error => { status[kind].lastError = sanitizeChannelError(error, configs[kind]); });
    } else if (event === 'decision:resolved' && announced.has(payload?.decision?.id)) {
      announced.delete(payload.decision.id);
      if (payload.decision.resolution?.resolvedBy !== 'channel-owner') broadcast({ text: `Resolved in Convoke (${payload.decision.status}): ${oneLine(payload.decision.title)}` });
    }
  }

  return {
    start, stop, reload, notify, sendBrief, dispatchDue, publicInfo, core,
    status: () => structuredClone(status),
    publishProjectRun: createProjectRelays({ env, fetchImpl }),
  };
}
