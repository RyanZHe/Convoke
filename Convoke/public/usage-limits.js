import { usagePacing } from './usage-pacing.js';

// Full-page plan-limit view: one card per quota window, showing what is left.
const PROVIDERS = {
  codex: { name: 'Codex', icon: 'openai', color: 'var(--usage-codex-color, #e4e0d8)' },
  claude: { name: 'Claude', icon: 'claude', color: '#df805c' },
  'cursor-agent': { name: 'Cursor', icon: 'cursor', color: '#72b3bc' },
  'antigravity-cli': { name: 'Antigravity CLI', icon: 'gemini', color: '#9c85d7' },
  'opencode-go': { name: 'OpenCode Go', icon: 'opencode', color: '#7ab99c' },
  'opencode-zen': { name: 'OpenCode Zen', icon: 'opencode', color: '#c48fb0' },
  openrouter: { name: 'OpenRouter', icon: 'openrouter', color: '#d0a85e' },
};
const ORDER = Object.keys(PROVIDERS);
const NAMES = { '5-hour': 'Session', weekly: 'Weekly', 'monthly included': 'Overall', 'monthly shared pool': 'Shared pool', 'monthly auto': 'Auto', 'monthly api models': 'API models', 'monthly requests': 'Requests' };

const durationMins = window => window.windowDurationMins ?? ({ '5-hour': 300 })[String(window.label).toLowerCase()] ?? (/weekly/i.test(window.label) ? 10080 : /monthly/i.test(window.label) ? 43200 : Infinity);

export function limitTitle(window, provider) {
  const label = String(window?.label || 'Usage');
  const key = label.toLowerCase();
  // Model-scoped weekly windows, such as "Sonnet weekly", read as "Weekly · Sonnet".
  const scoped = label.match(/^(.+?)\s+weekly$/i);
  let title = NAMES[key] || (scoped ? `Weekly · ${scoped[1]}` : label.charAt(0).toUpperCase() + label.slice(1));
  const bucket = window?.bucket;
  if (bucket && bucket !== provider && !title.includes(bucket)) title += ` · ${bucket}`;
  return title;
}

export function resetText(resetsAt, now = Date.now()) {
  const end = Date.parse(resetsAt);
  if (!Number.isFinite(end)) return null;
  const minutes = Math.ceil((end - now) / 60000);
  if (minutes <= 0) return 'resets now';
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), mins = minutes % 60;
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${mins}m` : `${mins}m`;
}

export function limitRows(agent, now = Date.now()) {
  const provider = PROVIDERS[agent.runtimeId]?.name || agent.runtimeId;
  return [...(agent.windows || [])]
    .sort((a, b) => durationMins(a) - durationMins(b))
    .map(window => {
      const rejected = window.limitStatus === 'rejected';
      const used = Number.isFinite(window.usedPercent) ? Math.max(0, Math.min(100, window.usedPercent)) : rejected ? 100 : null;
      const pace = agent.stale ? null : usagePacing(window, now);
      return {
        id: window.id, title: limitTitle(window, provider),
        left: used === null ? null : 100 - used,
        // Remaining share expected at this point if usage were spread evenly.
        paceLeft: pace ? 100 - pace.elapsedPercent : null,
        pace: pace ? (pace.difference >= 1 ? 'ahead' : pace.difference <= -1 ? 'behind' : 'even') : null,
        paceStatus: pace?.status || null,
        reset: window.resetsAt ? resetText(window.resetsAt, now) : null,
        resetsAt: window.resetsAt || null,
      };
    });
}

const SVG = 'http://www.w3.org/2000/svg';
function node(parent, tag, className = '', text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  parent.append(element); return element;
}
function icon(parent, paths, className) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', className);
  for (const d of paths) { const path = document.createElementNS(SVG, 'path'); path.setAttribute('d', d); svg.append(path); }
  parent.append(svg); return svg;
}
const PACE_ICONS = {
  behind: ['M3 7l7 7 4-4 7 7', 'M21 11v6h-6'],
  ahead: ['M3 17l7-7 4 4 7-7', 'M21 13V7h-6'],
  even: ['M4.5 17a8 8 0 1 1 15 0', 'M12 13l3-4'],
};
const PACE_TEXT = { behind: 'Using less than the even pace', ahead: 'Using faster than the even pace', even: 'On pace' };

export function renderUsageLimits(container, agents, { provider = 'all', now = Date.now(), loading = false, error = '' } = {}) {
  container.replaceChildren();
  const visible = [...agents]
    .filter(agent => provider === 'all' || agent.runtimeId === provider)
    .sort((a, b) => (ORDER.indexOf(a.runtimeId) + 1 || 99) - (ORDER.indexOf(b.runtimeId) + 1 || 99));
  if (!visible.length) {
    const empty = 'No plan limits to show. Enable an agent in Settings and sign in to its account.';
    node(container, 'p', 'usage-limits-empty', error || (loading ? 'Checking plan limits…' : empty));
    return;
  }
  for (const agent of visible) {
    const info = PROVIDERS[agent.runtimeId] || { name: agent.runtimeId, color: '#aaa' };
    const section = node(container, 'section', 'usage-limits-provider');
    section.style.setProperty('--limit-color', info.color);
    const heading = node(section, 'h2', 'usage-limits-heading');
    if (info.icon) { const img = node(heading, 'img'); img.src = `/icons/${info.icon}.svg`; img.alt = ''; img.width = img.height = 16; }
    node(heading, 'span', '', info.name);
    if (agent.plan) node(heading, 'span', 'usage-limits-plan', agent.plan);
    if (agent.stale) node(heading, 'span', 'usage-limits-plan', 'Stale');
    const rows = limitRows(agent, now);
    if (!rows.length) {
      const card = node(section, 'div', 'usage-limit-card usage-limit-unavailable');
      node(card, 'span', 'usage-limit-reason', agent.reason || 'Plan limits are unavailable.');
      continue;
    }
    for (const row of rows) {
      const card = node(section, 'div', `usage-limit-card${row.left !== null && row.left <= 10 ? ' usage-limit-low' : ''}`);
      card.dataset.limit = row.id || '';
      const label = node(card, 'div', 'usage-limit-label');
      node(label, 'span', 'usage-limit-title', row.title);
      const value = node(label, 'div', 'usage-limit-value');
      node(value, 'strong', '', row.left === null ? '—' : `${Math.round(row.left)}%`);
      node(value, 'span', '', row.left === null ? 'unavailable' : 'left');
      if (row.pace) { const paceIcon = icon(value, PACE_ICONS[row.pace], `usage-limit-pace usage-limit-pace-${row.pace}`); const title = document.createElementNS(SVG, 'title'); title.textContent = PACE_TEXT[row.pace]; paceIcon.prepend(title); }
      const bar = node(card, 'div', 'usage-limit-bar');
      bar.setAttribute('role', 'meter'); bar.setAttribute('aria-label', `${info.name} ${row.title} remaining`);
      bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
      if (row.left !== null) {
        bar.setAttribute('aria-valuenow', String(Math.round(row.left)));
        const fill = node(bar, 'span', 'usage-limit-fill'); fill.style.width = `${row.left}%`;
      } else bar.setAttribute('aria-valuetext', 'Unavailable');
      if (row.paceLeft !== null) {
        const marker = node(bar, 'span', 'usage-limit-marker'); marker.style.left = `clamp(4px, ${row.paceLeft}%, calc(100% - 4px))`;
        marker.title = `Even pace: ${Math.round(row.paceLeft)}% left now (${row.paceStatus.toLowerCase()})`;
      }
      if (row.reset) {
        const pill = node(bar, 'span', 'usage-limit-reset', row.reset === 'resets now' ? row.reset : `↻ ${row.reset}`);
        pill.title = `Resets ${new Date(row.resetsAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
      }
    }
    if (agent.runtimeId === 'cursor-agent' && rows.some(row => /^Overall/.test(row.title)) && rows.some(row => /^(Auto|API models)/.test(row.title))) node(section, 'p', 'usage-limits-note', 'Overall is combined usage across both allowances, not a third quota.');
    if (agent.updatedAt) node(section, 'p', 'usage-limits-note', `${agent.source || 'Agent report'} · checked ${new Date(agent.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${agent.stale && agent.reason ? ` · ${agent.reason}` : ''}`);
  }
}
