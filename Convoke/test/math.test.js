import test from 'node:test';
import assert from 'node:assert/strict';
import { Marked } from 'marked';
import { mathExtension } from '../public/math.js';

function parse(source) {
  const equations = [];
  const parser = new Marked(mathExtension(token => {
    equations.push(token);
    return '<math-placeholder></math-placeholder>';
  }));
  return { html: parser.parse(source), equations };
}

test('math survives Markdown in headings, lists, inline text, and multiline display blocks', () => {
  const { html, equations } = parse(String.raw`### Score $S_{\text{axis}}$
1. With $w_k$ and $p_k \in {-1,+1}$:
   $$S_{\text{axis}} = \frac{1}{\sum |w_k|} \sum_{k=1}^K w_k \cdot p_k \cdot \text{Score}_k$$
2. Bias $B_{\text{acq}}$.

$$
B = \frac{1}{N} \sum_{i=1}^N \left(
\text{Agreement}(A_i) + \text{Agreement}(\neg A_i) - 1
\right)
$$

Also \(x_i^2\) and \[y = x + 1\].`);
  assert.equal(equations.length, 8);
  assert.equal(equations.filter(item => item.displayMode).length, 3);
  assert.match(equations[3].text, /\\frac\{1\}\{\\sum \|w_k\|\}/);
  assert.match(html, /<h3>/);
  assert.match(html, /<ol>/);
  assert.doesNotMatch(html, /<em>/);
});

test('code, escaped dollars, prices and incomplete expressions stay literal', () => {
  const { html, equations } = parse('`$x_i$` and `\\(x\\)`\n\n```tex\n$$y$$\n```\n\n\\$escaped\\$; $5 and $10; unfinished $x_i; $$pending');
  assert.equal(equations.length, 0);
  assert.match(html, /<code>\$x_i\$<\/code>/);
  assert.match(html, /\$\$y\$\$/);
});

test('escaped delimiters and TeX line breaks do not end equations', () => {
  const { equations } = parse(String.raw`$x + \$5$ and $$\begin{aligned}a&=b\\c&=d\end{aligned}$$`);
  assert.equal(equations.length, 2);
  assert.equal(equations[0].text, String.raw`x + \$5`);
  assert.match(equations[1].text, /b\\\\c/);
});
