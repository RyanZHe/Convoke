// Tokenize before Markdown can consume TeX backslashes, underscores, or asterisks.
// Code spans and fenced code remain under Marked's normal code tokenizers.
export function mathExtension(render) {
  function match(source, block = false) {
    const delimiters = block ? [['$$', '$$'], ['\\[', '\\]']]
      : [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']];
    for (const [open, close] of delimiters) {
      if (!source.startsWith(open)) continue;
      const displayMode = open === '$$' || open === '\\[';
      if (open === '$' && (source.startsWith('$$') || /\s/.test(source[1] || ' '))) return;
      let end = open.length;
      while ((end = source.indexOf(close, end)) !== -1) {
        let slashes = 0;
        for (let i = end - 1; source[i] === '\\'; i--) slashes++;
        if (slashes % 2 || (open === '$' && (/[\s$]/.test(source[end - 1]) || /[\d$]/.test(source[end + 1] || '')))) {
          end += close.length;
          continue;
        }
        const text = source.slice(open.length, end);
        if (!text.trim() || (!displayMode && text.includes('\n'))) return;
        return { type: block ? 'blockMath' : 'inlineMath', raw: source.slice(0, end + close.length), text, displayMode };
      }
      return;
    }
  }
  return { extensions: [
    {
      name: 'blockMath', level: 'block',
      start: source => source.search(/^(?:\$\$|\\\[)/m),
      tokenizer: source => match(source, true),
      renderer: token => render(token) + '\n',
    },
    {
      name: 'inlineMath', level: 'inline',
      start: source => source.search(/\$|\\[([]/),
      tokenizer: source => match(source),
      renderer: token => render(token),
    },
  ] };
}
