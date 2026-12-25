// Runs in the staging project. All TLS requests keep certificate and hostname verification on.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
const origin = 'https://staging.pulseflow.local:8443',
  auth = 'https://auth.staging.pulseflow.local:8443',
  s3 = 'https://s3.staging.pulseflow.local:8443';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const adminPassword = input.trim();
assert.ok(adminPassword.length >= 32);
const post = (body, headers = {}) => ({ method: 'POST', body, headers, redirect: 'manual' });
async function expect(r, code) {
  assert.equal(r.status, code, new URL(r.url).pathname + ': ' + r.status);
  return r;
}
const discovery = await (
  await expect(await fetch(auth + '/realms/pulseflow/.well-known/openid-configuration'), 200)
).json();
assert.equal(discovery.issuer, auth + '/realms/pulseflow');
const headers = (await expect(await fetch(origin + '/health/ready'), 200)).headers;
assert.match(headers.get('strict-transport-security'), /max-age=31536000/);
assert.equal(headers.get('x-content-type-options'), 'nosniff');
assert.ok(!headers.get('content-security-policy').includes('unsafe-inline'));
const hostile = await fetch(origin + '/health/ready', {
  headers: { Origin: 'https://unrelated.example' },
});
assert.equal(hostile.headers.get('access-control-allow-origin'), null);
const master = await (
  await expect(
    await fetch(
      auth + '/realms/master/protocol/openid-connect/token',
      post(
        new URLSearchParams({
          client_id: 'admin-cli',
          grant_type: 'password',
          username: 'bootstrap',
          password: adminPassword,
        }),
      ),
    ),
    200,
  )
).json();
const operator = {
  authorization: 'Bearer ' + master.access_token,
  'content-type': 'application/json',
};
const mode = process.env.DR_MODE || 'once';
assert.ok(['once', 'save', 'check'].includes(mode));
const { readFile, writeFile } = await import('node:fs/promises');
const file = '/fixture/proof.json',
  proof = mode === 'check' ? JSON.parse(await readFile(file, 'utf8')) : null;
const username = proof?.username || 'verify-' + randomUUID() + '@test.invalid',
  password = proof?.password || randomBytes(32).toString('base64url');
async function provision(u, p) {
  const user = await expect(
    await fetch(
      auth + '/admin/realms/pulseflow/users',
      post(
        JSON.stringify({
          username: u,
          email: u,
          firstName: 'Acceptance',
          lastName: 'Fixture',
          enabled: true,
          emailVerified: true,
          credentials: [{ type: 'password', value: p, temporary: false }],
        }),
        operator,
      ),
    ),
    201,
  );
  const loc = new URL(user.headers.get('location'));
  assert.equal(loc.origin, auth);
  return loc;
}
const location = proof ? new URL(proof.userLocation) : await provision(username, password);
assert.equal(location.origin, auth);
async function login(username, password) {
  const first = await expect(
    await fetch(origin + '/api/v1/auth/sso/login', { redirect: 'manual' }),
    302,
  );
  const cookie = first.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ');
  const jar = new Map();
  async function idp(url, options = {}) {
    assert.equal(new URL(url).origin, auth);
    const r = await fetch(url, {
      ...options,
      headers: { cookie: [...jar].map((x) => x.join('=')).join('; ') },
      redirect: 'manual',
    });
    for (const h of r.headers.getSetCookie()) {
      const v = h.split(';')[0],
        i = v.indexOf('=');
      jar.set(v.slice(0, i), v.slice(i + 1));
    }
    return r;
  }
  let r = await idp(first.headers.get('location'));
  for (let i = 0; i < 6 && r.status === 302; i++)
    r = await idp(new URL(r.headers.get('location'), auth));
  const action = /<form[^>]+action="([^"]+)"/i.exec(await r.text());
  assert.ok(action);
  r = await idp(
    action[1].replaceAll('&amp;', '&'),
    post(new URLSearchParams({ username, password, credentialId: '' })),
  );
  let callback = new URL(r.headers.get('location'), auth);
  for (let i = 0; i < 6 && callback.origin === auth; i++) {
    r = await idp(callback);
    callback = new URL(r.headers.get('location'), auth);
  }
  assert.equal(callback.origin, origin);
  assert.equal(callback.pathname, '/api/v1/auth/sso/callback');
  const { accessToken } = await (
    await expect(await fetch(callback, { headers: { cookie } }), 200)
  ).json();
  return accessToken;
}
try {
  const accessToken = await login(username, password);
  const bearer = { authorization: 'Bearer ' + accessToken };
  const key = proof?.key || randomUUID(),
    data = proof ? Buffer.from(proof.data, 'base64') : randomBytes(8192),
    f = new FormData();
  f.append('file', new Blob([data], { type: 'application/octet-stream' }), 'fixture.bin');
  const created = await (
    await expect(
      await fetch(origin + '/api/v1/tasks', post(f, { ...bearer, 'idempotency-key': key })),
      proof ? 200 : 201,
    )
  ).json();
  let task;
  for (let i = 0; i < 90; i++) {
    task = await (
      await expect(await fetch(origin + '/api/v1/tasks/' + created.id, { headers: bearer }), 200)
    ).json();
    if (task.status === 'COMPLETED') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(task.status, 'COMPLETED');
  assert.equal(new URL(task.resultUrl).origin, s3);
  const artifact = await expect(await fetch(task.resultUrl), 200);
  assert.deepEqual(
    Buffer.from(
      JSON.parse(gunzipSync(Buffer.from(await artifact.arrayBuffer()))).payloadBase64,
      'base64',
    ),
    data,
  );
  const self = await (
    await expect(await fetch(origin + '/api/v1/users/me', { headers: bearer }), 200)
  ).json();
  if (mode === 'save') {
    await writeFile(
      file,
      JSON.stringify({
        username,
        password,
        userLocation: String(location),
        data: data.toString('base64'),
        id: task.id,
        key,
        userId: self.id,
        quotaUsed: self.quota_used,
      }),
      { flag: 'wx', mode: 0o600 },
    );
  }
  if (proof) {
    assert.equal(task.id, proof.id);
    assert.equal(self.id, proof.userId);
    assert.equal(self.quota_used, proof.quotaUsed);
    const u2 = 'deny-' + randomUUID() + '@test.invalid',
      p2 = randomBytes(32).toString('base64url'),
      l2 = await provision(u2, p2);
    try {
      const t2 = await login(u2, p2);
      await expect(
        await fetch(origin + '/api/v1/tasks/' + task.id, {
          headers: { authorization: 'Bearer ' + t2 },
        }),
        404,
      );
    } finally {
      await expect(await fetch(l2, { method: 'DELETE', headers: operator }), 204);
    }
    process.stdout.write(
      'PASS restored non-bootstrap identity, original task/artifact, idempotent quota and second-user denial\n',
    );
  }
  process.stdout.write(
    'PASS HTTPS OIDC, origin policy, upload, public signature and byte-identical result\n',
  );
} finally {
  if (mode === 'once')
    await expect(await fetch(location, { method: 'DELETE', headers: operator }), 204);
}
