// Event-Driven Triggers for Persistent Teammates (Milestone 2.3):
//   - Git / GitHub repo triggers (git_push, pr_opened, ci_failed, issue_labeled)
//   - Local file/folder change triggers (debounced watcher scoped inside workspace.repoPath)
//   - Authenticated local webhook trigger (POST /api/teammates/:id/trigger with per-teammate bearer secret)
//   - Bounded eventKey deduplication so flapping webhooks or repeated polls never spawn runaway loops
//   - Silent skip whenever a teammate is paused.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { findTeammate } from './teammates.js';

const execFileAsync = promisify(execFile);

export const TRIGGER_KINDS = Object.freeze([
  'git_push',
  'pr_opened',
  'ci_failed',
  'issue_labeled',
  'file_change',
  'webhook',
]);

export const MAX_TRIGGERS_PER_TEAMMATE = 12;
export const MAX_SEEN_EVENT_KEYS = 200;
const FAILED_CHECK_STATES = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'CANCELLED', 'ERROR']);

function failure(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function safeRelativePath(repoRoot, requested) {
  const clean = String(requested || '.').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '') || '.';
  if (clean === '.') return '.';
  if (clean.length > 260 || clean.startsWith('/') || /^[a-z]:/i.test(clean)) {
    throw failure('Watch path must stay inside the teammate repository.');
  }
  const parts = clean.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /^\.git$/i.test(p))) {
    throw failure('Watch path cannot traverse outside the repository or into .git.');
  }
  if (repoRoot) {
    const resolvedRoot = path.resolve(repoRoot);
    const resolvedTarget = path.resolve(resolvedRoot, clean);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw failure('Watch path must stay inside the teammate repository.');
    }
  }
  return parts.join('/');
}

export function migrateTeammateTriggers(data) {
  if (!Array.isArray(data.teammateTriggers)) data.teammateTriggers = [];
  if (!data.teammateTriggerSecrets || typeof data.teammateTriggerSecrets !== 'object' || Array.isArray(data.teammateTriggerSecrets)) {
    data.teammateTriggerSecrets = {};
  }
  if (!data.teammateTriggerSeen || typeof data.teammateTriggerSeen !== 'object' || Array.isArray(data.teammateTriggerSeen)) {
    data.teammateTriggerSeen = {};
  }
  const validIds = new Set((data.teammates || []).map(tm => tm.id));
  data.teammateTriggers = data.teammateTriggers.filter(t => t && typeof t.id === 'string' && validIds.has(t.teammateId));
  for (const id of Object.keys(data.teammateTriggerSecrets)) {
    if (!validIds.has(id)) delete data.teammateTriggerSecrets[id];
  }
  for (const id of Object.keys(data.teammateTriggerSeen)) {
    if (!validIds.has(id)) delete data.teammateTriggerSeen[id];
  }
}

export function createTrigger(data, teammateId, input = {}, { now = Date.now() } = {}) {
  migrateTeammateTriggers(data);
  const teammate = findTeammate(data, teammateId);
  if (!teammate) throw failure('Teammate not found.', 404);
  const existing = data.teammateTriggers.filter(item => item.teammateId === teammateId);
  if (existing.length >= MAX_TRIGGERS_PER_TEAMMATE) {
    throw failure(`Each teammate can have up to ${MAX_TRIGGERS_PER_TEAMMATE} event triggers.`);
  }
  const kind = String(input.kind || '').trim();
  if (!TRIGGER_KINDS.includes(kind)) {
    throw failure(`Trigger kind must be one of: ${TRIGGER_KINDS.join(', ')}.`);
  }
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '';
  const branch = typeof input.branch === 'string' ? input.branch.trim().slice(0, 120) : '';
  const repository = typeof input.repository === 'string' ? input.repository.trim().slice(0, 200) : '';
  const watchPath = kind === 'file_change'
    ? safeRelativePath(teammate.workspace?.repoPath, input.watchPath || '.')
    : null;
  const debounceMs = kind === 'file_change'
    ? Math.max(100, Math.min(60_000, Number(input.debounceMs) || 500))
    : null;
  const instruction = typeof input.instruction === 'string' ? input.instruction.trim().slice(0, 4000) : '';

  const trigger = {
    id: `trg_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    teammateId,
    kind,
    enabled: input.enabled !== false,
    ...(label ? { label } : {}),
    ...(branch ? { branch } : {}),
    ...(repository ? { repository } : {}),
    ...(watchPath ? { watchPath, debounceMs } : {}),
    ...(instruction ? { instruction } : {}),
    lastCheckedAt: null,
    lastFiredAt: null,
    createdAt: new Date(now).toISOString(),
  };
  data.teammateTriggers.push(trigger);
  return trigger;
}

export function deleteTrigger(data, triggerId) {
  migrateTeammateTriggers(data);
  const idx = data.teammateTriggers.findIndex(item => item.id === triggerId);
  if (idx < 0) throw failure('Trigger not found.', 404);
  const [removed] = data.teammateTriggers.splice(idx, 1);
  return removed;
}

export function rotateTriggerSecret(data, teammateId, { now = Date.now() } = {}) {
  migrateTeammateTriggers(data);
  if (!findTeammate(data, teammateId)) throw failure('Teammate not found.', 404);
  const secret = `cvk_trg_${randomBytes(24).toString('base64url')}`;
  data.teammateTriggerSecrets[teammateId] = {
    sha256: sha256Hex(secret),
    rotatedAt: new Date(now).toISOString(),
  };
  return { secret, rotatedAt: data.teammateTriggerSecrets[teammateId].rotatedAt };
}

export function verifyTriggerSecret(data, teammateId, token) {
  if (typeof token !== 'string' || !token.trim()) return false;
  const stored = data.teammateTriggerSecrets?.[teammateId]?.sha256;
  if (!stored || stored.length !== 64) return false;
  const supplied = sha256Hex(token.trim());
  return timingSafeEqual(Buffer.from(supplied, 'utf8'), Buffer.from(stored, 'utf8'));
}

export function hasTriggerSecret(data, teammateId) {
  return Boolean(data.teammateTriggerSecrets?.[teammateId]?.sha256);
}

export function publicTriggersState(data) {
  return {
    teammateTriggers: data.teammateTriggers || [],
  };
}

function recordEventKey(data, teammateId, eventKey, now = Date.now()) {
  migrateTeammateTriggers(data);
  const list = (data.teammateTriggerSeen[teammateId] ||= []);
  if (list.some(entry => entry.key === eventKey)) return false;
  list.push({ key: eventKey, at: new Date(now).toISOString() });
  if (list.length > MAX_SEEN_EVENT_KEYS) {
    data.teammateTriggerSeen[teammateId] = list.slice(-MAX_SEEN_EVENT_KEYS);
  }
  return true;
}

async function defaultRunGit(repoPath, args) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: repoPath,
      timeout: 10_000,
      maxBuffer: 128 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

export function createTeammateTriggerBus({
  store,
  runner,
  runGitImpl = defaultRunGit,
  ghImpl = null,
  onEvent = () => {},
  onStateChange = () => {},
  pollIntervalMs = 60_000,
} = {}) {
  const watchers = new Map(); // triggerId -> { watcher, timers: Map<string, Timeout> }
  let lastPollAt = 0;
  let polling = false;
  let closed = false;

  function fireEvent(teammateId, {
    kind = 'webhook',
    eventKey,
    summary = '',
    payload = null,
    instruction = '',
    triggerId = null,
    now = Date.now(),
  } = {}) {
    if (closed) return { triggered: false, skipped: 'closed' };
    const teammate = findTeammate(store.data, teammateId);
    if (!teammate) throw failure('Teammate not found.', 404);

    const cleanKey = typeof eventKey === 'string' && eventKey.trim()
      ? eventKey.trim().slice(0, 240)
      : `${kind}:${sha256Hex(JSON.stringify({ summary, payload })).slice(0, 24)}`;

    // Paused teammates silently skip triggers without enqueueing work or recording false alerts.
    if (teammate.paused) {
      return { triggered: false, skipped: 'paused', eventKey: cleanKey };
    }

    // Deduplicate identical eventKeys so flapping webhooks or repeated polls never loop.
    if (!recordEventKey(store.data, teammateId, cleanKey, now)) {
      return { triggered: false, deduplicated: true, eventKey: cleanKey };
    }

    if (triggerId) {
      const trg = (store.data.teammateTriggers || []).find(item => item.id === triggerId);
      if (trg) trg.lastFiredAt = new Date(now).toISOString();
    }
    store.save();

    const contextLines = [
      instruction || `Event trigger (${kind}) fired.`,
      summary ? `Event summary: ${summary}` : '',
      payload ? `Event payload:\n${typeof payload === 'string' ? payload.slice(0, 4000) : JSON.stringify(payload, null, 2).slice(0, 4000)}` : '',
    ].filter(Boolean).join('\n\n');

    const { run, promise } = runner.enqueueRun(teammateId, {
      triggerReason: `trigger:${kind}`,
      instruction: contextLines,
    });

    try {
      onEvent('teammate:trigger', { teammateId, kind, eventKey: cleanKey, runId: run.id });
    } catch {}
    onStateChange();
    return { triggered: true, deduplicated: false, eventKey: cleanKey, run, promise };
  }

  async function evaluateRepoTrigger(trigger, teammate, now) {
    const repoPath = teammate.workspace?.repoPath;
    trigger.lastCheckedAt = new Date(now).toISOString();

    if (trigger.kind === 'git_push') {
      if (!repoPath) return null;
      const ref = trigger.branch || 'HEAD';
      const sha = await runGitImpl(repoPath, ['rev-parse', ref]);
      if (!sha) return null;
      if (!trigger.lastObservedSha) {
        // Seed baseline commit on first poll so attaching a trigger doesn't spuriously fire on old history.
        trigger.lastObservedSha = sha;
        store.save();
        return null;
      }
      if (sha === trigger.lastObservedSha) return null;
      const prev = trigger.lastObservedSha;
      trigger.lastObservedSha = sha;
      store.save();
      const log = await runGitImpl(repoPath, ['log', `${prev}..${sha}`, '--oneline', '-n', '10']);
      return fireEvent(teammate.id, {
        kind: 'git_push',
        eventKey: `git_push:${ref}:${sha}`,
        summary: `New commits on ${ref} (${sha.slice(0, 8)})`,
        payload: log || sha,
        instruction: trigger.instruction || `Inspect new commits pushed to ${ref} and prepare any needed updates.`,
        triggerId: trigger.id,
        now,
      });
    }

    if (['pr_opened', 'ci_failed', 'issue_labeled'].includes(trigger.kind) && typeof ghImpl === 'function') {
      const repoArgs = trigger.repository ? ['--repo', trigger.repository] : [];
      if (trigger.kind === 'ci_failed') {
        const raw = await ghImpl(repoPath, ['pr', 'list', ...repoArgs, '--state', 'open', '--limit', '10', '--json', 'number,title,headRefOid,statusCheckRollup']);
        const prs = JSON.parse(raw || '[]');
        for (const pr of prs) {
          for (const check of pr.statusCheckRollup || []) {
            const state = String(check.conclusion || check.status || check.state || '').toUpperCase();
            if (!FAILED_CHECK_STATES.has(state)) continue;
            const name = check.name || check.context || 'check';
            const res = fireEvent(teammate.id, {
              kind: 'ci_failed',
              eventKey: `ci_failed:${pr.number}:${pr.headRefOid}:${name}`,
              summary: `CI check "${name}" failed on PR #${pr.number} (${pr.title})`,
              payload: { prNumber: pr.number, title: pr.title, headSha: pr.headRefOid, check: name, state },
              instruction: trigger.instruction || `Investigate failing CI check "${name}" on PR #${pr.number} and prepare a diagnosis or fix draft.`,
              triggerId: trigger.id,
              now,
            });
            if (res.triggered) return res;
          }
        }
        return null;
      }
      if (trigger.kind === 'pr_opened') {
        const raw = await ghImpl(repoPath, ['pr', 'list', ...repoArgs, '--state', 'open', '--limit', '10', '--json', 'number,title,headRefOid,author']);
        const prs = JSON.parse(raw || '[]');
        for (const pr of prs) {
          const res = fireEvent(teammate.id, {
            kind: 'pr_opened',
            eventKey: `pr_opened:${pr.number}:${pr.headRefOid}`,
            summary: `PR #${pr.number} opened/updated: ${pr.title}`,
            payload: pr,
            instruction: trigger.instruction || `Review PR #${pr.number} (${pr.title}) and summarize findings.`,
            triggerId: trigger.id,
            now,
          });
          if (res.triggered) return res;
        }
        return null;
      }
      if (trigger.kind === 'issue_labeled') {
        const args = ['issue', 'list', ...repoArgs, '--state', 'open', '--limit', '10', '--json', 'number,title,labels'];
        if (trigger.label) args.push('--label', trigger.label);
        const raw = await ghImpl(repoPath, args);
        const issues = JSON.parse(raw || '[]');
        for (const issue of issues) {
          const res = fireEvent(teammate.id, {
            kind: 'issue_labeled',
            eventKey: `issue_labeled:${issue.number}:${trigger.label || 'any'}`,
            summary: `Issue #${issue.number}: ${issue.title}`,
            payload: issue,
            instruction: trigger.instruction || `Triage issue #${issue.number} (${issue.title}).`,
            triggerId: trigger.id,
            now,
          });
          if (res.triggered) return res;
        }
      }
    }
    return null;
  }

  function syncFileWatchers() {
    if (closed) return;
    migrateTeammateTriggers(store.data);
    const activeIds = new Set();
    for (const trigger of store.data.teammateTriggers) {
      if (!trigger.enabled || trigger.kind !== 'file_change') continue;
      const teammate = findTeammate(store.data, trigger.teammateId);
      if (!teammate?.workspace?.repoPath) continue;
      activeIds.add(trigger.id);
      if (watchers.has(trigger.id)) continue;

      const targetPath = path.resolve(teammate.workspace.repoPath, trigger.watchPath || '.');
      if (!fs.existsSync(targetPath)) continue;
      try {
        const timers = new Map();
        const watcher = fs.watch(targetPath, { persistent: false }, (_eventType, filename) => {
          const rel = filename ? String(filename).replace(/\\/g, '/') : path.basename(targetPath);
          if (/^\.git(\/|$)/.test(rel)) return;
          clearTimeout(timers.get(rel));
          const timer = setTimeout(() => {
            timers.delete(rel);
            const full = fs.statSync(targetPath).isDirectory() ? path.join(targetPath, rel) : targetPath;
            const mtime = (() => { try { return Math.floor(fs.statSync(full).mtimeMs); } catch { return Date.now(); } })();
            try {
              fireEvent(teammate.id, {
                kind: 'file_change',
                eventKey: `file_change:${trigger.id}:${rel}:${mtime}`,
                summary: `File updated: ${rel}`,
                payload: { watchPath: trigger.watchPath, file: rel },
                instruction: trigger.instruction || `Inspect updated file "${rel}" and react per your standing rules.`,
                triggerId: trigger.id,
              });
            } catch {}
          }, trigger.debounceMs || 500);
          timer.unref?.();
          timers.set(rel, timer);
        });
        watcher.on('error', () => {});
        watchers.set(trigger.id, { watcher, timers });
      } catch {}
    }

    for (const [id, entry] of watchers) {
      if (!activeIds.has(id)) {
        for (const t of entry.timers.values()) clearTimeout(t);
        try { entry.watcher.close(); } catch {}
        watchers.delete(id);
      }
    }
  }

  async function poll(now = Date.now(), { force = false } = {}) {
    if (closed || polling) return [];
    if (!force && now - lastPollAt < pollIntervalMs) return [];
    polling = true;
    lastPollAt = now;
    const results = [];
    try {
      syncFileWatchers();
      for (const trigger of store.data.teammateTriggers || []) {
        if (!trigger.enabled || ['webhook', 'file_change'].includes(trigger.kind)) continue;
        const teammate = findTeammate(store.data, trigger.teammateId);
        if (!teammate || teammate.paused) continue;
        try {
          const res = await evaluateRepoTrigger(trigger, teammate, now);
          if (res) results.push(res);
        } catch {}
      }
    } finally {
      polling = false;
    }
    return results;
  }

  function close() {
    closed = true;
    for (const entry of watchers.values()) {
      for (const t of entry.timers.values()) clearTimeout(t);
      try { entry.watcher.close(); } catch {}
    }
    watchers.clear();
  }

  return {
    fireEvent,
    poll,
    syncFileWatchers,
    close,
  };
}
