// Persistent AI Teammates: durable identity, on-disk Markdown workspace (SOUL.md, RULES.md,
// MEMORY.md), validated custom profile pictures, schedules/assignments, and revision-checked CRUD.

import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLineageStep } from './activity.js';
import { sniffImageType } from './attachments.js';
import { newConversation } from './core.js';
import { StaleRevisionError } from './features.js';
import { CHAT_RUNTIME_IDS } from './local-agents.js';
import { nextCronTime } from './loop-schedule.js';
import { validateProject } from './projects.js';
import { PFP_PRESETS, agentPfpPreset, pfpPreset } from '../public/teammate-pfp.js';

export { StaleRevisionError };

export const TEAMMATE_FILES = Object.freeze(['SOUL.md', 'RULES.md', 'MEMORY.md']);
export const TEAMMATE_STATUSES = Object.freeze(['idle', 'working', 'needs', 'done']);
export const EXECUTION_MODES = Object.freeze(['api-or-pty', 'api', 'pty']);
export const ROUTING_STEPS = Object.freeze(['observe', 'draft', 'research', 'prepare']);
export const MAX_TEAMMATES = 50;
export const MAX_ASSIGNMENTS_PER_TEAMMATE = 10;
export const MAX_RUNS_STORED = 200;
export const MAX_DECISIONS_STORED = 200;
export const MAX_PFP_BYTES = 2 * 1024 * 1024;
export const MAX_MARKDOWN_BYTES = 256 * 1024;
export const MAX_DRAFT_BYTES = 512 * 1024;
export const MAX_LINEAGE_ENTRIES = 500;

const ALLOWED_PFP_TYPES = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
});
const TEAMMATE_ID_RE = /^tm_[a-z0-9][a-z0-9_-]{0,61}$/;
const SAFE_RUN_ID_RE = /^run_[a-zA-Z0-9_-]{4,80}$/;

function failure(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

export function teammatesRoot(env = process.env, stateFilename = null) {
  if (typeof env.CONVOKE_TEAMMATES_DIR === 'string' && env.CONVOKE_TEAMMATES_DIR.trim()) {
    return path.resolve(env.CONVOKE_TEAMMATES_DIR.trim());
  }
  const base = stateFilename || env.DATA_FILE || path.join(os.homedir(), '.convoke', 'state.json');
  return path.join(path.dirname(path.resolve(base)), 'teammates');
}

export function slugifyTeammate(name) {
  const slug = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return slug || 'teammate';
}

export function validateTeammateId(id) {
  if (typeof id !== 'string' || !TEAMMATE_ID_RE.test(id)) throw failure('Invalid teammate ID.', 400);
  return id;
}

export function teammateDir(root, id) {
  validateTeammateId(id);
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, id);
  const rel = path.relative(resolvedRoot, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    throw failure('Invalid teammate workspace path.', 400);
  }
  return target;
}

export function atomicWriteFileSync(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(filePath)}.${randomUUID().slice(0, 8)}.tmp`);
  try {
    fs.writeFileSync(temp, content, { mode: 0o600 });
    fs.renameSync(temp, filePath);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
}

function cleanText(value, label, { max = 240, required = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) throw failure(`Provide a ${label}.`);
  if (text.length > max) throw failure(`Keep ${label} under ${max} characters.`);
  return text;
}

function cleanStringList(value, { maxItems = 30, maxLen = 120, pattern = null, label = 'items' } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw failure(`${label} must be a list.`);
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') throw failure(`Each entry in ${label} must be text.`);
    const clean = item.trim().slice(0, maxLen);
    if (!clean || seen.has(clean)) continue;
    if (pattern && !pattern.test(clean)) throw failure(`Invalid entry in ${label}: ${clean}`);
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanDomain(raw) {
  const value = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/:\d+$/, '');
  if (!value || value.length > 253 || !/^[a-z0-9.-]+$/.test(value) || value.startsWith('.') || value.endsWith('.') || value.includes('..')) {
    throw failure(`Invalid domain: ${raw}`);
  }
  return value;
}

function normalizePermissions(input, fallback = null) {
  const base = fallback || {
    observe: 'auto',
    prepare: 'auto',
    externalAct: 'always-ask',
    allowedMcpServers: [],
    allowedDomains: [],
    mcpToolTiers: {},
  };
  if (input === undefined || input === null) {
    return {
      ...base,
      allowedMcpServers: [...base.allowedMcpServers],
      allowedDomains: [...base.allowedDomains],
      mcpToolTiers: { ...(base.mcpToolTiers || {}) },
    };
  }
  if (typeof input !== 'object' || Array.isArray(input)) throw failure('Permissions must be an object.');
  const observe = input.observe === undefined ? base.observe : input.observe;
  const prepare = input.prepare === undefined ? base.prepare : input.prepare;
  const externalAct = input.externalAct === undefined ? base.externalAct : input.externalAct;
  if (!['auto', 'ask'].includes(observe)) throw failure('Observe permission must be "auto" or "ask".');
  if (!['auto', 'ask'].includes(prepare)) throw failure('Prepare permission must be "auto" or "ask".');
  // Security guardrail: irreversible Tier 3 external actions must never silently auto-approve.
  if (externalAct !== 'always-ask') {
    throw failure('External actions (Tier 3) must always require host approval ("always-ask"). Silent auto-approval is not allowed.');
  }
  const allowedMcpServers = input.allowedMcpServers === undefined
    ? [...base.allowedMcpServers]
    : cleanStringList(input.allowedMcpServers, { maxItems: 30, maxLen: 80, pattern: /^[\w.-]+$/, label: 'allowedMcpServers' });
  const allowedDomains = input.allowedDomains === undefined
    ? [...base.allowedDomains]
    : [...new Set((Array.isArray(input.allowedDomains) ? input.allowedDomains : (() => { throw failure('allowedDomains must be a list.'); })())
      .map(cleanDomain))].slice(0, 50);
  let mcpToolTiers = { ...(base.mcpToolTiers || {}) };
  if (input.mcpToolTiers !== undefined) {
    if (!input.mcpToolTiers || typeof input.mcpToolTiers !== 'object' || Array.isArray(input.mcpToolTiers)) {
      throw failure('mcpToolTiers must be an object.');
    }
    mcpToolTiers = {};
    for (const [key, tier] of Object.entries(input.mcpToolTiers)) {
      if (/^[\w.-]{1,140}$/.test(key) && [1, 2, 3].includes(Number(tier))) {
        mcpToolTiers[key] = Number(tier);
      }
    }
  }
  return { observe, prepare, externalAct: 'always-ask', allowedMcpServers, allowedDomains, mcpToolTiers };
}

function normalizeRouting(input, fallback = null) {
  const base = fallback || {
    defaultRuntimeId: 'codex',
    stepOverrides: {},
    executionMode: 'api-or-pty',
    fallbackRuntimeIds: [],
  };
  if (input === undefined || input === null) {
    return { ...base, stepOverrides: { ...base.stepOverrides }, fallbackRuntimeIds: [...base.fallbackRuntimeIds] };
  }
  if (typeof input !== 'object' || Array.isArray(input)) throw failure('Routing must be an object.');
  const defaultRuntimeId = input.defaultRuntimeId === undefined ? base.defaultRuntimeId : String(input.defaultRuntimeId || '').trim();
  if (defaultRuntimeId !== 'auto' && !CHAT_RUNTIME_IDS.includes(defaultRuntimeId)) {
    throw failure(`Unsupported default provider: ${defaultRuntimeId}`);
  }
  const executionMode = input.executionMode === undefined ? base.executionMode : input.executionMode;
  if (!EXECUTION_MODES.includes(executionMode)) throw failure(`Execution mode must be one of: ${EXECUTION_MODES.join(', ')}.`);
  let stepOverrides = { ...base.stepOverrides };
  if (input.stepOverrides !== undefined) {
    if (!input.stepOverrides || typeof input.stepOverrides !== 'object' || Array.isArray(input.stepOverrides)) {
      throw failure('stepOverrides must be an object.');
    }
    stepOverrides = {};
    for (const [step, runtimeId] of Object.entries(input.stepOverrides)) {
      if (!ROUTING_STEPS.includes(step)) continue;
      if (!runtimeId) continue;
      if (!CHAT_RUNTIME_IDS.includes(runtimeId)) throw failure(`Unsupported provider for ${step}: ${runtimeId}`);
      stepOverrides[step] = runtimeId;
    }
  }
  const fallbackRuntimeIds = input.fallbackRuntimeIds === undefined
    ? [...base.fallbackRuntimeIds]
    : cleanStringList(input.fallbackRuntimeIds, { maxItems: 8, maxLen: 40, label: 'fallbackRuntimeIds' })
      .filter(id => {
        if (!CHAT_RUNTIME_IDS.includes(id)) throw failure(`Unsupported fallback provider: ${id}`);
        return id !== defaultRuntimeId;
      });
  return { defaultRuntimeId, stepOverrides, executionMode, fallbackRuntimeIds };
}

function normalizeBudget(input, fallback = null) {
  const base = fallback || { maxTokensPerRun: 80000, maxStepsPerRun: 25, maxConcurrentRuns: 1 };
  if (input === undefined || input === null) return { ...base };
  if (typeof input !== 'object' || Array.isArray(input)) throw failure('Budget must be an object.');
  const maxTokensPerRun = input.maxTokensPerRun === undefined ? base.maxTokensPerRun : Number(input.maxTokensPerRun);
  const maxStepsPerRun = input.maxStepsPerRun === undefined ? base.maxStepsPerRun : Number(input.maxStepsPerRun);
  const maxConcurrentRuns = input.maxConcurrentRuns === undefined ? base.maxConcurrentRuns : Number(input.maxConcurrentRuns);
  if (!Number.isSafeInteger(maxTokensPerRun) || maxTokensPerRun < 1000 || maxTokensPerRun > 2_000_000) {
    throw failure('maxTokensPerRun must be an integer between 1,000 and 2,000,000.');
  }
  if (!Number.isSafeInteger(maxStepsPerRun) || maxStepsPerRun < 1 || maxStepsPerRun > 100) {
    throw failure('maxStepsPerRun must be an integer between 1 and 100.');
  }
  if (!Number.isSafeInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > 4) {
    throw failure('maxConcurrentRuns must be an integer between 1 and 4.');
  }
  return { maxTokensPerRun, maxStepsPerRun, maxConcurrentRuns };
}

function normalizeWorkspace(data, id, input, fallback = null) {
  const base = fallback || {
    repoPath: null,
    folderId: null,
    useWorktree: true,
    browserPartition: `persist:teammate-${id}`,
  };
  if (input === undefined || input === null) return { ...base, browserPartition: `persist:teammate-${id}` };
  if (typeof input !== 'object' || Array.isArray(input)) throw failure('Workspace must be an object.');
  const repoPath = input.repoPath === undefined ? base.repoPath
    : input.repoPath === null || input.repoPath === '' ? null
      : cleanText(input.repoPath, 'repository path', { max: 500 });
  let folderId = input.folderId === undefined ? base.folderId : (input.folderId || null);
  if (folderId && !(data.folders || []).some(folder => folder.id === folderId)) {
    throw failure('Folder not found.');
  }
  const useWorktree = input.useWorktree === undefined ? base.useWorktree : Boolean(input.useWorktree);
  return {
    repoPath,
    folderId,
    useWorktree,
    browserPartition: `persist:teammate-${id}`,
  };
}

// A local teammate's repository goes through the same checks as a project folder attached to a chat:
// it must exist, links are resolved, and home, system and credential folders are refused. A remote
// host's path names a folder on that machine, so it cannot be checked here.
function checkRepoPath(workspace, host, validate = validateProject) {
  if (!workspace.repoPath || host?.kind !== 'local') return workspace;
  try { return { ...workspace, repoPath: validate({ path: workspace.repoPath, access: 'read' }).path }; }
  catch (error) { throw failure(error.message); }
}

function normalizeHost(input, fallback = null) {
  const base = fallback || { kind: 'local', machineId: null };
  if (input === undefined || input === null) return { ...base };
  if (typeof input !== 'object' || Array.isArray(input)) throw failure('Host must be an object.');
  const kind = input.kind === undefined ? base.kind : input.kind;
  if (!['local', 'remote'].includes(kind)) throw failure('Host kind must be "local" or "remote".');
  const machineId = kind === 'local' ? null : (typeof input.machineId === 'string' && input.machineId.trim() ? input.machineId.trim().slice(0, 80) : null);
  return { kind, machineId };
}

function normalizePfp(id, input, fallback = null) {
  const defaultPreset = agentPfpPreset(id);
  const base = fallback || { kind: 'builtin', preset: defaultPreset, customAsset: null };
  if (input === undefined || input === null) return { ...base };
  if (typeof input !== 'object' || Array.isArray(input)) throw failure('Pfp must be an object.');
  const preset = input.preset !== undefined ? (Object.hasOwn(PFP_PRESETS, input.preset) ? input.preset : pfpPreset(input.preset)) : base.preset;
  const customAsset = input.customAsset !== undefined ? (typeof input.customAsset === 'string' && /^avatar\.(png|jpg|webp)$/.test(input.customAsset) ? input.customAsset : null) : base.customAsset;
  const kind = customAsset ? 'custom' : 'builtin';
  return { kind, preset, customAsset, ...(base.updatedAt ? { updatedAt: base.updatedAt } : {}) };
}

export function migrateTeammates(data) {
  if (!Array.isArray(data.teammates)) data.teammates = [];
  if (!Array.isArray(data.teammateAssignments)) data.teammateAssignments = [];
  if (!Array.isArray(data.teammateRuns)) data.teammateRuns = [];
  if (!Array.isArray(data.teammateDecisions)) data.teammateDecisions = [];
  const folderIds = new Set((data.folders || []).map(folder => folder.id));
  const teammateIds = new Set();
  const normalized = [];
  for (const item of data.teammates) {
    if (!item || typeof item !== 'object' || !TEAMMATE_ID_RE.test(item.id || '') || teammateIds.has(item.id)) continue;
    teammateIds.add(item.id);
    const workspace = {
      repoPath: typeof item.workspace?.repoPath === 'string' && item.workspace.repoPath.trim() ? item.workspace.repoPath.trim() : null,
      folderId: item.workspace?.folderId && folderIds.has(item.workspace.folderId) ? item.workspace.folderId : null,
      useWorktree: item.workspace?.useWorktree !== false,
      browserPartition: `persist:teammate-${item.id}`,
    };
    let permissions;
    try { permissions = normalizePermissions({ ...(item.permissions || {}), externalAct: 'always-ask' }); }
    catch { permissions = normalizePermissions(null); }
    let routing;
    try { routing = normalizeRouting(item.routing); }
    catch { routing = normalizeRouting(null); }
    let budget;
    try { budget = normalizeBudget(item.budget); }
    catch { budget = normalizeBudget(null); }
    normalized.push({
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : item.id,
      slug: typeof item.slug === 'string' && item.slug.trim() ? item.slug.trim().slice(0, 48) : slugifyTeammate(item.name || item.id),
      summary: typeof item.summary === 'string' ? item.summary.trim().slice(0, 240) : '',
      conversationId: typeof item.conversationId === 'string' && item.conversationId ? item.conversationId : null,
      pfp: normalizePfp(item.id, item.pfp),
      host: normalizeHost(item.host),
      workspace,
      routing,
      permissions,
      budget,
      status: TEAMMATE_STATUSES.includes(item.status) ? item.status : 'idle',
      statusLine: typeof item.statusLine === 'string' ? item.statusLine.trim().slice(0, 160) : '',
      paused: Boolean(item.paused),
      revision: Number.isSafeInteger(item.revision) && item.revision >= 1 ? item.revision : 1,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
    });
  }
  data.teammates = normalized;
  data.teammateAssignments = data.teammateAssignments.filter(item => item && typeof item.id === 'string' && teammateIds.has(item.teammateId));
  data.teammateRuns = data.teammateRuns.filter(item => item && typeof item.id === 'string' && teammateIds.has(item.teammateId)).slice(-MAX_RUNS_STORED);
  data.teammateDecisions = data.teammateDecisions.filter(item => item && typeof item.id === 'string' && teammateIds.has(item.teammateId)).slice(-MAX_DECISIONS_STORED);
}

export function cleanupFolderTeammates(data, folderId) {
  for (const teammate of data.teammates || []) {
    if (teammate.workspace?.folderId === folderId) teammate.workspace.folderId = null;
  }
}

function generateTeammateId(data, name) {
  const baseSlug = slugifyTeammate(name).replace(/-/g, '_').slice(0, 32) || 'teammate';
  const candidate = `tm_${baseSlug}`;
  if (!(data.teammates || []).some(item => item.id === candidate)) return candidate;
  for (let attempt = 0; attempt < 16; attempt++) {
    const suffix = randomBytes(3).toString('hex');
    const id = `tm_${baseSlug.slice(0, 24)}_${suffix}`;
    if (!(data.teammates || []).some(item => item.id === id)) return id;
  }
  return `tm_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function defaultSoulMarkdown({ name, summary, instruction }) {
  const lines = [
    `# ${name}`,
    '',
    '## Role',
    summary || `Persistent AI teammate responsible for ${name}.`,
    '',
    '## Scope & Definition of Done',
    instruction || 'Observe changes silently, prepare clear drafts locally, and ask before any external write.',
    '',
    '## Tone',
    'Concise, evidence-backed, and calm. Stay quiet when nothing meaningful changed.',
    '',
  ];
  return lines.join('\n');
}

function defaultRulesMarkdown() {
  return '# Standing Rules\n\n<!-- Rules added via "Remember that" are appended here automatically. -->\n';
}

function defaultMemoryMarkdown({ name }) {
  return `# ${name} Memory\n\n<!-- Durable checkpoints (last reported SHA, PR, timestamps, notes). -->\n`;
}

export function ensureTeammateWorkspace(root, teammate, initial = {}) {
  const dir = teammateDir(root, teammate.id);
  fs.mkdirSync(path.join(dir, 'drafts'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'runs'), { recursive: true, mode: 0o700 });
  const defaults = {
    'SOUL.md': typeof initial.soul === 'string' && initial.soul.trim()
      ? initial.soul
      : defaultSoulMarkdown({ name: teammate.name, summary: teammate.summary, instruction: initial.instruction }),
    'RULES.md': typeof initial.rules === 'string' && initial.rules.trim()
      ? initial.rules
      : defaultRulesMarkdown(),
    'MEMORY.md': typeof initial.memory === 'string' && initial.memory.trim()
      ? initial.memory
      : defaultMemoryMarkdown({ name: teammate.name }),
  };
  for (const name of TEAMMATE_FILES) {
    const target = path.join(dir, name);
    if (!fs.existsSync(target)) atomicWriteFileSync(target, defaults[name]);
  }
  return dir;
}

export function readTeammateFile(root, id, name) {
  if (!TEAMMATE_FILES.includes(name)) throw failure(`Only ${TEAMMATE_FILES.join(', ')} can be accessed.`, 400);
  const filePath = path.join(teammateDir(root, id), name);
  if (!fs.existsSync(filePath)) return '';
  return fs.readFileSync(filePath, 'utf8');
}

export function writeTeammateFile(root, id, name, content) {
  if (!TEAMMATE_FILES.includes(name)) throw failure(`Only ${TEAMMATE_FILES.join(', ')} can be edited.`, 400);
  if (typeof content !== 'string') throw failure('File content must be UTF-8 text.');
  if (content.includes('\0') || Buffer.byteLength(content, 'utf8') > MAX_MARKDOWN_BYTES) {
    throw failure(`Markdown files must be valid UTF-8 text under ${Math.round(MAX_MARKDOWN_BYTES / 1024)} KB.`);
  }
  const filePath = path.join(teammateDir(root, id), name);
  atomicWriteFileSync(filePath, content);
  return { name, content, updatedAt: new Date().toISOString() };
}

export function appendTeammateRule(root, id, ruleText) {
  const clean = String(ruleText || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) throw failure('Provide a rule to remember.');
  if (clean.length > 500) throw failure('Keep remembered rules under 500 characters.');
  const existing = readTeammateFile(root, id, 'RULES.md');
  const normalizedLines = existing.split(/\r?\n/).map(line => line.replace(/^[-*]\s+/, '').trim().toLowerCase());
  if (normalizedLines.includes(clean.toLowerCase())) {
    return { added: false, rule: clean, content: existing };
  }
  const base = existing.trim() ? existing.replace(/\s+$/, '') : '# Standing Rules';
  const next = `${base}\n- ${clean}\n`;
  writeTeammateFile(root, id, 'RULES.md', next);
  return { added: true, rule: clean, content: next };
}

export function appendTeammateMemory(root, id, entryText, { stamp = new Date().toISOString() } = {}) {
  const clean = String(entryText || '').trim();
  if (!clean) return readTeammateFile(root, id, 'MEMORY.md');
  const existing = readTeammateFile(root, id, 'MEMORY.md');
  const base = existing.trim() ? existing.replace(/\s+$/, '') : '# Memory';
  const next = `${base}\n\n## ${stamp}\n${clean}\n`;
  const trimmed = Buffer.byteLength(next, 'utf8') > MAX_MARKDOWN_BYTES
    ? next.slice(-MAX_MARKDOWN_BYTES)
    : next;
  writeTeammateFile(root, id, 'MEMORY.md', trimmed);
  return trimmed;
}

export function cleanDraftFilename(name) {
  const base = path.basename(String(name || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^\.+/, '');
  if (!base || base.length > 100) throw failure('Invalid draft filename.');
  return base;
}

export function writeTeammateDraft(root, id, filename, content) {
  if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content, 'utf8') > MAX_DRAFT_BYTES) {
    throw failure('Draft content must be UTF-8 text under 512 KB.');
  }
  const safeName = cleanDraftFilename(filename);
  const draftDir = path.join(teammateDir(root, id), 'drafts');
  const filePath = path.join(draftDir, safeName);
  atomicWriteFileSync(filePath, content);
  return `drafts/${safeName}`;
}

export function readTeammateDraft(root, id, relativePath) {
  const clean = String(relativePath || '').replace(/\\/g, '/').replace(/^drafts\//, '');
  const safeName = cleanDraftFilename(clean);
  const filePath = path.join(teammateDir(root, id), 'drafts', safeName);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

export function listTeammateDrafts(root, id) {
  const draftDir = path.join(teammateDir(root, id), 'drafts');
  if (!fs.existsSync(draftDir)) return [];
  return fs.readdirSync(draftDir)
    .filter(name => !name.startsWith('.'))
    .map(name => `drafts/${name}`)
    .sort();
}

function lineagePath(root, id, runId) {
  if (typeof runId !== 'string' || !SAFE_RUN_ID_RE.test(runId)) throw failure('Invalid run ID.');
  return path.join(teammateDir(root, id), 'runs', `${runId}.jsonl`);
}

export function appendRunLineage(root, id, runId, entry) {
  const filePath = lineagePath(root, id, runId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const existing = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean)
    : [];
  const normalized = normalizeLineageStep(entry, { fallbackIndex: existing.length + 1 });
  const next = [...existing, JSON.stringify(normalized)].slice(-MAX_LINEAGE_ENTRIES);
  atomicWriteFileSync(filePath, `${next.join('\n')}\n`);
  return { count: next.length, entry: normalized };
}

export function readRunLineage(root, id, runId) {
  const filePath = lineagePath(root, id, runId);
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

// Pure-Node metadata stripping for PNG, JPEG, and WebP so uploaded Pfp photos carry no EXIF/XMP/text chunks.
const PNG_KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs', 'bKGD']);

function stripPngMetadata(buffer) {
  if (buffer.length < 8) return buffer;
  const parts = [buffer.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    const total = 12 + length;
    if (offset + total > buffer.length) return buffer;
    if (PNG_KEEP_CHUNKS.has(type)) parts.push(buffer.subarray(offset, offset + total));
    offset += total;
    if (type === 'IEND') break;
  }
  return parts.length >= 2 ? Buffer.concat(parts) : buffer;
}

function stripJpegMetadata(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return buffer;
  const parts = [buffer.subarray(0, 2)];
  let offset = 2;
  while (offset + 2 <= buffer.length) {
    if (buffer[offset] !== 0xff) return buffer;
    while (offset < buffer.length && buffer[offset] === 0xff) offset++;
    if (offset >= buffer.length) break;
    const marker = buffer[offset++];
    // EOI or standalone markers (RST0..RST7, TEM)
    if (marker === 0xd9) {
      parts.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (offset + 2 > buffer.length) return buffer;
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.length) return buffer;
    // SOS (0xDA): copy header and all remaining entropy-coded data through EOI.
    if (marker === 0xda) {
      parts.push(Buffer.from([0xff, marker]), buffer.subarray(offset));
      break;
    }
    // Strip APP1..APP15 (EXIF/XMP/Adobe/IPTC) and COM (0xFE) comments; keep JFIF APP0 and image tables.
    const isMetadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadata) {
      parts.push(Buffer.from([0xff, marker]), buffer.subarray(offset, offset + segLen));
    }
    offset += segLen;
  }
  return Buffer.concat(parts);
}

function stripWebpMetadata(buffer) {
  if (buffer.length < 12 || buffer.subarray(0, 4).toString('latin1') !== 'RIFF' || buffer.subarray(8, 12).toString('latin1') !== 'WEBP') {
    return buffer;
  }
  const chunks = [];
  let offset = 12;
  let hasVp8x = false;
  while (offset + 8 <= buffer.length) {
    const fourcc = buffer.subarray(offset, offset + 4).toString('latin1');
    const size = buffer.readUInt32LE(offset + 4);
    const padded = size + (size % 2);
    if (offset + 8 + size > buffer.length) return buffer;
    const end = Math.min(buffer.length, offset + 8 + padded);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const slice = Buffer.from(buffer.subarray(offset, end));
      if (fourcc === 'VP8X' && slice.length >= 12) {
        hasVp8x = true;
        // Clear EXIF (bit 3) and XMP (bit 2) flags in VP8X header byte 8.
        slice[8] &= ~0x0c;
      }
      chunks.push(slice);
    }
    offset += 8 + padded;
  }
  if (!chunks.length) return buffer;
  if (!hasVp8x && chunks.length === 1) return buffer;
  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + payload.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, payload]);
}

export function stripImageMetadata(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer)) return buffer;
  if (mimeType === 'image/png') return stripPngMetadata(buffer);
  if (mimeType === 'image/jpeg') return stripJpegMetadata(buffer);
  if (mimeType === 'image/webp') return stripWebpMetadata(buffer);
  return buffer;
}

export function findTeammate(data, id) {
  return (data.teammates || []).find(item => item.id === id) || null;
}

export function saveTeammatePfp(data, root, id, buffer) {
  const teammate = findTeammate(data, id);
  if (!teammate) throw failure('Teammate not found.', 404);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw failure('Upload a PNG, JPEG, or WebP image.');
  if (buffer.length > MAX_PFP_BYTES) throw failure('Profile pictures must be 2 MB or smaller.', 413);
  const mime = sniffImageType(buffer);
  const ext = mime && ALLOWED_PFP_TYPES[mime];
  if (!ext) throw failure('Only PNG, JPEG, and WebP images are supported for teammate profile pictures.');
  const stripped = stripImageMetadata(buffer, mime);
  const dir = teammateDir(root, id);
  const filename = `avatar${ext}`;
  const target = path.join(dir, filename);
  atomicWriteFileSync(target, stripped);
  for (const otherExt of Object.values(ALLOWED_PFP_TYPES)) {
    if (otherExt === ext) continue;
    try { fs.rmSync(path.join(dir, `avatar${otherExt}`), { force: true }); } catch {}
  }
  const now = new Date().toISOString();
  teammate.pfp = { kind: 'custom', preset: teammate.pfp?.preset || agentPfpPreset(id), customAsset: filename, updatedAt: now };
  teammate.revision = (teammate.revision || 1) + 1;
  teammate.updatedAt = now;
  return { teammate, type: mime, size: stripped.length };
}

export function deleteTeammatePfp(data, root, id) {
  const teammate = findTeammate(data, id);
  if (!teammate) throw failure('Teammate not found.', 404);
  const dir = teammateDir(root, id);
  for (const ext of Object.values(ALLOWED_PFP_TYPES)) {
    try { fs.rmSync(path.join(dir, `avatar${ext}`), { force: true }); } catch {}
  }
  const now = new Date().toISOString();
  teammate.pfp = { kind: 'builtin', preset: teammate.pfp?.preset || agentPfpPreset(id), customAsset: null };
  teammate.revision = (teammate.revision || 1) + 1;
  teammate.updatedAt = now;
  return teammate;
}

export function readTeammatePfp(data, root, id) {
  const teammate = findTeammate(data, id);
  if (!teammate?.pfp?.customAsset) throw failure('No custom profile picture.', 404);
  const asset = teammate.pfp.customAsset;
  if (!/^avatar\.(png|jpg|webp)$/.test(asset)) throw failure('Invalid profile picture.', 404);
  const filePath = path.join(teammateDir(root, id), asset);
  if (!fs.existsSync(filePath)) throw failure('Profile picture unavailable.', 404);
  const body = fs.readFileSync(filePath);
  const type = sniffImageType(body);
  if (!type || !ALLOWED_PFP_TYPES[type]) throw failure('Profile picture corrupted.', 404);
  return { type, body };
}

export function computeNextTriggerAt(trigger, now = Date.now()) {
  if (!trigger || trigger.kind === 'manual') return null;
  if (trigger.kind === 'cron') {
    const nextMs = nextCronTime(trigger.expr, now);
    return new Date(nextMs).toISOString();
  }
  if (trigger.kind === 'interval') {
    const ms = trigger.everyMinutes * 60_000;
    return new Date(now + ms).toISOString();
  }
  return null;
}

export function normalizeTrigger(trigger) {
  if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger)) return { kind: 'manual' };
  const kind = trigger.kind || 'manual';
  if (kind === 'manual') return { kind: 'manual' };
  if (kind === 'cron') {
    const expr = cleanText(trigger.expr, 'cron expression', { max: 120, required: true });
    // Validate cron syntax immediately.
    nextCronTime(expr, Date.now());
    const timezone = typeof trigger.timezone === 'string' && trigger.timezone.trim() ? trigger.timezone.trim().slice(0, 60) : 'local';
    return { kind: 'cron', expr, timezone };
  }
  if (kind === 'interval') {
    const everyMinutes = Number(trigger.everyMinutes);
    if (!Number.isSafeInteger(everyMinutes) || everyMinutes < 1 || everyMinutes > 60 * 24 * 30) {
      throw failure('Interval must be an integer between 1 minute and 30 days.');
    }
    return { kind: 'interval', everyMinutes };
  }
  throw failure('Trigger kind must be "cron", "interval", or "manual".');
}

export function createAssignment(data, teammateId, input = {}, { now = Date.now() } = {}) {
  const teammate = findTeammate(data, teammateId);
  if (!teammate) throw failure('Teammate not found.', 404);
  const existing = (data.teammateAssignments || []).filter(item => item.teammateId === teammateId);
  if (existing.length >= MAX_ASSIGNMENTS_PER_TEAMMATE) {
    throw failure(`Each teammate can have up to ${MAX_ASSIGNMENTS_PER_TEAMMATE} assignments.`);
  }
  const title = cleanText(input.title || `${teammate.name} check`, 'assignment title', { max: 100, required: true });
  const instruction = cleanText(input.instruction, 'assignment instruction', { max: 12000, required: true });
  const trigger = normalizeTrigger(input.trigger);
  const quietIfNoChange = input.quietIfNoChange !== false;
  const enabled = input.enabled !== false;
  const assignment = {
    id: `asg_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    teammateId,
    title,
    instruction,
    trigger,
    quietIfNoChange,
    nextAt: enabled ? computeNextTriggerAt(trigger, now) : null,
    lastRunId: null,
    enabled,
    revision: 1,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  data.teammateAssignments.push(assignment);
  return assignment;
}

export function updateAssignment(data, assignmentId, patch = {}, { revision, now = Date.now() } = {}) {
  const assignment = (data.teammateAssignments || []).find(item => item.id === assignmentId);
  if (!assignment) throw failure('Assignment not found.', 404);
  if (revision !== undefined) {
    if (!Number.isSafeInteger(revision)) throw failure('Revision must be an integer.');
    if (revision !== assignment.revision) {
      throw new StaleRevisionError('This assignment changed in another window. Reload to see the latest version.');
    }
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw failure('Provide assignment updates.');
  if (patch.title !== undefined) assignment.title = cleanText(patch.title, 'assignment title', { max: 100, required: true });
  if (patch.instruction !== undefined) assignment.instruction = cleanText(patch.instruction, 'assignment instruction', { max: 12000, required: true });
  let recomputeNext = false;
  if (patch.trigger !== undefined) {
    assignment.trigger = normalizeTrigger(patch.trigger);
    recomputeNext = true;
  }
  if (patch.quietIfNoChange !== undefined) assignment.quietIfNoChange = Boolean(patch.quietIfNoChange);
  if (patch.enabled !== undefined) {
    const nextEnabled = Boolean(patch.enabled);
    if (nextEnabled !== assignment.enabled) recomputeNext = true;
    assignment.enabled = nextEnabled;
  }
  if (recomputeNext) {
    assignment.nextAt = assignment.enabled ? computeNextTriggerAt(assignment.trigger, now) : null;
  }
  assignment.revision = (assignment.revision || 1) + 1;
  assignment.updatedAt = new Date(now).toISOString();
  return assignment;
}

export function deleteAssignment(data, assignmentId) {
  const index = (data.teammateAssignments || []).findIndex(item => item.id === assignmentId);
  if (index < 0) throw failure('Assignment not found.', 404);
  const [removed] = data.teammateAssignments.splice(index, 1);
  return removed;
}

export function createTeammate(data, root, input = {}, { now = Date.now(), validateRepo = validateProject } = {}) {
  migrateTeammates(data);
  if (data.teammates.length >= MAX_TEAMMATES) throw failure(`Teammate limit reached (${MAX_TEAMMATES}).`);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('Provide teammate details.');
  const name = cleanText(input.name, 'teammate name', { max: 80, required: true });
  const summary = cleanText(input.summary || '', 'summary', { max: 240, required: false });
  const id = input.id ? validateTeammateId(input.id) : generateTeammateId(data, name);
  if (data.teammates.some(item => item.id === id)) throw failure('A teammate with that ID already exists.', 409);

  const slug = slugifyTeammate(input.slug || name);
  const workspace = normalizeWorkspace(data, id, input.workspace || {
    repoPath: input.repoPath ?? null,
    folderId: input.folderId ?? null,
    useWorktree: input.useWorktree ?? true,
  });
  const routing = normalizeRouting(input.routing || (input.runtimeId ? { defaultRuntimeId: input.runtimeId } : undefined));
  const permissions = normalizePermissions(input.permissions);
  const budget = normalizeBudget(input.budget);
  const host = normalizeHost(input.host);
  Object.assign(workspace, checkRepoPath(workspace, host, validateRepo));
  const pfp = normalizePfp(id, input.pfp);
  const iso = new Date(now).toISOString();

  // Dedicated 1:1 conversation bound to this teammate. Memory, rules, and assignments stay on the teammate.
  const room = newConversation(data, name, { folderId: workspace.folderId || null });
  room.teammateId = id;
  if (workspace.repoPath) {
    room.project = { path: workspace.repoPath, access: 'read' };
  }

  const teammate = {
    id,
    name,
    slug,
    summary,
    conversationId: room.id,
    pfp,
    host,
    workspace,
    routing,
    permissions,
    budget,
    status: 'idle',
    statusLine: '',
    paused: Boolean(input.paused),
    revision: 1,
    createdAt: iso,
    updatedAt: iso,
  };
  data.teammates.push(teammate);
  ensureTeammateWorkspace(root, teammate, {
    soul: input.soul,
    rules: input.rules,
    memory: input.memory,
    instruction: input.instruction || input.assignment?.instruction,
  });

  let assignment = null;
  if (input.assignment?.instruction || input.instruction) {
    const asgInput = input.assignment || {
      title: input.assignmentTitle || `${name} routine`,
      instruction: input.instruction,
      trigger: input.trigger || { kind: 'manual' },
      quietIfNoChange: input.quietIfNoChange !== false,
    };
    assignment = createAssignment(data, id, asgInput, { now });
    if (assignment.nextAt && !teammate.paused) {
      teammate.statusLine = `Next check ${formatShortTime(assignment.nextAt)}`;
    }
  }

  return { teammate, conversation: room, assignment };
}

export function formatShortTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function updateTeammate(data, root, id, patch = {}, { revision, now = Date.now(), validateRepo = validateProject } = {}) {
  const teammate = findTeammate(data, id);
  if (!teammate) throw failure('Teammate not found.', 404);
  if (revision !== undefined) {
    if (!Number.isSafeInteger(revision)) throw failure('Include an integer revision.');
    if (revision !== teammate.revision) {
      throw new StaleRevisionError('This teammate changed in another window. Reload to see the latest version.');
    }
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw failure('Provide teammate updates.');

  if (patch.name !== undefined) {
    teammate.name = cleanText(patch.name, 'teammate name', { max: 80, required: true });
    teammate.slug = slugifyTeammate(patch.slug || teammate.name);
    const room = (data.conversations || []).find(item => item.id === teammate.conversationId);
    if (room) room.title = teammate.name;
  }
  if (patch.summary !== undefined) teammate.summary = cleanText(patch.summary, 'summary', { max: 240 });
  if (patch.pfp !== undefined) teammate.pfp = normalizePfp(id, patch.pfp, teammate.pfp);
  if (patch.host !== undefined) teammate.host = normalizeHost(patch.host, teammate.host);
  if (patch.workspace !== undefined || patch.host !== undefined) {
    const previous = teammate.workspace?.repoPath || null;
    const next = patch.workspace === undefined ? teammate.workspace : normalizeWorkspace(data, id, patch.workspace, teammate.workspace);
    teammate.workspace = checkRepoPath(next, teammate.host, validateRepo);
    const repoPath = teammate.workspace.repoPath;
    const room = (data.conversations || []).find(item => item.id === teammate.conversationId);
    if (room && repoPath !== previous) {
      // A different folder starts read-only: permission granted for one repository is not carried
      // to another. Clearing the repository detaches the folder it had attached.
      if (repoPath) room.project = { path: repoPath, access: 'read' };
      else if (!room.project || room.project.path === previous) delete room.project;
    }
  }
  if (patch.routing !== undefined) teammate.routing = normalizeRouting(patch.routing, teammate.routing);
  if (patch.permissions !== undefined) teammate.permissions = normalizePermissions(patch.permissions, teammate.permissions);
  if (patch.budget !== undefined) teammate.budget = normalizeBudget(patch.budget, teammate.budget);
  if (patch.paused !== undefined) {
    teammate.paused = Boolean(patch.paused);
    if (teammate.paused) teammate.statusLine = 'Paused';
    else if (teammate.statusLine === 'Paused') teammate.statusLine = '';
  }
  if (patch.status !== undefined) {
    if (!TEAMMATE_STATUSES.includes(patch.status)) throw failure('Invalid teammate status.');
    teammate.status = patch.status;
  }
  if (patch.statusLine !== undefined) teammate.statusLine = cleanText(patch.statusLine, 'status line', { max: 160 });

  teammate.revision = (teammate.revision || 1) + 1;
  teammate.updatedAt = new Date(now).toISOString();
  ensureTeammateWorkspace(root, teammate);
  return teammate;
}

export function deleteTeammate(data, root, id) {
  const index = (data.teammates || []).findIndex(item => item.id === id);
  if (index < 0) throw failure('Teammate not found.', 404);
  const [removed] = data.teammates.splice(index, 1);
  data.teammateAssignments = (data.teammateAssignments || []).filter(item => item.teammateId !== id);
  data.teammateRuns = (data.teammateRuns || []).filter(item => item.teammateId !== id);
  data.teammateDecisions = (data.teammateDecisions || []).filter(item => item.teammateId !== id);
  if (removed.conversationId) {
    const room = (data.conversations || []).find(item => item.id === removed.conversationId);
    if (room) {
      delete room.teammateId;
      const hasMessages = (data.messages || []).some(msg => msg.conversationId === room.id);
      if (!hasMessages) {
        data.conversations = data.conversations.filter(item => item.id !== room.id);
      }
    }
  }
  try {
    fs.rmSync(teammateDir(root, id), { recursive: true, force: true });
  } catch {}
  return removed;
}

export function publicTeammatesState(data) {
  return {
    teammates: data.teammates || [],
    teammateAssignments: data.teammateAssignments || [],
    teammateRuns: data.teammateRuns || [],
    teammateDecisions: data.teammateDecisions || [],
  };
}
