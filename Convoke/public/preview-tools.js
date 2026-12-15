// Scripts Convoke runs inside the live project preview (the user's own dev server page), and the text it
// builds from their results. The page is untrusted: results are treated as data and size-limited.

const PAGE_HELPERS = String.raw`
  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
  const cssPath = el => {
    if (!(el instanceof Element)) return '';
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && document.querySelectorAll('#' + el.id).length === 1) return '#' + el.id;
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) { parts.unshift(part + '#' + node.id); break; }
      const testId = node.getAttribute('data-testid');
      if (testId && testId.length < 60) { parts.unshift(part + '[data-testid="' + testId.replace(/"/g, '') + '"]'); break; }
      const siblings = node.parentElement ? [...node.parentElement.children].filter(item => item.tagName === node.tagName) : [];
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      parts.unshift(part);
    }
    return parts.join(' > ');
  };
  const label = el => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ? el.getAttribute('name') : el.innerText)).slice(0, 80);
`;

const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[contenteditable=""],[contenteditable="true"]';
const TEXT = 'h1,h2,h3,h4,h5,h6,p,li,td,th,label,dt,dd,figcaption,blockquote,pre,img[alt]';

// Visible text and interactive elements in document order. Interactive elements get refs that the
// agent's click and type tools use; refs are replaced on every snapshot.
export const SNAPSHOT_SCRIPT = `(() => {${PAGE_HELPERS}
  const interactive = ${JSON.stringify(INTERACTIVE)};
  const textual = ${JSON.stringify(TEXT)};
  for (const el of document.querySelectorAll('[data-convoke-ref]')) el.removeAttribute('data-convoke-ref');
  const shown = el => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0; };
  const lines = []; let size = 0; let count = 0; let full = false; const max = 15000;
  const push = line => { if (size + line.length > max) { full = true; return false; } lines.push(line); size += line.length + 1; return true; };
  for (const el of document.body ? document.body.querySelectorAll(interactive + ',' + textual) : []) {
    if (!shown(el)) continue;
    if (el.matches(interactive)) {
      if (count >= 400) { full = true; continue; }
      const ref = 'e' + (++count);
      el.setAttribute('data-convoke-ref', ref);
      const role = el.getAttribute('role') || (el.tagName === 'A' ? 'link' : el.tagName === 'INPUT' ? (el.type || 'text') + ' field' : el.tagName === 'TEXTAREA' ? 'text area' : el.tagName.toLowerCase());
      const name = label(el);
      let line = '[' + ref + '] ' + role + (name ? ' "' + name + '"' : '');
      if (el.type === 'checkbox' || el.type === 'radio') line += el.checked ? ' (checked)' : ' (not checked)';
      else if ('value' in el && el.tagName !== 'BUTTON' && el.type !== 'password' && el.value) line += ' value="' + clean(el.value).slice(0, 80) + '"';
      if (el.disabled) line += ' (disabled)';
      if (!push(line)) break;
    } else {
      if (el.closest(interactive) || (el.parentElement && el.parentElement.closest(textual))) continue;
      const text = el.tagName === 'IMG' ? 'image "' + clean(el.alt).slice(0, 80) + '"' : clean(el.innerText).slice(0, 300);
      if (!text) continue;
      const heading = /^H[1-6]$/.test(el.tagName) ? '#'.repeat(Number(el.tagName[1])) + ' ' : '';
      if (!push(heading + text)) break;
    }
  }
  return { url: location.href, title: clean(document.title).slice(0, 200), text: lines.join('\\n'), truncated: full };
})()`;

export const isRef = ref => /^e\d{1,5}$/.test(String(ref || ''));

// The middle of an element, scrolled into view, in the preview's own viewport coordinates.
export function targetScript(ref) {
  if (!isRef(ref)) throw new Error('Give a ref from the latest snapshot.');
  return `(() => { const el = document.querySelector('[data-convoke-ref="${ref}"]'); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), disabled: Boolean(el.disabled) }; })()`;
}

export function focusScript(ref, clear) {
  if (!isRef(ref)) throw new Error('Give a ref from the latest snapshot.');
  return `(() => { const el = document.querySelector('[data-convoke-ref="${ref}"]'); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); ${clear ? "if (typeof el.select === 'function') el.select(); else if (el.isContentEditable) document.execCommand('selectAll');" : ''} return document.activeElement === el || el.contains(document.activeElement); })()`;
}

// Highlights the element under the pointer until the user clicks one (or presses Escape).
export const PICKER_SCRIPT = `new Promise(resolve => {${PAGE_HELPERS}
  if (window.__convokePick) window.__convokePick(null);
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #4f7cff;background:rgba(79,124,255,.14);border-radius:3px;transition:all 60ms ease-out;left:0;top:0;width:0;height:0';
  const tip = document.createElement('div');
  tip.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;font:12px/1.4 system-ui,sans-serif;background:#1d2433;color:#fff;padding:3px 7px;border-radius:4px;left:8px;top:8px;max-width:60vw;overflow:hidden;white-space:nowrap;text-overflow:ellipsis';
  tip.textContent = 'Click an element to comment on it · Esc to cancel';
  document.documentElement.append(box, tip);
  let target = null;
  const block = event => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); };
  const move = event => {
    const el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || el === box || el === tip) return;
    target = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    tip.textContent = el.tagName.toLowerCase() + (label(el) ? ' · ' + label(el) : '');
  };
  const finish = result => {
    removeEventListener('mousemove', move, true);
    for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick']) removeEventListener(type, swallow, true);
    removeEventListener('keydown', key, true);
    box.remove(); tip.remove();
    delete window.__convokePick;
    resolve(result);
  };
  const swallow = event => {
    block(event);
    if (event.type !== 'click' || !target) return;
    const r = target.getBoundingClientRect();
    const html = target.outerHTML.replace(/\\s+/g, ' ').slice(0, 600);
    finish({ selector: cssPath(target), tag: target.tagName.toLowerCase(), name: label(target), text: clean(target.innerText).slice(0, 400), html,
      rect: { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(r.width, innerWidth), height: Math.min(r.height, innerHeight) },
      viewport: { width: innerWidth, height: innerHeight }, url: location.href, title: clean(document.title).slice(0, 200) });
  };
  const key = event => { if (event.key === 'Escape') { block(event); finish(null); } };
  addEventListener('mousemove', move, true);
  for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick']) addEventListener(type, swallow, true);
  addEventListener('keydown', key, true);
  window.__convokePick = finish;
})`;
export const CANCEL_PICK_SCRIPT = 'window.__convokePick && window.__convokePick(null)';

// Records what the user does in the page. Events live in sessionStorage so they survive reloads and
// same-origin navigations; Convoke drains them while recording. Typed passwords are never kept.
const REPRO_KEY = '__convokeRepro';
export const RECORDER_SCRIPT = `(() => {${PAGE_HELPERS}
  if (window.__convokeRecorder) return true;
  const save = event => {
    try {
      const list = JSON.parse(sessionStorage.getItem('${REPRO_KEY}') || '[]');
      if (list.length < 300) list.push({ ...event, at: Date.now() });
      sessionStorage.setItem('${REPRO_KEY}', JSON.stringify(list));
    } catch {}
  };
  const describe = el => ({ selector: cssPath(el), tag: el.tagName.toLowerCase(), name: label(el) });
  const handlers = {
    click: event => { const el = event.target instanceof Element ? event.target.closest(${JSON.stringify(INTERACTIVE)}) || event.target : null; if (el) save({ type: 'click', ...describe(el) }); },
    change: event => { const el = event.target; if (!(el instanceof Element)) return; const secret = el.type === 'password'; save({ type: 'input', ...describe(el), value: secret ? '••••' : el.type === 'checkbox' || el.type === 'radio' ? (el.checked ? 'checked' : 'unchecked') : clean(el.value).slice(0, 200) }); },
    keydown: event => { if (['Enter', 'Escape', 'Tab'].includes(event.key) && event.target instanceof Element) save({ type: 'key', key: event.key, ...describe(event.target) }); },
    submit: event => { if (event.target instanceof Element) save({ type: 'submit', ...describe(event.target) }); },
    error: event => save({ type: 'error', message: clean(event.message || (event.error && event.error.message) || 'Error').slice(0, 400), source: String(event.filename || '').slice(0, 300), line: event.lineno || 0 }),
    unhandledrejection: event => save({ type: 'error', message: 'Unhandled rejection: ' + clean(event.reason && (event.reason.message || event.reason)).slice(0, 400) }),
  };
  for (const [type, handler] of Object.entries(handlers)) addEventListener(type, handler, true);
  window.__convokeRecorder = { stop() { for (const [type, handler] of Object.entries(handlers)) removeEventListener(type, handler, true); delete window.__convokeRecorder; } };
  return true;
})()`;
export const DRAIN_SCRIPT = `(() => { try { const list = JSON.parse(sessionStorage.getItem('${REPRO_KEY}') || '[]'); sessionStorage.removeItem('${REPRO_KEY}'); return Array.isArray(list) ? list.slice(0, 300) : []; } catch { return []; } })()`;
export const STOP_RECORDER_SCRIPT = `(() => { if (window.__convokeRecorder) window.__convokeRecorder.stop(); return true; })()`;

// Electron reports console levels as names (newer) or numbers 0–3 (older).
export function consoleLevel(level) {
  if (typeof level === 'string') return level === 'warning' ? 'warning' : level === 'error' ? 'error' : level === 'debug' ? 'debug' : 'info';
  return ['debug', 'info', 'warning', 'error'][level] || 'info';
}

const quote = text => `"${String(text).replace(/\s+/g, ' ').slice(0, 120)}"`;
const target = event => event.name ? `${event.tag || 'element'} ${quote(event.name)}${event.selector ? ` (${event.selector})` : ''}` : event.selector || event.tag || 'the page';
const relative = (href, origin) => {
  const url = URL.parse(href);
  return url && url.origin === origin ? (url.pathname + url.search + url.hash) || '/' : String(href);
};

export function formatElementComment(info, note) {
  const lines = [`Comment on an element in the live preview (${info.url})`, `Element: ${target(info)}`];
  if (info.text && info.text !== info.name) lines.push(`Text: ${quote(info.text)}`);
  if (info.html) lines.push(`HTML: ${info.html.slice(0, 400)}`);
  lines.push('', String(note || '').trim().slice(0, 4000));
  return lines.join('\n').trim();
}

export function formatRepro({ startUrl, events = [], consoleEntries = [] }) {
  const origin = URL.parse(startUrl)?.origin || '';
  const steps = [`Opened ${startUrl}`];
  for (const event of events) {
    if (event.type === 'navigate') {
      const path = relative(event.url, origin);
      if (steps.at(-1) !== `Went to ${path}`) steps.push(`Went to ${path}`);
    } else if (event.type === 'click') steps.push(`Clicked ${target(event)}`);
    else if (event.type === 'input') steps.push(`Set ${target(event)} to ${quote(event.value ?? '')}`);
    else if (event.type === 'key') steps.push(`Pressed ${event.key}${event.name || event.selector ? ` in ${target(event)}` : ''}`);
    else if (event.type === 'submit') steps.push(`Submitted ${target(event)}`);
  }
  const errors = [
    ...events.filter(event => event.type === 'error').map(event => `${event.message}${event.source ? ` (${relative(event.source, origin)}${event.line ? `:${event.line}` : ''})` : ''}`),
    ...consoleEntries.filter(entry => ['error', 'warning'].includes(entry.level)).map(entry => `${entry.level === 'warning' ? 'Warning: ' : ''}${entry.message}${entry.source ? ` (${relative(entry.source, origin)}${entry.line ? `:${entry.line}` : ''})` : ''}`),
  ];
  const unique = [...new Set(errors.map(text => text.replace(/\s+/g, ' ').slice(0, 400)))].slice(0, 20);
  return [
    `Repro recorded in the live preview (${startUrl})`,
    'Steps:',
    ...steps.slice(0, 80).map((step, index) => `${index + 1}. ${step}`),
    ...(steps.length > 80 ? [`…and ${steps.length - 80} more steps`] : []),
    ...(unique.length ? ['', 'Console errors:', ...unique.map(text => `- ${text}`)] : ['', 'No console errors.']),
  ].join('\n');
}

export function formatSnapshot(result) {
  if (!result || typeof result !== 'object') return 'The page did not answer.';
  return [`URL: ${result.url}`, `Title: ${result.title || '(none)'}`, '', result.text || '(The page shows no text.)', ...(result.truncated ? ['', '(Snapshot shortened.)'] : [])].join('\n');
}

export function formatConsole(entries, errorsOnly) {
  const list = entries.filter(entry => !errorsOnly || ['error', 'warning'].includes(entry.level)).slice(-80);
  if (!list.length) return errorsOnly ? 'No console errors or warnings.' : 'No console messages.';
  return list.map(entry => `[${entry.level}] ${entry.message}${entry.source ? ` (${entry.source}${entry.line ? `:${entry.line}` : ''})` : ''}`).join('\n').slice(0, 20000);
}

// Navigation stays on the preview's origin; relative paths resolve against the current page.
export function previewTarget(input, current) {
  const base = URL.parse(current);
  const url = base && URL.parse(String(input || ''), base.href);
  if (!url || url.origin !== base.origin) throw new Error(`Only pages on ${base?.origin || 'the dev server'} can be opened in the preview.`);
  return url.href;
}

export const KEY_CODES = Object.freeze({ Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Space: 'Space' });
