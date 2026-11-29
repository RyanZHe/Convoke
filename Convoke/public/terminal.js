// One terminal session, rendered in a same-origin frame of the app's terminal drawer.
// The frame exists because xterm.js needs inline styles, which the app page's CSP blocks.
import { Terminal } from '/vendor/xterm.js';
import { FitAddon } from '/vendor/xterm-fit.js';

const id = new URLSearchParams(location.search).get('id') || '';
const host = window.parent !== window ? window.parent : null;
const tell = (type, extra = {}) => host?.postMessage({ convokeTerminal: true, id, type, ...extra }, location.origin);

const DARK = { black: '#2a2926', red: '#f07a6a', green: '#8fc77c', yellow: '#e5c07b', blue: '#7aa7f0', magenta: '#c792ea', cyan: '#6ec3d4', white: '#d9d5cc', brightBlack: '#7d786d', brightRed: '#ff9a8a', brightGreen: '#a9dc95', brightYellow: '#f2d38f', brightBlue: '#9cc1ff', brightMagenta: '#ddb0ff', brightCyan: '#8fdbe9', brightWhite: '#f6f3ec' };
const LIGHT = { black: '#2b2925', red: '#c4392b', green: '#3c7d2b', yellow: '#946a00', blue: '#2a5fc4', magenta: '#8a3fb5', cyan: '#1a7f8c', white: '#8a857a', brightBlack: '#6b665c', brightRed: '#d9503f', brightGreen: '#4d9638', brightYellow: '#a87b00', brightBlue: '#3b72dc', brightMagenta: '#a052cc', brightCyan: '#22909f', brightWhite: '#4a463f' };

function appTheme() {
  const doc = host?.document?.documentElement;
  if (!doc) return { background: '#1b1a18', foreground: '#ece9e2', palette: DARK, font: 'monospace' };
  const css = host.getComputedStyle(doc);
  const read = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const light = doc.dataset.theme === 'light';
  const accent = read('--theme-accent-solid', '#c45f3d');
  const panel = window.frameElement?.parentElement;
  return {
    light,
    background: (panel && host.getComputedStyle(panel).backgroundColor) || read('--theme-canvas', light ? '#faf8f5' : '#1b1a18'),
    foreground: read('--theme-text', light ? '#1f1d1a' : '#ece9e2'),
    accent,
    selection: /^#[\da-f]{6}$/i.test(accent) ? `${accent}55` : 'rgba(196, 95, 61, .33)',
    palette: light ? LIGHT : DARK,
    font: read('--font-mono', 'monospace'),
  };
}
function themeOptions() {
  const theme = appTheme();
  return { background: theme.background, foreground: theme.foreground, cursor: theme.accent || theme.foreground, cursorAccent: theme.background, selectionBackground: theme.selection, ...theme.palette };
}

const terminal = new Terminal({
  fontFamily: appTheme().font,
  fontSize: 12.5,
  lineHeight: 1.2,
  cursorBlink: true,
  scrollback: 5000,
  allowProposedApi: false,
  macOptionIsMeta: true,
  theme: themeOptions(),
});
const fit = new FitAddon();
terminal.loadAddon(fit);
terminal.open(document.getElementById('term'));

// Keep the colours in step with the app's light/dark switch.
if (host?.document) {
  new MutationObserver(() => { terminal.options.theme = themeOptions(); }).observe(host.document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

// Input is sent in order; keystrokes typed during a request ride along with the next one.
let pending = '';
let sending = Promise.resolve();
function flush() {
  if (!pending) return;
  const data = pending; pending = '';
  sending = sending.then(() => fetch(`/api/terminals/${id}/input`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) })).catch(() => {});
}
terminal.onData(data => { pending += data; queueMicrotask(flush); });

let lastSize = '';
function sendSize() {
  const size = `${terminal.cols}x${terminal.rows}`;
  if (size === lastSize) return;
  lastSize = size;
  fetch(`/api/terminals/${id}/resize`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cols: terminal.cols, rows: terminal.rows }) }).catch(() => {});
}
let fitFrame = 0;
function refit() {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => {
    if (!document.body.clientWidth || !document.body.clientHeight) return;
    try { fit.fit(); } catch { return; }
    sendSize();
  });
}
new ResizeObserver(refit).observe(document.body);

terminal.attachCustomKeyEventHandler(event => {
  if (event.type !== 'keydown') return true;
  const mod = event.ctrlKey || event.metaKey;
  // Ctrl/⌘+J hides the drawer, as it does from the rest of the app.
  if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'j') { event.preventDefault(); tell('toggle'); return false; }
  // Copy a selection with Ctrl+C (or Ctrl+Shift+C); without a selection Ctrl+C interrupts.
  if (mod && event.key.toLowerCase() === 'c' && terminal.hasSelection() && (event.shiftKey || !event.altKey)) {
    navigator.clipboard?.writeText(terminal.getSelection()).catch(() => {});
    terminal.clearSelection();
    return false;
  }
  if (mod && event.shiftKey && event.key.toLowerCase() === 'v') {
    navigator.clipboard?.readText().then(text => text && terminal.paste(text)).catch(() => {});
    return false;
  }
  return true;
});

window.addEventListener('message', event => {
  if (event.source !== host || event.origin !== location.origin || !event.data?.convokeTerminal) return;
  if (event.data.type === 'focus') terminal.focus();
  if (event.data.type === 'fit') refit();
  if (event.data.type === 'theme') terminal.options.theme = themeOptions();
});
terminal.textarea?.addEventListener('focus', () => tell('focused'));

// The server replays recent output when the stream (re)connects, so the screen starts clean each time.
const stream = new EventSource(`/api/terminals/${id}/stream`);
stream.addEventListener('open', () => { terminal.reset(); lastSize = ''; refit(); });
stream.addEventListener('output', event => { terminal.write(JSON.parse(event.data).data); });
stream.addEventListener('exit', event => {
  const { exitCode } = JSON.parse(event.data);
  terminal.write(`\r\n\x1b[2m[Process exited${exitCode == null ? '' : ` with code ${exitCode}`}]\x1b[0m\r\n`);
  tell('exit', { exitCode });
});
stream.addEventListener('closed', () => { stream.close(); tell('gone'); });
stream.addEventListener('error', () => { if (stream.readyState === EventSource.CLOSED) tell('gone'); });
refit();
tell('ready');
