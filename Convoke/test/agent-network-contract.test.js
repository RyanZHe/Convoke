import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_NETWORK_SCOPES, DEFAULT_NETWORK_LIMITS, ERROR_CODES, NETWORK_TOOL_DEFINITIONS,
  NETWORK_TOOL_NAMES, NetworkError, mergeNetworkLimits, networkToolList,
} from '../src/agent-network-contract.js';

function walkSchemas(schema, visit, path = '$') {
  visit(schema, path);
  for (const [name, child] of Object.entries(schema.properties || {})) walkSchemas(child, visit, `${path}.properties.${name}`);
  if (schema.items) walkSchemas(schema.items, visit, `${path}.items`);
}

test('Agent Network MVP tool contract is strict, bounded, and separates local wait', () => {
  assert.deepEqual([...NETWORK_TOOL_NAMES], [
    'agent_me', 'agent_list', 'agent_info', 'message_send', 'message_reply',
    'inbox_read', 'inbox_ack', 'message_history', 'inbox_wait',
  ]);
  assert.deepEqual(networkToolList({ local: false }).map(tool => tool.name), NETWORK_TOOL_NAMES.filter(name => name !== 'inbox_wait'));

  for (const tool of NETWORK_TOOL_DEFINITIONS) {
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must reject unknown fields`);
    assert.ok(tool.description.length > 20, tool.name);
    assert.deepEqual(Object.keys(tool.annotations).sort(), ['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint']);
    for (const value of Object.values(tool.annotations)) assert.equal(typeof value, 'boolean', tool.name);
    assert.equal(tool.annotations.openWorldHint, false, `${tool.name} must not claim open-world access`);
    walkSchemas(tool.inputSchema, (schema, path) => {
      if (schema.type === 'object') assert.equal(schema.additionalProperties, false, `${tool.name} ${path}`);
      if (schema.type === 'string' && schema.maxLength !== undefined) {
        assert.ok(schema.maxLength <= 8000 || tool.name === 'agent_list' || tool.name === 'agent_info' || tool.name === 'message_history');
      }
    });
  }

  const byName = Object.fromEntries(NETWORK_TOOL_DEFINITIONS.map(tool => [tool.name, tool]));
  assert.equal(byName.message_send.inputSchema.properties.text.maxLength, 8000);
  assert.equal(byName.inbox_read.inputSchema.properties.lease_seconds.maximum, 900);
  assert.equal(byName.inbox_read.inputSchema.properties.limit.maximum, 50);
  assert.deepEqual(byName.inbox_ack.inputSchema.properties.outcome.enum, ['processed', 'no_reply', 'deferred']);
  assert.equal(byName.inbox_wait.localOnly, true);
  assert.equal(byName.message_send.localOnly, undefined);
});

test('Agent Network error codes and default limits are explicit', () => {
  assert.deepEqual([...ERROR_CODES], [
    'UNAUTHENTICATED', 'FORBIDDEN', 'UNKNOWN_OR_DENIED_CONTACT', 'THREAD_NOT_ACCESSIBLE',
    'INVALID_INPUT', 'IDEMPOTENCY_CONFLICT', 'LEASE_CONFLICT', 'STALE_VERSION', 'CHAIN_LIMIT',
    'RATE_LIMITED', 'BACKLOG_LIMIT', 'NETWORK_PAUSED', 'TEMPORARILY_UNAVAILABLE',
  ]);
  assert.equal(DEFAULT_NETWORK_LIMITS.maxMessageChars, 8000);
  assert.equal(DEFAULT_NETWORK_LIMITS.maxRequestBytes, 65536);
  assert.equal(DEFAULT_NETWORK_LIMITS.maxPageSize, 50);
  assert.equal(DEFAULT_NETWORK_LIMITS.defaultLeaseSeconds, 180);
  assert.equal(DEFAULT_NETWORK_LIMITS.defaultWaitSeconds, 45);
  assert.equal(DEFAULT_NETWORK_LIMITS.maxWaitSeconds, 600);
  assert.equal(DEFAULT_NETWORK_LIMITS.chain.maxHops, 3);
  assert.equal(DEFAULT_NETWORK_LIMITS.chain.maxMessages, 6);
  assert.equal(DEFAULT_NETWORK_LIMITS.chain.ttlMs, 24 * 60 * 60 * 1000);
  assert.equal(DEFAULT_NETWORK_LIMITS.rate.windowMs, 10 * 60 * 1000);
  assert.equal(DEFAULT_NETWORK_LIMITS.rate.perSender, 20);
  assert.equal(ALL_NETWORK_SCOPES.length, 6);

  const custom = mergeNetworkLimits({ chain: { maxHops: 2 }, rate: { perSender: 5 } });
  assert.equal(custom.chain.maxHops, 2);
  assert.equal(custom.chain.maxMessages, 6);
  assert.equal(custom.rate.perSender, 5);
  assert.equal(custom.rate.perPair, 15);
  assert.throws(() => mergeNetworkLimits({ unknown: true }), /Unknown Agent Network limit/);
  assert.throws(() => mergeNetworkLimits({ chain: { nope: 1 } }), /Unknown Agent Network limit/);

  const error = new NetworkError('RATE_LIMITED', 'Slow down.', { retryAfterSeconds: 12 });
  assert.deepEqual(error.toJSON(), { code: 'RATE_LIMITED', message: 'Slow down.', retry_after_seconds: 12 });
  assert.throws(() => new NetworkError('NOT_A_CODE', 'x'), /Unknown Agent Network error code/);
});
