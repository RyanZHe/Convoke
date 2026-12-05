// Builds a self-contained page that runs a React/JSX code block in the sandboxed artifact frame.
// The component is compiled here with Sucrase; React and ReactDOM are inlined from the app's
// own packages, so the preview needs no network access. Unknown packages render as placeholders.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { transform } from 'sucrase';

const require = createRequire(import.meta.url);
// The packages export only their entry points, so the browser builds are found beside package.json.
const packageFile = (name, file) => path.join(path.dirname(require.resolve(`${name}/package.json`)), file);
export const MAX_REACT_SOURCE = 200_000;
// Tailwind's Play CDN, loaded only when the person turns it on for a preview.
export const TAILWIND_CDN = 'https://cdn.tailwindcss.com/3.4.17';
const BUILT_IN = new Set(['react', 'react-dom', 'react-dom/client']);

let runtime = null;
async function reactRuntime() {
  runtime ||= Promise.all([
    readFile(packageFile('react', 'umd/react.production.min.js'), 'utf8'),
    readFile(packageFile('react-dom', 'umd/react-dom.production.min.js'), 'utf8'),
  ]).catch(error => { runtime = null; throw error; });
  return runtime;
}

// Imported module names, in order of first use.
export function importedModules(source) {
  const names = [];
  const pattern = /(?:^|[\s;])import\s+(?:[^'"`;]*?\sfrom\s*)?['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of String(source).matchAll(pattern)) {
    const name = match[1] || match[2] || match[3];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// Modules the preview does not include; they render as outlined placeholders.
export function missingModules(source) {
  return importedModules(source).filter(name => !BUILT_IN.has(name));
}

// Inline scripts end at the first "</script"; this keeps compiled code inside its tag.
const scriptSafe = code => code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

export function compileReactComponent(source, language = 'jsx') {
  const typescript = /^(?:tsx|ts|typescript)$/i.test(language);
  try {
    return transform(String(source), { transforms: ['jsx', ...(typescript ? ['typescript'] : []), 'imports'], jsxRuntime: 'classic', production: true }).code;
  } catch (error) {
    const where = error.loc ? ` (line ${error.loc.line}, column ${error.loc.column + 1})` : '';
    throw Object.assign(new Error(`The component could not be compiled${where}: ${String(error.message).replace(/\s*\(\d+:\d+\)\s*$/, '')}`), { status: 422 });
  }
}

const HOOKS = ['useState', 'useEffect', 'useLayoutEffect', 'useRef', 'useMemo', 'useCallback', 'useReducer', 'useContext', 'useId', 'useTransition', 'useDeferredValue', 'createContext', 'Fragment'];

// Runs in the frame: a small CommonJS loader, an error panel, and an error boundary around the component.
const BOOT = `(function () {
  var root = document.getElementById('root');
  function showError(error) {
    var panel = document.getElementById('convoke-error') || document.createElement('pre');
    panel.id = 'convoke-error';
    panel.textContent = String(error && (error.stack || error.message) || error).split('\\n').slice(0, 12).join('\\n');
    document.body.appendChild(panel);
  }
  window.addEventListener('error', function (event) { showError(event.error || event.message); });
  window.addEventListener('unhandledrejection', function (event) { showError(event.reason); });
  var placeholders = {};
  function placeholder(name) {
    if (placeholders[name]) return placeholders[name];
    var parts = {};
    var make = function (key) {
      if (parts[key]) return parts[key];
      var Missing = function (props) {
        props = props || {};
        return React.createElement('span', { className: props.className, 'data-convoke-placeholder': name, title: name + (key === 'default' ? '' : ' → ' + key) + ' is not included in the preview', style: Object.assign({ display: 'inline-flex', alignItems: 'center', minWidth: '1em', minHeight: '1em', outline: '1px dashed #c0841a', outlineOffset: '-1px', borderRadius: '3px' }, props.style) }, props.children);
      };
      Missing.displayName = 'Missing(' + name + (key === 'default' ? '' : '.' + key) + ')';
      return (parts[key] = Missing);
    };
    return (placeholders[name] = new Proxy({}, { get: function (_, key) { if (key === '__esModule') return true; if (typeof key !== 'string' || key === 'then') return undefined; return make(key); } }));
  }
  function load(name) {
    if (name === 'react') return React;
    if (name === 'react-dom' || name === 'react-dom/client') return ReactDOM;
    return placeholder(name);
  }
  var rendered = false;
  var createRoot = ReactDOM.createRoot;
  ReactDOM.createRoot = function () { rendered = true; return createRoot.apply(ReactDOM, arguments); };
  var legacyRender = ReactDOM.render;
  ReactDOM.render = function () { rendered = true; return legacyRender.apply(ReactDOM, arguments); };
  var Boundary = (function (Base) {
    function Boundary(props) { Base.call(this, props); this.state = { error: null }; }
    Boundary.prototype = Object.create(Base.prototype);
    Boundary.prototype.constructor = Boundary;
    Boundary.getDerivedStateFromError = function (error) { return { error: error }; };
    Boundary.prototype.componentDidCatch = function (error) { showError(error); };
    Boundary.prototype.render = function () { return this.state.error ? null : this.props.children; };
    return Boundary;
  })(React.Component);
  var module = { exports: {} };
  var entry;
  try { entry = window.__convokeComponent(load, module, module.exports); }
  catch (error) { showError(error); return; }
  if (rendered || (root && root.childNodes.length)) return;
  if (typeof entry !== 'function' && !(entry && typeof entry === 'object' && entry.$$typeof)) {
    showError('Export a component (for example "export default function App()") or define a function named App to preview it.');
    return;
  }
  createRoot(root).render(React.createElement(Boundary, null, React.createElement(entry)));
})();`;

function entryLookup() {
  return `var __convokeExports = module.exports;
if (__convokeExports && __convokeExports.default) return __convokeExports.default;
if (typeof __convokeExports === 'function') return __convokeExports;
if (typeof App !== 'undefined') return App;
var __convokeNamed = __convokeExports ? Object.keys(__convokeExports).filter(function (key) { return /^[A-Z]/.test(key) && typeof __convokeExports[key] === 'function'; }) : [];
return __convokeNamed.length ? __convokeExports[__convokeNamed[__convokeNamed.length - 1]] : undefined;`;
}

// Returns { html, missing } for the artifact frame.
export async function buildReactArtifact(source, { language = 'jsx', tailwind = false } = {}) {
  const text = String(source ?? '');
  if (!text.trim()) throw Object.assign(new Error('The code block is empty.'), { status: 422 });
  if (text.length > MAX_REACT_SOURCE) throw Object.assign(new Error('React previews are limited to 200,000 characters.'), { status: 413 });
  const compiled = compileReactComponent(text, language);
  const [react, reactDom] = await reactRuntime();
  const component = `window.__convokeComponent = function (require, module, exports) {
var React = window.React, ReactDOM = window.ReactDOM;
var ${HOOKS.map(name => `${name} = React.${name}`).join(', ')};
return (function (require, module, exports) {
${compiled}
;${entryLookup()}
})(require, module, exports);
};`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;min-height:100%}body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.45;color:#1f2328;background:#fff}#root{min-height:100vh}#convoke-error{position:fixed;left:12px;right:12px;bottom:12px;margin:0;max-height:45vh;overflow:auto;padding:12px 14px;border-radius:8px;background:#fff5f5;border:1px solid #f1a7a7;color:#8a1c1c;font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;z-index:2147483647}</style>
${tailwind ? `<script src="${TAILWIND_CDN}"></script>\n` : ''}</head><body><div id="root"></div>
<script>${scriptSafe(react)}</script>
<script>${scriptSafe(reactDom)}</script>
<script>${scriptSafe(component)}</script>
<script>${BOOT}</script>
</body></html>`;
  return { html, missing: missingModules(text) };
}
