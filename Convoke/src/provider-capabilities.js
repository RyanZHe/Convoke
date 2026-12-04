import { OPENCODE_PROVIDERS } from './opencode.js';

// One contract for routing and UI. Permissions are enforced again inside each adapter.
export const PROVIDER_CAPABILITIES = Object.freeze({
  codex: { transport: 'app-server', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  claude: { transport: 'agent-sdk', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  'cursor-agent': { transport: 'cursor-sdk', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  antigravity: { transport: 'acp', persistentSessions: true, streaming: true, thinking: true, webSearch: true, projectRead: true, projectEdit: true, interactiveApprovals: true },
  ...Object.fromEntries(Object.keys(OPENCODE_PROVIDERS).map(id => [id, { transport: 'cli', persistentSessions: false, streaming: true, thinking: false, webSearch: false, projectRead: false, projectEdit: false, interactiveApprovals: false }])),
});
export function providerCapabilities(runtime) {
  const native = PROVIDER_CAPABILITIES[runtime.id];
  return native ? { ...native, ...(runtime.transport === 'cli' ? { transport: 'cli', persistentSessions: false, interactiveApprovals: false, ...(runtime.id === 'cursor-agent' ? { webSearch: false, projectRead: false, projectEdit: false } : {}) } : {}) } : null;
}
