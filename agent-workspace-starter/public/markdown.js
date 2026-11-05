import { marked } from './vendor/marked.js';
import DOMPurify from './vendor/purify.js';

export function renderMarkdown(source) {
  return DOMPurify.sanitize(marked.parse(String(source ?? ''), { gfm: true, breaks: true, async: false }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'a', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
    ALLOWED_ATTR: ['href', 'title', 'start', 'align', 'type', 'checked', 'disabled'],
    SANITIZE_NAMED_PROPS: true,
  });
}
