export function chartDays(period, now, selectedPeriod) {
  const end = new Date(now); end.setUTCHours(0, 0, 0, 0);
  const first = selectedPeriod === 'all' ? period.days?.[0]?.date : new Date(Date.parse(now) - Number(selectedPeriod) * 86400000).toISOString().slice(0, 10);
  const start = first ? Date.parse(first + 'T00:00:00Z') : end.getTime();
  const result = [];
  for (let time = start; time <= end.getTime(); time += 86400000) result.push(new Date(time).toISOString().slice(0, 10));
  return result;
}
export function drawUsageChart({ period, series, now = new Date().toISOString(), selectedPeriod, metric, providerInfo, compact, money, count, costText, tokenText = row => `${count(row.totalTokens)} tokens`, shortDate }) {
  const $ = id => document.getElementById(id);
  const target = $('usageChart'); target.replaceChildren();
  $('usageChartTitle').textContent = metric === 'tokens' ? 'Daily processed tokens' : 'Daily cost (USD)';
  const dates = chartDays(period, now, selectedPeriod);
  const field = metric === 'tokens' ? 'totalTokens' : 'costUsd';
  const values = series.map(provider => ({ ...provider, points: new Map((provider.days || []).map(day => [day.date, day])) }));
  const max = values.reduce((max, provider) => dates.reduce((max, date) => Math.max(max, provider.points.get(date)?.[field] || 0), max), 0);
  const ceiling = max ? max * 1.12 : 1;
  function svgNode(parent, tag, attrs, text) { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value); if (text) el.textContent = text; parent.append(el); return el; }
  const svg = svgNode(target, 'svg', { viewBox: '0 0 740 275', role: 'img', 'aria-label': `${$('usageChartTitle').textContent}, UTC days. ${count(period.totalTokens)} recorded tokens across ${count(period.calls)} calls.` });
  const left = 52, right = 724, top = 12, bottom = 244;
  const x = index => left + index / Math.max(1, dates.length - 1) * (right - left);
  const y = value => bottom - value / ceiling * (bottom - top);
  const missing = row => row && (metric === 'cost' ? row.unknownCosts === row.records : row.unknownTokens === row.records);
  for (let i = 0; i <= 3; i++) {
    const value = ceiling * i / 3, py = y(value);
    svgNode(svg, 'line', { x1: left, x2: right, y1: py, y2: py, class: 'usage-grid-line' });
    svgNode(svg, 'text', { x: left - 10, y: py + 4, 'text-anchor': 'end', class: 'usage-axis-label' }, metric === 'tokens' ? compact(value) : money(value));
  }
  for (const index of new Set([0, Math.floor((dates.length - 1) / 2), dates.length - 1])) svgNode(svg, 'text', { x: x(index), y: 266, 'text-anchor': index === 0 ? 'start' : index === dates.length - 1 ? 'end' : 'middle', class: 'usage-axis-label' }, shortDate(dates[index]));
  for (const provider of values) {
    const color = providerInfo(provider.runtimeId).color;
    const segments = [[]];
    dates.forEach((date, index) => {
      const row = provider.points.get(date);
      if (missing(row)) { if (segments.at(-1).length) segments.push([]); return; }
      segments.at(-1).push([x(index), y(row?.[field] || 0)]);
    });
    for (const coords of segments.filter(segment => segment.length)) {
      const path = coords.map(([px, py], index) => `${index ? 'L' : 'M'}${px.toFixed(2)},${py.toFixed(2)}`).join(' ');
      svgNode(svg, 'path', { d: `${path} L${coords.at(-1)[0]},${bottom} L${coords[0][0]},${bottom} Z`, fill: color, opacity: '.08' });
      svgNode(svg, 'path', { d: path, fill: 'none', stroke: color, 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
    }
    dates.forEach((date, index) => {
      const row = provider.points.get(date); if (!row?.calls || missing(row)) return;
      const label = `${shortDate(date)} UTC - ${providerInfo(provider.runtimeId).name}: ${tokenText(row)}, ${costText(row)}`;
      const point = svgNode(svg, 'circle', { cx: x(index), cy: y(row[field] || 0), r: 5, fill: color, class: 'usage-chart-point', tabindex: '0', focusable: 'true', 'aria-label': label });
      svgNode(point, 'title', {}, label);
      point.addEventListener('pointerenter', () => { $('usageChartHint').textContent = label; }); point.addEventListener('focus', () => { $('usageChartHint').textContent = label; });
    });
  }
  if (!period.calls) svgNode(svg, 'text', { x: 390, y: 128, 'text-anchor': 'middle', class: 'usage-empty-label' }, 'No recorded usage in this period');
  $('usageChartHint').textContent = 'UTC days. Hover or focus a point to inspect daily usage.';
}
