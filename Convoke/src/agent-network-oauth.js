// Network-scoped OAuth for the ChatGPT/Dot connector. Access tokens are ordinary remote
// Agent Network grants (hashed in SQLite); refresh tokens rotate and are stored hashed beside them.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ALL_NETWORK_SCOPES, invalidInput, isValidPrefixedId } from './agent-network-contract.js';
import { CLIENT, REDIRECT } from './agent-room-oauth.js';

export const NETWORK_OAUTH_SCOPE = 'network';
const ACCESS_SECONDS = 3600;
const REFRESH_SECONDS = 30 * 86400;
const PAIRING_MS = 600_000;
const CODE_MS = 90_000;
const ALLOWED_OAUTH_SCOPES = [NETWORK_OAUTH_SCOPE, 'offline_access'];

const secret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const matches = (value, hash) => typeof value === 'string' && typeof hash === 'string' &&
  Buffer.byteLength(hash) === 43 && timingSafeEqual(Buffer.from(hash), Buffer.from(digest(value)));
const iso = ms => new Date(ms).toISOString();
const unique = params => new Set(params.keys()).size === params.size;

export const networkResourcePath = agentId => '/mcp/network/' + agentId;

export function networkChallenge(origin, agentId) {
  return 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource' + networkResourcePath(agentId) +
    '", scope="' + NETWORK_OAUTH_SCOPE + '"';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function consentPage(agent) {
  const name = escapeHtml(agent.name);
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${name} to Convoke Agent Network</title>
<style>body{font:16px/1.5 system-ui;margin:12vh auto;padding:0 24px;max-width:28rem;color:#17212b}
input,button{font:inherit;padding:10px;border:1px solid #a4b1bf;border-radius:8px}
input{display:block;margin:8px 0 18px;width:95%}button{background:#174639;color:white;cursor:pointer}</style>
<h1>Connect ${name}</h1><p>${name} will be able to read its Agent Network inbox, message permitted peers, and reply through Convoke. It will not gain access to Spaces, files, credentials, or connected accounts.</p>
<p>Only continue if you started this connection in ChatGPT. Copy the one-time code from the ${name} card in Convoke Agent Network. Never enter your account password.</p>
<form method="post"><label>Convoke pairing code<input name="pairing" required autocomplete="off" maxlength="20" spellcheck="false"></label>
<button type="submit">Allow Agent Network access</button></form></html>`;
}

export function createNetworkAuthorization({ service, now = Date.now, onChange = () => {}, checkClient = async () => false }) {
  if (!service?.store) throw new TypeError('Network OAuth requires the Agent Network service.');
  const ownerNetworkId = service.ownerNetworkId;

  function rowFor(agentId) {
    return service.store.db.prepare('SELECT * FROM network_oauth WHERE agent_id = ? AND owner_network_id = ?')
      .get(agentId, ownerNetworkId) || null;
  }

  function eligibleAgent(agentId) {
    if (!isValidPrefixedId('ag', agentId)) return null;
    const agent = service.getAgent(agentId);
    if (!agent || agent.provider !== 'openai' || agent.status === 'revoked') return null;
    return agent;
  }

  function eligible(agentId) {
    return Boolean(eligibleAgent(agentId) && rowFor(agentId));
  }

  function resourceInfo(resource, origin) {
    const prefix = origin + '/mcp/network/';
    if (typeof resource !== 'string' || !resource.startsWith(prefix)) return null;
    const agentId = resource.slice(prefix.length);
    const agent = eligibleAgent(agentId);
    if (!agent) return null;
    const row = rowFor(agentId);
    if (!row) return null;
    return { agent, agentId, row };
  }

  function issueAccessGrant(agentId, atMs) {
    const issued = service.issueGrant(agentId, {
      kind: 'remote', scopes: ALL_NETWORK_SCOPES, expiresAt: iso(atMs + ACCESS_SECONDS * 1000),
    });
    return { token: issued.token, grantId: issued.grant.id };
  }

  function pair(agentId) {
    if (!eligibleAgent(agentId)) throw invalidInput('Network OAuth pairing is available for active OpenAI/Dot identities.');
    return service.store.transaction(() => {
      const agent = eligibleAgent(agentId);
      if (!agent) throw invalidInput('Network OAuth pairing is available for active OpenAI/Dot identities.');
      const atMs = now();
      const at = iso(atMs);
      const key = secret().slice(0, 20);
      const existing = rowFor(agentId);
      if (existing?.grant_id) {
        const grant = service.store.db.prepare('SELECT revoked_at FROM agent_grants WHERE id = ? AND agent_id = ?')
          .get(existing.grant_id, agentId);
        if (grant && !grant.revoked_at) service.revokeGrant(agentId, existing.grant_id, { reason: 'owner_revoked' });
      }
      const pairingUntil = iso(atMs + PAIRING_MS);
      if (existing) {
        service.store.db.prepare(`
          UPDATE network_oauth
          SET grant_id = NULL, scope = NULL, pairing_hash = ?, pairing_until = ?, code_hash = NULL,
              code_pkce = NULL, code_scope = NULL, code_until = NULL, refresh_hash = NULL,
              refresh_until = NULL, updated_at = ?
          WHERE agent_id = ? AND owner_network_id = ?
        `).run(digest(key), pairingUntil, at, agentId, ownerNetworkId);
      } else {
        service.store.db.prepare(`
          INSERT INTO network_oauth (
            agent_id, owner_network_id, grant_id, scope, pairing_hash, pairing_until, code_hash,
            code_pkce, code_scope, code_until, refresh_hash, refresh_until, updated_at
          ) VALUES (?, ?, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?)
        `).run(agentId, ownerNetworkId, digest(key), pairingUntil, at);
      }
      service.store.audit({
        actorId: service.ownerPrincipalId, operation: 'oauth.pairing_issued', objectType: 'agent', objectId: agentId, at,
      });
      onChange();
      return { key, expiresAt: atMs + PAIRING_MS, resource: networkResourcePath(agentId) };
    });
  }

  function revoke(agentId) {
    return service.store.transaction(() => {
      const row = rowFor(agentId);
      if (!row) return { revoked: false };
      if (row.grant_id) {
        const grant = service.store.db.prepare('SELECT revoked_at FROM agent_grants WHERE id = ? AND agent_id = ?')
          .get(row.grant_id, agentId);
        if (grant && !grant.revoked_at) service.revokeGrant(agentId, row.grant_id, { reason: 'owner_revoked' });
      }
      service.store.db.prepare('DELETE FROM network_oauth WHERE agent_id = ? AND owner_network_id = ?').run(agentId, ownerNetworkId);
      service.store.audit({
        actorId: service.ownerPrincipalId, operation: 'oauth.revoked', objectType: 'agent', objectId: agentId, at: iso(now()),
      });
      onChange();
      return { revoked: true };
    });
  }

  async function authorize({ req, res, url, origin, read, reply }) {
    const get = req.method === 'GET';
    const post = req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded';
    const invalid = (error = 'invalid_request') => reply(400, { error });
    const metadataPrefix = '/.well-known/oauth-protected-resource';
    if (get && url.pathname.startsWith(metadataPrefix)) {
      const resource = origin + url.pathname.slice(metadataPrefix.length);
      if (resourceInfo(resource, origin)) {
        return reply(200, { resource, authorization_servers: [origin], scopes_supported: [NETWORK_OAUTH_SCOPE] });
      }
      return reply(404, { error: 'Not found' });
    }
    if ((get || post) && url.pathname === '/oauth/authorize') {
      const query = url.searchParams;
      const resource = query.get('resource');
      const found = resourceInfo(resource, origin);
      const state = query.get('state');
      const pkce = query.get('code_challenge');
      const rawScope = query.get('scope') || NETWORK_OAUTH_SCOPE;
      const scopes = rawScope.split(' ').filter(Boolean);
      if (!found || !unique(query) || query.get('client_id') !== CLIENT || query.get('redirect_uri') !== REDIRECT ||
          query.get('response_type') !== 'code' || !state || state.length > 2048 || query.get('code_challenge_method') !== 'S256' ||
          !/^[a-zA-Z0-9_-]{43}$/.test(pkce || '') || !scopes.includes(NETWORK_OAUTH_SCOPE) ||
          new Set(scopes).size !== scopes.length || scopes.some(scope => !ALLOWED_OAUTH_SCOPES.includes(scope))) {
        return invalid();
      }
      if (get) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'",
        });
        return res.end(consentPage(found.agent));
      }
      if (req.headers.origin !== origin) return invalid();
      const form = new URLSearchParams(await read());
      const pairing = form.get('pairing');
      if (!unique(form) || !matches(pairing, found.row.pairing_hash) || found.row.pairing_until <= iso(now())) {
        return reply(400, { error: 'Invalid or expired Convoke code. Get a new pairing code in Agent Network and try again.' });
      }
      const pairingHash = found.row.pairing_hash;
      const atMs = now();
      if (!await checkClient() || res.destroyed) return invalid();
      const outcome = service.store.transaction(() => {
        const current = resourceInfo(resource, origin);
        if (!current || current.row.pairing_hash !== pairingHash || !current.row.pairing_until ||
            current.row.pairing_until <= iso(atMs)) return { error: 'invalid_request' };
        const code = secret();
        const at = iso(atMs);
        const codeUntil = iso(atMs + CODE_MS);
        service.store.db.prepare(`
          UPDATE network_oauth
          SET pairing_hash = NULL, pairing_until = NULL, code_hash = ?, code_pkce = ?, code_scope = ?,
              code_until = ?, updated_at = ?
          WHERE agent_id = ? AND owner_network_id = ?
        `).run(digest(code), pkce, rawScope, codeUntil, at, current.agentId, ownerNetworkId);
        service.store.audit({
          actorId: service.ownerPrincipalId, operation: 'oauth.authorization_code_issued',
          objectType: 'agent', objectId: current.agentId, at,
        });
        return { code };
      });
      if (outcome.error) return invalid(outcome.error);
      onChange();
      const destination = new URL(REDIRECT);
      destination.search = new URLSearchParams({ iss: origin, code: outcome.code, state });
      res.writeHead(303, { Location: destination.href });
      return res.end();
    }
    if (post && url.pathname === '/oauth/token') {
      const form = new URLSearchParams(await read());
      const resource = form.get('resource');
      const found = resourceInfo(resource, origin);
      if (!unique(form) || !found || form.get('client_id') !== CLIENT) return invalid('invalid_grant');
      const { agentId } = found;
      const grantType = form.get('grant_type');
      if (grantType === 'authorization_code') {
        const verifier = form.get('code_verifier');
        const atMs = now();
        if (!found.row.code_hash || !found.row.code_until || found.row.code_until <= iso(atMs) ||
            !matches(form.get('code'), found.row.code_hash) || form.get('redirect_uri') !== REDIRECT ||
            !/^[a-zA-Z0-9_.~-]{43,128}$/.test(verifier || '') || !matches(verifier, found.row.code_pkce)) {
          return invalid('invalid_grant');
        }
        const outcome = service.store.transaction(() => {
          const current = resourceInfo(resource, origin);
          if (!current || !current.row.code_hash || !current.row.code_until || current.row.code_until <= iso(atMs) ||
              !matches(form.get('code'), current.row.code_hash) ||
              !matches(verifier, current.row.code_pkce)) return { error: 'invalid_grant' };
          const scopes = current.row.code_scope || NETWORK_OAUTH_SCOPE;
          const issued = issueAccessGrant(agentId, atMs);
          const refresh = secret();
          const refreshUntil = iso(atMs + REFRESH_SECONDS * 1000);
          const at = iso(atMs);
          service.store.db.prepare(`
            UPDATE network_oauth
            SET grant_id = ?, scope = ?, code_hash = NULL, code_pkce = NULL, code_scope = NULL,
                code_until = NULL, refresh_hash = ?, refresh_until = ?, updated_at = ?
            WHERE agent_id = ? AND owner_network_id = ?
          `).run(issued.grantId, scopes, digest(refresh), refreshUntil, at, agentId, ownerNetworkId);
          service.store.audit({
            actorId: service.ownerPrincipalId, operation: 'oauth.token_issued', objectType: 'agent', objectId: agentId, at,
          });
          return { access: issued.token, refresh, scope: scopes };
        });
        if (outcome.error) return invalid(outcome.error);
        onChange();
        return reply(200, {
          token_type: 'Bearer', access_token: outcome.access, refresh_token: outcome.refresh,
          expires_in: ACCESS_SECONDS, scope: outcome.scope,
        });
      }
      if (grantType === 'refresh_token') {
        const atMs = now();
        const refresh = form.get('refresh_token');
        if (!found.row.refresh_hash || !found.row.refresh_until || found.row.refresh_until <= iso(atMs) ||
            !matches(refresh, found.row.refresh_hash)) return invalid('invalid_grant');
        const currentGrant = found.row.grant_id
          ? service.store.db.prepare('SELECT revoked_at FROM agent_grants WHERE id = ? AND agent_id = ?').get(found.row.grant_id, agentId)
          : null;
        if (!currentGrant || currentGrant.revoked_at) return invalid('invalid_grant');
        const outcome = service.store.transaction(() => {
          const current = resourceInfo(resource, origin);
          if (!current || !current.row.refresh_hash || current.row.refresh_until <= iso(atMs) ||
              !matches(refresh, current.row.refresh_hash)) return { error: 'invalid_grant' };
          const existingGrant = current.row.grant_id
            ? service.store.db.prepare('SELECT revoked_at FROM agent_grants WHERE id = ? AND agent_id = ?').get(current.row.grant_id, agentId)
            : null;
          if (!existingGrant || existingGrant.revoked_at) return { error: 'invalid_grant' };
          service.revokeGrant(agentId, current.row.grant_id, { reason: 'oauth_refreshed' });
          const issued = issueAccessGrant(agentId, atMs);
          const nextRefresh = secret();
          const refreshUntil = iso(atMs + REFRESH_SECONDS * 1000);
          const at = iso(atMs);
          const scopes = current.row.scope || NETWORK_OAUTH_SCOPE;
          service.store.db.prepare(`
            UPDATE network_oauth
            SET grant_id = ?, scope = ?, refresh_hash = ?, refresh_until = ?, updated_at = ?
            WHERE agent_id = ? AND owner_network_id = ?
          `).run(issued.grantId, scopes, digest(nextRefresh), refreshUntil, at, agentId, ownerNetworkId);
          service.store.audit({
            actorId: service.ownerPrincipalId, operation: 'oauth.token_refreshed', objectType: 'agent', objectId: agentId, at,
          });
          return { access: issued.token, refresh: nextRefresh, scope: scopes };
        });
        if (outcome.error) return invalid(outcome.error);
        onChange();
        return reply(200, {
          token_type: 'Bearer', access_token: outcome.access, refresh_token: outcome.refresh,
          expires_in: ACCESS_SECONDS, scope: outcome.scope,
        });
      }
      return invalid('unsupported_grant_type');
    }
    reply(404, { error: 'Not found' });
  }

  return { pair, revoke, eligible, authorize, resourceInfo };
}
