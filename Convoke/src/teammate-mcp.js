// Per-Teammate MCP Connectors & Sentinel Tier Mapping (Milestone 2.4):
//   - Curated connector presets (GitHub, Linear, Gmail, Google Calendar, Slack, Notion)
//   - Per-tool Sentinel tier classification (Tier 1 Observe, Tier 2 Prepare, Tier 3 External Act)
//   - Streamable HTTP JSON-RPC tool invocation enforcing teammate allowlists & Tier 3 pauses.

import { SENTINEL_TIERS, createDecision, isActionAutoAllowed } from './teammate-decisions.js';
import { appendRunLineage, findTeammate } from './teammates.js';

export const MCP_CONNECTOR_PRESETS = Object.freeze([
  {
    id: 'github',
    name: 'GitHub',
    kind: 'mcp',
    url: 'https://api.githubcopilot.com/mcp/',
    tokenEnv: 'GITHUB_TOKEN',
    setupNote: 'Set GITHUB_TOKEN to a fine-grained personal access token scoped to the repositories you want teammates to inspect.',
    tools: ['list_pull_requests', 'get_pull_request', 'list_commits', 'create_draft_release', 'publish_release', 'create_issue_comment'],
    toolTiers: {
      list_pull_requests: 1,
      get_pull_request: 1,
      list_commits: 1,
      create_draft_release: 2,
      publish_release: 3,
      create_issue_comment: 3,
    },
  },
  {
    id: 'linear',
    name: 'Linear',
    kind: 'mcp',
    url: 'https://mcp.linear.app/mcp',
    tokenEnv: 'LINEAR_API_KEY',
    setupNote: 'Set LINEAR_API_KEY from Linear Settings → API → Personal API keys.',
    tools: ['list_issues', 'get_issue', 'search_issues', 'create_issue', 'update_issue', 'add_comment'],
    toolTiers: {
      list_issues: 1,
      get_issue: 1,
      search_issues: 1,
      create_issue: 3,
      update_issue: 3,
      add_comment: 3,
    },
  },
  {
    id: 'gmail',
    name: 'Gmail',
    kind: 'mcp',
    url: 'http://127.0.0.1:8781/mcp',
    tokenEnv: 'GMAIL_MCP_TOKEN',
    setupNote: 'Point to your local Streamable HTTP Gmail MCP server and set GMAIL_MCP_TOKEN in the environment.',
    tools: ['list', 'get', 'search', 'createDraft', 'send'],
    toolTiers: {
      list: 1,
      get: 1,
      search: 1,
      createDraft: 2,
      send: 3,
    },
  },
  {
    id: 'google_calendar',
    name: 'Google Calendar',
    kind: 'mcp',
    url: 'http://127.0.0.1:8782/mcp',
    tokenEnv: 'GOOGLE_CALENDAR_MCP_TOKEN',
    setupNote: 'Point to your local Streamable HTTP Calendar MCP server and set GOOGLE_CALENDAR_MCP_TOKEN.',
    tools: ['listEvents', 'getEvent', 'freeBusy', 'createEvent', 'updateEvent'],
    toolTiers: {
      listEvents: 1,
      getEvent: 1,
      freeBusy: 1,
      createEvent: 3,
      updateEvent: 3,
    },
  },
  {
    id: 'slack',
    name: 'Slack',
    kind: 'mcp',
    url: 'http://127.0.0.1:8783/mcp',
    tokenEnv: 'SLACK_BOT_TOKEN',
    setupNote: 'Set SLACK_BOT_TOKEN (xoxb-...) for your local Streamable HTTP Slack MCP bridge.',
    tools: ['listChannels', 'readHistory', 'searchMessages', 'postMessage'],
    toolTiers: {
      listChannels: 1,
      readHistory: 1,
      searchMessages: 1,
      postMessage: 3,
    },
  },
  {
    id: 'notion',
    name: 'Notion',
    kind: 'mcp',
    url: 'https://mcp.notion.com/mcp',
    tokenEnv: 'NOTION_API_KEY',
    setupNote: 'Set NOTION_API_KEY to an internal integration secret shared only with the pages this teammate should read.',
    tools: ['search', 'getPage', 'queryDatabase', 'createDraftPage', 'updatePage'],
    toolTiers: {
      search: 1,
      getPage: 1,
      queryDatabase: 1,
      createDraftPage: 2,
      updatePage: 3,
    },
  },
]);

const PRESETS_BY_ID = new Map(MCP_CONNECTOR_PRESETS.map(p => [p.id, p]));
const WRITE_NAME_RE = /(?:^|[._-])(send|publish|post|delete|remove|drop|merge|push|submit|approve|transfer|pay|charge|update|create_issue|add_comment|comment|reply)(?:$|[._-])/i;
const PREPARE_NAME_RE = /(?:^|[._-])(draft|createDraft|prepare|stage|preview|create_draft|createDraftPage)(?:$|[._-])/i;
const READ_NAME_RE = /^(?:list|get|read|search|query|find|fetch|view|show|freeBusy|describe|inspect|check)/i;

function failure(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function classifyMcpToolTier(serverId, toolName, { serverEntry = null, teammatePermissions = null } = {}) {
  const cleanServer = String(serverId || '').trim();
  const cleanTool = String(toolName || '').trim();
  const key = `${cleanServer}.${cleanTool}`;
  const preset = PRESETS_BY_ID.get(cleanServer);

  // Built-in write/send/publish/delete tools can NEVER be downgraded below Tier 3.
  const presetTier = preset?.toolTiers?.[cleanTool];
  if (presetTier === SENTINEL_TIERS.EXTERNAL_ACT || WRITE_NAME_RE.test(cleanTool)) {
    return SENTINEL_TIERS.EXTERNAL_ACT;
  }

  const explicitTeammateTier = teammatePermissions?.mcpToolTiers?.[key] ?? teammatePermissions?.mcpToolTiers?.[cleanTool];
  const catalogTier = serverEntry?.toolTiers?.[cleanTool];
  const candidate = [explicitTeammateTier, catalogTier, presetTier].find(v => [1, 2, 3].includes(Number(v)));
  if (candidate !== undefined) return Number(candidate);

  if (PREPARE_NAME_RE.test(cleanTool)) return SENTINEL_TIERS.PREPARE;
  if (READ_NAME_RE.test(cleanTool)) return SENTINEL_TIERS.OBSERVE;

  // Fail-safe: any unclassified MCP tool defaults to Tier 3 External Act.
  return SENTINEL_TIERS.EXTERNAL_ACT;
}

export function teammateMcpServers(data, teammate) {
  const allowedIds = new Set(teammate?.permissions?.allowedMcpServers || []);
  return (data.workspaceTools || [])
    .filter(item => item.kind === 'mcp' && allowedIds.has(item.id))
    .map(item => ({
      ...item,
      resolvedTiers: Object.fromEntries(
        (item.tools || []).map(tool => [tool, classifyMcpToolTier(item.id, tool, { serverEntry: item, teammatePermissions: teammate.permissions })]),
      ),
    }));
}

export async function callStreamableHttpMcp(serverEntry, toolName, args = {}, { env = process.env, fetchImpl = fetch, signal } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (serverEntry.tokenEnv && env[serverEntry.tokenEnv]) {
    headers.Authorization = `Bearer ${env[serverEntry.tokenEnv]}`;
  }
  const res = await fetchImpl(serverEntry.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: toolName, arguments: args || {} },
    }),
    signal,
  });
  if (!res.ok) {
    throw failure(`MCP server "${serverEntry.id}" returned HTTP ${res.status}.`, 502);
  }
  const text = await res.text();
  // Support both JSON and SSE Streamable HTTP responses.
  let payload;
  if (res.headers.get('content-type')?.includes('text/event-stream')) {
    const dataLine = text.split(/\r?\n/).findLast(line => line.startsWith('data:'));
    payload = dataLine ? JSON.parse(dataLine.slice(5).trim()) : {};
  } else {
    payload = JSON.parse(text || '{}');
  }
  if (payload.error) {
    throw failure(payload.error.message || `MCP tool "${toolName}" failed.`, 502);
  }
  return payload.result ?? payload;
}

export async function invokeTeammateMcpTool({
  store,
  root,
  teammateId,
  runId = null,
  serverId,
  toolName,
  args = {},
  env = process.env,
  fetchImpl = fetch,
  signal,
  onEvent = () => {},
  onStateChange = () => {},
} = {}) {
  const teammate = findTeammate(store.data, teammateId);
  if (!teammate) throw failure('Teammate not found.', 404);

  const allowedServers = new Set(teammate.permissions?.allowedMcpServers || []);
  if (!allowedServers.has(serverId)) {
    if (runId) {
      appendRunLineage(root, teammateId, runId, {
        tier: SENTINEL_TIERS.EXTERNAL_ACT,
        toolName: `mcp.${serverId}.${toolName}`,
        inputSummary: JSON.stringify(args || {}).slice(0, 240),
        outputExcerpt: `Blocked: MCP server "${serverId}" is not in allowedMcpServers.`,
        status: 'blocked',
      });
    }
    throw failure(`MCP server "${serverId}" is not allowed for ${teammate.name}.`, 403);
  }

  const serverEntry = (store.data.workspaceTools || []).find(item => item.kind === 'mcp' && item.id === serverId);
  if (!serverEntry) throw failure(`MCP server "${serverId}" is not configured in Workspace Tools.`, 404);
  if (!(serverEntry.tools || []).includes(toolName)) {
    throw failure(`Tool "${toolName}" is not in the allowlist for MCP server "${serverId}".`, 403);
  }

  const tier = classifyMcpToolTier(serverId, toolName, { serverEntry, teammatePermissions: teammate.permissions });

  // Tier 3 (or ask-gated) MCP tools MUST pause and produce a Decision Card in Today's Brief before calling out.
  if (!isActionAutoAllowed(tier, teammate.permissions)) {
    const decision = createDecision(store.data, root, {
      teammateId,
      runId,
      kind: 'mcp_write',
      actionType: 'mcp.write',
      destination: `${serverId}/${toolName}`,
      title: `Allow ${teammate.name} to run ${serverId}.${toolName}?`,
      question: `Review the exact MCP arguments before ${teammate.name} executes this Tier ${tier} write call.`,
      payload: { serverId, toolName, arguments: args || {} },
    });
    if (runId) {
      const runRecord = (store.data.teammateRuns || []).find(r => r.id === runId);
      const { count, entry } = appendRunLineage(root, teammateId, runId, {
        tier,
        toolName: `mcp.${serverId}.${toolName}`,
        inputSummary: JSON.stringify(args || {}).slice(0, 300),
        outputExcerpt: `Paused for host approval (${decision.payloadSha256.slice(0, 12)})`,
        status: 'waiting_decision',
      });
      if (runRecord) runRecord.lineageCount = count;
      onEvent('teammate:lineage', { teammateId, runId, entry, count });
    }
    store.save();
    onEvent('decision:created', { decision, teammate });
    onEvent('teammate:state', { teammate });
    onEvent('brief:updated', { reason: 'mcp_decision_created', decisionId: decision.id, teammateId });
    onStateChange();
    return { status: 'waiting_decision', tier, decision };
  }

  // Tier 1 Observe / Tier 2 Prepare execute silently and record to Activity Lineage.
  const started = Date.now();
  const result = await callStreamableHttpMcp(serverEntry, toolName, args, { env, fetchImpl, signal });
  const durationMs = Date.now() - started;
  if (runId) {
    const runRecord = (store.data.teammateRuns || []).find(r => r.id === runId);
    const { count, entry } = appendRunLineage(root, teammateId, runId, {
      tier,
      toolName: `mcp.${serverId}.${toolName}`,
      inputSummary: JSON.stringify(args || {}).slice(0, 300),
      outputExcerpt: (typeof result === 'string' ? result : JSON.stringify(result)).slice(0, 500),
      durationMs,
      status: 'ok',
    });
    if (runRecord) runRecord.lineageCount = count;
    onEvent('teammate:lineage', { teammateId, runId, entry, count });
    store.save();
  }
  return { status: 'ok', tier, durationMs, result };
}
