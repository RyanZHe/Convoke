// Hybrid agent TODO updates:
// 1) Live per-turn scoped MCP tools (/mcp/todos/<token>) for tool-capable turns (Claude, Codex).
// 2) Structured trailing reply directives (<!--todo ...-->) as a universal fallback for every provider.
// Both channels feed the same folder-scoped action processor, policy engine, and message.todoUpdates log.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createProjectTask, updateProjectTask, deleteProjectTask } from './project-tasks.js';

export const TASK_AGENT_POLICIES = Object.freeze(['hybrid', 'suggest', 'auto', 'off']);
export const DEFAULT_TASK_AGENT_POLICY = 'hybrid';

export const TODO_MCP_SERVER = 'convoke_todos';
export const TODO_MCP_TOOLS = Object.freeze(['todo_list', 'todo_add', 'todo_note', 'todo_complete']);
export const TODO_MCP_TOOL_IDS = Object.freeze(TODO_MCP_TOOLS.map(name => `mcp__${TODO_MCP_SERVER}__${name}`));
export const TODO_TOOL_TIMEOUT_MS = 30000;
export const MAX_TODO_ACTIONS_PER_TURN = 8;

const ALLOWED_DIRECTIVE_MODES = new Set(['ask', 'compare', 'fusion', 'discuss', 'goal', 'loop']);
const TRAILING_TODO_TAG = /\s*<!--\s*todo\b((?:(?!-->)[\s\S])*)-->\s*$/i;
const UNFINISHED_TODO_TAG = /\s*<!--\s*todo\b(?:(?!-->)[\s\S])*$/i;

export function normalizeTaskAgentPolicy(value) {
  return TASK_AGENT_POLICIES.includes(value) ? value : DEFAULT_TASK_AGENT_POLICY;
}

export function validateTaskAgentPolicy(value) {
  if (!TASK_AGENT_POLICIES.includes(value)) {
    throw new Error(`Invalid task agent policy. Choose one of: ${TASK_AGENT_POLICIES.join(', ')}.`);
  }
  return value;
}

export function policyAllowsAuto(policy, op) {
  const mode = normalizeTaskAgentPolicy(policy);
  if (mode === 'off' || mode === 'suggest') return false;
  if (mode === 'auto') return true;
  // hybrid: auto-apply low-risk add/note (with 1-click Undo), ask confirmation for done
  return op === 'add' || op === 'note';
}

function cleanText(value, maxLen) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, maxLen);
}

function parseDirectiveFields(raw) {
  const fields = {};
  const attrPattern = /([a-z_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/gi;
  for (const match of raw.matchAll(attrPattern)) {
    const key = match[1].toLowerCase();
    fields[key] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  const stripped = raw.replace(attrPattern, ' ').trim();
  const bareTokens = stripped ? stripped.split(/\s+/).map(t => t.toLowerCase()) : [];
  return { fields, bareTokens };
}

function directiveToAction(rawBody) {
  const { fields, bareTokens } = parseDirectiveFields(rawBody);
  const explicitOp = String(fields.op || fields.action || '').toLowerCase();
  let op = explicitOp;
  if (!op) {
    if (Object.hasOwn(fields, 'add')) op = 'add';
    else if (Object.hasOwn(fields, 'note')) op = 'note';
    else if (Object.hasOwn(fields, 'done') || bareTokens.includes('done') || bareTokens.includes('complete')) op = 'done';
  }
  if (op === 'complete') op = 'done';
  if (!['add', 'note', 'done'].includes(op)) return null;

  if (op === 'add') {
    const title = cleanText(fields.add || fields.title, 240);
    if (!title) return null;
    const notes = cleanText(fields.notes || fields.note, 4000);
    const mode = ALLOWED_DIRECTIVE_MODES.has(String(fields.mode || '').toLowerCase())
      ? String(fields.mode).toLowerCase()
      : 'ask';
    return { op: 'add', title, notes, mode };
  }
  if (op === 'note') {
    const note = cleanText(fields.note || fields.notes || fields.text, 4000);
    if (!note) return null;
    const taskRef = cleanText(fields.task || fields.id, 240);
    return { op: 'note', taskRef, note };
  }
  const taskRef = cleanText(fields.task || fields.id || (fields.done && fields.done !== 'true' && fields.done !== '1' ? fields.done : ''), 240);
  const reason = cleanText(fields.reason || fields.note || '', 300);
  return { op: 'done', taskRef, reason };
}

/**
 * Strips one or more trailing `<!--todo ...-->` lines from the end of a reply and returns parsed actions.
 * Directives quoted earlier in the reply or inside fenced code blocks are left untouched.
 */
export function readTodoDirectives(content) {
  let body = String(content ?? '').replace(UNFINISHED_TODO_TAG, '');
  const reversed = [];
  while (reversed.length < MAX_TODO_ACTIONS_PER_TURN * 2) {
    const match = body.match(TRAILING_TODO_TAG);
    if (!match) break;
    body = body.slice(0, match.index);
    const parsed = directiveToAction(match[1]);
    if (parsed) reversed.push(parsed);
  }
  return {
    content: body,
    actions: reversed.reverse().slice(0, MAX_TODO_ACTIONS_PER_TURN),
  };
}

/** Finds a task strictly within `folderId` by linked chat, exact ID, unique ID prefix, or exact title. */
export function resolveFolderTask(tasks = [], folderId, roomId, taskRef = '') {
  if (!folderId) return null;
  const scoped = (tasks || []).filter(task => task.folderId === folderId);
  const ref = String(taskRef || '').trim();
  if (!ref || /^(current|linked|this)$/i.test(ref)) {
    return roomId ? scoped.find(task => task.conversationId === roomId) || null : null;
  }
  const exactId = scoped.find(task => task.id === ref);
  if (exactId) return exactId;
  if (ref.length >= 6) {
    const prefixMatches = scoped.filter(task => task.id.startsWith(ref));
    if (prefixMatches.length === 1) return prefixMatches[0];
  }
  const lower = ref.toLowerCase();
  return scoped.find(task => task.title.trim().toLowerCase() === lower) || null;
}

function actionDedupeKey(action, resolvedTask) {
  if (action.op === 'add') return `add:${action.title.trim().toLowerCase()}`;
  const targetKey = resolvedTask?.id || String(action.taskRef || 'linked').trim().toLowerCase();
  if (action.op === 'note') return `note:${targetKey}:${action.note.trim().toLowerCase().slice(0, 120)}`;
  return `done:${targetKey}`;
}

function appendTaskNote(existing, addition) {
  const prev = String(existing || '').trim();
  const next = String(addition || '').trim();
  if (!next) return prev;
  if (!prev) return next.slice(0, 4000);
  if (prev.includes(next)) return prev;
  const combined = `${prev}\n• ${next}`;
  return combined.slice(0, 4000);
}

/**
 * Unified folder-scoped processor for agent TODO updates (used by both MCP tools and reply directives).
 * Returns `{ applied, pending, skipped, update, task, message }`.
 */
export function processAgentTodoAction(data, { folderId, roomId = null, policy = DEFAULT_TASK_AGENT_POLICY, action, channel = 'directive', seenKeys = null } = {}) {
  const normalizedPolicy = normalizeTaskAgentPolicy(policy);
  if (normalizedPolicy === 'off') {
    return { applied: false, pending: false, skipped: true, reason: 'policy_off', message: 'Agent TODO updates are turned off in Settings.' };
  }
  if (!folderId || !(data?.folders || []).some(folder => folder.id === folderId)) {
    return { applied: false, pending: false, skipped: true, reason: 'no_folder', message: 'This chat is not inside a project folder.' };
  }
  if (!action || !['add', 'note', 'done'].includes(action.op)) {
    return { applied: false, pending: false, skipped: true, reason: 'invalid_action', message: 'Unsupported TODO action.' };
  }

  const tasks = data.projectTasks || [];
  const targetTask = action.op === 'add' ? null : resolveFolderTask(tasks, folderId, roomId, action.taskRef);
  if (action.op !== 'add' && !targetTask) {
    return { applied: false, pending: false, skipped: true, reason: 'not_found', message: 'No matching TODO was found in this project folder.' };
  }

  const dedupeKey = actionDedupeKey(action, targetTask);
  if (seenKeys?.has(dedupeKey)) {
    return { applied: false, pending: false, skipped: true, reason: 'duplicate', message: 'This TODO update was already recorded in this turn.' };
  }

  if (action.op === 'add') {
    const title = cleanText(action.title, 240);
    if (!title) return { applied: false, pending: false, skipped: true, reason: 'empty_title', message: 'Provide a TODO title.' };
    const duplicate = tasks.find(
      task => task.folderId === folderId && task.status !== 'done' && task.title.trim().toLowerCase() === title.toLowerCase()
    );
    if (duplicate) {
      seenKeys?.add(dedupeKey);
      return { applied: false, pending: false, skipped: true, reason: 'already_exists', task: duplicate, message: `Open TODO "${duplicate.title}" already exists.` };
    }
    const notes = cleanText(action.notes, 4000);
    const mode = ALLOWED_DIRECTIVE_MODES.has(action.mode) ? action.mode : 'ask';
    seenKeys?.add(dedupeKey);

    if (policyAllowsAuto(normalizedPolicy, 'add')) {
      const created = createProjectTask(data, { folderId, title, notes, recipe: { mode, useWorktrees: false } });
      const update = {
        id: randomUUID(),
        op: 'add',
        status: 'applied',
        channel,
        folderId,
        taskId: created.id,
        title: created.title,
        note: created.notes,
        mode,
      };
      return { applied: true, pending: false, skipped: false, update, task: created, message: `Added TODO "${created.title}" (id: ${created.id.slice(0, 8)}).` };
    }
    const update = {
      id: randomUUID(),
      op: 'add',
      status: 'pending',
      channel,
      folderId,
      taskId: null,
      title,
      note: notes,
      mode,
    };
    return { applied: false, pending: true, skipped: false, update, task: null, message: `Suggested adding TODO "${title}" (waiting for user confirmation).` };
  }

  if (action.op === 'note') {
    const note = cleanText(action.note, 4000);
    if (!note) return { applied: false, pending: false, skipped: true, reason: 'empty_note', message: 'Provide note text.' };
    seenKeys?.add(dedupeKey);

    if (policyAllowsAuto(normalizedPolicy, 'note')) {
      const previousNotes = targetTask.notes || '';
      const nextNotes = appendTaskNote(previousNotes, note);
      if (nextNotes === previousNotes) {
        return { applied: false, pending: false, skipped: true, reason: 'unchanged', task: targetTask, message: `Note already present on "${targetTask.title}".` };
      }
      const updated = updateProjectTask(data, targetTask.id, { notes: nextNotes });
      const update = {
        id: randomUUID(),
        op: 'note',
        status: 'applied',
        channel,
        folderId,
        taskId: updated.id,
        title: updated.title,
        note,
        previousNotes,
      };
      return { applied: true, pending: false, skipped: false, update, task: updated, message: `Updated notes on "${updated.title}".` };
    }
    const update = {
      id: randomUUID(),
      op: 'note',
      status: 'pending',
      channel,
      folderId,
      taskId: targetTask.id,
      title: targetTask.title,
      note,
    };
    return { applied: false, pending: true, skipped: false, update, task: targetTask, message: `Suggested adding a note to "${targetTask.title}" (waiting for user confirmation).` };
  }

  // op === 'done'
  if (targetTask.status === 'done') {
    seenKeys?.add(dedupeKey);
    return { applied: false, pending: false, skipped: true, reason: 'already_done', task: targetTask, message: `"${targetTask.title}" is already done.` };
  }
  const reason = cleanText(action.reason, 300);
  seenKeys?.add(dedupeKey);

  if (policyAllowsAuto(normalizedPolicy, 'done')) {
    const previousStatus = targetTask.status;
    const updated = updateProjectTask(data, targetTask.id, { status: 'done' });
    const update = {
      id: randomUUID(),
      op: 'done',
      status: 'applied',
      channel,
      folderId,
      taskId: updated.id,
      title: updated.title,
      reason,
      previousStatus,
    };
    return { applied: true, pending: false, skipped: false, update, task: updated, message: `Marked "${updated.title}" done.` };
  }
  const update = {
    id: randomUUID(),
    op: 'done',
    status: 'pending',
    channel,
    folderId,
    taskId: targetTask.id,
    title: targetTask.title,
    reason,
  };
  return { applied: false, pending: true, skipped: false, update, task: targetTask, message: `Proposed marking "${targetTask.title}" done (waiting for user confirmation).` };
}

/**
 * Applies a user decision (`apply`, `dismiss`, `undo`, or `apply_all`) to `message.todoUpdates`.
 * Mutates `data.projectTasks` and `message.todoUpdates` in place and returns `{ changed, updates }`.
 */
export function decideTodoUpdate(data, message, { updateId = null, decision } = {}) {
  if (!message || !Array.isArray(message.todoUpdates) || !message.todoUpdates.length) {
    throw new Error('This message has no TODO updates.');
  }
  if (!['apply', 'dismiss', 'undo', 'apply_all'].includes(decision)) {
    throw new Error('Choose apply, dismiss, undo, or apply_all.');
  }

  const applyOne = item => {
    if (item.status !== 'pending') return false;
    if (item.op === 'add') {
      const existing = (data.projectTasks || []).find(
        task => task.folderId === item.folderId && task.status !== 'done' && task.title.trim().toLowerCase() === item.title.trim().toLowerCase()
      );
      const created = existing || createProjectTask(data, {
        folderId: item.folderId,
        title: item.title,
        notes: item.note || '',
        recipe: { mode: ALLOWED_DIRECTIVE_MODES.has(item.mode) ? item.mode : 'ask', useWorktrees: false },
      });
      item.taskId = created.id;
      item.title = created.title;
      item.status = 'applied';
      return true;
    }
    const target = (data.projectTasks || []).find(task => task.id === item.taskId && task.folderId === item.folderId);
    if (!target) throw new Error(`TODO "${item.title}" no longer exists.`);
    if (item.op === 'note') {
      item.previousNotes = target.notes || '';
      updateProjectTask(data, target.id, { notes: appendTaskNote(item.previousNotes, item.note) });
      item.status = 'applied';
      return true;
    }
    if (item.op === 'done') {
      item.previousStatus = target.status;
      updateProjectTask(data, target.id, { status: 'done' });
      item.status = 'applied';
      return true;
    }
    return false;
  };

  if (decision === 'apply_all') {
    let changed = false;
    for (const item of message.todoUpdates) {
      if (item.status === 'pending' && applyOne(item)) changed = true;
    }
    return { changed, updates: message.todoUpdates };
  }

  const item = message.todoUpdates.find(entry => entry.id === updateId);
  if (!item) throw new Error('TODO update not found.');

  if (decision === 'apply') {
    return { changed: applyOne(item), updates: message.todoUpdates };
  }
  if (decision === 'dismiss') {
    if (item.status !== 'pending') return { changed: false, updates: message.todoUpdates };
    item.status = 'dismissed';
    return { changed: true, updates: message.todoUpdates };
  }
  // decision === 'undo'
  if (item.status !== 'applied') return { changed: false, updates: message.todoUpdates };
  if (item.op === 'add') {
    if (item.taskId) deleteProjectTask(data, item.taskId);
    item.status = 'undone';
    return { changed: true, updates: message.todoUpdates };
  }
  const target = (data.projectTasks || []).find(task => task.id === item.taskId && task.folderId === item.folderId);
  if (target) {
    if (item.op === 'note') {
      updateProjectTask(data, target.id, { notes: item.previousNotes ?? '' });
    } else if (item.op === 'done') {
      updateProjectTask(data, target.id, { status: item.previousStatus && item.previousStatus !== 'done' ? item.previousStatus : 'needs_you' });
    }
  }
  item.status = 'undone';
  return { changed: true, updates: message.todoUpdates };
}

/** Builds concise prompt instructions explaining how the agent can update this folder's TODOs. */
export function todoAgentInstructions({ policy = DEFAULT_TASK_AGENT_POLICY, hasMcp = false, linkedTask = null } = {}) {
  const mode = normalizeTaskAgentPolicy(policy);
  if (mode === 'off') return '';

  const policyNote = mode === 'auto'
    ? 'Your TODO updates apply immediately (the user can undo them).'
    : mode === 'suggest'
      ? 'Your TODO updates are shown to the user as 1-click proposals to approve.'
      : 'Adding follow-up TODOs and progress notes apply immediately; marking a TODO done is shown as a 1-click confirmation for the user.';

  const linkedHint = linkedTask ? ` This chat is linked to TODO "${linkedTask.title}" (id: ${linkedTask.id.slice(0, 8)}).` : '';

  if (hasMcp) {
    return `\nProject TODO tools are available on the ${TODO_MCP_SERVER} MCP server for this folder: todo_list (view current tasks), todo_add (create a follow-up TODO), todo_note (append a progress note), and todo_complete (mark or propose a task done).${linkedHint} ${policyNote} Use them only when there is concrete follow-up work, a meaningful progress note, or a completed task; skip them for ordinary Q&A.`;
  }

  return `\nYou may optionally update this folder's TODOs by ending your reply with one or more hidden comment lines in exactly these forms:
<!--todo add="FOLLOW-UP TASK TITLE" notes="OPTIONAL SHORT NOTES"-->
<!--todo note="SHORT PROGRESS NOTE" task="TASK_ID_OR_TITLE"-->
<!--todo done task="TASK_ID_OR_TITLE" reason="OPTIONAL SHORT REASON"-->
Omit task= to target the TODO linked to this chat.${linkedHint} ${policyNote} Only include lines when genuinely helpful; leave them out for ordinary Q&A. The lines are stripped before the user reads your reply, so never mention them.`;
}

function todoToolDefinitions() {
  return [
    {
      name: 'todo_list',
      title: 'List project TODOs',
      description: 'List open and recently completed TODOs in the current project folder (with IDs, statuses, notes, and blockers).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'todo_add',
      title: 'Add project TODO',
      description: 'Create a concrete follow-up TODO item in the current project folder.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 240, description: 'Short actionable title for the new TODO.' },
          notes: { type: 'string', maxLength: 4000, description: 'Optional context, acceptance criteria, or file pointers.' },
          mode: { type: 'string', enum: ['ask', 'compare', 'fusion', 'discuss', 'goal', 'loop'], description: 'Optional Convoke mode recipe (defaults to ask).' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'todo_note',
      title: 'Update TODO notes',
      description: 'Append a brief progress note to a TODO in the current project folder (omit task to target the TODO linked to this chat).',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', maxLength: 240, description: 'Task ID, 8-char ID prefix, or exact title. Omit for the linked task.' },
          note: { type: 'string', maxLength: 4000, description: 'Progress update or finding to append.' },
        },
        required: ['note'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'todo_complete',
      title: 'Complete project TODO',
      description: 'Mark (or propose marking) a TODO in the current project folder as done (omit task to target the TODO linked to this chat).',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', maxLength: 240, description: 'Task ID, 8-char ID prefix, or exact title. Omit for the linked task.' },
          reason: { type: 'string', maxLength: 300, description: 'Brief verification summary (e.g., tests passed).' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ];
}

/**
 * Hosts a minimal Streamable HTTP MCP endpoint (/mcp/todos/<token>) scoped to one turn's folder.
 * Stops accepting requests as soon as the turn finishes.
 */
export function createTodoBroker({ store, onStateChange = null }) {
  const sessions = new Map();
  const reply = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };

  function runTool(session, name, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    if (name === 'todo_list') {
      const folder = (store.data.folders || []).find(f => f.id === session.folderId);
      const tasks = (store.data.projectTasks || []).filter(t => t.folderId === session.folderId);
      const open = tasks.filter(t => t.status !== 'done');
      const done = tasks.filter(t => t.status === 'done').slice(-5);
      const lines = [`Folder: ${folder?.name || session.folderId}`];
      if (folder?.brief) lines.push(`Brief: ${folder.brief}`);
      if (!open.length) lines.push('Open TODOs: none');
      else {
        lines.push('Open TODOs:');
        for (const task of open) {
          const linked = task.conversationId === session.roomId ? ' [linked]' : '';
          const blockers = task.blockedBy?.length ? ` [blockedBy: ${task.blockedBy.map(id => id.slice(0, 8)).join(', ')}]` : '';
          lines.push(`- (${task.id.slice(0, 8)}) [${task.status}] ${task.title}${linked}${blockers}${task.notes ? ` — ${task.notes.slice(0, 160)}` : ''}`);
        }
      }
      if (done.length) {
        lines.push(`Recently completed (${done.length}): ${done.map(t => t.title).join('; ')}`);
      }
      return lines.join('\n');
    }

    if (session.calls >= MAX_TODO_ACTIONS_PER_TURN) {
      throw new Error(`This turn already reached the limit of ${MAX_TODO_ACTIONS_PER_TURN} TODO updates.`);
    }

    let action;
    if (name === 'todo_add') {
      action = { op: 'add', title: args.title, notes: args.notes || '', mode: args.mode || 'ask' };
    } else if (name === 'todo_note') {
      action = { op: 'note', taskRef: args.task || '', note: args.note };
    } else if (name === 'todo_complete') {
      action = { op: 'done', taskRef: args.task || '', reason: args.reason || '' };
    } else {
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
    }

    const result = processAgentTodoAction(store.data, {
      folderId: session.folderId,
      roomId: session.roomId,
      policy: session.policy,
      action,
      channel: 'mcp',
      seenKeys: session.seenKeys,
    });
    if (result.update) {
      session.calls++;
      session.updates.push(result.update);
    }
    if (result.applied) {
      store.save();
      onStateChange?.();
    }
    return result.message;
  }

  function rpc(session, message) {
    const { method, params } = message || {};
    if (method === 'initialize') {
      return {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'convoke-todos', version: '0.1.0' },
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: todoToolDefinitions() };
    if (method === 'tools/call') {
      if (!TODO_MCP_TOOLS.includes(params?.name)) {
        throw Object.assign(new Error(`Unknown tool: ${params?.name}`), { code: -32602 });
      }
      try {
        return { content: [{ type: 'text', text: runTool(session, params.name, params.arguments) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `TODO update failed: ${String(error.message || error).slice(0, 500)}` }], isError: true };
      }
    }
    throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }

  return {
    open({ baseUrl, folderId, roomId = null, policy = DEFAULT_TASK_AGENT_POLICY }) {
      const normalized = normalizeTaskAgentPolicy(policy);
      if (!baseUrl || !folderId || normalized === 'off') return null;
      const token = randomBytes(24).toString('hex');
      const session = { folderId, roomId, policy: normalized, calls: 0, updates: [], seenKeys: new Set() };
      const close = () => { sessions.delete(token); };
      sessions.set(token, session);
      return {
        url: `${baseUrl}/mcp/todos/${token}`,
        updates: session.updates,
        seenKeys: session.seenKeys,
        close,
      };
    },
    matches: pathname => pathname.startsWith('/mcp/todos/'),
    async handle(req, res, pathname, readBody) {
      const token = pathname.slice('/mcp/todos/'.length);
      const session = [...sessions].find(([key]) => key.length === token.length && timingSafeEqual(Buffer.from(key), Buffer.from(token)))?.[1];
      if (!session) return reply(res, 404, { error: 'TODO session ended.' });
      if (req.method === 'DELETE') return reply(res, 200);
      if (req.method !== 'POST') return reply(res, 405, undefined, { Allow: 'POST, DELETE' });
      const body = await readBody(req);
      const messages = (Array.isArray(body) ? body : [body]).filter(message => message?.id !== undefined && message?.id !== null);
      if (!messages.length) return reply(res, 202);
      const answers = messages.map(message => {
        try { return { jsonrpc: '2.0', id: message.id, result: rpc(session, message) }; }
        catch (error) { return { jsonrpc: '2.0', id: message.id, error: { code: error.code || -32603, message: String(error.message).slice(0, 500) } }; }
      });
      return reply(res, 200, Array.isArray(body) ? answers : answers[0]);
    },
    close() {
      sessions.clear();
    },
  };
}
