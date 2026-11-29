import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { PROJECT_TOOL_SERVER } from './project-file-tools.js';

export async function openProjectMcp(tools) {
  const route = '/' + randomBytes(24).toString('hex');
  const name = `${PROJECT_TOOL_SERVER}_${randomBytes(6).toString('hex')}`;
  const server = createServer(async (req, res) => {
    if (req.url !== route || req.headers.host !== `127.0.0.1:${server.address()?.port}` || req.headers.origin) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8 * 1024 * 1024) throw new Error('Request too large.');
      }
      const { id, method, params } = JSON.parse(body);
      if (id == null) { res.writeHead(202).end(); return; }
      let result, error;
      switch (method) {
        case 'initialize':
          result = { protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(params?.protocolVersion) ? params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name, version: '0.1.0' } };
          break;
        case 'tools/list':
          result = { tools: Object.entries(tools).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })) };
          break;
        case 'tools/call':
          if (!Object.hasOwn(tools, params?.name)) {
            error = { code: -32602, message: 'Unknown project tool.' };
            break;
          }
          if (req.headers.accept?.includes('text/event-stream')) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
            res.flushHeaders();
            const keepalive = setInterval(() => res.write(': waiting\n\n'), 15000);
            res.once('close', () => clearInterval(keepalive));
            try {
              result = await tools[params.name].execute(params.arguments);
              res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
            } finally { clearInterval(keepalive); }
            return;
          }
          result = await tools[params.name].execute(params.arguments);
          break;
        case 'ping': result = {}; break;
        default: error = { code: -32601, message: 'Method unavailable.' };
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }));
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    config: { type: 'http', name, url: `http://127.0.0.1:${server.address().port}${route}`, headers: [] },
    close() { server.close(); server.closeAllConnections(); },
  };
}
