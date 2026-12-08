const ID = /^[a-z][a-z0-9_]{0,39}$/;
const TOOL = /^[a-zA-Z0-9_-]{1,100}$/;
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function validateWorkspaceTools(items) {
  if (!Array.isArray(items) || items.length > 32) throw new Error('Register up to 32 MCP servers and skills.');
  const ids = new Set();
  return items.map(item => {
    const { id, kind } = item || {};
    const name = typeof item?.name === 'string' && item.name.trim();
    if (typeof id !== 'string' || !ID.test(id) || ids.has(id)) throw new Error('Use a unique ID with lowercase letters, numbers, and underscores, starting with a letter.');
    if (!name || name.length > 80) throw new Error('Enter a name of up to 80 characters.');
    ids.add(id);
    if (kind === 'skill') {
      const instructions = typeof item.instructions === 'string' && item.instructions.trim();
      if (!instructions || instructions.length > 12000) throw new Error('Enter up to 12,000 characters of skill instructions.');
      return { id, name, kind, instructions };
    }
    if (kind !== 'mcp') throw new Error('Choose MCP server or skill.');
    const url = typeof item.url === 'string' && item.url.length <= 1024 && URL.parse(item.url);
    const loopback = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!url || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
      throw new Error('Enter a Streamable HTTP MCP URL using HTTPS or loopback HTTP, without URL credentials, a query, or a fragment.');
    }
    const tokenEnv = item.tokenEnv || '';
    if (typeof tokenEnv !== 'string' || (tokenEnv && !ENV.test(tokenEnv))) throw new Error('Enter a valid bearer-token environment variable name.');
    if (!Array.isArray(item.tools) || !item.tools.length || item.tools.length > 40 || item.tools.some(tool => typeof tool !== 'string' || !TOOL.test(tool))) {
      throw new Error('Enter 1–40 allowed MCP tool names.');
    }
    const tools = [...new Set(item.tools)];
    let toolTiers;
    if (item.toolTiers && typeof item.toolTiers === 'object' && !Array.isArray(item.toolTiers)) {
      const cleaned = {};
      for (const [tool, tier] of Object.entries(item.toolTiers)) {
        if (tools.includes(tool) && [1, 2, 3].includes(Number(tier))) cleaned[tool] = Number(tier);
      }
      if (Object.keys(cleaned).length) toolTiers = cleaned;
    }
    return { id, name, kind, url: url.href, tokenEnv, tools, ...(toolTiers ? { toolTiers } : {}) };
  });
}

export function projectToolSelection(data, path) {
  return (data.projectToolSelections || []).find(item => item.path === path)?.ids || [];
}

export function workspaceToolsFor(data, room) {
  const ids = room.workspaceToolIds ?? projectToolSelection(data, room.project?.path);
  return (data.workspaceTools || []).filter(item => ids.includes(item.id));
}

export const workspaceServerName = id => 'workspace_' + id;

export function nativeWorkspaceTools(runtime, entries) {
  if (runtime.transport === 'cli' || !['codex', 'claude'].includes(runtime.id)) return [];
  return entries.filter(item => item.kind === 'mcp');
}
