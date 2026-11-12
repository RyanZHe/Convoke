let mermaidReady;
function loadMermaid() {
  return mermaidReady ||= new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = '/vendor/mermaid.js';
    script.onload = () => {
      globalThis.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, maxTextSize: 50000, maxEdges: 500, flowchart: { htmlLabels: false } });
      resolve(globalThis.mermaid);
    };
    script.onerror = reject; document.head.append(script);
  });
}
export function parseChart(source) {
  const data = JSON.parse(source);
  if (!data || !['bar', 'line'].includes(data.type) || !Array.isArray(data.labels) || !Array.isArray(data.values) || !data.labels.length || data.labels.length > 100 || data.labels.length !== data.values.length || !data.values.every(value => typeof value === 'number' && Number.isFinite(value)) || !data.labels.every(label => typeof label === 'string' && label.length <= 200)) throw new Error('Use {"type":"bar" or "line","labels":["A","B"],"values":[1,2]} (up to 100 points).');
  return data;
}
function chartSvg(data) {
  const ns = 'http://www.w3.org/2000/svg';
  const make = (name, attrs, text) => { const node = document.createElementNS(ns, name); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value); if (text !== undefined) node.textContent = text; return node; };
  const svg = make('svg', { viewBox: '0 0 640 300', role: 'img', 'aria-label': data.title || `${data.type} chart` });
  const min = Math.min(0, ...data.values), max = Math.max(0, ...data.values);
  const span = max - min || 1, y = value => 240 - ((value - min) / span) * 210;
  svg.append(make('line', { x1: 55, x2: 620, y1: y(0), y2: y(0), stroke: 'currentColor' }));
  for (const value of [min, max]) svg.append(make('text', { x: 2, y: y(value) + 4, fill: 'currentColor', 'font-size': 12 }, Number(value.toPrecision(4))));
  const step = 550 / data.values.length, points = [];
  data.values.forEach((value, index) => {
    const x = 65 + step * (index + .5); points.push(`${x},${y(value)}`);
    const mark = make(data.type === 'bar' ? 'rect' : 'circle', data.type === 'bar' ? { x: x - step * .35, y: Math.min(y(0), y(value)), width: step * .7, height: Math.max(1, Math.abs(y(0) - y(value))), fill: '#738ffc' } : { cx: x, cy: y(value), r: 4, fill: '#738ffc' });
    mark.append(make('title', {}, `${data.labels[index]}: ${value}`)); svg.append(mark);
    if (index % Math.max(1, Math.ceil(data.values.length / 8)) === 0) svg.append(make('text', { x, y: 267, 'text-anchor': 'middle', fill: 'currentColor', 'font-size': 12 }, data.labels[index].slice(0, 18)));
  });
  if (data.type === 'line') svg.prepend(make('polyline', { points: points.join(' '), fill: 'none', stroke: '#738ffc', 'stroke-width': 2 }));
  return svg;
}
export function renderInlineVisual(block, language, source) {
  if (!['mermaid', 'chart'].includes(language)) return;
  const output = document.createElement('div'); output.className = 'inline-visual'; output.textContent = 'Rendering…';
  const details = document.createElement('details'); const summary = document.createElement('summary'); summary.textContent = 'View source';
  block.replaceWith(output, details); details.append(summary, block);
  const fail = error => { output.textContent = `Unable to render ${language}: ${error.message || 'invalid source'}`; details.open = true; };
  if (language === 'chart') { try { const data = parseChart(source); output.replaceChildren(chartSvg(data)); } catch (error) { fail(error); } return; }
  // Render only after the message is attached: Mermaid measures SVG text in the document.
  requestAnimationFrame(async () => {
    if (!output.isConnected) return;
    try {
      if (source.length > 50000) throw new Error('Diagram exceeds 50,000 characters');
      const mermaid = await loadMermaid();
      const { svg } = await mermaid.render(`diagram-${crypto.randomUUID()}`, source);
      output.innerHTML = svg;
    } catch (error) { fail(error); }
  });
}
