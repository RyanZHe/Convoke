// Which agents answered each prompt in a conversation, and where the conversation switched agents.
// Derived only from saved messages and the live operation, so it works for every existing chat.

const SWITCH_AGENT_NAMES = { codex: 'Codex', claude: 'Claude', 'cursor-agent': 'Cursor', antigravity: 'Antigravity', 'opencode-go': 'OpenCode Go', 'opencode-zen': 'OpenCode Zen', openrouter: 'OpenRouter' };
const MODE_NAMES = { ask: 'Ask', compare: 'Compare', fusion: 'Synthesize', discuss: 'Discuss' };
const name = id => SWITCH_AGENT_NAMES[id] || id;
const list = ids => ids.length > 2 ? `${ids.slice(0, -1).map(name).join(', ')} and ${name(ids.at(-1))}` : ids.map(name).join(' and ');

// One entry per prompt you sent: { id, mode, at, agents, failed, running, synthesizer }.
// `agents` lists who answered (or is answering), in order of first reply.
export function conversationTurns(messages, conversationId, operation = null) {
  const turns = [];
  for (const message of messages) {
    if (message.conversationId !== conversationId) continue;
    if (message.senderId === 'you') {
      turns.push({ id: message.id, mode: message.mode || 'ask', at: message.createdAt, agents: [], failed: [], running: [], synthesizer: null });
      continue;
    }
    const turn = turns.at(-1);
    if (!turn || !message.runtimeId && !message.senderId.startsWith('local:')) continue;
    const id = message.runtimeId || message.senderId.slice('local:'.length);
    if (message.senderId === 'fusion') { turn.synthesizer = id; continue; }
    if (!turn.agents.includes(id)) turn.agents.push(id);
    if (message.kind === 'error' && !turn.failed.includes(id)) turn.failed.push(id);
  }
  // Agents still working join the turn they reply to (a discussion moves to your latest message).
  const live = operation && (turns.find(turn => turn.id === operation.replyToId) || turns.at(-1));
  for (const agent of live ? operation.agents || [] : []) {
    if (agent.phase === 'answer' && operation.mode === 'fusion') { live.synthesizer = agent.runtimeId; continue; }
    if (!live.agents.includes(agent.runtimeId)) live.agents.push(agent.runtimeId);
    live.running.push(agent.runtimeId);
  }
  if (live) live.live = true;
  return turns.filter(turn => turn.agents.length || turn.live);
}

// In Discuss, agents speak only when they have something to add, so a run of discussion prompts is one segment.
const turnKey = turn => turn.mode === 'discuss' ? 'discuss' : `${turn.mode}|${[...turn.agents].sort().join(',')}`;

// Consecutive prompts answered by the same agents in the same mode, collapsed into one segment.
export function agentSegments(turns) {
  const segments = [];
  for (const turn of turns) {
    const last = segments.at(-1);
    if (last && turn.agents.length && turnKey(turn) === last.key) {
      last.turns.push(turn); last.lastAt = turn.at;
      for (const id of turn.agents) if (!last.agents.includes(id)) last.agents.push(id);
    } else segments.push({ key: turnKey(turn), mode: turn.mode, agents: [...turn.agents], turns: [turn], firstAt: turn.at, lastAt: turn.at });
  }
  for (const segment of segments) {
    segment.running = segment.turns.some(turn => turn.running.length);
    const latest = segment.turns.at(-1);
    segment.failed = !segment.running && latest.agents.length > 0 && latest.failed.length === latest.agents.length;
    segment.synthesizer = latest.synthesizer;
    segment.label = segmentLabel(segment);
  }
  return segments;
}

function segmentLabel(segment) {
  if (!segment.agents.length) return 'Waiting for an agent';
  if (segment.mode === 'ask') return list(segment.agents);
  return `${MODE_NAMES[segment.mode] || segment.mode} · ${list(segment.agents)}`;
}

// What changed between two segments, for the divider in the thread.
export function switchLabel(previous, next) {
  if (!next.agents.length) return '';
  if (next.mode === 'ask' && previous.mode === 'ask' && previous.agents.length === 1) return `Switched from ${name(previous.agents[0])} to ${list(next.agents)}`;
  if (next.mode === 'ask') return `Switched to ${list(next.agents)}`;
  return `Switched to ${MODE_NAMES[next.mode] || next.mode} with ${list(next.agents)}`;
}
