import { Marked } from './vendor/marked.js';
import DOMPurify from './vendor/purify.js';
import katex from './vendor/katex.js';
import { mathExtension } from './math.js';
import { imageSource } from './images.js';

const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
// randomUUID needs a secure context; a phone paired over plain HTTP still has getRandomValues.
const randomId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

export function renderMarkdown(source, options = {}) {
  const equations = [];
  const images = [];
  const marker = `convoke-math-${randomId()}`;
  const markdown = new Marked(mathExtension(token => {
    const index = equations.push(token) - 1;
    return `<span data-convoke-math="${marker}-${index}"></span>`;
  }));
  markdown.use({ renderer: { image(token) {
    const index = images.push(token) - 1;
    return `<span data-convoke-image="${marker}-${index}"></span>`;
  }, code(token) {
    // Class attributes are not allowed through sanitizing, so the fence language travels as data.
    const language = String(token.lang || '').match(/^\S*/)[0];
    return `<pre><code data-language="${escapeHtml(language)}">${escapeHtml(token.text)}</code></pre>\n`;
  } } });
  const fragment = DOMPurify.sanitize(markdown.parse(String(source ?? ''), { gfm: true, breaks: true, async: false }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'a', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'img'],
    ALLOWED_ATTR: ['href', 'title', 'start', 'align', 'type', 'checked', 'disabled', 'src', 'alt'],
    SANITIZE_NAMED_PROPS: true,
    ADD_TAGS: ['span'],
  });
  if (globalThis.convokeNavigation || options.externalLinks) {
    // Electron hands new-window requests to the browser without unloading the chat; the phone page opens a tab.
    for (const link of fragment.querySelectorAll('a[href]')) {
      let destination = null;
      try { destination = new URL(link.getAttribute('href'), location.href); } catch { /* not a URL */ }
      if ((destination?.protocol === 'http:' || destination?.protocol === 'https:') && destination.origin !== location.origin) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    }
  }
  const imageNodes = [...fragment.querySelectorAll('img')].map(element => ({ element, href: element.getAttribute('src'), text: element.getAttribute('alt'), title: element.getAttribute('title') }));
  for (const [index, token] of images.entries()) {
    const element = fragment.querySelector(`[data-convoke-image="${marker}-${index}"]`);
    if (element) imageNodes.push({ element, ...token });
  }
  for (const { element: original, href, text, title } of imageNodes) {
    const src = imageSource(href, options);
    const fallback = document.createElement('span');
    fallback.className = 'image-fallback';
    fallback.textContent = `Image unavailable: ${text || 'image'}`;
    if (!src) { original.replaceWith(fallback); continue; }
    // Construct a fresh element so loading starts only after source validation.
    const image = document.createElement('img');
    image.className = 'chat-image';
    image.alt = text || 'Image';
    if (title) image.title = title;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.replaceWith(fallback), { once: true });
    image.src = src;
    original.replaceWith(image);
  }
  // Only render our own placeholders after sanitizing user HTML. KaTeX needs
  // MathML and layout styles that must never be allowed in raw message HTML.
  for (const [index, equation] of equations.entries()) {
    const element = fragment.querySelector(`[data-convoke-math="${marker}-${index}"]`);
    if (!element) continue;
    element.removeAttribute('data-convoke-math');
    element.className = equation.displayMode ? 'math-display' : 'math-inline';
    try {
      katex.render(equation.text, element, {
        displayMode: equation.displayMode, throwOnError: true, trust: false,
        maxExpand: 1000, maxSize: 20,
      });
    } catch {
      // Incomplete streamed or unsupported formulas stay readable.
      element.textContent = equation.raw;
    }
  }
  return fragment;
}
