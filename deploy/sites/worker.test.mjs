import assert from 'node:assert/strict';
import test from 'node:test';
import {makeWorker} from './worker.mjs';

const site = 'https://helios.example';
const origin = 'https://backend.example';
const env = {HELIOS_BACKEND_ORIGIN: origin, HELIOS_SITE_PROXY_TOKEN: 'test-only-token'};
const tok = 'A'.repeat(43);
const scope = 'b'.repeat(32);

test('forwards the Helios request without forwarding visitor credentials', async () => {
  const worker = makeWorker(async (url, init) => {
    assert.equal(url.href, `${origin}/api/property/blender-analysis?mode=live`);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.get('Authorization'), 'Bearer test-only-token');
    assert.equal(init.headers.get('Cookie'), null);
    assert.equal(init.headers.get('OAI-Sites-Authorization'), null);
    assert.equal(init.headers.get('Content-Type'), 'application/json');
    assert.equal(await new Response(init.body).text(), '{"tilt_deg":23}');
    return Response.json({engine: 'Blender'}, {headers: {'Set-Cookie': 'upstream=value'}});
  });
  const request = new Request(`${site}/api/property/blender-analysis?mode=live`, {
    method: 'POST', body: '{"tilt_deg":23}', headers: {
      'Content-Type': 'application/json', Authorization: 'Bearer visitor', Cookie: 'visitor=session',
      'OAI-Sites-Authorization': 'Bearer site-dispatch',
    },
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {engine: 'Blender'});
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('creates and retains an isolated demo session through the public proxy', async () => {
  const worker = makeWorker(async (url, init) => {
    if (url.pathname === '/api/session/demo') {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.get('Origin'), origin);
      assert.equal(init.headers.get('Cookie'), null);
      assert.equal(init.headers.get('X-Forwarded-Proto'), 'https');
      const response = Response.json({mode: 'demo', scope, user: null});
      response.headers.append('Set-Cookie', 'analytics=unrelated; Path=/');
      response.headers.append('Set-Cookie', `helios_session=${tok}; Domain=backend.example; HttpOnly; Max-Age=86400; Path=/; SameSite=lax; Secure`);
      return response;
    }
    assert.equal(url.pathname, '/api/state');
    assert.equal(init.headers.get('Cookie'), `helios_session=${tok}`);
    assert.equal(init.headers.get('X-Helios-Workspace'), scope);
    return Response.json({property: {name: 'Demo roof'}});
  });

  const started = await worker.fetch(new Request(`${site}/api/session/demo`, {
    method: 'POST', headers: {Origin: site, 'X-Forwarded-Proto': 'http'},
  }), env);
  assert.equal(started.status, 200);
  assert.deepEqual(await started.json(), {mode: 'demo', scope, user: null});
  const cookie = started.headers.get('Set-Cookie');
  assert.equal(cookie, `helios_session=${tok}; Max-Age=86400; Path=/; HttpOnly; Secure; SameSite=Lax`);
  assert.equal(started.headers.get('Cache-Control'), 'no-store');

  const state = await worker.fetch(new Request(`${site}/api/state`, {
    headers: {Cookie: `visitor=unrelated; ${cookie.split(';')[0]}; other=unrelated`, 'X-Helios-Workspace': scope},
  }), env);
  assert.equal(state.status, 200);
  assert.deepEqual(await state.json(), {property: {name: 'Demo roof'}});
});

test('relays an expired session clearing cookie and discards other cookie names', async () => {
  const worker = makeWorker(async (url, init) => {
    assert.equal(url.pathname, '/api/session/logout');
    assert.equal(init.headers.get('Cookie'), `helios_session=${tok}`);
    const response = Response.json({mode: 'local', scope: 'local', user: null});
    response.headers.append('Set-Cookie', 'analytics=wrong; Max-Age=86400');
    response.headers.append('Set-Cookie', 'helios_session=""; expires=Sat, 06 Dec 2025 20:00:00 GMT; HttpOnly; Max-Age=0; Path=/; SameSite=lax; Secure');
    return response;
  });
  const response = await worker.fetch(new Request(`${site}/api/session/logout`, {
    method: 'POST', headers: {Cookie: `helios_session=${tok}`, Origin: site, 'Sec-Fetch-Site': 'same-origin'},
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Set-Cookie'), 'helios_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('keeps Helios credentials off static requests and drops malformed session cookies', async () => {
  const worker = makeWorker(async (url, init) => {
    assert.equal(init.headers.get('Cookie'), null);
    assert.equal(init.headers.get('X-Helios-Workspace'), null);
    const cookie = url.pathname.startsWith('/api/') ? 'helios_session=wrong' : `helios_session=${tok}`;
    return new Response('OK', {headers: {'Set-Cookie': `${cookie}; Max-Age=86400; Path=/`}});
  });
  for (const request of [new Request(`${site}/assets/workspace.js`, {
    headers: {Cookie: `helios_session=${tok}`, 'X-Helios-Workspace': scope},
  }), new Request(`${site}/api/session`, {headers: {Cookie: 'helios_session=wrong'}})]) {
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Set-Cookie'), null);
  }
});

test('rejects cross-origin demo requests before contacting the backend', async () => {
  let contacted = false;
  const worker = makeWorker(async () => { contacted = true; });
  for (const headers of [{Origin: 'https://other.helios.example'}, {'Sec-Fetch-Site': 'cross-site'}]) {
    const request = new Request(`${site}/api/session/demo`, {method: 'POST', headers});
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).detail, /must come from the Helios workspace/);
  }
  assert.equal(contacted, false);
});

test('preserves workspace errors and hides the private proxy bearer challenge', async () => {
  const request = new Request(`${site}/api/state`);
  const gate = makeWorker(async () => Response.json({detail: 'Private upstream'}, {
    status: 401, headers: {'WWW-Authenticate': 'Bearer'},
  }));
  const rejected = await gate.fetch(request, env);
  assert.equal(rejected.status, 502);
  assert.equal(rejected.headers.get('WWW-Authenticate'), null);

  for (const status of [401, 403, 409]) {
    const error = {detail: 'Workspace error', code: 'workspace_session_changed'};
    const worker = makeWorker(async () => Response.json(error, {status}));
    const response = await worker.fetch(request, env);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), error);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
});

test('keeps double-slash paths and backend redirects on their configured origins', async () => {
  const worker = makeWorker(async (url, init) => {
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '//untrusted.example/path');
    assert.equal(init.redirect, 'manual');
    return Response.redirect(`${origin}/login?next=%2F`, 307);
  });
  const response = await worker.fetch(new Request(`${site}//untrusted.example/path`), env);
  assert.equal(response.status, 307);
  assert.equal(response.headers.get('Location'), `${site}/login?next=%2F`);

  const redirecting = makeWorker(async () => Response.redirect('https://another-host.example/', 302));
  const rejected = await redirecting.fetch(new Request(`${site}/api/state`), env);
  assert.equal(rejected.status, 502);
  assert.equal(rejected.headers.get('Location'), null);
});

test('reports missing configuration without contacting a backend', async () => {
  let contacted = false;
  const worker = makeWorker(async () => { contacted = true; });
  const request = new Request(`${site}/api/state`);
  for (const invalid of [{}, {...env, HELIOS_BACKEND_ORIGIN: 'http://backend.example'},
    {...env, HELIOS_BACKEND_ORIGIN: `${origin}/fixed-path`}, {...env, HELIOS_BACKEND_ORIGIN: site}]) {
    const response = await worker.fetch(request, invalid);
    assert.equal(response.status, 503);
    assert.match((await response.json()).detail, /has not been connected/);
  }
  assert.equal(contacted, false);
});
