// Authenticated local owner API for Agent Network. HTTP routing and status mapping only;
// business authorization and mutations stay in AgentNetworkService.

import { NetworkError, isPlainObject, invalidInput } from './agent-network-contract.js';
import {
  connectNetworkLocalLauncher, connectNetworkLocalMcp, disconnectNetworkConnector,
  networkConnectorPrompt, networkConnectorStatus,
} from './agent-network-connector.js';
import { clearNetworkSecret } from './agent-network-secrets.js';
import { networkLauncherPath, networkMcpInstalled } from './agent-network-mcp-install.js';
import { desktopAppFor } from './agent-network-wake.js';
import fs from 'node:fs';

class HttpError extends Error {
  constructor(status, message, code = null, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const ERROR_STATUS = Object.freeze({
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  UNKNOWN_OR_DENIED_CONTACT: 404,
  THREAD_NOT_ACCESSIBLE: 404,
  IDEMPOTENCY_CONFLICT: 409,
  LEASE_CONFLICT: 409,
  STALE_VERSION: 409,
  CHAIN_LIMIT: 409,
  NETWORK_PAUSED: 409,
  RATE_LIMITED: 429,
  BACKLOG_LIMIT: 429,
  TEMPORARILY_UNAVAILABLE: 503,
});

function reply(res, code, body, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(code, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
    ...headers,
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

function allowedMethod(req, res, allowed) {
  if (allowed.includes(req.method)) return true;
  reply(res, 405, { error: 'Method not allowed.' }, { Allow: allowed.join(', ') });
  return false;
}

function parsePositiveIntQuery(url, name, { min = 1, max = 100 } = {}) {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw invalidInput(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}

function assertObjectKeys(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw invalidInput(`Unknown field: ${key.length > 64 ? '(long field name)' : key}.`);
  }
  return body;
}

export function createAgentNetworkOwnerApi({
  service: getService, pairOAuth = null, wake: getWake = null, connector = null,
  legacyCandidates = null, gatewayStatus = null,
}) {
  if (typeof getService !== 'function') throw new TypeError('Agent Network owner API requires a service getter.');
  const wakeService = () => typeof getWake === 'function' ? getWake() : getWake;
  const connectorOptions = connector || {};
  const gatewayState = () => typeof gatewayStatus === 'function' ? gatewayStatus() : gatewayStatus;
  const legacyList = () => typeof legacyCandidates === 'function' ? legacyCandidates() : legacyCandidates || [];
  const auditOwner = (service, operation, objectType, objectId, reason = null) => {
    service.store.audit({
      actorId: service.ownerPrincipalId, operation, objectType, objectId, reason,
      at: new Date(service.now()).toISOString(),
    });
  };
  function requireGateway() {
    const gateway = gatewayState();
    if (!gateway?.online || !gateway?.origin) throw new HttpError(409, 'Enable the remote gateway first.');
    return gateway;
  }

  async function readObject(req, readBody) {
    const body = await readBody(req);
    if (!isPlainObject(body)) throw invalidInput('Input must be an object.');
    return body;
  }

  function sendError(res, error) {
    if (error instanceof HttpError) {
      return reply(res, error.status, {
        error: error.message, ...(error.code ? { code: error.code } : {}),
      }, error.headers);
    }
    if (error instanceof NetworkError) {
      const status = ERROR_STATUS[error.code] || 400;
      const headers = error.retryAfterSeconds ? { 'Retry-After': String(error.retryAfterSeconds) } : {};
      return reply(res, status, {
        error: error.message,
        code: error.code,
        ...(error.retryAfterSeconds && { retry_after_seconds: error.retryAfterSeconds }),
      }, headers);
    }
    if (error?.code === 'SCHEMA_NEWER') {
      return reply(res, 503, { error: error.message, code: 'TEMPORARILY_UNAVAILABLE' });
    }
    return reply(res, 400, { error: error?.message || 'Invalid request.' });
  }

  async function handle(req, res, url, readBody) {
    try {
      const segments = url.pathname.split('/').filter(Boolean).map(segment => {
        try { return decodeURIComponent(segment); } catch { throw new HttpError(400, 'Invalid path.'); }
      });
      if (segments[0] !== 'api' || segments[1] !== 'network') return reply(res, 404, { error: 'Not found.' });
      const path = segments.slice(2);
      const service = getService();

      if (!path.length) {
        if (!allowedMethod(req, res, ['GET'])) return;
        return reply(res, 200, service.status());
      }

      if (path.length === 1 && path[0] === 'status') {
        if (!allowedMethod(req, res, ['GET'])) return;
        return reply(res, 200, service.status());
      }

      if (path.length === 1 && path[0] === 'connectors') {
        if (!allowedMethod(req, res, ['GET'])) return;
        return reply(res, 200, networkConnectorStatus({
          agents: service.listAgents().filter(agent => agent.status !== 'revoked'),
          networkFile: connectorOptions.networkFile ?? null,
          stateFilename: connectorOptions.stateFilename ?? null,
          env: connectorOptions.env ?? process.env,
          platform: connectorOptions.platform ?? process.platform,
          home: connectorOptions.home ?? undefined,
        }));
      }

      if (path.length === 1 && path[0] === 'legacy') {
        if (!allowedMethod(req, res, ['GET'])) return;
        return reply(res, 200, { candidates: legacyList(), links: service.listLegacyLinks() });
      }

      if (path.length === 2 && path[0] === 'legacy') {
        if (!allowedMethod(req, res, ['PUT', 'DELETE'])) return;
        const roomAgentId = path[1];
        if (!/^xa_[a-z0-9]{12}$/.test(roomAgentId)) throw invalidInput('Invalid room agent ID.');
        if (req.method === 'DELETE') return reply(res, 200, service.unlinkLegacyIdentity(roomAgentId));
        const body = assertObjectKeys(await readObject(req, readBody), ['networkAgentId']);
        const candidate = legacyList().find(item => item.room_agent_id === roomAgentId);
        if (!candidate) throw new HttpError(404, 'Room identity not found.');
        const link = service.linkLegacyIdentity(roomAgentId, body.networkAgentId, candidate.space_id);
        return reply(res, 200, { link });
      }

      if (path.length === 1 && path[0] === 'agents') {
        if (!allowedMethod(req, res, ['GET', 'POST'])) return;
        if (req.method === 'POST') {
          const created = service.createAgent(await readObject(req, readBody));
          return reply(res, 201, created);
        }
        const diagnostics = service.getDiagnostics();
        const wake = wakeService();
        const agents = diagnostics.agents.map(agent => ({
          ...agent, grants: service.listGrants(agent.id),
          ...(wake ? { wake: wake.wakeStatus(agent.id) } : {}),
        }));
        return reply(res, 200, { agents });
      }

      if (path.length === 2 && path[0] === 'agents') {
        if (!allowedMethod(req, res, ['PATCH', 'DELETE'])) return;
        if (req.method === 'DELETE') {
          // Removing an agent cuts its access first, then deletes what it left on this computer:
          // its Dot/Duet MCP entries, its launcher, and its wake secrets. Its conversations stay.
          const agent = service.revokeAgent(path[1]);
          const cleaned = {};
          for (const app of ['dot', 'duet', 'launcher']) {
            try {
              cleaned[app] = disconnectNetworkConnector({
                service, agent, app,
                env: connectorOptions.env ?? process.env,
                platform: connectorOptions.platform ?? process.platform,
                home: connectorOptions.home ?? undefined,
                stateFilename: connectorOptions.stateFilename ?? null,
              }).removed;
            } catch { cleaned[app] = false; }
          }
          for (const kind of ['webhook', 'events']) clearNetworkSecret(service, agent.id, kind);
          try { wakeService()?.clearDesktop(agent.id); } catch {}
          auditOwner(service, 'agent.removed', 'agent', agent.id, Object.keys(cleaned).filter(app => cleaned[app]).join(', ') || 'no local connectors');
          return reply(res, 200, { agent, removed: cleaned });
        }
        const updated = service.updateAgent(path[1], await readObject(req, readBody));
        return reply(res, 200, { agent: updated });
      }

      if (path.length === 3 && path[0] === 'agents' && (path[2] === 'pause' || path[2] === 'resume')) {
        if (!allowedMethod(req, res, ['POST'])) return;
        const agent = service.setAgentPaused(path[1], path[2] === 'pause');
        return reply(res, 200, { agent });
      }

      if (path.length === 3 && path[0] === 'agents' && path[2] === 'pair') {
        if (!allowedMethod(req, res, ['POST'])) return;
        const body = await readObject(req, readBody);
        if (body.kind === 'oauth') {
          assertObjectKeys(body, ['kind']);
          if (!pairOAuth) throw new HttpError(409, 'Enable the remote gateway before creating an OAuth pairing.');
          try {
            return reply(res, 201, pairOAuth(path[1]));
          } catch (error) {
            if (error instanceof NetworkError) throw error;
            throw new HttpError(409, error?.message || 'OAuth pairing is unavailable.');
          }
        }
        return reply(res, 201, service.issueGrant(path[1], body));
      }

      if (path.length === 3 && path[0] === 'agents' && path[2] === 'rotate') {
        if (!allowedMethod(req, res, ['POST'])) return;
        return reply(res, 200, service.rotateCredential(path[1], await readObject(req, readBody)));
      }

      if (path.length === 3 && path[0] === 'agents' && path[2] === 'test') {
        if (!allowedMethod(req, res, ['POST'])) return;
        const agentId = path[1];
        const agent = service.getAgent(agentId);
        if (!agent) throw new HttpError(404, 'Agent not found.');
        const grants = service.listGrants(agentId);
        const nowIso = new Date().toISOString();
        const activeGrants = grants.filter(grant => !grant.revoked_at && (!grant.expires_at || grant.expires_at > nowIso)).length;
        const diagnostics = service.getDiagnostics().agents.find(item => item.id === agentId);
        return reply(res, 200, {
          agent,
          checks: {
            configured: activeGrants > 0,
            active_grants: activeGrants,
            connected_once: Boolean(agent.last_seen_at),
            currently_waiting: service.waiterCount(agentId) > 0,
            pending_deliveries: diagnostics?.pending_deliveries ?? 0,
            active_lease: diagnostics?.active_lease ?? null,
            wake_outbox: diagnostics?.wake_outbox ?? {},
          },
          note: 'A configured credential or accepted HTTP response does not prove the app is listening or has read a message.',
        });
      }

      if (path.length === 3 && path[0] === 'agents' && path[2] === 'connect') {
        if (!allowedMethod(req, res, ['POST'])) return;
        const agent = service.getAgent(path[1]);
        if (!agent || agent.status === 'revoked') throw new HttpError(404, 'Agent not found.');
        const body = assertObjectKeys(await readObject(req, readBody), ['transport', 'app']);
        const transport = body.transport;
        if (!['local-mcp', 'local-launcher', 'remote', 'oauth'].includes(transport)) {
          throw invalidInput('Choose transport local-mcp, local-launcher, remote, or oauth.');
        }
        let result;
        if (transport === 'local-mcp') {
          const app = body.app;
          if (!['dot', 'duet'].includes(app)) throw invalidInput('Choose app dot or duet for local MCP installation.');
          result = await connectNetworkLocalMcp({
            service, agent, app,
            networkFile: connectorOptions.networkFile ?? null,
            stateFilename: connectorOptions.stateFilename ?? null,
            env: connectorOptions.env ?? process.env,
            platform: connectorOptions.platform ?? process.platform,
            home: connectorOptions.home ?? undefined,
          });
        } else if (transport === 'local-launcher') {
          if (body.app !== undefined && typeof body.app !== 'string') throw invalidInput('app must be a string.');
          result = connectNetworkLocalLauncher({
            service, agent, app: body.app || 'grok',
            networkFile: connectorOptions.networkFile ?? null,
            stateFilename: connectorOptions.stateFilename ?? null,
          });
        } else if (transport === 'remote') {
          const gateway = requireGateway();
          const issued = service.issueGrant(agent.id, { kind: 'bearer' });
          const resourcePath = `/mcp/network/${agent.id}`;
          const resourceUrl = gateway.origin + resourcePath;
          result = {
            transport: 'remote', app: body.app ?? null, token: issued.token, grant: issued.grant,
            resourcePath, resourceUrl,
            prompt: networkConnectorPrompt(agent, { transport: 'remote', resourceUrl }),
          };
        } else {
          if (agent.provider !== 'openai') throw invalidInput('Network OAuth pairing is available for OpenAI/Dot identities.');
          const gateway = requireGateway();
          if (!pairOAuth) throw new HttpError(409, 'Enable the remote gateway first.');
          let pairing;
          try { pairing = pairOAuth(agent.id); }
          catch (error) {
            if (error instanceof NetworkError) throw error;
            throw new HttpError(409, error?.message || 'OAuth pairing is unavailable.');
          }
          const resourcePath = pairing.resource;
          const resourceUrl = gateway.origin + resourcePath;
          result = {
            transport: 'oauth', app: 'dot',
            pairing: { key: pairing.key, expiresAt: pairing.expiresAt, resourcePath, resourceUrl },
            prompt: networkConnectorPrompt(agent, { transport: 'oauth', resourceUrl }),
          };
        }
        auditOwner(service, 'connector.connected', 'agent', agent.id, `${transport}${body.app ? `:${body.app}` : ''}`);
        return reply(res, 201, result);
      }

      if (path.length === 3 && path[0] === 'agents' && path[2] === 'disconnect') {
        if (!allowedMethod(req, res, ['POST'])) return;
        const agent = service.getAgent(path[1]);
        if (!agent || agent.status === 'revoked') throw new HttpError(404, 'Agent not found.');
        const body = assertObjectKeys(await readObject(req, readBody), ['app']);
        if (!['dot', 'duet', 'launcher'].includes(body.app)) throw invalidInput('Choose a local connector to remove.');
        const result = disconnectNetworkConnector({
          service, agent, app: body.app,
          env: connectorOptions.env ?? process.env,
          platform: connectorOptions.platform ?? process.platform,
          home: connectorOptions.home ?? undefined,
          stateFilename: connectorOptions.stateFilename ?? null,
        });
        auditOwner(service, 'connector.disconnected', 'agent', agent.id, body.app);
        return reply(res, 200, result);
      }

      if (path.length === 3 && path[0] === 'agents' && path[2] === 'wake') {
        if (!allowedMethod(req, res, ['GET', 'PUT', 'POST'])) return;
        const agentId = path[1];
        const agent = service.getAgent(agentId);
        if (!agent) throw new HttpError(404, 'Agent not found.');
        const wake = wakeService();
        if (!wake) throw new HttpError(503, 'Wake dispatch is not enabled yet.', 'TEMPORARILY_UNAVAILABLE');
        if (req.method === 'GET') return reply(res, 200, { wake: wake.wakeStatus(agentId) });
        if (req.method === 'POST') return reply(res, 200, await wake.wakeNow(agentId));
        const body = await readObject(req, readBody);
        if (body.method === 'webhook') {
          assertObjectKeys(body, ['method', 'url', 'key']);
          return reply(res, 200, await wake.configureWebhook(agentId, { url: body.url, key: body.key }));
        }
        if (body.method === 'off') {
          assertObjectKeys(body, ['method']);
          return reply(res, 200, wake.removeWebhook(agentId));
        }
        if (body.method === 'desktop') {
          assertObjectKeys(body, ['method', 'enabled']);
          return reply(res, 200, { wake: wake.configureDesktop(agentId, { enabled: body.enabled }) });
        }
        if (body.method === 'events') {
          throw invalidInput('Dot network events are configured by the connector with events/subscribe.');
        }
        throw invalidInput('Choose wake method webhook, desktop, or off.');
      }

      // Desktop wake: "setup" sends the agent's instructions (which carry its chat marker) into the
      // open app window; "test" looks for the marked chat without typing.
      if (path.length === 4 && path[0] === 'agents' && path[2] === 'wake' && path[3] === 'desktop') {
        if (!allowedMethod(req, res, ['POST'])) return;
        const agent = service.getAgent(path[1]);
        if (!agent || agent.status === 'revoked') throw new HttpError(404, 'Agent not found.');
        const wake = wakeService();
        if (!wake) throw new HttpError(503, 'Wake dispatch is not enabled yet.', 'TEMPORARILY_UNAVAILABLE');
        const body = assertObjectKeys(await readObject(req, readBody), ['action']);
        if (body.action === 'test') return reply(res, 200, await wake.desktopTest(agent.id));
        if (body.action !== 'setup') throw invalidInput('Choose action setup or test.');
        const app = desktopAppFor(agent);
        const env = connectorOptions.env ?? process.env;
        const platform = connectorOptions.platform ?? process.platform;
        const home = connectorOptions.home ?? undefined;
        let instructions = null;
        if (['dot', 'duet'].includes(app) && networkMcpInstalled(app, { agentId: agent.id, env, platform, home }).installed) {
          instructions = networkConnectorPrompt(agent, { transport: 'local-mcp', app });
        } else if (connectorOptions.stateFilename) {
          const launcher = networkLauncherPath(connectorOptions.stateFilename, { id: agent.id, name: agent.name });
          if (fs.existsSync(launcher)) instructions = networkConnectorPrompt(agent, { transport: 'local-launcher', launcherFile: launcher });
        }
        if (!instructions) throw invalidInput(`Connect ${agent.name} on this computer before setting up desktop wake.`);
        return reply(res, 200, await wake.desktopSetup(agent.id, instructions));
      }

      if (path.length === 4 && path[0] === 'agents' && path[2] === 'grants') {
        if (!allowedMethod(req, res, ['DELETE'])) return;
        return reply(res, 200, service.revokeGrant(path[1], path[3]));
      }

      if (path.length === 3 && path[0] === 'chains' && (path[2] === 'continue' || path[2] === 'stop')) {
        if (!allowedMethod(req, res, ['POST'])) return;
        if (path[2] === 'continue') return reply(res, 200, { chain: service.continueChain(path[1], {}) });
        return reply(res, 200, { chain: service.stopChain(path[1]) });
      }

      if (path.length === 1 && path[0] === 'contacts') {
        if (!allowedMethod(req, res, ['GET'])) return;
        return reply(res, 200, { contacts: service.listContacts() });
      }

      if (path.length === 3 && path[0] === 'contacts') {
        if (!allowedMethod(req, res, ['PUT'])) return;
        const contact = service.setContact(path[1], path[2], await readObject(req, readBody));
        return reply(res, 200, { contact });
      }

      if (path.length === 1 && path[0] === 'threads') {
        if (!allowedMethod(req, res, ['GET'])) return;
        const input = {};
        const limit = parsePositiveIntQuery(url, 'limit', { min: 1, max: 100 });
        if (limit !== undefined) input.limit = limit;
        const cursor = url.searchParams.get('cursor');
        if (cursor !== null) input.cursor = cursor;
        return reply(res, 200, service.listThreads(input));
      }

      if (path.length === 3 && path[0] === 'threads' && path[2] === 'messages') {
        if (!allowedMethod(req, res, ['GET'])) return;
        const input = {};
        const limit = parsePositiveIntQuery(url, 'limit', { min: 1, max: 50 });
        if (limit !== undefined) input.limit = limit;
        const cursor = url.searchParams.get('cursor');
        if (cursor !== null) input.beforeCursor = cursor;
        return reply(res, 200, service.getThreadMessages(path[1], input));
      }

      if (path.length === 3 && path[0] === 'threads' && path[2] === 'owner-message') {
        if (!allowedMethod(req, res, ['POST'])) return;
        const body = assertObjectKeys(await readObject(req, readBody), ['recipientId', 'text']);
        const created = service.sendOwnerMessage({ threadId: path[1], recipientId: body.recipientId, text: body.text });
        return reply(res, 201, created);
      }

      if (path.length === 1 && path[0] === 'attention') {
        if (!allowedMethod(req, res, ['GET'])) return;
        return reply(res, 200, service.attention());
      }

      if (path.length === 1 && path[0] === 'audit') {
        if (!allowedMethod(req, res, ['GET'])) return;
        const input = {};
        const limit = parsePositiveIntQuery(url, 'limit', { min: 1, max: 100 });
        if (limit !== undefined) input.limit = limit;
        const cursor = url.searchParams.get('cursor');
        if (cursor !== null) {
          const value = Number(cursor);
          if (!Number.isSafeInteger(value) || value < 1) throw invalidInput('Invalid audit cursor.');
          input.beforeId = value;
        }
        return reply(res, 200, service.listAudit(input));
      }

      return reply(res, 404, { error: 'Not found.' });
    } catch (error) {
      return sendError(res, error);
    }
  }

  return {
    matches: pathname => pathname === '/api/network' || pathname.startsWith('/api/network/'),
    handle,
  };
}
