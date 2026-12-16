// Agent Network registry: independent identities, scoped grants, credential rotation/revocation,
// and per-request principal resolution. Raw bearer tokens are returned once and never persisted.

import { randomBytes } from 'node:crypto';
import {
  ALL_NETWORK_SCOPES, NetworkError, NETWORK_TOKEN_PREFIX, assertInput, assertOwnerNetworkId,
  assertPrefixedId, hashNetworkToken, invalidInput, isNetworkToken, normalizeDisplayText, normalizeHandle,
  ownerPrincipalId,
} from './agent-network-contract.js';

function assertConnectorName(connector) {
  if (typeof connector !== 'string' || !/^(?:local-mcp:(?:dot|duet)|launcher)$/.test(connector)) {
    throw invalidInput('Unknown local connector.');
  }
}

function tokenValue() {
  return NETWORK_TOKEN_PREFIX + randomBytes(24).toString('base64url');
}

function publicGrant(row) {
  if (!row) return null;
  return {
    id: row.id,
    agent_id: row.agent_id,
    resource: row.resource,
    kind: row.kind,
    connector: row.connector ?? null,
    scopes: JSON.parse(row.scopes),
    issued_at: row.issued_at,
    expires_at: row.expires_at ?? null,
    revoked_at: row.revoked_at ?? null,
    revoked_reason: row.revoked_reason ?? null,
  };
}

export function publicAgent(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.display_name,
    handle: row.handle,
    provider: row.provider,
    description: row.description ?? null,
    status: row.status,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at ?? null,
    revoked_at: row.revoked_at ?? null,
  };
}

// Handles are unique per network, including revoked agents, so revoking moves the agent to a
// handle no owner can choose (normal handles cannot contain '~').
export function revokedHandle(agentId) {
  return `~removed-${String(agentId).replace(/^ag_/, '')}`;
}

function normalizeProvider(value) {
  if (typeof value !== 'string') throw invalidInput('Provider must be a string.');
  const provider = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(provider)) throw invalidInput('Provider must be a short lowercase descriptor.');
  return provider;
}

export class AgentNetworkRegistry {
  constructor({ store, now = Date.now, newId, ownerNetworkId, limits }) {
    this.store = store;
    this.now = now;
    this.newId = newId;
    this.ownerNetworkId = assertOwnerNetworkId(ownerNetworkId);
    this.limits = limits;
    this.ownerPrincipalId = ownerPrincipalId(this.ownerNetworkId);
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  _agentRow(agentId) {
    return this.store.db.prepare('SELECT * FROM agents WHERE id = ? AND owner_network_id = ?').get(agentId, this.ownerNetworkId) || null;
  }

  _requireAgentRow(agentId) {
    assertPrefixedId('ag', agentId, 'agent ID');
    const row = this._agentRow(agentId);
    if (!row) throw invalidInput('Agent not found.');
    return row;
  }

  _handleTaken(handle, exceptAgentId = '') {
    return Boolean(this.store.db.prepare('SELECT 1 AS found FROM agents WHERE owner_network_id = ? AND handle = ? AND id <> ?').get(this.ownerNetworkId, handle, exceptAgentId));
  }

  _uniqueHandle(requested, displayName, exceptAgentId = '') {
    if (requested !== undefined && requested !== null) {
      const handle = normalizeHandle(requested, displayName);
      if (this._handleTaken(handle, exceptAgentId)) throw invalidInput('That handle is already used in this network.');
      return handle;
    }
    const base = normalizeHandle(undefined, displayName);
    for (let suffix = 1; suffix <= 1000; suffix++) {
      const candidate = suffix === 1 ? base : `${base.slice(0, Math.max(1, 39 - String(suffix).length))}-${suffix}`;
      if (!this._handleTaken(candidate, exceptAgentId)) return candidate;
    }
    return `${base.slice(0, 30)}-${this.newId('ag').slice(-8)}`.toLowerCase();
  }

  _issueGrantUnsafe(agentId, { kind = 'local', scopes = ALL_NETWORK_SCOPES, expiresAt = null, connector = null } = {}, at = this._nowIso()) {
    if (!['local', 'remote', 'bearer'].includes(kind)) throw invalidInput('Grant kind must be local, remote, or bearer.');
    if (!Array.isArray(scopes) || !scopes.length) throw invalidInput('Choose at least one network scope.');
    if (new Set(scopes).size !== scopes.length || scopes.some(scope => !ALL_NETWORK_SCOPES.includes(scope))) {
      throw invalidInput('Unknown or duplicate network scope.');
    }
    let expires = null;
    if (expiresAt !== null && expiresAt !== undefined) {
      if (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt))) throw invalidInput('Grant expiry must be an ISO timestamp.');
      expires = new Date(Date.parse(expiresAt)).toISOString();
    }
    const grantId = this.newId('grt');
    const token = tokenValue();
    const resource = `/mcp/network/${agentId}`;
    this.store.db.prepare(`
      INSERT INTO agent_grants (
        id, agent_id, owner_network_id, resource, kind, scopes, credential_hash, issued_at, expires_at, revoked_at, revoked_reason, connector
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
    `).run(grantId, agentId, this.ownerNetworkId, resource, kind, JSON.stringify([...scopes]), hashNetworkToken(token), at, expires, connector);
    this.store.audit({
      actorId: this.ownerPrincipalId, operation: 'grant.issued', objectType: 'grant', objectId: grantId, at,
    });
    return { token, grant: publicGrant(this.store.db.prepare('SELECT * FROM agent_grants WHERE id = ?').get(grantId)) };
  }

  createAgent(input = {}) {
    assertInput(input, ['provider', 'name', 'handle', 'description', 'credential']);
    if (input.credential !== undefined && typeof input.credential !== 'boolean') throw invalidInput('credential must be true or false.');
    // The owner UI connects an app right after creating an agent, so it asks for no initial credential.
    const withCredential = input.credential !== false;
    const provider = normalizeProvider(input.provider);
    const name = normalizeDisplayText(input.name, 'Name', { maxChars: this.limits.maxNameChars });
    const description = input.description === undefined || input.description === null
      ? null : normalizeDisplayText(input.description, 'Description', { maxChars: this.limits.maxDescriptionChars, required: false });
    return this.store.transaction(() => {
      const at = this._nowIso();
      const id = this.newId('ag');
      const handle = this._uniqueHandle(input.handle, name);
      this.store.db.prepare(`
        INSERT INTO agents (id, owner_network_id, provider, handle, display_name, description, status, created_at, revoked_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, NULL)
      `).run(id, this.ownerNetworkId, provider, handle, name, description, at);
      this.store.audit({ actorId: this.ownerPrincipalId, operation: 'agent.created', objectType: 'agent', objectId: id, at });
      const issued = withCredential ? this._issueGrantUnsafe(id, {}, at) : { token: null, grant: null };
      const row = this._agentRow(id);
      return { agent: publicAgent(row), token: issued.token, grant: issued.grant };
    });
  }

  getAgent(agentId) {
    if (!assertPrefixedIdSafe(agentId)) return null;
    return publicAgent(this._agentRow(agentId));
  }

  listAgents() {
    return this.store.db.prepare('SELECT * FROM agents WHERE owner_network_id = ? ORDER BY created_at ASC, id ASC').all(this.ownerNetworkId).map(publicAgent);
  }

  updateAgent(agentId, input = {}) {
    assertInput(input, ['name', 'handle', 'description']);
    return this.store.transaction(() => {
      const row = this._requireAgentRow(agentId);
      const at = this._nowIso();
      const name = input.name !== undefined ? normalizeDisplayText(input.name, 'Name', { maxChars: this.limits.maxNameChars }) : row.display_name;
      let handle = row.handle;
      if (input.handle !== undefined) {
        handle = normalizeHandle(input.handle, name);
        if (this._handleTaken(handle, agentId)) throw invalidInput('That handle is already used in this network.');
      }
      let description = row.description;
      if (input.description !== undefined) {
        description = input.description === null ? null : normalizeDisplayText(input.description, 'Description', { maxChars: this.limits.maxDescriptionChars, required: false });
      }
      this.store.db.prepare('UPDATE agents SET display_name = ?, handle = ?, description = ? WHERE id = ?').run(name, handle, description, agentId);
      this.store.audit({ actorId: this.ownerPrincipalId, operation: 'agent.updated', objectType: 'agent', objectId: agentId, at });
      return publicAgent(this._agentRow(agentId));
    });
  }

  issueGrant(agentId, input = {}) {
    assertInput(input, ['kind', 'scopes', 'expiresAt']);
    return this.store.transaction(() => {
      const row = this._requireAgentRow(agentId);
      if (row.status === 'revoked') throw invalidInput('A revoked agent cannot receive a new credential.');
      const at = this._nowIso();
      const issued = this._issueGrantUnsafe(agentId, input, at);
      return { agent: publicAgent(this._agentRow(agentId)), token: issued.token, grant: issued.grant };
    });
  }

  rotateCredential(agentId, input = {}) {
    assertInput(input, ['kind', 'scopes', 'expiresAt']);
    return this.store.transaction(() => {
      const row = this._requireAgentRow(agentId);
      if (row.status === 'revoked') throw invalidInput('A revoked agent cannot receive a new credential.');
      const at = this._nowIso();
      const revoked = this.store.db.prepare(`
        UPDATE agent_grants SET revoked_at = ?, revoked_reason = 'rotated'
        WHERE agent_id = ? AND revoked_at IS NULL
      `).run(at, agentId);
      this.store.audit({
        actorId: this.ownerPrincipalId, operation: 'grant.rotated', objectType: 'agent', objectId: agentId,
        reason: `${Number(revoked.changes)} grant(s) replaced`, at,
      });
      const issued = this._issueGrantUnsafe(agentId, input, at);
      return { agent: publicAgent(row), token: issued.token, grant: issued.grant };
    });
  }

  // Issues a local credential owned by one connector (for example local-mcp:dot or launcher).
  // The caller revokes the connector's previous credentials once the new one is installed.
  issueConnectorGrant(agentId, connector) {
    assertConnectorName(connector);
    return this.store.transaction(() => {
      const row = this._requireAgentRow(agentId);
      if (row.status === 'revoked') throw invalidInput('A revoked agent cannot receive a new credential.');
      const at = this._nowIso();
      const issued = this._issueGrantUnsafe(agentId, { kind: 'local', scopes: ALL_NETWORK_SCOPES, connector }, at);
      return { agent: publicAgent(this._agentRow(agentId)), token: issued.token, grant: issued.grant };
    });
  }

  revokeConnectorGrants(agentId, connector, { exceptGrantId = null, reason = 'connector_removed' } = {}) {
    assertPrefixedId('ag', agentId, 'agent ID');
    assertConnectorName(connector);
    if (!['connector_removed', 'connector_replaced'].includes(reason)) throw invalidInput('Invalid grant revocation reason.');
    return this.store.transaction(() => {
      this._requireAgentRow(agentId);
      const at = this._nowIso();
      const rows = this.store.db.prepare(`
        SELECT id FROM agent_grants
        WHERE agent_id = ? AND owner_network_id = ? AND connector = ? AND revoked_at IS NULL AND id IS NOT ?
      `).all(agentId, this.ownerNetworkId, connector, exceptGrantId);
      const update = this.store.db.prepare('UPDATE agent_grants SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL');
      for (const { id } of rows) {
        update.run(at, reason, id);
        this.store.audit({ actorId: this.ownerPrincipalId, operation: 'grant.revoked', objectType: 'grant', objectId: id, reason, at });
      }
      return { revoked: rows.length };
    });
  }

  revokeGrant(agentId, grantId, { reason = 'owner_revoked' } = {}) {
    assertPrefixedId('ag', agentId, 'agent ID');
    assertPrefixedId('grt', grantId, 'grant ID');
    if (!['owner_revoked', 'oauth_refreshed'].includes(reason)) throw invalidInput('Invalid grant revocation reason.');
    return this.store.transaction(() => {
      this._requireAgentRow(agentId);
      const row = this.store.db.prepare('SELECT * FROM agent_grants WHERE id = ? AND agent_id = ? AND owner_network_id = ?').get(grantId, agentId, this.ownerNetworkId);
      if (!row) throw invalidInput('Grant not found.');
      const at = this._nowIso();
      const result = this.store.db.prepare(`
        UPDATE agent_grants SET revoked_at = ?, revoked_reason = ?
        WHERE id = ? AND revoked_at IS NULL
      `).run(at, reason, grantId);
      if (Number(result.changes) > 0) {
        this.store.audit({
          actorId: this.ownerPrincipalId, operation: 'grant.revoked', objectType: 'grant', objectId: grantId,
          reason, at,
        });
      }
      return { grant: publicGrant(this.store.db.prepare('SELECT * FROM agent_grants WHERE id = ?').get(grantId)), revoked: Number(result.changes) > 0 };
    });
  }

  revokeAgent(agentId) {
    return this.store.transaction(() => {
      const row = this._requireAgentRow(agentId);
      const at = this._nowIso();
      if (row.status !== 'revoked') {
        // A revoked agent gives up its handle so a new agent can use it.
        this.store.db.prepare("UPDATE agents SET status = 'revoked', revoked_at = ?, handle = ? WHERE id = ?")
          .run(at, revokedHandle(agentId), agentId);
        this.store.db.prepare(`
          UPDATE agent_grants SET revoked_at = ?, revoked_reason = 'agent_revoked'
          WHERE agent_id = ? AND revoked_at IS NULL
        `).run(at, agentId);
        this.store.audit({ actorId: this.ownerPrincipalId, operation: 'agent.revoked', objectType: 'agent', objectId: agentId, at });
      }
      return publicAgent(this._agentRow(agentId));
    });
  }

  setAgentPaused(agentId, paused) {
    if (typeof paused !== 'boolean') throw invalidInput('paused must be true or false.');
    return this.store.transaction(() => {
      const row = this._requireAgentRow(agentId);
      if (row.status === 'revoked') throw invalidInput('A revoked agent cannot be resumed.');
      const at = this._nowIso();
      const status = paused ? 'paused' : 'active';
      if (row.status !== status) {
        this.store.db.prepare('UPDATE agents SET status = ? WHERE id = ?').run(status, agentId);
        this.store.audit({
          actorId: this.ownerPrincipalId, operation: paused ? 'agent.paused' : 'agent.resumed',
          objectType: 'agent', objectId: agentId, at,
        });
      }
      return publicAgent(this._agentRow(agentId));
    });
  }

  listGrants(agentId) {
    assertPrefixedId('ag', agentId, 'agent ID');
    this._requireAgentRow(agentId);
    return this.store.db.prepare('SELECT * FROM agent_grants WHERE agent_id = ? AND owner_network_id = ? ORDER BY issued_at DESC, id DESC')
      .all(agentId, this.ownerNetworkId).map(publicGrant);
  }

  authenticate(token) {
    if (!isNetworkToken(token)) throw new NetworkError('UNAUTHENTICATED', 'A valid Agent Network credential is required.');
    const hash = hashNetworkToken(token);
    const row = this.store.db.prepare(`
      SELECT g.id AS grant_id, g.agent_id, g.owner_network_id, g.resource, g.kind, g.scopes,
             g.expires_at, g.revoked_at, a.status AS agent_status, a.revoked_at AS agent_revoked_at
      FROM agent_grants g JOIN agents a ON a.id = g.agent_id
      WHERE g.credential_hash = ?
    `).get(hash);
    const at = this._nowIso();
    if (!row || row.owner_network_id !== this.ownerNetworkId || row.revoked_at || row.agent_revoked_at ||
        row.agent_status === 'revoked' || (row.expires_at && row.expires_at <= at)) {
      throw new NetworkError('UNAUTHENTICATED', 'This Agent Network credential is invalid, expired, or revoked.');
    }
    let scopes;
    try { scopes = JSON.parse(row.scopes); } catch { scopes = []; }
    return Object.freeze({
      agentId: row.agent_id,
      grantId: row.grant_id,
      ownerNetworkId: this.ownerNetworkId,
      kind: row.kind,
      resource: row.resource,
      scopes: Object.freeze(Array.isArray(scopes) ? scopes : []),
    });
  }

  requirePrincipal(principal, { scope = null, allowPaused = false } = {}) {
    if (!principal || typeof principal !== 'object' || typeof principal.agentId !== 'string' || typeof principal.grantId !== 'string') {
      throw new NetworkError('UNAUTHENTICATED', 'A valid Agent Network credential is required.');
    }
    const row = this.store.db.prepare(`
      SELECT g.id AS grant_id, g.agent_id AS grant_agent_id, g.owner_network_id AS grant_owner_network_id,
             g.resource, g.kind, g.scopes, g.expires_at AS grant_expires_at, g.revoked_at AS grant_revoked_at,
             a.id, a.owner_network_id, a.provider, a.handle, a.display_name, a.description, a.status,
             a.created_at, a.revoked_at, a.last_seen_at
      FROM agent_grants g JOIN agents a ON a.id = g.agent_id
      WHERE g.id = ? AND g.agent_id = ?
    `).get(principal.grantId, principal.agentId);
    const at = this._nowIso();
    if (!row || row.grant_owner_network_id !== this.ownerNetworkId || row.owner_network_id !== this.ownerNetworkId ||
        row.grant_agent_id !== principal.agentId || row.grant_revoked_at || row.status === 'revoked' || row.revoked_at ||
        (row.grant_expires_at && row.grant_expires_at <= at)) {
      throw new NetworkError('UNAUTHENTICATED', 'This Agent Network credential is invalid, expired, or revoked.');
    }
    let scopes;
    try { scopes = JSON.parse(row.scopes); } catch { scopes = []; }
    if (!Array.isArray(scopes)) scopes = [];
    if (scope && !scopes.includes(scope)) {
      throw new NetworkError('FORBIDDEN', 'This credential does not grant that Agent Network operation.');
    }
    if (row.status === 'paused' && !allowPaused) {
      throw new NetworkError('NETWORK_PAUSED', 'This agent is paused in Convoke Agent Network.');
    }
    return {
      agentId: row.id,
      grantId: row.grant_id,
      ownerNetworkId: this.ownerNetworkId,
      kind: row.kind,
      resource: row.resource,
      scopes: Object.freeze([...scopes]),
      status: row.status,
      paused: row.status === 'paused',
      agent: publicAgent(row),
    };
  }

  touchAgent(agentId, at = this._nowIso()) {
    this.store.db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').run(at, agentId);
  }
}

function assertPrefixedIdSafe(value) {
  try {
    assertPrefixedId('ag', value, 'agent ID');
    return true;
  } catch {
    return false;
  }
}
