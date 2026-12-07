import { OPENCODE_PROVIDERS, isOpenCodeRuntime } from './opencode.js';

// One contract for routing and UI. Permissions are enforced again inside each adapter.
export const PROVIDER_CAPABILITIES = Object.freeze({
  codex: { transport: 'app-server', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  claude: { transport: 'agent-sdk', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  'cursor-agent': { transport: 'cursor-sdk', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  antigravity: { transport: 'acp', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  ...Object.fromEntries(Object.keys(OPENCODE_PROVIDERS).map(id => [id, { transport: 'opencode-server', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true }])),
});
export function providerCapabilities(runtime) {
  const native = PROVIDER_CAPABILITIES[runtime.id];
  return native ? { ...native, ...(runtime.transport === 'cli' ? { transport: 'cli', persistentSessions: false, interactiveApprovals: false, ...(runtime.id === 'cursor-agent' || isOpenCodeRuntime(runtime.id) ? { ...(isOpenCodeRuntime(runtime.id) ? { thinking: false } : {}), webSearch: false, projectRead: false, projectEdit: false } : {}) } : {}) } : null;
}

// Account selection is deliberately manual. Never turn a quota signal into an account switch.
// Consumer subscriptions may use their unmodified local CLI for owner-driven unattended work;
// embedded/headless SDK runs need billing explicitly intended for that use.
export function autonomousProviderProblem(runtime, env = process.env) {
  if (!runtime || !PROVIDER_CAPABILITIES[runtime.id] || runtime.enabled === false) return 'Choose an enabled provider for this unattended run.';
  if (runtime.id !== 'claude' || runtime.transport === 'cli') return null;
  const apiBilling = Boolean(env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_USE_BEDROCK === '1' || env.CLAUDE_CODE_USE_VERTEX === '1' || env.CLAUDE_CODE_USE_FOUNDRY === '1');
  return apiBilling ? null : 'Unattended Claude SDK runs need ANTHROPIC_API_KEY or supported Bedrock, Vertex, or Foundry billing. To use a personal Claude subscription, switch Claude to its official CLI connection in Settings.';
}

export function canRunAutonomousTeammate(runtimeId, settings = {}) {
  const runtime = settings.runtime || (settings.runtimes || []).find(item => item.id === runtimeId) || { id: runtimeId, transport: settings.transport, enabled: settings.enabled };
  return autonomousProviderProblem(runtime, settings.env || process.env) === null;
}
