import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentNetworkService } from '../src/agent-network-service.js';

export async function networkWorkspace(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convoke-network-'));
  const filename = path.join(dir, 'agent-network.sqlite');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = {
    now: () => nowMs,
    advance(ms) { nowMs += ms; },
    set(ms) { nowMs = ms; },
  };
  const services = [];
  const open = (overrides = {}) => {
    const service = new AgentNetworkService({ filename, now: clock.now, ...options, ...overrides });
    services.push(service);
    return service;
  };
  let service = open();
  return {
    dir,
    filename,
    clock,
    open,
    get service() { return service; },
    reopen(overrides = {}) {
      service.close();
      service = open(overrides);
      return service;
    },
    async close() {
      for (const item of services) {
        try { item.close(); } catch {}
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

export function threeAgents(service) {
  const dot = service.createAgent({ provider: 'openai', name: 'Dot', handle: 'dot' });
  const duet = service.createAgent({ provider: 'anthropic', name: 'Duet', handle: 'duet' });
  const grok = service.createAgent({ provider: 'xai', name: 'Grok Bot', handle: 'grok' });
  const withPrincipal = issued => ({ ...issued, principal: service.authenticate(issued.token) });
  return { dot: withPrincipal(dot), duet: withPrincipal(duet), grok: withPrincipal(grok) };
}

// New agents can message every other agent by default. Tests that exercise the per-pair contact
// API start from no contacts instead.
export function clearContacts(service) {
  for (const contact of service.listContacts()) service.removeContact(contact.from, contact.to);
}

export function allowPair(service, first, second, patch = {}) {
  return service.setMutualContact(service.getAgent(first.agent.id) ? first.agent.id : first.id,
    service.getAgent(second.agent.id) ? second.agent.id : second.id, {
      discoverable: true, sendAllowed: true, receiveAllowed: true, ...patch,
    });
}

export function deliveryRow(service, id) {
  return service.store.db.prepare(`
    SELECT d.*, m.sender_id, m.recipient_id AS message_recipient_id, m.text, m.thread_id, m.reply_to_id, m.chain_id, m.depth
    FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE d.id = ?
  `).get(id) || null;
}

export function chainForMessage(service, messageId) {
  return service.store.db.prepare('SELECT * FROM chains WHERE root_message_id = ?').get(messageId) || null;
}
