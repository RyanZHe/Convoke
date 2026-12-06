let mermaidReady;
const CHART_COLORS = ['#738ffc', '#df805c', '#5bb89a', '#e0b05c', '#c38cf4', '#6ec3d4'];
const mermaidTargets = new Set();
let themeObserverInstalled = false;

function currentThemeName() {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light' ? 'default' : 'dark';
}

function loadMermaid() {
  return mermaidReady ||= new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = '/vendor/mermaid.js';
    script.onload = () => {
      globalThis.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, maxTextSize: 50000, maxEdges: 500, theme: currentThemeName(), flowchart: { htmlLabels: false } });
      resolve(globalThis.mermaid);
    };
    script.onerror = reject; document.head.append(script);
  });
}

async function renderMermaidInto(output, source, fail) {
  if (source.length > 50000) throw new Error('Diagram exceeds 50,000 characters');
  const mermaid = await loadMermaid();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    maxTextSize: 50000,
    maxEdges: 500,
    theme: currentThemeName(),
    flowchart: { htmlLabels: false },
  });
  // randomUUID needs a secure context; a phone paired over plain HTTP still has getRandomValues.
  const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const { svg } = await mermaid.render(`diagram-${id}`, source);
  if (!output.isConnected) return;
  const host = output.querySelector('.visual-canvas') || output;
  mountSvgMarkup(host, svg);
  output.svgMarkup = svg;
  attachVisualControls(output, 'Diagram');
  if (fail) fail.open = false;
}

const svgSheets = new Map();

// The app CSP (style-src 'self') blocks the <style> element and style="" attributes Mermaid
// embeds in its SVG, leaving every shape filled black. CSSOM writes are allowed, so move the
// embedded CSS into a constructed stylesheet and inline styles onto element.style.
export function mountSvgMarkup(host, markup) {
  const parsed = new DOMParser().parseFromString(`<body>${markup}</body>`, 'text/html');
  const source = parsed.body.querySelector('svg');
  if (!source) { host.textContent = 'Unable to display visual'; return null; }
  const css = [...source.querySelectorAll('style')].map(style => { const text = style.textContent; style.remove(); return text; }).join('\n');
  const inlineStyles = [];
  for (const el of [source, ...source.querySelectorAll('[style]')]) {
    if (!el.hasAttribute('style')) continue;
    inlineStyles.push([el, el.getAttribute('style')]);
    el.removeAttribute('style');
  }
  const svg = document.importNode(source, true);
  const imported = [svg, ...svg.querySelectorAll('*')];
  const originals = [source, ...source.querySelectorAll('*')];
  for (const [el, cssText] of inlineStyles) {
    const match = imported[originals.indexOf(el)];
    if (match) match.style.cssText = cssText;
  }
  host.replaceChildren(svg);
  if (css && svg.id && typeof CSSStyleSheet !== 'undefined' && 'adoptedStyleSheets' in document) {
    for (const [id, sheet] of svgSheets) {
      if (id !== svg.id && !document.getElementById(id)) { svgSheets.delete(id); document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet); }
    }
    let sheet = svgSheets.get(svg.id);
    if (!sheet) {
      sheet = new CSSStyleSheet();
      svgSheets.set(svg.id, sheet);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    try { sheet.replaceSync(css); } catch {}
  }
  return svg;
}

function installThemeObserver() {
  if (themeObserverInstalled || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  themeObserverInstalled = true;
  let lastTheme = currentThemeName();
  const observer = new MutationObserver(() => {
    const nextTheme = currentThemeName();
    if (nextTheme === lastTheme) return;
    lastTheme = nextTheme;
    for (const entry of [...mermaidTargets]) {
      if (!entry.output.isConnected) { mermaidTargets.delete(entry); continue; }
      void renderMermaidInto(entry.output, entry.source, entry.details).catch(() => {});
    }
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

export function parseChart(source) {
  const data = JSON.parse(source);
  if (!data || !['bar', 'line'].includes(data.type) || !Array.isArray(data.labels) || !data.labels.length || data.labels.length > 100 || !data.labels.every(label => typeof label === 'string' && label.length <= 200)) {
    throw new Error('Use {"type":"bar" or "line","labels":["A","B"],"values":[1,2]} (up to 100 points).');
  }
  const title = data.title === undefined ? '' : typeof data.title === 'string' && data.title.length <= 200 ? data.title.trim() : (() => { throw new Error('Chart title must be a short string.'); })();
  const yLabel = data.yLabel === undefined ? '' : typeof data.yLabel === 'string' && data.yLabel.length <= 80 ? data.yLabel.trim() : (() => { throw new Error('yLabel must be a short string.'); })();
  const validValues = values => Array.isArray(values) && values.length === data.labels.length && values.every(value => typeof value === 'number' && Number.isFinite(value));

  if (Array.isArray(data.series)) {
    if (!data.series.length || data.series.length > 6) throw new Error('Supply 1–6 chart series.');
    const series = data.series.map((item, index) => {
      if (!item || typeof item !== 'object' || !validValues(item.values)) throw new Error('Each series needs values matching labels.');
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 60) : `Series ${index + 1}`;
      return { name, values: item.values };
    });
    return { type: data.type, labels: data.labels, series, title, yLabel };
  }
  if (!validValues(data.values)) {
    throw new Error('Use {"type":"bar" or "line","labels":["A","B"],"values":[1,2]} (up to 100 points).');
  }
  return {
    type: data.type,
    labels: data.labels,
    values: data.values,
    series: [{ name: data.seriesName || yLabel || 'Value', values: data.values }],
    title,
    yLabel,
  };
}

const STATS_USAGE = 'Use {"items":[{"label":"Revenue","value":"$4.2M","delta":"+12%"}]} (1–8 items).';
const TRENDS = ['up', 'down', 'flat'];

// A row of headline figures: label, value, and an optional change with its direction.
export function parseStats(source) {
  const data = JSON.parse(source);
  const items = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(items) || !items.length || items.length > 8) throw new Error(STATS_USAGE);
  const text = (value, max, name) => {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value !== 'string' || value.trim().length > max) throw new Error(`${name} must be a string of up to ${max} characters.`);
    return value.trim();
  };
  const title = Array.isArray(data) ? '' : text(data.title, 200, 'Stats title');
  return {
    title,
    items: items.map(item => {
      if (!item || typeof item !== 'object') throw new Error(STATS_USAGE);
      const label = text(item.label, 60, 'label');
      const value = text(item.value, 40, 'value');
      if (!label || !value) throw new Error(STATS_USAGE);
      const delta = text(item.delta, 40, 'delta');
      const note = text(item.note, 120, 'note');
      if (item.trend !== undefined && !TRENDS.includes(item.trend)) throw new Error('trend must be "up", "down" or "flat".');
      // Without an explicit trend, the sign of the change decides the colour.
      const trend = item.trend || (/^\s*[+▲↑]/.test(delta) ? 'up' : /^\s*[-−–▼↓]/.test(delta) ? 'down' : delta ? 'flat' : '');
      return { label, value, delta, note, trend };
    }),
  };
}

function statsElement(data) {
  const root = document.createElement('div');
  root.className = 'stats-visual';
  if (data.title) {
    const heading = document.createElement('div'); heading.className = 'stats-title'; heading.textContent = data.title;
    root.append(heading);
  }
  const grid = document.createElement('div'); grid.className = 'stats-grid';
  for (const item of data.items) {
    const tile = document.createElement('div'); tile.className = 'stat-tile';
    const label = document.createElement('div'); label.className = 'stat-label'; label.textContent = item.label;
    const value = document.createElement('div'); value.className = 'stat-value'; value.textContent = item.value;
    tile.append(label, value);
    if (item.delta) {
      const delta = document.createElement('div'); delta.className = `stat-delta${item.trend ? ` trend-${item.trend}` : ''}`; delta.textContent = item.delta;
      tile.append(delta);
    }
    if (item.note) {
      const note = document.createElement('div'); note.className = 'stat-note'; note.textContent = item.note;
      tile.append(note);
    }
    grid.append(tile);
  }
  root.append(grid);
  return root;
}

function chartSvg(data) {
  const ns = 'http://www.w3.org/2000/svg';
  const make = (name, attrs, text) => {
    const node = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const seriesList = data.series?.length ? data.series : [{ name: 'Value', values: data.values || [] }];
  const hasTitle = Boolean(data.title);
  const hasLegend = seriesList.length > 1;
  const topPad = (hasTitle ? 32 : 16) + (hasLegend ? 20 : 0);
  const bottomPad = 42;
  const height = 270 + (hasTitle ? 16 : 0) + (hasLegend ? 16 : 0);
  const plotBottom = height - bottomPad;
  const plotHeight = plotBottom - topPad;
  const leftPad = 60;
  const rightPad = 622;
  const plotWidth = rightPad - leftPad;

  const svg = make('svg', { viewBox: `0 0 640 ${height}`, role: 'img', 'aria-label': data.title || `${data.type} chart` });
  if (hasTitle) {
    svg.append(make('text', { x: leftPad, y: 20, fill: 'currentColor', 'font-size': 14, 'font-weight': 650 }, data.title));
  }
  if (hasLegend) {
    let lx = leftPad;
    const ly = hasTitle ? 39 : 18;
    seriesList.forEach((serie, sIndex) => {
      const color = CHART_COLORS[sIndex % CHART_COLORS.length];
      svg.append(make('rect', { x: lx, y: ly - 9, width: 10, height: 10, rx: 2, fill: color }));
      svg.append(make('text', { x: lx + 15, y: ly, fill: 'currentColor', 'font-size': 11, opacity: 0.88 }, serie.name.slice(0, 22)));
      lx += Math.min(140, 28 + serie.name.slice(0, 22).length * 6.5);
    });
  }

  const allValues = seriesList.flatMap(item => item.values);
  const min = Math.min(0, ...allValues);
  const max = Math.max(0, ...allValues);
  const span = max - min || 1;
  const y = value => plotBottom - ((value - min) / span) * plotHeight;

  const gridTicks = min < 0 && max > 0 ? [min, 0, max] : [min, min + span / 2, max];
  for (const value of gridTicks) {
    const py = y(value);
    svg.append(make('line', {
      x1: leftPad - 4,
      x2: rightPad,
      y1: py,
      y2: py,
      stroke: 'currentColor',
      'stroke-opacity': value === 0 ? 0.55 : 0.14,
      ...(value !== 0 ? { 'stroke-dasharray': '3 3' } : {}),
    }));
    svg.append(make('text', { x: leftPad - 8, y: py + 4, fill: 'currentColor', 'text-anchor': 'end', 'font-size': 11, opacity: 0.72 }, Number(value.toPrecision(4))));
  }

  const groupStep = plotWidth / data.labels.length;
  if (data.type === 'line') {
    seriesList.forEach((serie, sIndex) => {
      const color = CHART_COLORS[sIndex % CHART_COLORS.length];
      const points = serie.values.map((value, index) => `${leftPad + groupStep * (index + 0.5)},${y(value)}`);
      svg.append(make('polyline', { points: points.join(' '), fill: 'none', stroke: color, 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      serie.values.forEach((value, index) => {
        const cx = leftPad + groupStep * (index + 0.5);
        const cy = y(value);
        const dot = make('circle', { cx, cy, r: 4, fill: color });
        dot.append(make('title', {}, `${hasLegend ? `${serie.name} · ` : ''}${data.labels[index]}: ${value}`));
        svg.append(dot);
      });
    });
  } else {
    const barSlot = (groupStep * 0.78) / seriesList.length;
    const groupWidth = barSlot * seriesList.length;
    seriesList.forEach((serie, sIndex) => {
      const color = CHART_COLORS[sIndex % CHART_COLORS.length];
      serie.values.forEach((value, index) => {
        const groupStart = leftPad + groupStep * (index + 0.5) - groupWidth / 2;
        const x = groupStart + sIndex * barSlot + 1;
        const width = Math.max(2, barSlot - 2);
        const mark = make('rect', {
          x,
          y: Math.min(y(0), y(value)),
          width,
          height: Math.max(1, Math.abs(y(0) - y(value))),
          rx: 2,
          fill: color,
        });
        mark.append(make('title', {}, `${hasLegend ? `${serie.name} · ` : ''}${data.labels[index]}: ${value}`));
        svg.append(mark);
      });
    });
  }

  const labelStep = Math.max(1, Math.ceil(data.labels.length / 8));
  data.labels.forEach((label, index) => {
    if (index % labelStep !== 0) return;
    const x = leftPad + groupStep * (index + 0.5);
    svg.append(make('text', { x, y: height - 16, 'text-anchor': 'middle', fill: 'currentColor', 'font-size': 11, opacity: 0.78 }, label.slice(0, 18)));
  });
  return svg;
}

function attachVisualControls(output, title = 'Visual') {
  const canvas = output.querySelector('.visual-canvas') || output;
  const svg = canvas.querySelector('svg');
  if (!svg) return;
  svg.classList.add('visual-svg');
  svg.title = 'Click to zoom and inspect';
  svg.onclick = () => {
    output.dispatchEvent(new CustomEvent('convoke-open-visual', { bubbles: true, detail: { svg: output.svgMarkup || svg.outerHTML, title } }));
  };
  if (output.querySelector('.visual-toolbar')) return;
  const toolbar = document.createElement('div');
  toolbar.className = 'visual-toolbar';

  const makeBtn = (label, handler) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'content-action visual-action';
    btn.textContent = label;
    btn.onclick = handler;
    return btn;
  };
  const zoomBtn = makeBtn('Zoom', () => {
    const current = canvas.querySelector('svg');
    if (current) output.dispatchEvent(new CustomEvent('convoke-open-visual', { bubbles: true, detail: { svg: output.svgMarkup || current.outerHTML, title } }));
  });
  const copyBtn = makeBtn('Copy SVG', async () => {
    const current = canvas.querySelector('svg');
    if (!current) return;
    try {
      await navigator.clipboard.writeText(output.svgMarkup || current.outerHTML);
      copyBtn.textContent = 'Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy SVG'; }, 1400);
    } catch {}
  });
  const downloadBtn = makeBtn('Save SVG', () => {
    const current = canvas.querySelector('svg');
    if (!current) return;
    const url = URL.createObjectURL(new Blob([output.svgMarkup || current.outerHTML], { type: 'image/svg+xml;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'visual'}.svg`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  toolbar.append(zoomBtn, copyBtn, downloadBtn);
  output.prepend(toolbar);
}

export function renderInlineVisual(block, language, source) {
  if (!['mermaid', 'chart', 'stats'].includes(language)) return;
  const output = document.createElement('div'); output.className = 'inline-visual';
  const canvas = document.createElement('div'); canvas.className = 'visual-canvas'; canvas.textContent = 'Rendering…';
  output.append(canvas);
  const details = document.createElement('details'); const summary = document.createElement('summary'); summary.textContent = 'View source';
  block.replaceWith(output, details); details.append(summary, block);
  const fail = error => { canvas.textContent = `Unable to render ${language}: ${error.message || 'invalid source'}`; details.open = true; };
  if (language === 'stats') {
    try {
      output.classList.add('inline-stats');
      canvas.replaceChildren(statsElement(parseStats(source)));
    } catch (error) { fail(error); }
    return;
  }
  if (language === 'chart') {
    try {
      const data = parseChart(source);
      canvas.replaceChildren(chartSvg(data));
      attachVisualControls(output, data.title || 'Chart');
    } catch (error) { fail(error); }
    return;
  }
  installThemeObserver();
  mermaidTargets.add({ output, source, details });
  // Render only after the message is attached: Mermaid measures SVG text in the document.
  requestAnimationFrame(async () => {
    if (!output.isConnected) return;
    try { await renderMermaidInto(output, source, details); }
    catch (error) { fail(error); }
  });
}
