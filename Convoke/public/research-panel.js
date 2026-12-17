// Pure-DOM renderers for Convoke Autoresearch: inline composer strip, SVG trend chart, and Experiments inspector tab.
// Zero inline styles or inline event handlers (strict CSP).

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export function formatResearchMetric(value, unit = '') {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  let formatted;
  if (Number.isInteger(value)) formatted = value.toLocaleString('en-US');
  else if (abs >= 100) formatted = value.toLocaleString('en-US', { maximumFractionDigits: 1 });
  else if (abs >= 1) formatted = value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  else formatted = value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatDeltaPct(value, baseline, direction = 'lower') {
  if (!Number.isFinite(value) || !Number.isFinite(baseline) || baseline === 0) {
    return { text: '', improved: false };
  }
  const pct = ((value - baseline) / Math.abs(baseline)) * 100;
  if (Math.abs(pct) < 0.05) return { text: '0.0%', improved: false };
  const sign = pct > 0 ? '+' : '';
  const improved = direction === 'higher' ? pct > 0 : pct < 0;
  return { text: `${sign}${pct.toFixed(1)}%`, improved };
}

export function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

export function confidenceMeta(confidence) {
  const level = confidence?.level || 'pending';
  const label = confidence?.label || 'pending';
  if (level === 'high') return { level, label, detail: 'Likely real win' };
  if (level === 'marginal') return { level, label, detail: 'Marginal — verify' };
  if (level === 'noise') return { level, label, detail: 'Within noise floor' };
  return { level: 'pending', label, detail: 'Needs 3+ runs' };
}

export function statusLabel(status, running = false) {
  if (status === 'active') return running ? 'Running' : 'Active';
  if (status === 'paused') return 'Paused';
  if (status === 'complete') return 'Complete';
  if (status === 'budget-limited') return 'Budget limit';
  if (status === 'blocked') return 'Blocked';
  return String(status || 'Idle');
}

export function renderResearchStrip(container, research, {
  running = false,
  onPause,
  onResume,
  onOpenDashboard,
  onFinalize,
} = {}) {
  container.replaceChildren();
  if (!research) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  const left = el('div', 'research-strip-left');
  const pill = el('span', 'research-status-pill', statusLabel(research.status, running));
  pill.dataset.status = research.status;
  if (research.status === 'active') pill.classList.add('is-live');
  left.append(pill);

  const metricWrap = el('span', 'research-strip-metric');
  metricWrap.append(
    el('span', 'research-strip-metric-name', research.metricName),
    el('strong', 'research-strip-metric-val', formatResearchMetric(research.bestMetric, research.metricUnit)),
  );
  const delta = formatDeltaPct(research.bestMetric, research.baselineMetric, research.direction);
  if (delta.text && research.keptCount > 0) {
    const deltaEl = el('span', `research-delta${delta.improved ? ' is-improved' : ''}`, delta.text);
    metricWrap.append(deltaEl);
  }
  left.append(metricWrap);

  const conf = confidenceMeta(research.confidence);
  const confPill = el('span', 'research-conf-pill', conf.label);
  confPill.dataset.level = conf.level;
  confPill.title = `Confidence: ${conf.label} (${conf.detail})`;
  left.append(confPill);

  const countText = `${research.keptCount} kept / ${research.runCount}${research.maxRuns ? ` of ${research.maxRuns}` : ''}`;
  left.append(el('span', 'research-strip-counts', countText));

  const actions = el('div', 'research-strip-actions');
  if (research.status === 'active') {
    const pauseBtn = el('button', 'secondary-button research-strip-btn', 'Pause');
    pauseBtn.type = 'button';
    pauseBtn.addEventListener('click', () => onPause?.());
    actions.append(pauseBtn);
  } else if (['paused', 'blocked', 'complete'].includes(research.status)) {
    const resumeBtn = el('button', 'secondary-button research-strip-btn', 'Resume');
    resumeBtn.type = 'button';
    resumeBtn.addEventListener('click', () => onResume?.());
    actions.append(resumeBtn);
  }
  if (research.keptCount > 0 && !research.finalized) {
    const finBtn = el('button', 'secondary-button research-strip-btn', 'Finalize');
    finBtn.type = 'button';
    finBtn.addEventListener('click', () => onFinalize?.());
    actions.append(finBtn);
  }
  const dashBtn = el('button', 'secondary-button research-strip-btn', 'Experiments ↗');
  dashBtn.type = 'button';
  dashBtn.addEventListener('click', () => onOpenDashboard?.());
  actions.append(dashBtn);

  container.append(left, actions);
}

export function renderResearchChart(runs = [], { direction = 'lower', metricName = 'metric', metricUnit = '' } = {}) {
  const wrap = el('div', 'research-chart-card');
  const numeric = runs.filter(r => Number.isFinite(r?.metric));
  if (!numeric.length) {
    wrap.append(el('p', 'research-chart-empty', 'No numeric measurements yet.'));
    return wrap;
  }

  const W = 320;
  const H = 132;
  const pad = { top: 14, right: 14, bottom: 22, left: 46 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = numeric.map(r => r.metric);
  let minVal = Math.min(...vals);
  let maxVal = Math.max(...vals);
  if (minVal === maxVal) {
    const bump = Math.abs(minVal) * 0.1 || 1;
    minVal -= bump;
    maxVal += bump;
  } else {
    const span = maxVal - minVal;
    minVal -= span * 0.08;
    maxVal += span * 0.08;
  }

  const xOf = index => (numeric.length === 1 ? pad.left + plotW / 2 : pad.left + (index / (numeric.length - 1)) * plotW);
  const yOf = val => pad.top + ((maxVal - val) / (maxVal - minVal)) * plotH;

  const svg = svgEl('svg', {
    class: 'research-chart-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `${metricName} across ${numeric.length} runs`,
  });

  // Gridlines + axis labels
  for (const frac of [0, 0.5, 1]) {
    const y = pad.top + frac * plotH;
    const val = maxVal - frac * (maxVal - minVal);
    svg.append(svgEl('line', { class: 'research-chart-grid', x1: pad.left, y1: y.toFixed(1), x2: W - pad.right, y2: y.toFixed(1) }));
    const lbl = svgEl('text', { class: 'research-chart-axis', x: pad.left - 6, y: (y + 3).toFixed(1), 'text-anchor': 'end' });
    lbl.textContent = formatResearchMetric(val, '');
    svg.append(lbl);
  }

  // Baseline reference line
  const baseY = yOf(numeric[0].metric);
  svg.append(svgEl('line', {
    class: 'research-chart-baseline',
    x1: pad.left,
    y1: baseY.toFixed(1),
    x2: W - pad.right,
    y2: baseY.toFixed(1),
  }));

  // Stepped best-so-far frontier line
  let best = numeric[0].metric;
  const frontierPts = [];
  for (let i = 0; i < numeric.length; i++) {
    const r = numeric[i];
    const isBetter = direction === 'higher' ? r.metric > best : r.metric < best;
    if ((r.status === 'keep' || r.status === 'baseline') && isBetter) best = r.metric;
    const x = xOf(i);
    const y = yOf(best);
    if (i > 0) frontierPts.push([x, frontierPts[frontierPts.length - 1][1]]);
    frontierPts.push([x, y]);
  }
  if (frontierPts.length >= 2) {
    const d = frontierPts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    svg.append(svgEl('path', { class: 'research-chart-frontier', d }));
  }

  // Individual run dots
  numeric.forEach((r, i) => {
    const cx = xOf(i).toFixed(1);
    const cy = yOf(r.metric).toFixed(1);
    const dot = svgEl('circle', {
      class: `research-chart-dot status-${r.status}`,
      cx,
      cy,
      r: r.status === 'keep' || r.status === 'baseline' ? '3.8' : '3',
    });
    const title = svgEl('title');
    title.textContent = `#${r.run} (${r.status}): ${formatResearchMetric(r.metric, metricUnit)}${r.description ? ` — ${r.description}` : ''}`;
    dot.append(title);
    svg.append(dot);
  });

  // X-axis start/end labels
  const xStart = svgEl('text', { class: 'research-chart-axis', x: pad.left, y: H - 5, 'text-anchor': 'start' });
  xStart.textContent = `#${numeric[0].run}`;
  svg.append(xStart);
  if (numeric.length > 1) {
    const xEnd = svgEl('text', { class: 'research-chart-axis', x: W - pad.right, y: H - 5, 'text-anchor': 'end' });
    xEnd.textContent = `#${numeric[numeric.length - 1].run}`;
    svg.append(xEnd);
  }

  const head = el('div', 'research-chart-header');
  head.append(
    el('span', 'research-chart-title', `${metricName}${metricUnit ? ` (${metricUnit})` : ''} · ${direction === 'higher' ? 'higher ↑' : 'lower ↓'}`),
    el('span', 'research-chart-legend', 'Solid: kept · Dashed: baseline'),
  );
  wrap.append(head, svg);
  return wrap;
}

export function renderResearchInspector(container, research, {
  running = false,
  activeDiffSha = '',
  diffText = '',
  diffLoading = false,
  onPause,
  onResume,
  onFinalize,
  onClear,
  onOpenSetup,
  onInspectCommit,
  onCloseDiff,
} = {}) {
  container.replaceChildren();
  if (!research) {
    const empty = el('div', 'research-empty empty-state is-start');
    empty.append(
      el('h3', 'empty-state-title', 'Autoresearch'),
      el('p', 'empty-state-text', 'Run autonomous metric-driven experiments in an isolated Git worktree. Improvements are committed automatically; regressions and failed checks are reverted.'),
    );
    const startBtn = el('button', 'send-button', 'Configure /research');
    startBtn.type = 'button';
    startBtn.addEventListener('click', () => onOpenSetup?.());
    empty.append(startBtn);
    container.append(empty);
    return;
  }

  const scroll = el('div', 'research-inspector-scroll');

  // Header & controls
  const header = el('section', 'research-section research-header-card');
  const topRow = el('div', 'research-header-top');
  const statusPill = el('span', 'research-status-pill', statusLabel(research.status, running));
  statusPill.dataset.status = research.status;
  if (research.status === 'active') statusPill.classList.add('is-live');
  topRow.append(statusPill);
  if (research.worktree?.branch) {
    const branchEl = el('code', 'research-branch-pill', research.worktree.branch);
    branchEl.title = research.worktree.path || research.worktree.branch;
    topRow.append(branchEl);
  }
  header.append(topRow);
  header.append(el('p', 'research-objective', research.objective));
  if (research.note) header.append(el('p', 'research-note', research.note));

  const controls = el('div', 'research-controls');
  if (research.status === 'active') {
    const pauseBtn = el('button', 'secondary-button', 'Pause');
    pauseBtn.type = 'button';
    pauseBtn.addEventListener('click', () => onPause?.());
    controls.append(pauseBtn);
  } else if (['paused', 'blocked', 'complete'].includes(research.status)) {
    const resumeBtn = el('button', 'send-button research-compact-btn', research.status === 'complete' ? 'Run +10 more' : 'Resume');
    resumeBtn.type = 'button';
    resumeBtn.addEventListener('click', () => onResume?.());
    controls.append(resumeBtn);
  }
  if (research.keptCount > 0) {
    const finBtn = el('button', 'secondary-button', research.finalized ? 'Finalize new branch…' : 'Finalize branch');
    finBtn.type = 'button';
    finBtn.addEventListener('click', () => onFinalize?.());
    controls.append(finBtn);
  }
  const clearBtn = el('button', 'secondary-button danger-button', 'Clear');
  clearBtn.type = 'button';
  clearBtn.addEventListener('click', () => onClear?.());
  controls.append(clearBtn);
  header.append(controls);
  scroll.append(header);

  // Finalized banner
  if (research.finalized) {
    const finCard = el('section', 'research-finalized-card');
    finCard.append(
      el('strong', '', 'Finalized branch ready'),
      el('div', 'research-finalized-detail', `${research.finalized.branch} (${research.finalized.commit.slice(0, 7)}) · ${research.finalized.keptCount} kept`),
    );
    scroll.append(finCard);
  }

  // KPI Grid
  const kpis = el('div', 'research-kpi-grid');
  const addKpi = (label, value, sub = '', tone = '') => {
    const card = el('div', 'research-kpi');
    if (tone) card.dataset.tone = tone;
    card.append(el('span', 'research-kpi-label', label), el('strong', 'research-kpi-val', value));
    if (sub) card.append(el('span', 'research-kpi-sub', sub));
    kpis.append(card);
  };
  const delta = formatDeltaPct(research.bestMetric, research.baselineMetric, research.direction);
  const conf = confidenceMeta(research.confidence);
  addKpi('Baseline', formatResearchMetric(research.baselineMetric, research.metricUnit), research.metricName);
  addKpi(
    'Best',
    formatResearchMetric(research.bestMetric, research.metricUnit),
    delta.text || 'No change yet',
    delta.improved ? 'success' : '',
  );
  addKpi('Confidence', conf.label, conf.detail, conf.level);
  const budgetSub = research.tokenBudget
    ? `${research.tokensUsed.toLocaleString('en-US')} / ${research.tokenBudget.toLocaleString('en-US')} tok`
    : (research.maxRuns ? `of ${research.maxRuns} max runs` : 'runs completed');
  addKpi('Kept / Runs', `${research.keptCount} / ${research.runCount}`, budgetSub);
  scroll.append(kpis);

  // Chart
  scroll.append(renderResearchChart(research.runs || [], research));

  // Config summary
  const cfg = el('details', 'research-config-details');
  cfg.append(el('summary', '', 'Session commands & .auto/ config'));
  const dl = el('dl', 'research-config-list');
  dl.append(el('dt', '', 'Benchmark'), el('dd', '', research.benchmarkCommand));
  if (research.checksCommand) dl.append(el('dt', '', 'Checks'), el('dd', '', research.checksCommand));
  if (research.metricPattern) dl.append(el('dt', '', 'Regex'), el('dd', '', research.metricPattern));
  if (research.targetFiles) dl.append(el('dt', '', 'Scope'), el('dd', '', research.targetFiles));
  const hookNames = Object.keys(research.hooks?.digests || {}).map(name => `${name}.sh`).join(', ');
  if (hookNames) dl.append(el('dt', '', 'Hooks'), el('dd', '', `${hookNames} · ${research.hooks.allowed ? 'approved' : 'not allowed'}`));
  if (research.worktree?.path) dl.append(el('dt', '', 'Worktree'), el('dd', '', research.worktree.path));
  cfg.append(dl);
  scroll.append(cfg);

  // Inline commit diff viewer
  if (activeDiffSha) {
    const diffCard = el('section', 'research-diff-card');
    const diffHead = el('div', 'research-diff-head');
    diffHead.append(el('code', '', `Commit ${activeDiffSha.slice(0, 7)}`));
    const closeBtn = el('button', 'secondary-button research-strip-btn', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => onCloseDiff?.());
    diffHead.append(closeBtn);
    diffCard.append(diffHead);
    diffCard.append(el('pre', 'research-diff-pre', diffLoading ? 'Loading diff…' : (diffText || 'Empty diff.')));
    scroll.append(diffCard);
  }

  // Experiment Run Ledger (newest first)
  const ledgerSection = el('section', 'research-section');
  ledgerSection.append(el('h3', 'research-section-title', `Experiment ledger (${(research.runs || []).length})`));
  const list = el('ol', 'research-ledger');
  const ordered = [...(research.runs || [])].reverse();
  for (const run of ordered) {
    const item = el('li', 'research-run-row');
    item.dataset.status = run.status;

    const rowTop = el('div', 'research-run-top');
    rowTop.append(el('span', 'research-run-num', `#${run.run}`));
    const st = el('span', 'research-run-badge', run.status.replace('_', ' '));
    st.dataset.status = run.status;
    rowTop.append(st);

    const valWrap = el('span', 'research-run-metric');
    valWrap.append(el('strong', '', formatResearchMetric(run.metric, research.metricUnit)));
    if (run.run > 0 && Number.isFinite(run.metric)) {
      const d = formatDeltaPct(run.metric, research.baselineMetric, research.direction);
      if (d.text) valWrap.append(el('span', `research-delta${d.improved ? ' is-improved' : ''}`, d.text));
    }
    rowTop.append(valWrap);

    if (run.durationMs) rowTop.append(el('span', 'research-run-dur', formatDurationMs(run.durationMs)));
    item.append(rowTop);

    if (run.description) item.append(el('p', 'research-run-desc', run.description));
    if (run.error) item.append(el('p', 'research-run-error', run.error));

    if (run.commit && run.status === 'keep') {
      const commitBtn = el('button', `research-commit-btn${activeDiffSha === run.commit ? ' active' : ''}`, `Commit ${run.commit.slice(0, 7)} · View diff`);
      commitBtn.type = 'button';
      commitBtn.addEventListener('click', () => onInspectCommit?.(run.commit));
      item.append(commitBtn);
    }

    list.append(item);
  }
  ledgerSection.append(list);
  scroll.append(ledgerSection);
  container.append(scroll);
}
