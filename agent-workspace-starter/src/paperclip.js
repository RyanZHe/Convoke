export function paperclipConfig(env = process.env) {
  return {
    baseUrl: (env.PAPERCLIP_BASE_URL || '').replace(/\/$/, ''),
    token: env.PAPERCLIP_API_KEY || '',
    companyId: env.PAPERCLIP_COMPANY_ID || '',
    assignees: {
      manager: env.PAPERCLIP_AGENT_MANAGER_ID || '',
      builder: env.PAPERCLIP_AGENT_BUILDER_ID || '',
      researcher: env.PAPERCLIP_AGENT_RESEARCHER_ID || '',
    },
  };
}
function validateConfig(config) {
  if (!config.baseUrl || !config.token || !config.companyId) throw new Error('Configure PAPERCLIP_BASE_URL, PAPERCLIP_API_KEY and PAPERCLIP_COMPANY_ID');
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported Paperclip protocol');
  // Plain HTTP is acceptable only on localhost; remote deployments require TLS.
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Remote Paperclip endpoints must use HTTPS');
}
export async function paperclipRequest(config, pathname, { method = 'GET', body, fetchImpl = fetch } = {}) {
  validateConfig(config);
  const response = await fetchImpl(`${config.baseUrl}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Paperclip ${response.status}: ${String(result?.error || result?.message || 'request failed').slice(0, 300)}`);
  return result;
}
export async function createPaperclipTask({ config, conversation, title, description, assignee, fetchImpl }) {
  if (!config.assignees[assignee]) throw new Error(`Configure PAPERCLIP_AGENT_${assignee.toUpperCase()}_ID to delegate to ${assignee}`);
  const body = {
    title: title.slice(0, 120),
    description: `${description}\n\n---\nOrigin: Teammates conversation ${conversation.id} (${conversation.title}).`,
    status: 'todo',
    priority: 'medium',
    assigneeAgentId: config.assignees[assignee],
  };
  return paperclipRequest(config, `/api/companies/${encodeURIComponent(config.companyId)}/issues`, { method: 'POST', body, fetchImpl });
}
