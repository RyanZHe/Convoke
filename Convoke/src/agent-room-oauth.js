// Only ChatGPT's published public client may request a Dot grant. A short-lived, single-use
// pairing code from the authenticated desktop authorizes one Space, never the desktop itself.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const CLIENT = 'https://chatgpt.com/oauth/client.json';
export const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const ACCESS_SECONDS = 3600;
const SCOPE = 'room';
const secret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const matches = (value, hash) => typeof value === 'string' && typeof hash === 'string' &&
  Buffer.byteLength(hash) === 43 && timingSafeEqual(Buffer.from(hash), Buffer.from(digest(value)));

export const resourcePath = agent => '/mcp/room/' + agent.id;

export function issueRemote(agent, now) {
  const dot = agent.app === 'dot';
  const key = dot ? secret().slice(0, 20) : 'cvk_remote_' + secret();
  agent.remote = dot ? { pairing: { hash: digest(key), until: now + 600_000 } } : { access: digest(key) };
  return { key, expiresAt: agent.remote.pairing?.until };
}

export function hasAccess(agent, header, now) {
  const grant = agent?.remote;
  return Boolean(grant && (agent.app !== 'dot' || grant.accessUntil > now) &&
    header?.startsWith('Bearer ') && matches(header.slice(7), grant.access));
}

export function challenge(origin, agent) {
  return 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource' + resourcePath(agent) + '", scope="' + SCOPE + '"';
}

const consent = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Dot to Convoke</title>
<style>body{font:16px/1.5 system-ui;margin:12vh auto;padding:0 24px;max-width:28rem;color:#17212b}
input,button{font:inherit;padding:10px;border:1px solid #a4b1bf;border-radius:8px}
input{display:block;margin:8px 0 18px;width:95%}button{background:#174639;color:white;cursor:pointer}</style>
<h1>Connect Dot</h1><p>Dot will be able to read messages and notes, post replies and subscribe to events in the Space you chose in Convoke.</p>
<p>Only continue if you started this connection in ChatGPT. Copy the one-time code from the Dot card in Convoke. Never enter your account password.</p>
<form method="post"><label>Convoke pairing code<input name="pairing" required autocomplete="off" maxlength="20" spellcheck="false"></label>
<button type="submit">Allow Dot in this Space</button></form></html>`;

function unique(params) {
  return new Set(params.keys()).size === params.size;
}

export function createDotAuthorization({ store, now, onChange, checkClient, extraScopes = [] }) {
  return async function authorize({ req, res, url, origin, read, reply }) {
    const dot = resource => store.data.externalAgents?.find(a => a.app === 'dot' && a.remote && origin + resourcePath(a) === resource);
    const get = req.method === 'GET';
    const post = req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded';
    const invalid = (error = 'invalid_request') => reply(400, { error });
    if (get && url.pathname === '/.well-known/oauth-authorization-server') {
      const extra = typeof extraScopes === 'function' ? extraScopes() : extraScopes;
      return reply(200, {
        issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token',
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
        client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
        scopes_supported: [SCOPE, ...(Array.isArray(extra) ? extra : []), 'offline_access'],
      });
    }
    const metadata = '/.well-known/oauth-protected-resource';
    if (get && url.pathname.startsWith(metadata)) {
      const resource = origin + url.pathname.slice(metadata.length);
      if (dot(resource)) return reply(200, { resource, authorization_servers: [origin], scopes_supported: [SCOPE] });
    }
    if ((get || post) && url.pathname === '/oauth/authorize') {
      const query = url.searchParams;
      const agent = dot(query.get('resource'));
      const state = query.get('state');
      const pkce = query.get('code_challenge');
      const scope = query.get('scope') || SCOPE;
      if (!agent || !unique(query) || query.get('client_id') !== CLIENT || query.get('redirect_uri') !== REDIRECT ||
          query.get('response_type') !== 'code' || !state || state.length > 2048 || query.get('code_challenge_method') !== 'S256' ||
          !/^[a-zA-Z0-9_-]{43}$/.test(pkce || '') || !scope.split(' ').includes(SCOPE) ||
          scope.split(' ').some(s => ![SCOPE, 'offline_access'].includes(s))) return invalid();
      if (get) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'" });
        return res.end(consent);
      }
      if (req.headers.origin !== origin) return invalid();
      const form = new URLSearchParams(await read());
      if (!unique(form) || !matches(form.get('pairing'), agent.remote?.pairing?.hash) || agent.remote.pairing.until <= now()) {
        return reply(400, { error: 'Invalid or expired Convoke code. Get a new code in the Space and try again.' });
      }
      const grant = agent.remote;
      const pairing = grant.pairing;
      if (!await checkClient() || res.destroyed || dot(query.get('resource'))?.remote !== grant ||
          grant.pairing !== pairing || pairing.until <= now()) return invalid();
      const code = secret();
      delete grant.pairing;
      grant.code = { hash: digest(code), pkce, scope, until: now() + 90_000 };
      store.save();
      const destination = new URL(REDIRECT);
      destination.search = new URLSearchParams({ iss: origin, code, state });
      res.writeHead(303, { Location: destination.href });
      return res.end();
    }
    if (post && url.pathname === '/oauth/token') {
      const form = new URLSearchParams(await read());
      const agent = dot(form.get('resource'));
      const grant = agent?.remote;
      if (!unique(form) || !grant || form.get('client_id') !== CLIENT) return invalid('invalid_grant');
      if (form.get('grant_type') === 'authorization_code') {
        const verifier = form.get('code_verifier');
        if (!grant.code || grant.code.until <= now() || !matches(form.get('code'), grant.code.hash) ||
            form.get('redirect_uri') !== REDIRECT || !/^[a-zA-Z0-9_.~-]{43,128}$/.test(verifier || '') ||
            !matches(verifier, grant.code.pkce)) return invalid('invalid_grant');
        grant.scope = grant.code.scope;
        delete grant.code;
      } else if (form.get('grant_type') === 'refresh_token') {
        if (!matches(form.get('refresh_token'), grant.refresh) || grant.refreshUntil <= now()) return invalid('invalid_grant');
      } else return invalid('unsupported_grant_type');
      const access = secret();
      const refresh = secret();
      Object.assign(grant, { access: digest(access), accessUntil: now() + ACCESS_SECONDS * 1000,
        refresh: digest(refresh), refreshUntil: now() + 30 * 86400_000 });
      store.save();
      onChange();
      return reply(200, { token_type: 'Bearer', access_token: access, refresh_token: refresh, expires_in: ACCESS_SECONDS, scope: grant.scope });
    }
    reply(404, { error: 'Not found' });
  };
}
