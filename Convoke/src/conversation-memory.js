const IGNORED = new Set('about after also been being could does from have here into just make some than that them then there these they this those very want were what when where which will with would your'.split(' '));
const tokens = text => new Set((text.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) || []).filter(word => !IGNORED.has(word)));
const limit = 4;

function keywordScores(entries, query) {
  const words = tokens(query);
  return entries.map(item => {
    const title = tokens(item.title);
    const body = tokens(item.text);
    let score = 0;
    for (const word of words) score += Number(title.has(word)) * 2 + Number(body.has(word));
    return score;
  });
}

function similarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, lengthA = 0, lengthB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    lengthA += a[i] ** 2;
    lengthB += b[i] ** 2;
  }
  return dot / Math.sqrt(lengthA * lengthB) || 0;
}

export function createMemoryRetriever({ env, fetchImpl }) {
  const url = env.CONVOKE_EMBEDDINGS_URL && URL.parse(env.CONVOKE_EMBEDDINGS_URL);
  const semantic = Boolean(env.CONVOKE_EMBEDDINGS_MODEL && url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash);
  const cache = new Map();
  async function embeddings(input, signal) {
    const response = await fetchImpl(url.href, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ model: env.CONVOKE_EMBEDDINGS_MODEL, input }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)].filter(Boolean)),
    });
    if (!response.ok) throw new Error('Embeddings unavailable');
    const { data } = await response.json();
    const vectors = [...data].sort((a, b) => a.index - b.index).map(item => item.embedding);
    if (vectors.length !== input.length || vectors.some(vector => !Array.isArray(vector) || !vector.length || vector.length > 8192 || !vector.every(Number.isFinite))) throw new Error('Invalid embeddings');
    return vectors;
  }
  return async (entries, projectPath, query, signal) => {
    const eligible = (entries || []).filter(item => item.enabled && (!item.projectPath || item.projectPath === projectPath));
    if (!eligible.length || !query?.trim()) return [];
    if (signal?.aborted) return [];
    const lexical = keywordScores(eligible, query);
    let scores = lexical;
    if (semantic) {
      const texts = eligible.map(item => item.title + '\n' + item.text);
      if (cache.size > 100) cache.clear();
      const missing = [...new Set(texts.filter(text => !cache.has(text)))];
      try {
        const [needle, ...created] = await embeddings([query.slice(-4000), ...missing], signal);
        missing.forEach((text, index) => cache.set(text, created[index]));
        scores = texts.map((text, index) => {
          const score = similarity(needle, cache.get(text));
          return score >= 0.45 ? score * 10 + lexical[index] * 0.1 : Math.min(lexical[index], 1);
        });
      } catch { /* Keyword recall is available when the local model is offline. */ }
    }
    return eligible.map((item, index) => ({ item, score: scores[index] })).filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score).slice(0, limit).map(({ item }) => ({ title: item.title, text: item.text }));
  };
}
