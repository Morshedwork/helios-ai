const forwardedHeaders = [
  'Accept', 'Accept-Language', 'Content-Type', 'If-Modified-Since', 'If-None-Match', 'Range',
];
const sessionCookieName = 'helios_session';
const sessionCookie = new RegExp('^' + sessionCookieName + '=[A-Za-z0-9_-]{43}$');

function requestSessionCookie(headers) {
  return headers.get('Cookie')?.split(';').map(pair => pair.trim()).find(pair => sessionCookie.test(pair));
}

function responseSessionCookie(headers) {
  const cookies = headers.getSetCookie?.() ?? headers.getAll?.('Set-Cookie') ??
    headers.get('Set-Cookie')?.split(/,(?=\s*[^=;,\s]+=)/) ?? [];
  for (const cookie of cookies) {
    const [pair, ...attributes] = cookie.split(';').map(part => part.trim());
    const maxAge = Number(attributes.map(part => /^Max-Age=(-?\d+)$/i.exec(part)?.[1]).find(Boolean));
    if (!Number.isSafeInteger(maxAge)) continue;
    const valid = maxAge > 0 && sessionCookie.test(pair);
    const clearing = maxAge <= 0 && (pair === sessionCookieName + '=' || pair === sessionCookieName + '=""');
    if (valid || clearing) {
      const value = valid ? pair : sessionCookieName + '=';
      return `${value}; Max-Age=${Math.max(0, maxAge)}; Path=/; HttpOnly; Secure; SameSite=Lax`;
    }
  }
}

function unavailable(request, message, status = 503) {
  if (new URL(request.url).pathname.startsWith('/api/')) {
    return Response.json({detail: message}, {status, headers: {'Cache-Control': 'no-store'}});
  }
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Helios</title><style>body{margin:0;display:grid;min-height:100svh;place-items:center;background:#f7f7f4;color:#191c19;font:1rem/1.5 system-ui,sans-serif}main{max-width:30rem;padding:2rem}h1{font-size:2.5rem;line-height:1.1;letter-spacing:-.055em;font-weight:550}</style><main><h1>Helios</h1><p>${message}</p></main></html>`,
    {status, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
}

function configuration(env) {
  if (!env.HELIOS_BACKEND_ORIGIN || !env.HELIOS_SITE_PROXY_TOKEN) return null;
  try {
    const upstream = new URL(env.HELIOS_BACKEND_ORIGIN);
    if (upstream.protocol !== 'https:' || upstream.username || upstream.password ||
        upstream.pathname !== '/' || upstream.search || upstream.hash) return null;
    return {origin: upstream.origin, token: env.HELIOS_SITE_PROXY_TOKEN};
  } catch {
    return null;
  }
}

export function makeWorker(fetchUpstream) {
  return {
    async fetch(request, env) {
      const config = configuration(env);
      const incoming = new URL(request.url);
      if (!config || config.origin === incoming.origin) {
        return unavailable(request, 'The Helios analysis server has not been connected.');
      }
      if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
        return new Response(null, {status: 405, headers: {Allow: 'GET, HEAD, POST'}});
      }
      const api = incoming.pathname.startsWith('/api/');
      const origin = request.headers.get('Origin');
      const fetchSite = request.headers.get('Sec-Fetch-Site');
      if (api && request.method === 'POST' &&
          (fetchSite === 'cross-site' || (origin && origin !== incoming.origin))) {
        return unavailable(request, 'This request must come from the Helios workspace.', 403);
      }

      // Assign URL fields so a request path cannot change the configured destination host.
      const target = new URL(config.origin);
      target.pathname = incoming.pathname;
      target.search = incoming.search;
      const headers = new Headers({Authorization: `Bearer ${config.token}`});
      for (const name of forwardedHeaders) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      if (api) {
        const cookie = requestSessionCookie(request.headers);
        const scope = request.headers.get('X-Helios-Workspace');
        if (cookie) headers.set('Cookie', cookie);
        if (scope) headers.set('X-Helios-Workspace', scope);
        if (origin === incoming.origin) headers.set('Origin', target.origin);
        if (fetchSite) headers.set('Sec-Fetch-Site', fetchSite);
        headers.set('X-Forwarded-Proto', incoming.protocol.slice(0, -1));
      }

      try {
        const init = {method: request.method, headers, redirect: 'manual'};
        if (request.body) Object.assign(init, {body: request.body, duplex: 'half'});
        const result = await fetchUpstream(target, init);
        if (result.status === 401 && /^Bearer\b/i.test(result.headers.get('WWW-Authenticate') ?? '')) {
          return unavailable(request, 'The Helios analysis server rejected its connection. Ask the site owner to check its settings.', 502);
        }

        const responseHeaders = new Headers(result.headers);
        responseHeaders.delete('Set-Cookie');
        responseHeaders.delete('WWW-Authenticate');
        if (api) {
          const cookie = responseSessionCookie(result.headers);
          if (cookie) responseHeaders.set('Set-Cookie', cookie);
          responseHeaders.set('Cache-Control', 'no-store');
        }
        if (responseHeaders.has('Location')) {
          const location = new URL(responseHeaders.get('Location'), target);
          if (location.origin !== config.origin) {
            return unavailable(request, 'The Helios analysis server returned an unexpected redirect.', 502);
          }
          responseHeaders.set('Location', incoming.origin + location.pathname + location.search + location.hash);
        }
        return new Response(result.body, {status: result.status, headers: responseHeaders});
      } catch {
        return unavailable(request, 'The Helios analysis server is temporarily unreachable.', 502);
      }
    },
  };
}

export default makeWorker((url, init) => fetch(url, init));
