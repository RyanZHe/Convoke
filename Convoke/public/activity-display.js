// Pure formatting helpers shared by server activity tracking and the chat renderer.
// Exported for Node unit tests.

const MAX_DETAIL = 400;
const WEB_TITLE_SUFFIX = ' on Web';

const clipDetail = value => {
  const text = String(value ?? '').trim();
  return text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL - 1) + '…' : text;
};

// Antigravity tool titles arrive as Go-quoted titles such as `"\"Top 20\" 2026" on Web`.
export function unescapeQuotedText(value) {
  const text = String(value ?? '');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '\\' || i + 1 >= text.length) { out += ch; continue; }
    const next = text[++i];
    switch (next) {
      case 'a': out += '\x07'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'v': out += '\v'; break;
      case '\\': case '"': case "'": case '/': out += next; break;
      case 'x': {
        const hex = text.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 2; }
        else out += '\\' + next;
        break;
      }
      case 'u': case 'U': {
        const length = next === 'u' ? 4 : 8;
        const hex = text.slice(i + 1, i + 1 + length);
        const code = /^[0-9a-fA-F]+$/.test(hex) && hex.length === length ? parseInt(hex, 16) : NaN;
        if (Number.isFinite(code) && code <= 0x10FFFF) { out += String.fromCodePoint(code); i += length; }
        else out += '\\' + next;
        break;
      }
      default:
        if (/[0-7]/.test(next)) {
          const octal = text.slice(i, i + 3);
          if (/^[0-7]{3}$/.test(octal)) { out += String.fromCharCode(parseInt(octal, 8)); i += 2; }
          else out += '\\' + next;
        } else out += '\\' + next;
    }
  }
  return out;
}

// Reads the quoted query from Antigravity's `"<query>" on Web` title. Old saved steps cut
// the title at 120 characters, so a missing closing quote or a shortened suffix is accepted.
export function parseWebActivityTitle(title) {
  const text = String(title ?? '').trim();
  if (!text) return null;
  if (text.startsWith('"')) {
    let body = '';
    let closed = false;
    for (let i = 1; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\\') {
        body += ch;
        if (i + 1 < text.length) body += text[++i];
        continue;
      }
      if (ch === '"') {
        closed = true;
        const tail = text.slice(i + 1);
        if (tail === '' || WEB_TITLE_SUFFIX.startsWith(tail)) {
          const detail = clipDetail(unescapeQuotedText(body).replace(/\s+/g, ' '));
          return detail ? { action: 'web', label: 'Web search', detail } : null;
        }
        return null;
      }
      body += ch;
    }
    if (!closed) {
      const detail = clipDetail(unescapeQuotedText(body).replace(/\s+/g, ' '));
      return detail ? { action: 'web', label: 'Web search', detail } : null;
    }
    return null;
  }
  const searching = text.match(/^Searching the web for "((?:\\.|[^"\\])*)"\s*$/i);
  if (searching) {
    const detail = clipDetail(unescapeQuotedText(searching[1]).replace(/\s+/g, ' '));
    return detail ? { action: 'web', label: 'Web search', detail } : null;
  }
  return null;
}

function rawToolInput(value) {
  if (!value) return {};
  let input = value;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { return {}; }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const query = [input.query, input.q, input.search_query].find(item => typeof item === 'string' && item.trim());
  const url = [input.url, input.uri, input.url_to_open].find(item => typeof item === 'string' && item.trim());
  return {
    ...(query ? { query: query.trim() } : {}),
    ...(url ? { url: url.trim() } : {}),
  };
}

const webToolTitle = tool => new RegExp(`^(?:Running\\s+|Run\\s+)?(?:${tool})(?:\\?|:\\s*([\\s\\S]+))?$`, 'i');

// Maps an Antigravity ACP tool_call/tool_call_update payload to activity step fields.
// Returns an empty object for partial updates that carry no title or input of their own.
export function antigravityToolActivity(update = {}, previous = {}) {
  const title = typeof update?.title === 'string' ? update.title.trim() : '';
  const kind = typeof update?.kind === 'string' ? update.kind.toLowerCase() : '';
  const input = rawToolInput(update?.rawInput);
  const fromTitle = title ? parseWebActivityTitle(title) : null;
  const query = input.query || '';
  const url = input.url || '';
  if (fromTitle) {
    const detail = url || query || fromTitle.detail;
    const fetch = kind === 'fetch' || Boolean(url) || (!query && kind !== 'search' && /^https?:\/\//i.test(detail));
    return { action: 'web', label: fetch ? 'Fetch' : 'Web search', detail: clipDetail(detail) };
  }
  if (query && (kind === 'search' || /search_web/i.test(title) || !title)) {
    return { action: 'web', label: 'Web search', detail: clipDetail(query) };
  }
  if (url && (kind === 'fetch' || /(?:read_url_content|view_content_chunk)/i.test(title) || !title)) {
    return { action: 'web', label: 'Fetch', detail: clipDetail(url) };
  }
  if (kind === 'search') {
    return previous?.action === 'web' && previous.label === 'Web search'
      ? { ...(previous.detail ? { detail: previous.detail } : {}) }
      : { action: 'web', label: 'Web search', detail: '' };
  }
  if (kind === 'fetch') {
    return previous?.action === 'web' && previous.label === 'Fetch'
      ? { ...(previous.detail ? { detail: previous.detail } : {}) }
      : { action: 'web', label: 'Fetch', detail: '' };
  }
  const search = title.match(webToolTitle('search_web'));
  if (search) {
    const detail = clipDetail(search[1] || (previous?.action === 'web' && previous.label === 'Web search' ? previous.detail : ''));
    return { action: 'web', label: 'Web search', detail };
  }
  const fetch = title.match(webToolTitle('read_url_content|view_content_chunk'));
  if (fetch) {
    const detail = clipDetail(fetch[1] || (previous?.action === 'web' && previous.label === 'Fetch' ? previous.detail : ''));
    return { action: 'web', label: 'Fetch', detail };
  }
  if (!title) return {};
  // A status-only update must not replace an already identified web step with a generic label.
  if (previous?.action === 'web' && /^(?:Running\s+|Run\s+)?(?:search_web|read_url_content|view_content_chunk)\??$/i.test(title)) return {};
  return { action: 'tool', label: title.slice(0, 120), detail: '' };
}

// Renders saved entries from before Antigravity web tools were recognized, without mutating stored data.
export function activityStepView(entry) {
  if (!entry || entry.kind !== 'step' || entry.action !== 'tool' || typeof entry.label !== 'string') return entry;
  const mapped = antigravityToolActivity({ title: entry.label }, entry);
  if (mapped.action !== 'web') return entry;
  return { ...entry, ...mapped, detail: mapped.detail || entry.detail || '' };
}
