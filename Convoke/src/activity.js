import { testResult } from '../public/test-progress.js';
import path from 'node:path';
import { isOpenCodeRuntime } from './opencode.js';

// Live activity is shown as one ordered timeline per agent:
//   { kind: 'text', text }                                             what the agent said along the way
//   { kind: 'thinking', text }                                         thinking exposed by the CLI
//   { kind: 'step', action, label, detail, status, output?, exitCode? } one tool call
// Each CLI reports these differently; this module is the only place that knows how.
const MAX_ENTRIES = 300;
const MAX_TEXT = 20000;
const MAX_DETAIL = 400;
const MAX_OUTPUT = 1500;
const MAX_CHANGED_FILES = 200;
// A finished turn is stored with its message, so the saved copy is much smaller than the live one.
const SAVED_ENTRIES = 60;
const SAVED_TEXT = 500;
const SAVED_THINKING = 10000;
const SAVED_OUTPUT = 500;

const clip = (value, max) => { const text = String(value ?? ''); return text.length > max ? text.slice(0, max - 1) + '…' : text; };
const tail = (value, max) => { const text = String(value ?? '').trimEnd(); return text.length > max ? '…' + text.slice(1 - max) : text; };

function normalizePlanStatus(status) {
  const value = String(status || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (['completed', 'done'].includes(value)) return 'completed';
  if (['inprogress', 'active', 'running'].includes(value)) return 'in_progress';
  return 'pending';
}

function normalizePlan(raw) {
  const list = Array.isArray(raw?.plan) ? raw.plan : Array.isArray(raw?.steps) ? raw.steps : Array.isArray(raw?.items) ? raw.items : Array.isArray(raw?.todos) ? raw.todos : [];
  const items = list.slice(0, 30).map(step => {
    const text = String(step?.step ?? step?.content ?? step?.text ?? step?.title ?? '').trim();
    return text ? { text: clip(text, MAX_DETAIL), status: normalizePlanStatus(step?.status) } : null;
  }).filter(Boolean);
  const text = typeof raw?.text === 'string' && raw.text.trim() ? clip(raw.text.trim(), MAX_TEXT) : '';
  if (!items.length && !text) return null;
  return { kind: 'plan', ...(items.length ? { items } : {}), ...(text ? { text } : {}) };
}

// Paths inside the project are shown relative to it; anything else is shown as reported.
export function displayPath(file, root) {
  const text = String(file ?? '');
  const flavor = /^[a-zA-Z]:[\\/]/.test(root || text) ? path.win32 : path.posix;
  if (!root || !flavor.isAbsolute(text)) return text.replaceAll('\\', '/');
  const relative = flavor.relative(root, text);
  return relative && !relative.startsWith('..') && !flavor.isAbsolute(relative) ? relative.replaceAll('\\', '/') : text;
}

// Codex reports `"C:\...\powershell.exe" -Command '<what it ran>'`; show only what it ran.
export function unwrapShell(command) {
  const match = String(command ?? '').match(/^"?(?:[^"']*[\\/])?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?"?\s+(?:-NoProfile\s+)?(?:-Command|-lc|-c|\/c)\s+(.+)$/is);
  if (!match) return String(command ?? '');
  const inner = match[1].trim();
  return /^(['"]).*\1$/s.test(inner) ? inner.slice(1, -1) : inner;
}

function claudeTool(name, input, root) {
  const file = input.file_path || input.notebook_path || '';
  switch (name) {
    case 'Bash': return { action: 'command', label: 'Command', detail: input.command };
    case 'Read': return { action: 'read', label: 'Read', detail: displayPath(file, root) };
    case 'Write': return { action: 'edit', label: 'Write', detail: displayPath(file, root), file };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { action: 'edit', label: 'Edit', detail: displayPath(file, root), file };
    case 'Glob': return { action: 'search', label: 'Find files', detail: input.pattern };
    case 'Grep': return { action: 'search', label: 'Search', detail: `${input.pattern ?? ''}${input.path ? ` in ${displayPath(input.path, root)}` : ''}` };
    case 'WebSearch': return { action: 'web', label: 'Web search', detail: input.query };
    case 'WebFetch': return { action: 'web', label: 'Fetch', detail: input.url };
    case 'mcp__convoke__spawn_subagent': return subagentStep(input);
    case 'mcp__convoke_todos__todo_list':
    case 'mcp__convoke_todos__todo_add':
    case 'mcp__convoke_todos__todo_note':
    case 'mcp__convoke_todos__todo_complete':
      return todoStep(name.replace(/^mcp__convoke_todos__/, ''), input);
    default: {
      const preview = String(name || '').match(/^mcp__convoke_preview__(\w+)$/);
      if (preview) return previewStep(preview[1], input);
      const workspace = String(name || '').match(/^mcp__(workspace_[a-z0-9_]+?)__(.+)$/);
      if (workspace) return workspaceMcpStep(workspace[1], workspace[2], input);
      return { action: 'tool', label: String(name || 'Tool'), detail: '' };
    }
  }
}

// The agent operating the user's live preview.
function previewStep(tool, input = {}) {
  const labels = { preview_snapshot: 'Read preview', preview_screenshot: 'Screenshot preview', preview_click: 'Click in preview', preview_type: 'Type in preview', preview_press: 'Press key in preview', preview_navigate: 'Open page in preview', preview_console: 'Read preview console' };
  const detail = tool === 'preview_type' ? `${input.ref || ''}: ${String(input.text || '').slice(0, 120)}`
    : tool === 'preview_navigate' ? String(input.url || input.action || '')
      : tool === 'preview_press' ? String(input.key || '') : String(input.ref || '');
  return { action: 'browser', label: labels[tool] || 'Preview', detail };
}

const MAX_MCP_INPUT = 8000;
const MAX_MCP_RESULT = 16000;
// Calls to the user's own MCP servers keep their input and result, so an MCP App can render them.
function workspaceMcpStep(server, tool, input) {
  let text = '';
  try { text = JSON.stringify(input ?? {}); } catch {}
  return { action: 'tool', label: clip(`${server.replace(/^workspace_/, '')}.${tool}`, 80), detail: '', mcp: { server, tool: String(tool).slice(0, 100), ...(text.length <= MAX_MCP_INPUT ? { input: input ?? {} } : {}) } };
}

export function mcpResult(result) {
  if (!result || typeof result !== 'object') return null;
  const content = (Array.isArray(result.content) ? result.content : []).filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => ({ type: 'text', text: part.text }));
  const structured = result.structuredContent ?? result.structured_content;
  const kept = { content, ...(structured && typeof structured === 'object' ? { structuredContent: structured } : {}), ...(result.isError || result.is_error ? { isError: true } : {}) };
  let size = 0;
  try { size = JSON.stringify(kept).length; } catch { return null; }
  if (size <= MAX_MCP_RESULT) return kept;
  const text = content.map(part => part.text).join('\n');
  return { content: [{ type: 'text', text: text.slice(0, MAX_MCP_RESULT) }], truncated: true, ...(kept.isError ? { isError: true } : {}) };
}

// A delegated task, shown with the model family that ran it.
function subagentStep(input = {}) {
  const name = { gemini: 'Gemini', grok: 'Grok' }[input.provider] || 'Subagent';
  return { action: 'tool', label: `Subagent · ${name}${input.model ? ` (${String(input.model).slice(0, 60)})` : ''}`, detail: String(input.task || '').slice(0, 300) };
}

function todoStep(tool, input = {}) {
  if (tool === 'todo_list') return { action: 'read', label: 'Read TODOs', detail: '' };
  if (tool === 'todo_add') return { action: 'tool', label: 'Add TODO', detail: String(input.title || '').slice(0, 200) };
  if (tool === 'todo_note') return { action: 'tool', label: 'Update TODO note', detail: String(input.note || '').slice(0, 200) };
  if (tool === 'todo_complete') return { action: 'tool', label: 'Complete TODO', detail: String(input.task || input.reason || '').slice(0, 200) };
  return { action: 'tool', label: 'TODO', detail: '' };
}

function openCodeTool(name, input = {}, root) {
  const key = String(name || '').toLowerCase();
  const file = input.filePath || input.file_path || input.path || '';
  switch (key) {
    case 'shell': case 'bash': return { action: 'command', label: 'Command', detail: unwrapShell(input.command || input.cmd || '') };
    case 'read': return { action: 'read', label: 'Read', detail: displayPath(file, root) };
    case 'write': return { action: 'edit', label: 'Write', detail: displayPath(file, root), file };
    case 'edit': case 'multiedit': case 'patch': case 'apply_patch': return { action: 'edit', label: 'Edit', detail: displayPath(file, root), file };
    case 'glob': case 'list': return { action: 'search', label: 'Find files', detail: input.pattern || displayPath(file, root) };
    case 'grep': return { action: 'search', label: 'Search', detail: `${input.pattern ?? ''}${file ? ` in ${displayPath(file, root)}` : ''}` };
    case 'websearch': return { action: 'web', label: 'Web search', detail: input.query || '' };
    case 'webfetch': return { action: 'web', label: 'Fetch', detail: input.url || '' };
    default: return { action: 'tool', label: String(name || 'Tool'), detail: file ? displayPath(file, root) : '' };
  }
}

function openCodeToolText(content, error) {
  const parts = (Array.isArray(content) ? content : [])
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text);
  if (error?.message) parts.push(String(error.message));
  return parts.join('\n');
}

export function createActivityTracker(runtimeId, { root = '' } = {}) {
  const state = { entries: [], changedFiles: [], truncated: false };
  // Tool results arrive later and refer back to the call by ID.
  const steps = new Map();
  const thoughts = new Map();
  const thinkingBlocks = new Map();
  const plans = new Map();
  const openCodeTexts = new Map();
  const openCodeNames = new Map();
  let claudePlan = null;
  const add = entry => {
    if (state.entries.length >= MAX_ENTRIES) { state.truncated = true; return null; }
    state.entries.push(entry);
    return entry;
  };
  const changed = file => {
    const shown = displayPath(file, root);
    if (shown && !state.changedFiles.includes(shown) && state.changedFiles.length < MAX_CHANGED_FILES) state.changedFiles.push(shown);
  };
  const boundedText = text => {
    if (text.length > MAX_TEXT) state.truncated = true;
    return clip(text, MAX_TEXT);
  };

  function claude(event) {
    // Events from a nested agent would interleave with the main timeline.
    if (event.parent_tool_use_id) return false;
    if (event.type === 'stream_event') {
      const stream = event.event;
      if (stream?.type === 'message_start') thinkingBlocks.clear();
      if (stream?.type === 'content_block_start' && stream.content_block?.type === 'thinking') {
        const entry = add({ kind: 'thinking', text: boundedText(stream.content_block.thinking || ''), streaming: true });
        if (entry) thinkingBlocks.set(stream.index, entry);
        return Boolean(entry);
      }
      const delta = event.event?.delta;
      if (stream?.type === 'content_block_delta' && delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        let entry = thinkingBlocks.get(stream.index);
        if (!entry) {
          entry = add({ kind: 'thinking', text: '', streaming: true });
          if (entry) thinkingBlocks.set(stream.index, entry);
        }
        if (!entry) return false;
        entry.text = boundedText(entry.text + delta.thinking);
        return true;
      }
      if (event.event?.type !== 'content_block_delta' || delta?.type !== 'text_delta' || !delta.text) return false;
      let last = state.entries.at(-1);
      if (!(last?.kind === 'text' && last.streaming)) last = add({ kind: 'text', text: '', streaming: true });
      if (!last) return false;
      if (last.text.length >= MAX_TEXT) { state.truncated = true; return false; }
      last.text = boundedText(last.text + delta.text);
      return true;
    }
    let updated = false;
    if (event.type === 'assistant') {
      for (const [index, block] of (event.message?.content || []).entries()) {
        if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
          const streamed = thinkingBlocks.get(index);
          if (streamed) { streamed.text = boundedText(block.thinking); delete streamed.streaming; }
          else add({ kind: 'thinking', text: boundedText(block.thinking) });
          updated = true;
        } else if (block.type === 'text' && block.text?.trim()) {
          // The complete block repeats what was streamed as deltas, so it replaces that entry rather than adding one.
          const streamed = state.entries.findLast(entry => entry.kind === 'text' && entry.streaming);
          if (streamed) { streamed.text = clip(block.text, MAX_TEXT); delete streamed.streaming; }
          else add({ kind: 'text', text: clip(block.text, MAX_TEXT) });
          updated = true;
        } else if (block.type === 'tool_use') {
          if (block.name === 'TodoWrite') {
            const normalized = normalizePlan(block.input);
            if (normalized) {
              if (!claudePlan) claudePlan = add(normalized);
              else Object.assign(claudePlan, normalized);
              if (claudePlan) updated = true;
            }
            continue;
          }
          const { file, ...tool } = claudeTool(block.name, block.input || {}, root);
          const step = add({ kind: 'step', ...tool, detail: clip(tool.detail, MAX_DETAIL), status: 'running' });
          if (step) steps.set(block.id, { step, file });
          updated = true;
        }
      }
      thinkingBlocks.clear();
    } else if (event.type === 'user') {
      for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
        const known = block.type === 'tool_result' && steps.get(block.tool_use_id);
        if (!known) continue;
        const { step, file } = known;
        step.status = block.is_error ? 'failed' : 'done';
        const text = typeof block.content === 'string' ? block.content : (Array.isArray(block.content) ? block.content : []).filter(part => part.type === 'text').map(part => part.text).join('\n');
        // File contents from Read are not activity; command output and failure reasons are.
        if ((step.action === 'command' || block.is_error) && text.trim()) step.output = tail(text, MAX_OUTPUT);
        if (step.action === 'command') {
          const result = testResult(step.detail, text, Boolean(block.is_error));
          if (result?.failures.length) step.testResult = result;
        }
        if (step.action === 'edit' && !block.is_error) changed(file);
        if (step.mcp) {
          const parts = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : Array.isArray(block.content) ? block.content : [];
          const kept = mcpResult({ content: parts, isError: block.is_error });
          if (kept) step.mcp.result = kept;
        }
        updated = true;
      }
    }
    return updated;
  }

  function codex(event) {
    const item = event.item;
    if (!item || !['item.started', 'item.updated', 'item.completed'].includes(event.type)) return false;
    if (item.type === 'reasoning') {
      if (typeof item.text !== 'string' || !item.text.trim()) return false;
      let entry = item.id ? thoughts.get(item.id) : null;
      if (!entry) {
        entry = add({ kind: 'thinking', text: '' });
        if (!entry) return false;
        if (item.id) thoughts.set(item.id, entry);
      }
      entry.text = boundedText(item.text);
      return true;
    }
    if (item.type === 'plan') {
      const normalized = normalizePlan(item);
      if (!normalized) return false;
      let entry = item.id ? plans.get(item.id) : null;
      if (!entry) {
        entry = add(normalized);
        if (!entry) return false;
        if (item.id) plans.set(item.id, entry);
      } else {
        delete entry.items;
        delete entry.text;
        Object.assign(entry, normalized);
      }
      return true;
    }
    if (item.type === 'agent_message') {
      if (event.type !== 'item.completed' || !item.text?.trim()) return false;
      return Boolean(add({ kind: 'text', text: clip(item.text.trim(), MAX_TEXT) }));
    }
    let status = ['failed', 'declined'].includes(item.status) ? 'failed' : event.type === 'item.completed' ? 'done' : 'running';
    let fields;
    if (item.type === 'command_execution') {
      fields = { action: 'command', label: 'Command', detail: clip(unwrapShell(item.command), MAX_DETAIL) };
      if (item.aggregated_output?.trim()) fields.output = tail(item.aggregated_output, MAX_OUTPUT);
      if (Number.isInteger(item.exit_code)) fields.exitCode = item.exit_code;
      if (event.type === 'item.completed') {
        const result = testResult(fields.detail, item.aggregated_output, status === 'failed' || Boolean(item.exit_code));
        if (result?.failures.length) fields.testResult = result;
      }
    } else if (item.type === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      fields = { action: 'edit', label: 'Edit', detail: clip(changes.map(change => `${['add', 'delete'].includes(change.kind) ? change.kind + ' ' : ''}${displayPath(change.path, root)}`).join(', '), MAX_DETAIL) };
      if (status === 'done') for (const change of changes) changed(change.path);
    } else if (item.type === 'web_search') {
      fields = { action: 'web', label: 'Web search', detail: clip(item.query, MAX_DETAIL) };
    } else if (item.type === 'mcp_tool_call') {
      fields = item.server === 'convoke' && item.tool === 'spawn_subagent'
        ? subagentStep(item.arguments)
        : item.server === 'convoke_todos'
          ? todoStep(item.tool, item.arguments)
          : item.server === 'convoke_preview'
            ? previewStep(item.tool, item.arguments || {})
            : /^workspace_[a-z0-9_]+$/.test(item.server || '') && item.tool
              ? workspaceMcpStep(item.server, item.tool, item.arguments)
              : { action: 'tool', label: clip([item.server, item.tool].filter(Boolean).join('.') || 'Tool', 80), detail: '' };
      if (fields.mcp && event.type === 'item.completed') {
        const kept = mcpResult(item.result || (item.error ? { content: [{ type: 'text', text: String(item.error.message || item.error) }], isError: true } : null));
        if (kept) fields.mcp.result = kept;
      }
    } else if (item.type === 'error') {
      fields = { action: 'tool', label: 'Error', detail: clip(item.message, MAX_DETAIL) };
      status = 'failed';
    } else return false;
    let step = steps.get(item.id)?.step;
    if (!step) {
      step = add({ kind: 'step' });
      if (!step) return false;
      steps.set(item.id, { step });
    }
    Object.assign(step, fields, { status });
    return true;
  }

  function openCode(event) {
    // Legacy OpenCode CLI (`opencode run --format json`) emits bare text events.
    if (event.type === 'text') {
      if (typeof event.part?.text !== 'string' || !event.part.text.trim()) return false;
      return Boolean(add({ kind: 'text', text: boundedText(event.part.text) }));
    }
    const data = event.data;
    if (!data || typeof data !== 'object') return false;
    const partKey = `${data.assistantMessageID || ''}:${data.ordinal ?? 0}`;
    if (event.type === 'session.reasoning.started') {
      const entry = add({ kind: 'thinking', text: '', streaming: true });
      if (entry) thoughts.set(partKey, entry);
      return Boolean(entry);
    }
    if (event.type === 'session.reasoning.delta' && typeof data.delta === 'string' && data.delta) {
      let entry = thoughts.get(partKey);
      if (!entry) {
        entry = add({ kind: 'thinking', text: '', streaming: true });
        if (entry) thoughts.set(partKey, entry);
      }
      if (!entry) return false;
      entry.text = boundedText(entry.text + data.delta);
      return true;
    }
    if (event.type === 'session.reasoning.ended') {
      const text = typeof data.text === 'string' ? data.text : '';
      let entry = thoughts.get(partKey);
      if (entry) {
        if (text) entry.text = boundedText(text);
        delete entry.streaming;
        return true;
      }
      if (!text.trim()) return false;
      return Boolean(add({ kind: 'thinking', text: boundedText(text) }));
    }
    if (event.type === 'session.text.started') {
      const entry = add({ kind: 'text', text: '', streaming: true });
      if (entry) openCodeTexts.set(partKey, entry);
      return Boolean(entry);
    }
    if (event.type === 'session.text.delta' && typeof data.delta === 'string' && data.delta) {
      let entry = openCodeTexts.get(partKey);
      if (!entry) {
        entry = add({ kind: 'text', text: '', streaming: true });
        if (entry) openCodeTexts.set(partKey, entry);
      }
      if (!entry) return false;
      if (entry.text.length >= MAX_TEXT) { state.truncated = true; return false; }
      entry.text = boundedText(entry.text + data.delta);
      return true;
    }
    if (event.type === 'session.text.ended') {
      const text = typeof data.text === 'string' ? data.text : '';
      const entry = openCodeTexts.get(partKey);
      if (entry) {
        if (text) entry.text = boundedText(text);
        delete entry.streaming;
        return true;
      }
      if (!text.trim()) return false;
      return Boolean(add({ kind: 'text', text: boundedText(text) }));
    }
    if (event.type === 'session.tool.input.started' && data.id) {
      if (typeof data.name === 'string' && data.name) openCodeNames.set(data.id, data.name);
      return false;
    }
    if (event.type === 'session.tool.called' && data.id) {
      const name = openCodeNames.get(data.id) || data.name || 'tool';
      if (String(name).toLowerCase() === 'todowrite') {
        const normalized = normalizePlan(data.input);
        if (normalized) {
          if (!claudePlan) claudePlan = add(normalized);
          else Object.assign(claudePlan, normalized);
          return Boolean(claudePlan);
        }
        return false;
      }
      const { file, ...tool } = openCodeTool(name, data.input || {}, root);
      const step = add({ kind: 'step', ...tool, detail: clip(tool.detail, MAX_DETAIL), status: 'running' });
      if (step) steps.set(data.id, { step, file });
      return Boolean(step);
    }
    if ((event.type === 'session.tool.success' || event.type === 'session.tool.failed') && data.id) {
      const known = steps.get(data.id);
      if (!known) return false;
      const { step, file } = known;
      const failed = event.type === 'session.tool.failed';
      step.status = failed ? 'failed' : 'done';
      const text = openCodeToolText(data.content, data.error);
      if ((step.action === 'command' || failed) && text.trim()) step.output = tail(text, MAX_OUTPUT);
      if (step.action === 'command') {
        const result = testResult(step.detail, text, failed);
        if (result?.failures.length) step.testResult = result;
      }
      if (step.action === 'edit' && !failed) {
        if (file) changed(file);
        for (const item of Array.isArray(data.metadata?.files) ? data.metadata.files : []) changed(item);
      }
      return true;
    }
    if (event.type === 'session.step.ended' && Array.isArray(data.files) && data.files.length) {
      const before = state.changedFiles.length;
      for (const file of data.files) changed(file);
      return state.changedFiles.length !== before;
    }
    return false;
  }

  return {
    state,
    // Returns true when the timeline changed.
    push(event) {
      if (!event || typeof event !== 'object') return false;
      if (isOpenCodeRuntime(runtimeId)) return openCode(event);
      try { return runtimeId === 'codex' ? codex(event) : claude(event); } catch { return false; }
    },
  };
}

// The copy stored with a finished (or failed) turn. The closing text is the reply itself, so it is
// dropped here; a step that never reported back was cut short and says so.
export function finalizeActivity(state) {
  if (!state) return null;
  const entries = state.entries.map(({ streaming, ...entry }) => entry);
  while (entries.at(-1)?.kind === 'text') entries.pop();
  const kept = entries.slice(-SAVED_ENTRIES).map(entry => {
    if (entry.kind === 'plan') {
      return {
        kind: 'plan',
        ...(Array.isArray(entry.items) && entry.items.length ? { items: entry.items.slice(0, 30).map(item => ({ text: clip(item.text, MAX_DETAIL), status: item.status })) } : {}),
        ...(entry.text ? { text: clip(entry.text, SAVED_TEXT) } : {}),
      };
    }
    if (['text', 'thinking'].includes(entry.kind)) {
      return { kind: entry.kind, text: clip(entry.text, entry.kind === 'thinking' ? SAVED_THINKING : SAVED_TEXT) };
    }
    return { ...entry, status: entry.status === 'running' ? 'stopped' : entry.status, ...(entry.output ? { output: tail(entry.output, SAVED_OUTPUT) } : {}) };
  });
  return {
    entries: kept,
    changedFiles: [...state.changedFiles],
    stepCount: entries.filter(entry => entry.kind === 'step').length,
    truncated: state.truncated || entries.length > kept.length || entries.some(entry => entry.kind === 'thinking' && entry.text.length > SAVED_THINKING),
  };
}

// Structured Meta Muse-style Activity Lineage for Persistent Teammate runs.
// Every file edit, command, browser action, MCP call, and model switch is persisted
// in chronological order inside teammates/<id>/runs/<runId>.jsonl.
const LINEAGE_STATUSES = new Set([
  'ok', 'running', 'waiting_decision', 'blocked', 'skipped', 'failed', 'interrupted', 'budget_exceeded', 'paused',
]);

export function inferLineageCategory(toolName) {
  const key = String(toolName || '').toLowerCase();
  if (key.startsWith('browser.')) return 'browser';
  if (key.startsWith('mcp.')) return 'mcp';
  if (key.startsWith('git.') || key === 'command' || key === 'shell') return 'command';
  if (key.startsWith('draft.') || key.startsWith('file.') || key.startsWith('project_') || key === 'memory.update') return 'file';
  if (key.startsWith('teammate.') || key === 'model.switch') return 'model';
  if (key.startsWith('trigger.')) return 'trigger';
  if (key.startsWith('budget.')) return 'policy';
  return 'action';
}

export function normalizeLineageStep(raw = {}, { fallbackIndex = 1 } = {}) {
  const stepIndex = Number.isSafeInteger(raw.stepIndex) && raw.stepIndex >= 1 ? raw.stepIndex : fallbackIndex;
  const tier = [1, 2, 3].includes(Number(raw.tier)) ? Number(raw.tier) : 1;
  const toolName = clip(String(raw.toolName || raw.action || 'step').trim() || 'step', 120);
  const status = LINEAGE_STATUSES.has(raw.status) ? raw.status : 'ok';
  const durationMs = typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
    ? Math.round(raw.durationMs)
    : null;
  return {
    stepIndex,
    tier,
    category: typeof raw.category === 'string' && raw.category.trim() ? clip(raw.category.trim(), 32) : inferLineageCategory(toolName),
    providerId: typeof raw.providerId === 'string' && raw.providerId.trim() ? clip(raw.providerId.trim(), 60) : null,
    model: typeof raw.model === 'string' && raw.model.trim() ? clip(raw.model.trim(), 120) : null,
    toolName,
    inputSummary: raw.inputSummary != null ? clip(String(raw.inputSummary).trim(), MAX_DETAIL) : '',
    outputExcerpt: raw.outputExcerpt != null ? clip(String(raw.outputExcerpt).trim(), MAX_OUTPUT) : '',
    durationMs,
    status,
    artifactRef: typeof raw.artifactRef === 'string' && raw.artifactRef.trim() ? clip(raw.artifactRef.trim(), 240) : null,
    timestamp: typeof raw.timestamp === 'string' && raw.timestamp ? raw.timestamp : new Date().toISOString(),
  };
}

export function summarizeLineage(entries = []) {
  const providers = [];
  let totalDurationMs = 0;
  let blockedCount = 0;
  let waitingCount = 0;
  for (const step of entries) {
    if (step?.providerId && !providers.includes(step.providerId)) providers.push(step.providerId);
    if (typeof step?.durationMs === 'number' && Number.isFinite(step.durationMs)) totalDurationMs += step.durationMs;
    if (step?.status === 'blocked') blockedCount++;
    if (step?.status === 'waiting_decision') waitingCount++;
  }
  return {
    stepCount: entries.length,
    providers,
    totalDurationMs,
    blockedCount,
    waitingCount,
  };
}
