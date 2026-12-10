// Inline @mention autocomplete for Discuss mode and slash-command palette/parser for Ask mode.
// Pure helpers are exported for tests and must not depend on browser globals.

export function mentionQueryAt(text, cursor) {
  const value = String(text ?? '');
  const pos = Number.isInteger(cursor) ? Math.max(0, Math.min(value.length, cursor)) : value.length;
  const before = value.slice(0, pos);
  const match = before.match(/(?:^|[\s([{"'.,!?;:])@([a-z-]*)$/i);
  if (!match) return null;
  const query = match[1].toLowerCase();
  const start = pos - query.length - 1;
  return { start, end: pos, query };
}

export function filterMentionCandidates(candidates = [], query = '') {
  const term = String(query || '').trim().toLowerCase();
  if (!term) return candidates.slice();
  const starts = [];
  const contains = [];
  for (const candidate of candidates) {
    const alias = String(candidate.alias || '').toLowerCase();
    const label = String(candidate.label || '').toLowerCase();
    if (alias.startsWith(term) || label.startsWith(term)) starts.push(candidate);
    else if (alias.includes(term) || label.includes(term)) contains.push(candidate);
  }
  return [...starts, ...contains];
}

export function applyMention(text, match, alias) {
  const value = String(text ?? '');
  if (!match) return { text: value, cursor: value.length };
  const insertion = `@${alias} `;
  const before = value.slice(0, match.start);
  const after = value.slice(match.end);
  const nextAfter = after.startsWith(' ') ? after.slice(1) : after;
  return { text: before + insertion + nextAfter, cursor: before.length + insertion.length };
}

const VALID_REVIEWERS = ['codex', 'claude', 'cursor', 'antigravity', 'opencode-go', 'opencode-zen', 'openrouter'];
const REVIEWER_CHOICES = 'Choose codex, claude, cursor, antigravity, opencode-go, opencode-zen, or openrouter';
const DEFAULT_REVIEWERS = [
  { alias: 'codex', label: 'Codex', hint: 'Review with Codex' },
  { alias: 'claude', label: 'Claude', hint: 'Review with Claude' },
  { alias: 'cursor', label: 'Cursor', hint: 'Review with Cursor' },
  { alias: 'antigravity', label: 'Antigravity', hint: 'Review with Antigravity' },
];
const INTERVAL_PRESETS = [
  ['15m', 'Every 15 minutes'],
  ['30m', 'Every 30 minutes'],
  ['1h', 'Every hour'],
  ['6h', 'Every 6 hours'],
  ['1d', 'Once a day'],
];
const BUDGET_PRESETS = [
  ['10000', '10,000 tokens'],
  ['25000', '25,000 tokens'],
  ['50000', '50,000 tokens'],
  ['100000', '100,000 tokens'],
];

const COMMAND_DEFS = [
  {
    alias: '/goal',
    label: '/goal',
    placeholder: '<objective>',
    hint: 'Set an objective or view its status',
    icon: 'target',
    tone: 'accent',
    appendSpace: true,
    runnableBare: true,
    section: 'Slash commands',
    tokens: [{ kind: 'command', text: '/goal' }],
  },
  {
    alias: '/loop',
    label: '/loop',
    placeholder: '<task>',
    hint: 'Draft, review, and revise until accepted',
    icon: 'repeat',
    tone: 'accent',
    appendSpace: true,
    runnableBare: false,
    section: 'Slash commands',
    tokens: [{ kind: 'command', text: '/loop' }],
  },
  {
    alias: '/research',
    label: '/research',
    placeholder: '<objective>',
    hint: 'Optimize a metric with Git keep/revert',
    icon: 'flask',
    tone: 'accent',
    appendSpace: true,
    runnableBare: true,
    section: 'Slash commands',
    tokens: [{ kind: 'command', text: '/research' }],
  },
  {
    alias: '/teammate',
    label: '/teammate',
    placeholder: '<what it should do>',
    hint: 'Describe a background teammate and get a draft to create',
    icon: 'user-plus',
    tone: 'accent',
    appendSpace: true,
    runnableBare: true,
    section: 'Slash commands',
    tokens: [{ kind: 'command', text: '/teammate' }],
  },
  {
    alias: '/bot',
    label: '/bot',
    placeholder: '<what it should do>',
    hint: 'Same as /teammate',
    // Listed only once typed, so the bare "/" menu does not show the same command twice.
    typedOnly: true,
    icon: 'user-plus',
    tone: 'accent',
    appendSpace: true,
    runnableBare: true,
    section: 'Slash commands',
    tokens: [{ kind: 'command', text: '/bot' }],
  },
  {
    alias: '/research setup',
    label: '/research setup',
    hint: 'Configure benchmark, metric, checks, and budget',
    icon: 'sliders',
    tone: 'info',
    appendSpace: false,
    runnableBare: true,
    section: '/research options',
    tokens: [{ kind: 'command', text: '/research' }, { kind: 'action', text: 'setup', tone: 'info', icon: 'sliders' }],
  },
  {
    alias: '/research dashboard',
    label: '/research dashboard',
    hint: 'Open the live Experiments panel',
    icon: 'bar-chart',
    tone: 'info',
    appendSpace: false,
    runnableBare: true,
    section: '/research options',
    tokens: [{ kind: 'command', text: '/research' }, { kind: 'action', text: 'dashboard', tone: 'info', icon: 'bar-chart' }],
  },
  {
    alias: '/research pause',
    label: '/research pause',
    hint: 'Pause the active research loop',
    icon: 'pause',
    tone: 'warning',
    appendSpace: false,
    runnableBare: true,
    section: '/research options',
    tokens: [{ kind: 'command', text: '/research' }, { kind: 'action', text: 'pause', tone: 'warning', icon: 'pause' }],
  },
  {
    alias: '/research resume',
    label: '/research resume',
    hint: 'Continue the paused research loop',
    icon: 'play',
    tone: 'success',
    appendSpace: false,
    runnableBare: true,
    section: '/research options',
    tokens: [{ kind: 'command', text: '/research' }, { kind: 'action', text: 'resume', tone: 'success', icon: 'play' }],
  },
  {
    alias: '/research finalize',
    label: '/research finalize',
    hint: 'Export kept improvements to a clean Git branch',
    icon: 'git-branch',
    tone: 'success',
    appendSpace: false,
    runnableBare: true,
    section: '/research options',
    tokens: [{ kind: 'command', text: '/research' }, { kind: 'action', text: 'finalize', tone: 'success', icon: 'git-branch' }],
  },
  {
    alias: '/research clear',
    label: '/research clear',
    hint: 'Stop and remove the research session & worktree',
    icon: 'trash',
    tone: 'danger',
    appendSpace: false,
    runnableBare: true,
    section: '/research options',
    tokens: [{ kind: 'command', text: '/research' }, { kind: 'action', text: 'clear', tone: 'danger', icon: 'trash' }],
  },
  {
    alias: '/goal pause',
    label: '/goal pause',
    hint: 'Pause the active goal',
    icon: 'pause',
    tone: 'warning',
    appendSpace: false,
    runnableBare: true,
    section: '/goal options',
    tokens: [{ kind: 'command', text: '/goal' }, { kind: 'action', text: 'pause', tone: 'warning', icon: 'pause' }],
  },
  {
    alias: '/goal resume',
    label: '/goal resume',
    hint: 'Continue the saved goal',
    icon: 'play',
    tone: 'success',
    appendSpace: false,
    runnableBare: true,
    section: '/goal options',
    tokens: [{ kind: 'command', text: '/goal' }, { kind: 'action', text: 'resume', tone: 'success', icon: 'play' }],
  },
  {
    alias: '/goal clear',
    label: '/goal clear',
    hint: 'Remove the saved goal',
    icon: 'trash',
    tone: 'danger',
    appendSpace: false,
    runnableBare: true,
    section: '/goal options',
    tokens: [{ kind: 'command', text: '/goal' }, { kind: 'action', text: 'clear', tone: 'danger', icon: 'trash' }],
  },
  {
    alias: '/goal --budget',
    label: '/goal --budget',
    placeholder: '<tokens> <objective>',
    hint: 'Set a token budget before the objective',
    icon: 'gauge',
    appendSpace: true,
    runnableBare: false,
    section: '/goal options',
    tokens: [{ kind: 'command', text: '/goal' }, { kind: 'flag', text: '--budget' }],
  },
  {
    alias: '/loop --reviewer',
    label: '/loop --reviewer',
    placeholder: '<agent> <task>',
    hint: 'Pick an agent to review each draft',
    icon: 'eye',
    appendSpace: true,
    runnableBare: false,
    section: '/loop options',
    tokens: [{ kind: 'command', text: '/loop' }, { kind: 'flag', text: '--reviewer' }],
  },
  {
    alias: '/loop --every',
    label: '/loop --every',
    placeholder: '<30m> <task>',
    hint: 'Run on a recurring interval',
    icon: 'clock',
    tone: 'info',
    appendSpace: true,
    runnableBare: false,
    section: '/loop options',
    tokens: [{ kind: 'command', text: '/loop' }, { kind: 'flag', text: '--every', tone: 'info' }],
  },
  {
    alias: '/loop --schedule',
    label: '/loop --schedule',
    hint: 'View the active recurring schedule',
    icon: 'calendar',
    tone: 'info',
    appendSpace: false,
    runnableBare: true,
    section: '/loop options',
    tokens: [{ kind: 'command', text: '/loop' }, { kind: 'flag', text: '--schedule', tone: 'info', icon: 'calendar' }],
  },
  {
    alias: '/loop --unschedule',
    label: '/loop --unschedule',
    hint: 'Stop future scheduled runs',
    icon: 'calendar-x',
    tone: 'danger',
    appendSpace: false,
    runnableBare: true,
    section: '/loop options',
    tokens: [{ kind: 'command', text: '/loop' }, { kind: 'flag', text: '--unschedule', tone: 'danger', icon: 'calendar-x' }],
  },
];

function formatTokenCount(raw) {
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 1) return raw;
  return num.toLocaleString('en-US');
}

function validIntervalMs(amount, unit) {
  const mult = { m: 60000, h: 3600000, d: 86400000 }[unit];
  const ms = Number(amount) * mult;
  return Number.isSafeInteger(ms) && ms >= 60000;
}

export function parseSlashCommand(text) {
  const source = String(text ?? '');
  const lead = source.match(/^\s*/)[0].length;
  const trimmed = source.slice(lead);
  const head = /^(\/(?:goal|loop|research|teammate|bot))(?=\s|$)/i.exec(trimmed);
  if (!head) return null;

  const command = head[1].toLowerCase();
  let cursor = head[0].length;
  const skipSpaces = () => {
    const m = trimmed.slice(cursor).match(/^[ \t]+/);
    if (m) cursor += m[0].length;
  };
  skipSpaces();
  const rest = trimmed.slice(cursor);

  if (command === '/goal') {
    const tokens = [{ kind: 'command', text: '/goal' }];
    if (!rest) {
      return {
        command,
        tokens,
        prefixLength: source.length,
        body: '',
        summary: 'View active goal status',
        warning: null,
        instant: true,
        readyToRun: true,
      };
    }

    const action = /^(pause|resume|clear)\s*$/i.exec(rest);
    if (action) {
      const name = action[1].toLowerCase();
      const meta = {
        pause: { tone: 'warning', icon: 'pause', summary: 'Pause the active goal' },
        resume: { tone: 'success', icon: 'play', summary: 'Continue the saved goal' },
        clear: { tone: 'danger', icon: 'trash', summary: 'Remove the saved goal' },
      }[name];
      tokens.push({ kind: 'action', text: name, tone: meta.tone, icon: meta.icon });
      return {
        command,
        tokens,
        prefixLength: source.length,
        body: '',
        summary: meta.summary,
        warning: null,
        instant: true,
        readyToRun: true,
      };
    }

    const budgetFlag = /^--budget(?=\s|$)/i.exec(rest);
    if (budgetFlag) {
      cursor += budgetFlag[0].length;
      skipSpaces();
      const afterFlag = trimmed.slice(cursor);
      const valMatch = /^(\S+)/.exec(afterFlag);
      if (!valMatch) {
        tokens.push({ kind: 'kv', flag: '--budget', value: '', missing: 'tokens' });
        return {
          command,
          tokens,
          prefixLength: lead + cursor,
          body: '',
          summary: 'Add token limit and objective, e.g. 50000 fix tests',
          warning: null,
          instant: false,
          readyToRun: false,
        };
      }
      const rawVal = valMatch[1];
      cursor += valMatch[0].length;
      skipSpaces();
      const body = trimmed.slice(cursor);
      const valid = /^\d+$/.test(rawVal) && Number.isSafeInteger(Number(rawVal)) && Number(rawVal) >= 1;
      const formatted = valid ? formatTokenCount(rawVal) : rawVal;
      tokens.push({ kind: 'kv', flag: '--budget', value: rawVal, displayValue: formatted, invalid: !valid });
      if (!valid) {
        return {
          command,
          tokens,
          prefixLength: lead + cursor,
          body,
          summary: 'Token-budgeted multi-turn goal',
          warning: 'Budget must be a positive number of tokens',
          instant: false,
          readyToRun: false,
        };
      }
      return {
        command,
        tokens,
        prefixLength: lead + cursor,
        body,
        summary: body ? `Multi-turn goal · ${formatted} token budget` : `Add an objective after the ${formatted} token budget`,
        warning: null,
        instant: false,
        readyToRun: Boolean(body.trim()),
      };
    }

    return {
      command,
      tokens,
      prefixLength: lead + cursor,
      body: rest,
      summary: 'Multi-turn autonomous goal',
      warning: null,
      instant: false,
      readyToRun: Boolean(rest.trim()),
    };
  }

  if (command === '/teammate' || command === '/bot') {
    return {
      command: '/teammate',
      tokens: [{ kind: 'command', text: command }],
      prefixLength: rest ? lead + cursor : source.length,
      body: rest,
      summary: rest ? 'Draft a background teammate from this description' : 'Open the New teammate dialog',
      warning: null,
      instant: !rest,
      readyToRun: true,
    };
  }

  if (command === '/research') {
    const tokens = [{ kind: 'command', text: '/research' }];
    if (!rest) {
      return {
        command,
        tokens,
        prefixLength: source.length,
        body: '',
        summary: 'Configure a new experiment or view status',
        warning: null,
        instant: true,
        readyToRun: true,
      };
    }

    const action = /^(setup|dashboard|pause|resume|clear|status)\s*$/i.exec(rest);
    if (action) {
      const name = action[1].toLowerCase();
      const meta = {
        setup: { tone: 'info', icon: 'sliders', summary: 'Configure benchmark, metric, checks, and budget' },
        dashboard: { tone: 'info', icon: 'bar-chart', summary: 'Open the live Experiments panel' },
        pause: { tone: 'warning', icon: 'pause', summary: 'Pause the active research loop' },
        resume: { tone: 'success', icon: 'play', summary: 'Continue the paused research loop' },
        clear: { tone: 'danger', icon: 'trash', summary: 'Stop and remove the research session & worktree' },
        status: { tone: 'info', icon: 'bar-chart', summary: 'View research session status' },
      }[name];
      tokens.push({ kind: 'action', text: name, tone: meta.tone, icon: meta.icon });
      return {
        command,
        tokens,
        prefixLength: source.length,
        body: '',
        summary: meta.summary,
        warning: null,
        instant: true,
        readyToRun: true,
      };
    }

    const fin = /^finalize(?:\s+(\S+))?\s*$/i.exec(rest);
    if (fin) {
      if (fin[1]) {
        tokens.push({ kind: 'kv', flag: 'finalize', value: fin[1], displayValue: fin[1], tone: 'info' });
      } else {
        tokens.push({ kind: 'action', text: 'finalize', tone: 'success', icon: 'git-branch' });
      }
      return {
        command,
        tokens,
        prefixLength: source.length,
        body: '',
        summary: fin[1] ? `Export kept improvements to branch ${fin[1]}` : 'Export kept improvements to a clean Git branch',
        warning: null,
        instant: true,
        readyToRun: true,
      };
    }

    return {
      command,
      tokens,
      prefixLength: lead + cursor,
      body: rest,
      summary: 'Open guided research setup with this objective',
      warning: null,
      instant: false,
      readyToRun: Boolean(rest.trim()),
    };
  }

  // /loop
  const tokens = [{ kind: 'command', text: '/loop' }];
  if (!rest) {
    return {
      command,
      tokens,
      prefixLength: source.length,
      body: '',
      summary: 'Follow with a task and acceptance criteria',
      warning: null,
      instant: false,
      readyToRun: false,
    };
  }

  const sched = /^--(schedule|unschedule)(?=\s|$)/i.exec(rest);
  if (sched) {
    const flag = `--${sched[1].toLowerCase()}`;
    const isUnsched = flag === '--unschedule';
    cursor += sched[0].length;
    skipSpaces();
    const extra = trimmed.slice(cursor);
    tokens.push({
      kind: 'flag',
      text: flag,
      tone: isUnsched ? 'danger' : 'info',
      icon: isUnsched ? 'calendar-x' : 'calendar',
    });
    return {
      command,
      tokens,
      prefixLength: lead + cursor,
      body: extra,
      summary: isUnsched ? 'Stop future scheduled runs' : 'View the active recurring schedule',
      warning: extra.trim() ? 'Schedule status and removal take no arguments' : null,
      instant: true,
      readyToRun: !extra.trim(),
    };
  }

  let intervalText = null;
  let reviewerText = null;
  let warning = null;
  let incomplete = false;

  const everyFlag = /^--every(?=\s|$)/i.exec(trimmed.slice(cursor));
  if (everyFlag) {
    cursor += everyFlag[0].length;
    skipSpaces();
    const valMatch = /^(\S+)/.exec(trimmed.slice(cursor));
    if (!valMatch) {
      tokens.push({ kind: 'kv', flag: '--every', value: '', tone: 'info', missing: '30m' });
      return {
        command,
        tokens,
        prefixLength: lead + cursor,
        body: '',
        summary: 'Choose an interval (e.g. 30m, 2h, 1d) and task',
        warning: null,
        instant: false,
        readyToRun: false,
      };
    }
    const rawInterval = valMatch[1];
    cursor += valMatch[0].length;
    skipSpaces();
    const parsedInt = /^(\d+)([mhd])$/i.exec(rawInterval);
    const valid = Boolean(parsedInt && validIntervalMs(parsedInt[1], parsedInt[2].toLowerCase()));
    intervalText = valid ? `${parsedInt[1]}${parsedInt[2].toLowerCase()}` : rawInterval;
    tokens.push({ kind: 'kv', flag: '--every', value: rawInterval, displayValue: intervalText, tone: 'info', invalid: !valid });
    if (!valid) warning = 'Use at least 1m (minutes m, hours h, or days d)';
  }

  const reviewerMatch = /^--reviewer(?:=(\S*)|(?=\s|$))/i.exec(trimmed.slice(cursor));
  if (reviewerMatch) {
    let rawReviewer = '';
    if (reviewerMatch[1] !== undefined) {
      rawReviewer = reviewerMatch[1];
      cursor += reviewerMatch[0].length;
      skipSpaces();
    } else {
      cursor += reviewerMatch[0].length;
      skipSpaces();
      const valMatch = /^(\S+)/.exec(trimmed.slice(cursor));
      if (valMatch) {
        rawReviewer = valMatch[1];
        cursor += valMatch[0].length;
        skipSpaces();
      }
    }
    if (!rawReviewer) {
      tokens.push({ kind: 'kv', flag: '--reviewer', value: '', missing: 'agent' });
      incomplete = true;
    } else {
      const normalized = rawReviewer.toLowerCase();
      const valid = VALID_REVIEWERS.includes(normalized);
      reviewerText = valid ? normalized : rawReviewer;
      tokens.push({ kind: 'kv', flag: '--reviewer', value: rawReviewer, displayValue: reviewerText, invalid: !valid });
      if (!valid && !warning) warning = REVIEWER_CHOICES;
    }
  }

  const body = trimmed.slice(cursor);
  let summary;
  if (incomplete) {
    summary = intervalText ? `Choose a reviewer for the ${intervalText} loop` : REVIEWER_CHOICES;
  } else if (intervalText && reviewerText) {
    summary = body.trim() ? `Recurring every ${intervalText} · Reviewed by ${reviewerText}` : `Add a task to run every ${intervalText} with ${reviewerText}`;
  } else if (intervalText) {
    summary = body.trim() ? `Recurring loop every ${intervalText}` : `Add a task to run every ${intervalText}`;
  } else if (reviewerText) {
    summary = body.trim() ? `Draft and revise · Reviewed by ${reviewerText}` : `Add a task for ${reviewerText} to review`;
  } else {
    summary = 'Draft, review, and revise until accepted';
  }

  return {
    command,
    tokens,
    prefixLength: lead + cursor,
    body,
    summary,
    warning,
    instant: false,
    readyToRun: !warning && !incomplete && Boolean(body.trim()),
  };
}

export function commandCandidates(text, { reviewers } = {}) {
  const raw = String(text ?? '');
  if (!raw.startsWith('/')) return [];
  const lower = raw.toLowerCase();

  // Stage 1 & 2: top-level commands and subcommands/flags (`/`, `/go`, `/goal `, `/goal p`, `/loop --`)
  if (/^\/[a-z-]*(?: [a-z-]*)?$/i.test(raw)) {
    const hasSpace = lower.includes(' ');
    return COMMAND_DEFS
      .filter(def => def.alias.startsWith(lower) && def.alias.includes(' ') === hasSpace && (!def.typedOnly || lower.length > 1))
      .map(def => ({ ...def }));
  }

  // Stage 3a: `/goal --budget <preset>`
  const budgetMatch = /^\/goal --budget (\d*)$/i.exec(raw);
  if (budgetMatch) {
    const query = budgetMatch[1];
    return BUDGET_PRESETS
      .filter(([val]) => val.startsWith(query))
      .map(([val, hint]) => ({
        alias: `/goal --budget ${val}`,
        label: `/goal --budget ${val}`,
        placeholder: '<objective>',
        hint,
        icon: 'gauge',
        appendSpace: true,
        section: 'Token budget',
        tokens: [
          { kind: 'command', text: '/goal' },
          { kind: 'kv', flag: '--budget', value: val, displayValue: formatTokenCount(val) },
        ],
      }));
  }

  // Stage 3b: `/loop --every <preset>`
  const everyMatch = /^\/loop --every ([0-9a-z]*)$/i.exec(raw);
  if (everyMatch) {
    const query = everyMatch[1].toLowerCase();
    return INTERVAL_PRESETS
      .filter(([val]) => val.startsWith(query))
      .map(([val, hint]) => ({
        alias: `/loop --every ${val}`,
        label: `/loop --every ${val}`,
        placeholder: '<task>',
        hint,
        icon: 'clock',
        tone: 'info',
        appendSpace: true,
        section: 'Repeat interval',
        tokens: [
          { kind: 'command', text: '/loop' },
          { kind: 'kv', flag: '--every', value: val, displayValue: val, tone: 'info' },
        ],
      }));
  }

  // Stage 3c: `/loop --every <interval> -` -> offer optional `--reviewer`
  const chainedFlag = /^\/loop --every (\d+[mhd]) (-[a-z-]*)$/i.exec(raw);
  if (chainedFlag) {
    const interval = chainedFlag[1].toLowerCase();
    const flagQuery = chainedFlag[2].toLowerCase();
    if ('--reviewer'.startsWith(flagQuery)) {
      return [{
        alias: `/loop --every ${interval} --reviewer`,
        label: `/loop --every ${interval} --reviewer`,
        placeholder: '<agent> <task>',
        hint: 'Pick an agent to review each scheduled run',
        icon: 'eye',
        appendSpace: true,
        section: '/loop options',
        tokens: [
          { kind: 'command', text: '/loop' },
          { kind: 'kv', flag: '--every', value: interval, displayValue: interval, tone: 'info' },
          { kind: 'flag', text: '--reviewer' },
        ],
      }];
    }
    return [];
  }

  // Stage 3d: `/loop [--every <interval>] --reviewer <agent>` (or `--reviewer=<agent>`)
  const reviewerMatch = /^(\/loop(?: --every (\d+[mhd]))? --reviewer)(?: |(=))([a-z-]*)$/i.exec(raw);
  if (reviewerMatch) {
    const interval = reviewerMatch[2]?.toLowerCase() || null;
    const sep = reviewerMatch[3] || ' ';
    const prefix = interval ? `/loop --every ${interval} --reviewer` : '/loop --reviewer';
    const query = reviewerMatch[4].toLowerCase();
    const list = Array.isArray(reviewers) && reviewers.length ? reviewers : DEFAULT_REVIEWERS;
    return list
      .filter(r => r.alias.toLowerCase().startsWith(query) || r.label.toLowerCase().startsWith(query))
      .map(r => {
        const tokens = [{ kind: 'command', text: '/loop' }];
        if (interval) tokens.push({ kind: 'kv', flag: '--every', value: interval, displayValue: interval, tone: 'info' });
        tokens.push({ kind: 'kv', flag: '--reviewer', value: r.alias, displayValue: r.alias });
        return {
          alias: `${prefix}${sep}${r.alias}`,
          label: `${prefix}${sep}${r.alias}`,
          placeholder: '<task>',
          hint: r.hint || `Review with ${r.label}`,
          icon: r.icon ? null : 'eye',
          iconUrl: r.icon || null,
          company: r.company || null,
          appendSpace: true,
          section: 'Reviewer agent',
          tokens,
        };
      });
  }

  return [];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_PATHS = {
  target: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['circle', { cx: '12', cy: '12', r: '5' }],
    ['circle', { cx: '12', cy: '12', r: '1.5', fill: 'currentColor' }],
  ],
  repeat: [
    ['path', { d: 'm17 2 4 4-4 4' }],
    ['path', { d: 'M3 11v-1a4 4 0 0 1 4-4h14' }],
    ['path', { d: 'm7 22-4-4 4-4' }],
    ['path', { d: 'M21 13v1a4 4 0 0 1-4 4H3' }],
  ],
  pause: [
    ['rect', { x: '6', y: '5', width: '4', height: '14', rx: '1' }],
    ['rect', { x: '14', y: '5', width: '4', height: '14', rx: '1' }],
  ],
  play: [
    ['polygon', { points: '6 4 20 12 6 20 6 4' }],
  ],
  trash: [
    ['path', { d: 'M3 6h18' }],
    ['path', { d: 'M8 6V4h8v2' }],
    ['path', { d: 'M6 6l1 14h10l1-14' }],
  ],
  gauge: [
    ['path', { d: 'M12 14l4-4' }],
    ['path', { d: 'M3.34 19a10 10 0 1 1 17.32 0' }],
  ],
  eye: [
    ['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z' }],
    ['circle', { cx: '12', cy: '12', r: '3' }],
  ],
  clock: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M12 7v5l3 2' }],
  ],
  calendar: [
    ['rect', { x: '3', y: '4', width: '18', height: '18', rx: '2' }],
    ['path', { d: 'M16 2v4M8 2v4M3 10h18' }],
  ],
  'calendar-x': [
    ['rect', { x: '3', y: '4', width: '18', height: '18', rx: '2' }],
    ['path', { d: 'M16 2v4M8 2v4M3 10h18' }],
    ['path', { d: 'm10 14 4 4m0-4-4 4' }],
  ],
  'user-plus': [
    ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
    ['circle', { cx: '9', cy: '7', r: '4' }],
    ['line', { x1: '19', y1: '8', x2: '19', y2: '14' }],
    ['line', { x1: '22', y1: '11', x2: '16', y2: '11' }],
  ],
  flask: [
    ['path', { d: 'M10 2v7.31' }],
    ['path', { d: 'M14 9.3V1.99' }],
    ['path', { d: 'M8.5 2h7' }],
    ['path', { d: 'M14 9.3a6.5 6.5 0 1 1-4 0' }],
    ['path', { d: 'M5.52 16h12.96' }],
  ],
  sliders: [
    ['line', { x1: '4', y1: '21', x2: '4', y2: '14' }],
    ['line', { x1: '4', y1: '10', x2: '4', y2: '3' }],
    ['line', { x1: '12', y1: '21', x2: '12', y2: '12' }],
    ['line', { x1: '12', y1: '8', x2: '12', y2: '3' }],
    ['line', { x1: '20', y1: '21', x2: '20', y2: '16' }],
    ['line', { x1: '20', y1: '12', x2: '20', y2: '3' }],
    ['line', { x1: '1', y1: '14', x2: '7', y2: '14' }],
    ['line', { x1: '9', y1: '8', x2: '15', y2: '8' }],
    ['line', { x1: '17', y1: '16', x2: '23', y2: '16' }],
  ],
  'bar-chart': [
    ['line', { x1: '18', y1: '20', x2: '18', y2: '10' }],
    ['line', { x1: '12', y1: '20', x2: '12', y2: '4' }],
    ['line', { x1: '6', y1: '20', x2: '6', y2: '14' }],
  ],
  'git-branch': [
    ['line', { x1: '6', y1: '3', x2: '6', y2: '15' }],
    ['circle', { cx: '18', cy: '6', r: '3' }],
    ['circle', { cx: '6', cy: '18', r: '3' }],
    ['path', { d: 'M18 9a9 9 0 0 1-9 9' }],
  ],
};

function createSvgIcon(name) {
  const shapes = ICON_PATHS[name];
  if (!shapes) return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

export function renderCommandTokens(parent, input, { showIcons = true, placeholder = '' } = {}) {
  parent.replaceChildren();
  let tokens;
  if (Array.isArray(input)) {
    tokens = input;
  } else if (input && typeof input === 'object' && Array.isArray(input.tokens)) {
    tokens = input.tokens;
  } else {
    const parsed = parseSlashCommand(String(input ?? ''));
    if (parsed) {
      tokens = parsed.tokens;
    } else {
      const parts = String(input ?? '').trim().split(/\s+/).filter(Boolean);
      tokens = parts.map((text, index) => ({ kind: index === 0 ? 'command' : 'flag', text }));
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (i > 0) parent.append(' ');
    if (token.kind === 'command') {
      const pill = document.createElement('span');
      pill.className = 'cmd-pill command-name-token';
      if (showIcons) {
        const iconName = token.text === '/loop' ? 'repeat' : token.text === '/research' ? 'flask' : /^\/(?:teammate|bot)$/.test(token.text) ? 'user-plus' : 'target';
        const icon = createSvgIcon(iconName);
        if (icon) pill.append(icon);
      }
      pill.append(token.text);
      parent.append(pill);
    } else if (token.kind === 'kv') {
      const pill = document.createElement('span');
      pill.className = 'cmd-kv-pill';
      if (token.tone) pill.dataset.tone = token.tone;
      if (token.invalid) pill.classList.add('is-invalid');
      const key = document.createElement('span');
      key.className = 'cmd-kv-key';
      key.textContent = token.flag;
      const val = document.createElement('span');
      val.className = `cmd-kv-val${token.missing ? ' is-missing' : ''}`;
      val.textContent = token.missing ? `‹${token.missing}›` : (token.displayValue ?? token.value);
      pill.append(key, ' ', val);
      parent.append(pill);
    } else {
      const pill = document.createElement('span');
      pill.className = 'cmd-arg-pill command-option-token';
      if (token.tone) pill.dataset.tone = token.tone;
      if (showIcons && token.icon) {
        const icon = createSvgIcon(token.icon);
        if (icon) pill.append(icon);
      }
      pill.append(token.text);
      parent.append(pill);
    }
  }

  if (placeholder) {
    const hint = document.createElement('span');
    hint.className = 'cmd-placeholder';
    hint.textContent = placeholder;
    parent.append(hint);
  }
}

export function installMentionAutocomplete({ textarea, menu, getCandidates, commandsEnabled = () => false, getReviewerCandidates }) {
  let items = [];
  let optionNodes = [];
  let activeMatch = null;
  let selectedIndex = 0;
  let navigated = false;

  const isOpen = () => !menu.hidden && items.length > 0;

  function close() {
    items = [];
    optionNodes = [];
    activeMatch = null;
    navigated = false;
    selectedIndex = 0;
    menu.hidden = true;
    menu.classList.remove('is-command-menu');
    menu.replaceChildren();
    textarea.removeAttribute('aria-activedescendant');
    textarea.setAttribute('aria-expanded', 'false');
  }

  function commit(index) {
    const item = items[index];
    if (!item || !activeMatch) return false;
    const insertion = activeMatch.command ? (item.alias + (item.appendSpace === false ? '' : ' ')) : null;
    const { text, cursor } = activeMatch.command
      ? { text: insertion, cursor: insertion.length }
      : applyMention(textarea.value, activeMatch, item.alias);
    textarea.value = text;
    textarea.setSelectionRange(cursor, cursor);
    close();
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    return true;
  }

  function render() {
    menu.replaceChildren();
    optionNodes = [];
    if (!items.length) {
      close();
      return;
    }
    const isCommand = Boolean(activeMatch?.command);
    menu.hidden = false;
    menu.classList.toggle('is-command-menu', isCommand);
    textarea.setAttribute('aria-expanded', 'true');

    if (isCommand) {
      const header = document.createElement('div');
      header.className = 'command-menu-header';
      header.setAttribute('role', 'presentation');
      header.setAttribute('aria-hidden', 'true');
      const title = document.createElement('span');
      title.className = 'command-menu-title';
      title.textContent = items[0]?.section || 'Slash commands';
      const keys = document.createElement('span');
      keys.className = 'command-menu-keys';
      for (const [k, desc] of [['↑↓', 'navigate'], ['Tab', 'insert'], ['Esc', 'close']]) {
        const kbd = document.createElement('kbd');
        kbd.textContent = k;
        keys.append(kbd, ` ${desc} `);
      }
      header.append(title, keys);
      menu.append(header);
    }

    items.forEach((candidate, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.id = `composer-option-${index}`;
      option.tabIndex = -1;
      option.className = `mention-option${isCommand ? ' is-command' : ''}${index === selectedIndex ? ' active' : ''}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === selectedIndex));

      if (isCommand) {
        const badge = document.createElement('span');
        badge.className = 'command-option-icon';
        if (candidate.tone) badge.dataset.tone = candidate.tone;
        if (candidate.iconUrl) {
          const img = document.createElement('img');
          img.className = 'company-icon';
          img.src = candidate.iconUrl;
          img.alt = '';
          if (candidate.company) img.dataset.company = candidate.company;
          badge.append(img);
        } else {
          const svg = createSvgIcon(candidate.icon || 'target');
          if (svg) badge.append(svg);
        }
        option.append(badge);

        const tokensWrap = document.createElement('span');
        tokensWrap.className = 'mention-label slash-command-name cmd-tokens';
        renderCommandTokens(tokensWrap, candidate.tokens || candidate.label, {
          showIcons: false,
          placeholder: candidate.placeholder || '',
        });
        option.append(tokensWrap);
      } else {
        if (candidate.icon) {
          const img = document.createElement('img');
          img.className = 'company-icon';
          img.src = candidate.icon;
          img.alt = '';
          if (candidate.company) img.dataset.company = candidate.company;
          option.append(img);
        } else {
          const glyph = document.createElement('span');
          glyph.className = 'mention-glyph';
          glyph.textContent = '✦';
          glyph.setAttribute('aria-hidden', 'true');
          option.append(glyph);
        }
        const name = document.createElement('span');
        name.className = 'mention-label';
        name.textContent = candidate.label;
        const alias = document.createElement('span');
        alias.className = 'mention-alias';
        alias.textContent = `@${candidate.alias}`;
        option.append(name, alias);
      }

      if (candidate.hint) {
        const hint = document.createElement('small');
        hint.className = 'mention-hint';
        hint.textContent = candidate.hint;
        option.append(hint);
      }

      option.addEventListener('mousedown', event => {
        // Keep focus in the textarea while clicking an option.
        event.preventDefault();
      });
      option.addEventListener('click', () => commit(index));
      option.addEventListener('pointerenter', () => {
        if (selectedIndex === index) return;
        selectedIndex = index;
        syncActive();
      });
      optionNodes.push(option);
      menu.append(option);
    });
    syncActive();
  }

  function syncActive() {
    optionNodes.forEach((node, index) => {
      const active = index === selectedIndex;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', String(active));
      if (active) textarea.setAttribute('aria-activedescendant', node.id);
    });
  }

  function update() {
    if (commandsEnabled() && textarea.selectionStart === textarea.value.length && textarea.selectionEnd === textarea.selectionStart) {
      const reviewers = typeof getReviewerCandidates === 'function' ? getReviewerCandidates() : undefined;
      const options = commandCandidates(textarea.value, { reviewers });
      const exactComplete = options.length === 1 && options[0].appendSpace === false && options[0].alias === textarea.value.toLowerCase();
      if (options.length && !exactComplete) {
        if (activeMatch?.query !== textarea.value) { selectedIndex = 0; navigated = false; }
        activeMatch = { command: true, query: textarea.value };
        items = options;
        menu.setAttribute('aria-label', options[0]?.section || 'Commands');
        render();
        return;
      }
    }
    menu.setAttribute('aria-label', 'Mention an agent');
    const candidates = getCandidates?.() || [];
    if (!candidates.length || textarea.selectionStart !== textarea.selectionEnd) {
      close();
      return;
    }
    const match = mentionQueryAt(textarea.value, textarea.selectionStart);
    if (!match) {
      close();
      return;
    }
    const filtered = filterMentionCandidates(candidates, match.query);
    if (!filtered.length) {
      close();
      return;
    }
    activeMatch = match;
    items = filtered;
    if (selectedIndex >= items.length) selectedIndex = 0;
    render();
  }

  textarea.setAttribute('aria-autocomplete', 'list');
  textarea.setAttribute('aria-haspopup', 'listbox');
  textarea.setAttribute('aria-controls', menu.id);
  textarea.setAttribute('aria-expanded', 'false');

  textarea.addEventListener('input', update);
  textarea.addEventListener('click', update);
  textarea.addEventListener('keyup', event => {
    if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
    update();
  });
  textarea.addEventListener('keydown', event => {
    if (!isOpen() || event.isComposing || event.shiftKey) return;
    if (event.key === 'Enter' && activeMatch.command && !navigated) {
      const trimmed = textarea.value.trim().toLowerCase();
      if (COMMAND_DEFS.some(def => def.runnableBare && def.alias === trimmed)) {
        close();
        return;
      }
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      navigated = true;
      selectedIndex = (selectedIndex + 1) % items.length;
      syncActive();
      optionNodes[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      navigated = true;
      selectedIndex = (selectedIndex - 1 + items.length) % items.length;
      syncActive();
      optionNodes[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      event.stopImmediatePropagation();
      commit(selectedIndex);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }, true);
  textarea.addEventListener('blur', () => {
    setTimeout(() => { if (document.activeElement !== textarea) close(); }, 120);
  });

  return { isOpen, close, refresh: update };
}
