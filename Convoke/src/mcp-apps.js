// MCP Apps: a tool on one of the user's MCP servers may declare an interactive view (a ui:// HTML
// resource in its _meta). Convoke reads that resource from the server and shows it under the tool call
// in a sandboxed frame with no access to Convoke. The renderer passes it the call's input and result.
const UI_MIME = /^text\/html(?:;|$)/i;
const MAX_HTML = 2 * 1024 * 1024;
const TOOLS_TTL_MS = 5 * 60000;

export function toolUiResource(tool) {
  const meta = tool?._meta && typeof tool._meta === 'object' ? tool._meta : {};
  const uri = meta.ui?.resourceUri ?? meta['ui/resourceUri'];
  return typeof uri === 'string' && /^ui:\/\/[^\s]{1,500}$/.test(uri) ? uri : null;
}

const httpsOrigin = value => {
  const url = typeof value === 'string' && URL.parse(value);
  return url && url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash ? url.origin : null;
};

// Network access the view declared it needs, limited to HTTPS origins. Everything else stays off.
export function appFrameCsp(csp = {}) {
  const list = key => [...new Set((Array.isArray(csp?.[key]) ? csp[key] : []).slice(0, 20).map(httpsOrigin).filter(Boolean))].join(' ');
  const resources = list('resourceDomains');
  const connect = list('connectDomains');
  return ["sandbox allow-scripts", "default-src 'none'", `script-src 'unsafe-inline' ${resources}`.trim(), `style-src 'unsafe-inline' ${resources}`.trim(),
    `img-src data: blob: ${resources}`.trim(), `font-src data: ${resources}`.trim(), `media-src data: blob: ${resources}`.trim(), `connect-src ${connect || "'none'"}`,
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'"].join('; ');
}

// Streamable HTTP answers either with JSON or with an event stream that carries the JSON-RPC reply.
export function parseRpcResponse(text, contentType, id) {
  if (/text\/event-stream/i.test(contentType || '')) {
    for (const block of String(text).split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      try { const message = JSON.parse(data); if (message?.id === id) return message; } catch {}
    }
    return null;
  }
  try { const message = JSON.parse(text); return Array.isArray(message) ? message.find(item => item?.id === id) || null : message; } catch { return null; }
}

export function createMcpClient(url, { headers = {}, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  let sessionId = null;
  let next = 1;
  let ready = null;
  async function post(body) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}), ...headers },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    sessionId = response.headers.get('mcp-session-id') || sessionId;
    if (!response.ok && response.status !== 202) throw new Error(`The MCP server answered ${response.status}.`);
    return response;
  }
  async function call(method, params) {
    const id = next++;
    const response = await post({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    const text = await response.text();
    if (text.length > MAX_HTML * 2) throw new Error('The MCP server sent too much data.');
    const message = parseRpcResponse(text, response.headers.get('content-type'), id);
    if (!message) throw new Error('The MCP server sent no answer.');
    if (message.error) throw new Error(String(message.error.message || 'The MCP server refused the request.').slice(0, 300));
    return message.result;
  }
  return {
    async request(method, params) {
      ready ||= (async () => {
        await call('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }, clientInfo: { name: 'convoke', version: '0.1.0' } });
        await post({ jsonrpc: '2.0', method: 'notifications/initialized' }).then(response => response.text()).catch(() => {});
      })();
      try { await ready; } catch (error) { ready = null; throw error; }
      return call(method, params);
    },
  };
}

// Looks up views per server and tool, caching each server's tool list briefly.
export function createMcpAppViews({ env = process.env, fetchImpl = fetch, now = () => Date.now() } = {}) {
  const cache = new Map();
  const clientFor = server => createMcpClient(server.url, { fetchImpl, headers: server.tokenEnv && env[server.tokenEnv] ? { Authorization: 'Bearer ' + env[server.tokenEnv] } : {} });
  async function tools(server) {
    const key = JSON.stringify([server.id, server.url, server.tokenEnv]);
    const hit = cache.get(key);
    if (hit && now() - hit.at < TOOLS_TTL_MS) return hit;
    const client = clientFor(server);
    const listed = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const result = await client.request('tools/list', cursor ? { cursor } : undefined);
      listed.push(...(Array.isArray(result?.tools) ? result.tools : []));
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    const entry = { at: now(), client, tools: listed, views: new Map() };
    cache.set(key, entry);
    return entry;
  }
  return {
    // Null when the tool has no view, or is not one the user allowed on that server.
    async view(server, toolName) {
      if (!server?.url || !server.tools?.includes(toolName)) return null;
      const entry = await tools(server);
      const tool = entry.tools.find(item => item?.name === toolName);
      const uri = toolUiResource(tool);
      if (!uri) return null;
      if (!entry.views.has(uri)) {
        entry.views.set(uri, entry.client.request('resources/read', { uri }).then(result => {
          const resource = (Array.isArray(result?.contents) ? result.contents : []).find(item => item?.uri === uri || UI_MIME.test(item?.mimeType || ''));
          const html = typeof resource?.text === 'string' ? resource.text : typeof resource?.blob === 'string' ? Buffer.from(resource.blob, 'base64').toString('utf8') : '';
          if (!html || html.length > MAX_HTML || (resource.mimeType && !UI_MIME.test(resource.mimeType))) return null;
          const meta = resource._meta?.ui || {};
          return { uri, html, csp: appFrameCsp(meta.csp), title: String(tool.title || tool.name).slice(0, 80), prefersBorder: meta.prefersBorder !== false };
        }).catch(error => { entry.views.delete(uri); throw error; }));
      }
      return entry.views.get(uri);
    },
    clear() { cache.clear(); },
  };
}
