// Isolated Per-Teammate Browser Policy, Automation Bridge & "Take Control" (Milestone 2.1):
//   - Strict per-teammate partition naming: persist:teammate-<id>
//   - Domain allowlist enforcement (exact host or subdomain match; blocks credentials, file://, javascript:, etc.)
//   - Instant "Take control / Hand back": aborts any active agent browser command immediately (<50ms)
//   - Scoped browser commands (navigate, snapshot, screenshot, click, type, submit) with Tier 3
//     Sentinel gates on external form submissions / mutating clicks, logged to Activity Lineage.

import { SENTINEL_TIERS, createDecision } from './teammate-decisions.js';
import { appendRunLineage, findTeammate, validateTeammateId } from './teammates.js';

export const BROWSER_ACTIONS = Object.freeze(['navigate', 'snapshot', 'screenshot', 'click', 'type', 'submit']);
export const CONTROL_MODES = Object.freeze(['agent', 'user']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function failure(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

export function teammateBrowserPartition(teammateId) {
  validateTeammateId(teammateId);
  return `persist:teammate-${teammateId}`;
}

export function parseTeammatePartition(partition) {
  if (typeof partition !== 'string') return null;
  const match = partition.match(/^persist:teammate-(tm_[a-z0-9][a-z0-9_-]{0,61})$/);
  return match ? match[1] : null;
}

export function isDomainAllowed(rawUrl, allowedDomains = [], { appOrigin = null } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 4096) return false;
  const url = URL.parse(rawUrl.trim());
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return false;
  // Never allow navigating a teammate browser into Convoke's own local API origin.
  if (appOrigin && url.origin === appOrigin) return false;
  const host = url.hostname.toLowerCase();
  if (!Array.isArray(allowedDomains) || !allowedDomains.length) return false;
  for (const rawEntry of allowedDomains) {
    const domain = String(rawEntry || '').trim().toLowerCase();
    if (!domain) continue;
    if (host === domain) return true;
    // Allow subdomains of non-IP hostnames (e.g. api.github.com matches github.com).
    if (!LOOPBACK_HOSTS.has(domain) && !/^\d+\.\d+\.\d+\.\d+$/.test(domain) && host.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

export function classifyBrowserActionTier(action, { url = '', mutating = false } = {}) {
  const key = String(action || '').toLowerCase();
  const parsed = URL.parse(url || '');
  const externalOrigin = Boolean(parsed && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()));
  if (key === 'submit' || (key === 'click' && mutating && externalOrigin)) {
    return SENTINEL_TIERS.EXTERNAL_ACT;
  }
  if (key === 'type' || key === 'click') return SENTINEL_TIERS.PREPARE;
  return SENTINEL_TIERS.OBSERVE;
}

export function createTeammateBrowserController({
  store,
  root,
  appOrigin = null,
  onEvent = () => {},
  onStateChange = () => {},
} = {}) {
  const states = new Map(); // teammateId -> { controlMode, url, title, loading, updatedAt, activeAbort }

  function ensureState(teammateId) {
    let st = states.get(teammateId);
    if (!st) {
      st = {
        teammateId,
        partition: teammateBrowserPartition(teammateId),
        controlMode: 'agent',
        url: '',
        title: '',
        loading: false,
        updatedAt: new Date().toISOString(),
        activeAbort: null,
      };
      states.set(teammateId, st);
    }
    return st;
  }

  function publicBrowserState(teammateId) {
    const st = ensureState(teammateId);
    const { activeAbort, ...rest } = st;
    return { ...rest, busy: Boolean(activeAbort) };
  }

  function setControlMode(teammateId, mode) {
    if (!findTeammate(store.data, teammateId)) throw failure('Teammate not found.', 404);
    if (!CONTROL_MODES.includes(mode)) throw failure('Control mode must be "user" or "agent".');
    const st = ensureState(teammateId);
    st.controlMode = mode;
    st.updatedAt = new Date().toISOString();
    let haltedActive = false;
    if (mode === 'user' && st.activeAbort) {
      st.activeAbort.abort(new Error('User took control of the teammate browser.'));
      st.activeAbort = null;
      haltedActive = true;
    }
    const snapshot = publicBrowserState(teammateId);
    try {
      onEvent('teammate:browser', { teammateId, browser: snapshot, haltedActive });
    } catch {}
    onStateChange();
    return { ...snapshot, haltedActive };
  }

  function noteNavigation(teammateId, { url, title } = {}) {
    if (!findTeammate(store.data, teammateId)) return null;
    const st = ensureState(teammateId);
    if (typeof url === 'string') st.url = url.slice(0, 2048);
    if (typeof title === 'string') st.title = title.slice(0, 200);
    st.updatedAt = new Date().toISOString();
    return publicBrowserState(teammateId);
  }

  function recordBrowserLineage(teammateId, runId, entry) {
    if (!runId) return null;
    const { count, entry: normalized } = appendRunLineage(root, teammateId, runId, entry);
    const run = (store.data.teammateRuns || []).find(r => r.id === runId);
    if (run) run.lineageCount = count;
    try {
      onEvent('teammate:lineage', { teammateId, runId, entry: normalized, count });
    } catch {}
    return normalized;
  }

  async function executeCommand(teammateId, command = {}, { driver = null, runId = null } = {}) {
    const teammate = findTeammate(store.data, teammateId);
    if (!teammate) throw failure('Teammate not found.', 404);
    const action = String(command.action || '').trim().toLowerCase();
    if (!BROWSER_ACTIONS.includes(action)) {
      throw failure(`Unsupported browser action: ${action}. Supported: ${BROWSER_ACTIONS.join(', ')}.`);
    }
    const st = ensureState(teammateId);
    const targetUrl = typeof command.url === 'string' && command.url.trim() ? command.url.trim() : st.url;

    // If the user currently holds "Take control", refuse agent browser commands cleanly.
    if (st.controlMode === 'user' && command.byUser !== true) {
      recordBrowserLineage(teammateId, runId, {
        tier: SENTINEL_TIERS.OBSERVE,
        toolName: `browser.${action}`,
        inputSummary: targetUrl || command.selector || action,
        outputExcerpt: 'Paused: user currently has interactive control of this browser.',
        status: 'paused',
      });
      return { status: 'paused', reason: 'user_control', browser: publicBrowserState(teammateId) };
    }

    // Domain allowlist enforcement for navigation and any URL-targeted command.
    if (action === 'navigate' || targetUrl) {
      const allowed = isDomainAllowed(targetUrl, teammate.permissions?.allowedDomains || [], { appOrigin });
      if (!allowed) {
        const message = `Navigation blocked: "${targetUrl || '(empty)'}" is outside allowedDomains (${(teammate.permissions?.allowedDomains || []).join(', ') || 'none'}).`;
        recordBrowserLineage(teammateId, runId, {
          tier: SENTINEL_TIERS.OBSERVE,
          toolName: 'browser.blocked',
          inputSummary: targetUrl || '(empty)',
          outputExcerpt: message,
          status: 'blocked',
        });
        store.save();
        throw failure(message, 403, { blocked: true });
      }
    }

    // Tier 3 Sentinel Gate for form submissions or mutating clicks on external allowlisted origins.
    const tier = classifyBrowserActionTier(action, { url: targetUrl, mutating: Boolean(command.mutating) });
    if (tier === SENTINEL_TIERS.EXTERNAL_ACT && command.byUser !== true) {
      const decision = createDecision(store.data, root, {
        teammateId,
        runId,
        kind: 'browser_submit',
        actionType: 'form.submit',
        destination: targetUrl || st.url || 'teammate-browser',
        title: `Allow ${teammate.name} to ${action} on ${URL.parse(targetUrl)?.hostname || 'page'}?`,
        question: command.question || `Confirm this Tier 3 browser action (${action} on ${command.selector || targetUrl}).`,
        payload: {
          action,
          url: targetUrl,
          selector: command.selector || null,
          text: command.text || null,
        },
      });
      recordBrowserLineage(teammateId, runId, {
        tier: SENTINEL_TIERS.EXTERNAL_ACT,
        toolName: `browser.${action}`,
        inputSummary: `${targetUrl} ${command.selector || ''}`.trim(),
        outputExcerpt: `Paused for host approval (${decision.payloadSha256.slice(0, 12)})`,
        status: 'waiting_decision',
      });
      store.save();
      onEvent('decision:created', { decision, teammate });
      onEvent('teammate:state', { teammate });
      onEvent('brief:updated', { reason: 'browser_decision_created', decisionId: decision.id, teammateId });
      onStateChange();
      return { status: 'waiting_decision', tier, decision, browser: publicBrowserState(teammateId) };
    }

    const controller = new AbortController();
    st.activeAbort = controller;
    st.loading = action === 'navigate';
    const started = Date.now();
    try {
      let output;
      if (typeof driver === 'function') {
        output = await driver({ teammateId, partition: st.partition, action, url: targetUrl, selector: command.selector, text: command.text }, controller.signal);
      } else {
        output = { ok: true, action, url: targetUrl };
      }
      if (controller.signal.aborted) {
        throw Object.assign(new Error('Halted: user took control of the teammate browser.'), { name: 'AbortError', halted: true });
      }
      if (action === 'navigate') st.url = targetUrl;
      if (typeof output?.title === 'string') st.title = output.title.slice(0, 200);
      st.updatedAt = new Date().toISOString();
      const durationMs = Date.now() - started;
      recordBrowserLineage(teammateId, runId, {
        tier,
        toolName: `browser.${action}`,
        inputSummary: action === 'navigate' ? targetUrl : `${command.selector || targetUrl}`.slice(0, 240),
        outputExcerpt: (typeof output === 'string' ? output : JSON.stringify(output)).slice(0, 400),
        durationMs,
        status: 'ok',
      });
      store.save();
      return { status: 'ok', tier, durationMs, result: output, browser: publicBrowserState(teammateId) };
    } catch (error) {
      const halted = Boolean(controller.signal.aborted || error?.halted || error?.name === 'AbortError');
      recordBrowserLineage(teammateId, runId, {
        tier,
        toolName: `browser.${action}`,
        inputSummary: targetUrl || command.selector || action,
        outputExcerpt: halted ? 'Halted immediately because user took control.' : (error?.message || 'Browser command failed.'),
        durationMs: Date.now() - started,
        status: halted ? 'paused' : 'failed',
      });
      store.save();
      if (halted) return { status: 'paused', reason: 'user_control', browser: publicBrowserState(teammateId) };
      throw error;
    } finally {
      if (st.activeAbort === controller) st.activeAbort = null;
      st.loading = false;
    }
  }

  function removeTeammate(teammateId) {
    const st = states.get(teammateId);
    if (st?.activeAbort) st.activeAbort.abort();
    states.delete(teammateId);
  }

  return {
    publicBrowserState,
    setControlMode,
    noteNavigation,
    executeCommand,
    removeTeammate,
  };
}
