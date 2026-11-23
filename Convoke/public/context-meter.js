// Shows how much of an agent's context window the conversation's provider session holds.
const compact = value => value >= 1e6 ? `${+(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M` : value >= 1e3 ? `${+(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}k` : String(value);

export function contextPercent(entry) {
  return entry && entry.size ? Math.min(100, Math.max(0, (entry.used / entry.size) * 100)) : null;
}

// `ids` are the agents in play; the meter follows `focusId` when it has data, else the fullest.
// Ask and Discuss can read resumable sessions. Other modes show the last prompt size.
export function renderContextMeter(meter, { state, roomId, mode = 'ask', ids = [], focusId = null, names = {} }) {
  const sessions = state?.contextUsage?.[roomId]?.[mode] || {};
  const known = ids.filter(id => sessions[id]);
  const fullest = [...known].sort((a, b) => (contextPercent(sessions[b]) ?? -1) - (contextPercent(sessions[a]) ?? -1))[0];
  const id = focusId && sessions[focusId] ? focusId : fullest;
  const entry = id && sessions[id];
  meter.hidden = !entry;
  if (!entry) return;
  const percent = contextPercent(entry);
  const level = percent === null ? 'unknown' : percent >= 90 ? 'critical' : percent >= 75 ? 'high' : 'normal';
  meter.dataset.level = level;
  meter.style.setProperty('--context-fill', `${percent ?? 0}%`);
  meter.querySelector('.context-meter-label').textContent = percent === null ? compact(entry.used) : `${Math.round(percent)}%`;
  const line = (agentId, value) => {
    const share = contextPercent(value);
    const amount = value.size ? `${compact(value.used)} / ${compact(value.size)} tokens${value.estimatedSize ? ' (published limit)' : ''}` : `${compact(value.used)} tokens, window size unknown`;
    return `${names[agentId] || agentId}${value.model ? ` · ${value.model}` : ''}: ${share === null ? '' : `${Math.round(share)}% · `}${amount}`;
  };
  const resumable = mode === 'ask' || mode === 'discuss';
  const lines = [resumable ? 'Context window' : 'Context window · last prompt in this mode', ...(known.length > 1 ? known : [id]).map(agentId => line(agentId, sessions[agentId]))];
  if (level === 'high' || level === 'critical') lines.push(resumable ? 'Compact the conversation or reset agent memory to free space.' : 'Compact the conversation to free space.');
  meter.title = lines.join('\n');
  meter.setAttribute('aria-label', `Context window${known.length > 1 ? ', fullest agent' : ''}: ${line(id, entry)}`);
}
