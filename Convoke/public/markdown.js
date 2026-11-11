import { Marked } from './vendor/marked.js';
import DOMPurify from './vendor/purify.js';
import katex from './vendor/katex.js';
import { mathExtension } from './math.js';

export function renderMarkdown(source) {
  const equations = [];
  const marker = `convoke-math-${crypto.randomUUID()}`;
  const markdown = new Marked(mathExtension(token => {
    const index = equations.push(token) - 1;
    return `<span data-convoke-math="${marker}-${index}"></span>`;
  }));
  const fragment = DOMPurify.sanitize(markdown.parse(String(source ?? ''), { gfm: true, breaks: true, async: false }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'a', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
    ALLOWED_ATTR: ['href', 'title', 'start', 'align', 'type', 'checked', 'disabled'],
    SANITIZE_NAMED_PROPS: true,
    ADD_TAGS: ['span'],
  });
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
