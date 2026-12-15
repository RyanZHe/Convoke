// MCP Apps host: shows a tool's own interactive view under its step in the activity list. The view
// runs in a sandboxed frame with an opaque origin and talks to Convoke only through postMessage.
// It receives the call's input and result, may resize itself, open web links, and suggest a message,
// which goes into the draft for the user to send. Calling tools from the view is not offered.
const MIN_HEIGHT = 60;
const MAX_HEIGHT = 720;

export function appMessageText(params) {
  const content = Array.isArray(params?.content) ? params.content : params?.content ? [params.content] : [];
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim().slice(0, 8000);
}

// One JSON-RPC message from a view; returns the reply (if any) and what the host should do.
export function hostReply(message, { theme = 'dark' } = {}) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return { reply: null };
  const { id, method, params } = message;
  const answer = result => ({ reply: id === undefined ? null : { jsonrpc: '2.0', id, result } });
  const refuse = (code, text) => ({ reply: id === undefined ? null : { jsonrpc: '2.0', id, error: { code, message: text } } });
  switch (method) {
    case 'ui/initialize':
      return { ...answer({ protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-11-21', hostCapabilities: { openLinks: {} }, hostInfo: { name: 'Convoke', version: '1.0.0' }, hostContext: { theme, displayMode: 'inline', availableDisplayModes: ['inline'] } }) };
    case 'ui/notifications/initialized': return { reply: null, action: 'initialized' };
    case 'ui/notifications/size-changed': {
      const height = Number(params?.height);
      return { reply: null, ...(Number.isFinite(height) ? { action: 'resize', height: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height))) } : {}) };
    }
    case 'ui/open-link': {
      const url = URL.parse(String(params?.url || ''));
      if (!url || !['https:', 'http:'].includes(url.protocol)) return refuse(-32602, 'Only web links can be opened.');
      return { ...answer({}), action: 'open-link', url: url.href };
    }
    case 'ui/message': {
      const text = appMessageText(params);
      if (!text) return refuse(-32602, 'The message has no text.');
      return { ...answer({}), action: 'message', text };
    }
    case 'ping': return answer({});
    case 'tools/call': return refuse(-32601, 'Convoke shows this view read-only. Ask the agent in the chat instead.');
    default: return id === undefined ? { reply: null } : refuse(-32601, `Convoke does not support ${method}.`);
  }
}

export function installMcpApps({ request, child, openLink, onMessage, theme = () => 'dark' }) {
  const views = new Map();
  const frames = new Map();
  addEventListener('message', event => {
    const host = frames.get(event.source);
    if (!host) return;
    if (!host.frame.isConnected) { frames.delete(event.source); return; }
    const { reply, action, height, url, text } = hostReply(event.data, { theme: theme() });
    if (reply) event.source.postMessage(reply, '*');
    if (action === 'initialized') {
      event.source.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: host.entry.mcp.input || {} } }, '*');
      if (host.entry.mcp.result) event.source.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: host.entry.mcp.result }, '*');
    } else if (action === 'resize') host.frame.style.height = height + 'px';
    else if (action === 'open-link') openLink(url);
    else if (action === 'message') onMessage(text);
  });

  function lookup(server, tool) {
    const key = server + '\n' + tool;
    if (!views.has(key)) {
      const query = new URLSearchParams({ server, tool });
      views.set(key, request('/api/mcp-apps/view?' + query).then(result => result?.view || null).catch(() => null));
      // A server's views may change; look again after a while.
      setTimeout(() => views.delete(key), 5 * 60000);
    }
    return views.get(key);
  }

  return {
    // Adds the view (when the tool has one) below a finished MCP step.
    attach(container, entry) {
      const mcp = entry?.mcp;
      if (!mcp?.server || !mcp.tool || entry.status === 'running' || !/^workspace_[a-z0-9_]+$/.test(mcp.server)) return;
      const box = child(container, 'div', 'mcp-app');
      box.hidden = true;
      lookup(mcp.server, mcp.tool).then(view => {
        if (!view || !box.isConnected) return;
        box.hidden = false;
        box.classList.toggle('borderless', view.prefersBorder === false);
        const header = child(box, 'div', 'mcp-app-header');
        child(header, 'span', 'mcp-app-title', view.title || mcp.tool);
        child(header, 'span', 'mcp-app-note', 'App from ' + mcp.server.replace(/^workspace_/, ''));
        const frame = child(box, 'iframe', 'mcp-app-frame');
        frame.title = (view.title || mcp.tool) + ' app';
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.setAttribute('referrerpolicy', 'no-referrer');
        frame.setAttribute('loading', 'lazy');
        frame.src = '/mcp-app-frame?' + new URLSearchParams({ server: mcp.server, tool: mcp.tool });
        frame.addEventListener('load', () => frames.set(frame.contentWindow, { frame, entry }));
        frames.set(frame.contentWindow, { frame, entry });
      });
    },
  };
}
