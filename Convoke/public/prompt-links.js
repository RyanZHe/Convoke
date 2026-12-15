// Prompt links open Convoke with a prefilled draft, for sharing a prompt with a teammate or saving it
// in docs. They never send anything: the person reviews the text first. A project folder in a link is
// used only when this Convoke already knows it.
export const MAX_PROMPT_LINK_TEXT = 8000;

export function promptLinkParams({ text, project = '', mode = '' }) {
  const params = new URLSearchParams({ text: String(text || '').slice(0, MAX_PROMPT_LINK_TEXT) });
  if (project) params.set('project', String(project).slice(0, 1024));
  if (['ask', 'compare', 'fusion', 'discuss'].includes(mode) && mode !== 'ask') params.set('mode', mode);
  return params.toString();
}
export const desktopPromptLink = options => `convoke://prompt?${promptLinkParams(options)}`;
export const webPromptLink = (origin, options) => `${origin}/#prompt?${promptLinkParams(options)}`;

// Accepts convoke://prompt?…, a full web link with #prompt?…, or the bare hash.
export function parsePromptLink(value) {
  const input = String(value || '').trim();
  let query = null;
  const desktop = input.match(/^convoke:\/\/prompt\/?\?(.*)$/is);
  if (desktop) query = desktop[1];
  else {
    const hash = input.indexOf('#prompt?');
    if (hash >= 0) query = input.slice(hash + '#prompt?'.length);
  }
  if (query === null || query.length > 40000) return null;
  const params = new URLSearchParams(query.split('#')[0]);
  const text = (params.get('text') || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_PROMPT_LINK_TEXT);
  if (!text) return null;
  const project = (params.get('project') || '').trim().slice(0, 1024);
  const mode = ['compare', 'fusion', 'discuss'].includes(params.get('mode')) ? params.get('mode') : 'ask';
  return { text, project, mode };
}
