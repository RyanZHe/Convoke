import { foldContent } from './message-features.js';
import { renderInlineVisual } from './inline-visuals.js';
// Interactive extras for rendered Markdown: highlighted code blocks with copy, wrap and preview,
// and tables that sort, copy and download. Pure helpers are exported for tests.
let hljs = null;
// The highlighter is loaded lazily so tests and early renders never wait for it.
const highlighterReady = import('./vendor/highlight.js').then(module => { hljs = module.default; }).catch(() => {});
export const whenHighlighterReady = () => highlighterReady;

const MAX_HIGHLIGHT_LENGTH = 100_000;
// View choices (wrapping, sort order) survive the thread re-rendering while replies stream.
const viewState = new Map();
const view = key => { if (!viewState.has(key)) viewState.set(key, {}); return viewState.get(key); };

// Accepts a fence language ("Python") or a class list ("hljs language-python").
export function codeLanguage(value = '') {
  const text = String(value ?? '').trim();
  const match = /language-/i.test(text) ? text.match(/(?:^|\s)language-([\w#+.-]+)/i) : text.match(/^([\w#+.-]+)$/);
  return match ? match[1].toLowerCase() : '';
}

// JSX in a JavaScript or TypeScript block that uses React.
const REACT_USE = /\bfrom\s+['"]react['"]|\brequire\(\s*['"]react['"]\s*\)|\bReact\.|\buse(?:State|Effect|Ref|Memo|Reducer)\s*\(/;
const JSX_TAG = /(?:return|=>|=|\()\s*<(?:[A-Za-z][\w.]*|>)[\s/>]/;

// Which code blocks open in the preview panel: full HTML documents or fragments, SVG images, and React components.
export function artifactKind(language, code) {
  const text = String(code ?? '').trimStart();
  if (['jsx', 'tsx'].includes(language)) return 'react';
  if (['js', 'javascript', 'ts', 'typescript', 'react'].includes(language) && REACT_USE.test(text) && JSX_TAG.test(text)) return 'react';
  if (['html', 'htm', 'xhtml'].includes(language)) return 'html';
  if (language === 'svg' || (['xml', ''].includes(language) && /^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text))) return 'svg';
  if (!language && /^<!doctype html/i.test(text)) return 'html';
  return null;
}

// The document the preview frame renders. SVG is centred on a plain page.
export function artifactDocument(kind, code) {
  if (kind === 'svg') return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{display:grid;place-items:center;background:#fff}svg{max-width:100%;max-height:100vh;height:auto}</style></head><body>${code}</body></html>`;
  return String(code);
}

export function parseNumber(text) {
  let value = String(text ?? '').trim().replace(/−/g, '-').replace(/[\s,]/g, '');
  let negative = false;
  const wrapped = value.match(/^\((.*)\)$/);
  if (wrapped) { negative = true; value = wrapped[1]; }
  value = value.replace(/^([-+]?)[$€£¥₹]/, '$1').replace(/%$/, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? (negative ? -number : number) : null;
}

export function numericColumn(values) {
  const filled = values.map(value => String(value ?? '').trim()).filter(value => value && !['-', '—', '–', 'n/a', 'N/A'].includes(value));
  return filled.length > 0 && filled.every(value => parseNumber(value) !== null);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function compareCells(a, b, numeric) {
  if (numeric) {
    const [x, y] = [parseNumber(a), parseNumber(b)];
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1; // blanks last
    return x - y;
  }
  return collator.compare(String(a ?? '').trim(), String(b ?? '').trim());
}

// Stable sort of body rows; direction 'asc' | 'desc' | anything else keeps the original order.
export function sortRows(rows, column, direction, numeric) {
  const indexed = rows.map((row, index) => ({ row, index }));
  if (direction !== 'asc' && direction !== 'desc') return rows.slice();
  const sign = direction === 'asc' ? 1 : -1;
  indexed.sort((a, b) => sign * compareCells(a.row[column], b.row[column], numeric) || a.index - b.index);
  return indexed.map(item => item.row);
}

export function rowsToCsv(rows) {
  return rows.map(row => row.map(cell => {
    const text = String(cell ?? '');
    return /[",\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(',')).join('\r\n');
}
export function rowsToTsv(rows) {
  return rows.map(row => row.map(cell => String(cell ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
}
const escapeHtml = text => String(text ?? '').replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
export function rowsToHtml(rows) {
  const [head = [], ...body] = rows;
  return `<table><thead><tr>${head.map(cell => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead><tbody>${body.map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export async function copyText(text, html) {
  try {
    if (html && globalThis.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
    } else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older shells without async clipboard access.
    const area = document.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.append(area); area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}

export function downloadText(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const ICONS = {
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  wrap: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4"/><path d="m16 16-2 2 2 2"/><path d="M3 18h7"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/></svg>',
  previous: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  branch: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9a6 6 0 0 1-6 6H6"/></svg>',
  expand: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z"/></svg>',
  reply: '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>',
  react: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>',
  quote: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/></svg>',
  continue: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
  zoom: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>',
  todo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>',
};
// Pass { iconOnly: true } for compact toolbars; the label stays available as tooltip and accessible name.
export function iconButton(icon, label, className = '', { iconOnly = false } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `content-action ${iconOnly ? 'icon-only ' : ''}${className}`.trim();
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = ICONS[icon];
  if (iconOnly) return button;
  const text = document.createElement('span');
  text.textContent = label;
  button.append(text);
  return button;
}
// Confirms a copy on the button itself, then restores it.
export function flashCopied(button, ok = true) {
  const label = button.querySelector('span');
  const original = button.dataset.label || (button.dataset.label = label?.textContent || '');
  const icon = button.querySelector('svg');
  if (icon) icon.outerHTML = ok ? ICONS.check : ICONS.copy;
  if (label) label.textContent = ok ? 'Copied' : 'Copy failed';
  clearTimeout(button.copyTimer);
  button.copyTimer = setTimeout(() => {
    const current = button.querySelector('svg');
    if (current) current.outerHTML = ICONS.copy;
    if (label) label.textContent = original;
  }, 1600);
}

const LANGUAGE_NAMES = { js: 'JavaScript', ts: 'TypeScript', py: 'Python', sh: 'Shell', bash: 'Bash', zsh: 'Shell', ps1: 'PowerShell', powershell: 'PowerShell', md: 'Markdown', yml: 'YAML', html: 'HTML', svg: 'SVG', json: 'JSON', css: 'CSS', sql: 'SQL', jsx: 'JSX', tsx: 'TSX', cs: 'C#', cpp: 'C++', text: 'Text', plaintext: 'Text' };
const languageName = language => LANGUAGE_NAMES[language] || hljs?.getLanguage(language)?.name || language || 'Text';
const DOWNLOAD_EXTENSIONS = { javascript: 'js', typescript: 'ts', python: 'py', shell: 'sh', bash: 'sh', powershell: 'ps1', markdown: 'md', yaml: 'yml', plaintext: 'txt', text: 'txt', csharp: 'cs', 'c++': 'cpp', rust: 'rs', ruby: 'rb', golang: 'go', kotlin: 'kt' };

function highlight(code, language) {
  const text = code.textContent;
  if (!hljs || !language || text.length > MAX_HIGHLIGHT_LENGTH || !hljs.getLanguage(language)) return;
  try {
    // highlight.js escapes the source; its output holds only text and span elements.
    code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
    code.classList.add('hljs');
  } catch {}
}

function enhanceCode(pre, key, onPreview) {
  const code = pre.querySelector(':scope > code');
  if (!code) return;
  const language = codeLanguage(code.dataset.language || code.className);
  const source = code.textContent.replace(/\n$/, '');
  const state = view(key);
  highlight(code, language === 'svg' ? 'xml' : language);
  const block = document.createElement('div');
  block.className = 'code-block';
  block.classList.toggle('wrapped', Boolean(state.wrap));
  const header = document.createElement('div');
  header.className = 'code-header';
  const label = document.createElement('span');
  label.className = 'code-language';
  label.textContent = languageName(language);
  const actions = document.createElement('div');
  actions.className = 'code-actions';
  const kind = artifactKind(language, source);
  if (kind && onPreview) {
    const preview = iconButton('play', 'Preview', 'preview-action');
    preview.onclick = () => onPreview({ kind, code: source, language });
    actions.append(preview);
  }
  const wrap = iconButton('wrap', 'Wrap');
  wrap.setAttribute('aria-pressed', String(Boolean(state.wrap)));
  wrap.onclick = () => {
    state.wrap = !state.wrap;
    block.classList.toggle('wrapped', state.wrap);
    wrap.setAttribute('aria-pressed', String(state.wrap));
  };
  const copy = iconButton('copy', 'Copy');
  copy.onclick = async () => flashCopied(copy, await copyText(source));
  actions.append(wrap, copy);
  header.append(label, actions);
  pre.replaceWith(block);
  block.append(header, pre);
  foldContent(pre, key, source.split("\n").length > 24 || source.length > 3000);
  renderInlineVisual(block, language, source);
}

const cellText = cell => cell.textContent.replace(/\s+/g, ' ').trim();

function enhanceTable(table, key) {
  const headRow = table.tHead?.rows[0] || table.rows[0];
  const body = table.tBodies[0];
  if (!headRow || !body) return;
  const headers = [...headRow.cells];
  const bodyRows = [...body.rows];
  const columns = headers.map((_, column) => bodyRows.map(row => cellText(row.cells[column] || document.createElement('td'))));
  const numeric = columns.map(numericColumn);
  for (const row of [headRow, ...bodyRows]) {
    [...row.cells].forEach((cell, column) => { if (numeric[column]) cell.classList.add('numeric'); });
  }
  const state = view(key);
  const original = bodyRows.slice();
  const apply = () => {
    const { column, direction } = state.sort || {};
    const rowsByCells = new Map(original.map(row => [[...row.cells].map(cellText), row]));
    const ordered = sortRows([...rowsByCells.keys()], column, direction, numeric[column]);
    body.replaceChildren(...ordered.map(cells => rowsByCells.get(cells)));
    headers.forEach((cell, index) => cell.setAttribute('aria-sort', index === column && direction ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'));
  };
  headers.forEach((cell, column) => {
    if (cell.querySelector('a, button, input')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'table-sort';
    button.title = 'Sort by this column';
    button.append(...cell.childNodes);
    const indicator = document.createElement('span');
    indicator.className = 'sort-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    button.append(indicator);
    cell.append(button);
    button.onclick = () => {
      const current = state.sort?.column === column ? state.sort.direction : null;
      const next = current === null ? 'asc' : current === 'asc' ? 'desc' : null;
      state.sort = next ? { column, direction: next } : undefined;
      apply();
    };
  });
  apply();
  const rows = () => [headers.map(cellText), ...[...body.rows].map(row => [...row.cells].map(cellText))];
  const block = document.createElement('div');
  block.className = 'table-block';
  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';
  const toolbar = document.createElement('div');
  toolbar.className = 'table-toolbar';
  const copy = iconButton('copy', 'Copy');
  copy.title = 'Copy table (pastes into spreadsheets and documents)';
  copy.onclick = async () => flashCopied(copy, await copyText(rowsToTsv(rows()), rowsToHtml(rows())));
  const csv = iconButton('download', 'CSV');
  csv.title = 'Download as CSV';
  csv.onclick = () => downloadText('table.csv', `﻿${rowsToCsv(rows())}`, 'text/csv');
  toolbar.append(copy, csv);
  table.replaceWith(block);
  scroll.append(table);
  block.append(scroll, toolbar);
}

// Adds code and table controls to rendered Markdown. `key` identifies the message so view choices persist.
export function enhanceRichContent(root, { key = '', onPreview } = {}) {
  root.querySelectorAll('pre').forEach((pre, index) => enhanceCode(pre, `${key}:code:${index}`, onPreview));
  root.querySelectorAll('table').forEach((table, index) => enhanceTable(table, `${key}:table:${index}`));
  return root;
}
