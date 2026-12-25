// For disposable localhost Compose fixtures; never contacts an arbitrary host.
import assert from 'node:assert/strict';
const base = 'http://localhost:3000',
  P = base + '/api/v1',
  kc = 'http://localhost:8080';
const expect = async (r, code, label) => {
  assert.equal(r.status, code, label);
  return r;
};
const json = async (r) => {
  await expect(r, 200, 'exchange');
  return r.json();
};
export async function fixtureLogin(user, accounts) {
  assert.ok(accounts.get(user), 'Missing generated demo account');
  const first = await fetch(P + '/auth/sso/login', { redirect: 'manual' });
  await expect(first, 302, 'SSO redirect');
  const bind = first.headers
    .getSetCookie()
    .map((x) => x.split(';')[0])
    .join('; ');
  const auth = new URL(first.headers.get('location'));
  assert.equal(auth.origin, kc);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(auth.searchParams.get('state'));
  const jar = new Map();
  const request = async (url, init = {}) => {
    assert.equal(new URL(url).origin, kc);
    const r = await fetch(url, {
      ...init,
      headers: { cookie: [...jar].map((x) => x.join('=')).join('; '), ...init.headers },
      redirect: 'manual',
    });
    for (const x of r.headers.getSetCookie()) {
      const raw = x.split(';')[0],
        i = raw.indexOf('=');
      jar.set(raw.slice(0, i), raw.slice(i + 1));
    }
    return r;
  };
  let res = await request(auth);
  for (let n = 0; n < 6 && res.status === 302; n++)
    res = await request(new URL(res.headers.get('location'), auth));
  const html = await res.text();
  const form = /<form[^>]+action="([^"]+)"/i.exec(html);
  assert.ok(form, 'Keycloak login form');
  const action = new URL(form[1].replaceAll('&amp;', '&'), kc);
  res = await request(action, {
    method: 'POST',
    body: new URLSearchParams({ username: user, password: accounts.get(user), credentialId: '' }),
  });
  assert.ok(
    res.headers.get('location'),
    'Keycloak did not accept the test login (HTTP ' + res.status + ')',
  );
  let cb = new URL(res.headers.get('location'), kc);
  for (let n = 0; n < 6 && cb.origin === kc; n++) {
    res = await request(cb);
    cb = new URL(res.headers.get('location'), kc);
  }
  assert.equal(cb.origin, base);
  assert.equal(cb.pathname, '/api/v1/auth/sso/callback');
  await expect(await fetch(cb), 401, 'browser binding');
  const tokens = await json(await fetch(cb, { headers: { cookie: bind } }));
  await expect(await fetch(cb, { headers: { cookie: bind } }), 401, 'consumed state');
  return tokens;
}
