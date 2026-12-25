// Run against the disposable localhost Compose project only. Never print tokens or signed URLs.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {promisify} from 'node:util';
const docker=async(args,options={})=>(await promisify(execFile)('docker',args,{encoding:'utf8',timeout:120000,...options})).stdout;
import { readFileSync } from 'node:fs';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { io } from 'socket.io-client';
const base = 'http://localhost:3000',
  kc = 'http://localhost:8080',
  P = base + '/api/v1',
  accounts = new Map(
    readFileSync('.local/demo-accounts', 'utf8')
      .trim()
      .split('\n')
      .map((l) => l.split(' ')),
  ),
  env = Object.fromEntries(
    readFileSync('.env', 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => l.split('=')),
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expect = async (r, code, label) => {
  assert.equal(r.status, code, label + ': expected ' + code + ', received ' + r.status);
  return r;
};
const json = async (r, c = 200) => {
  await expect(r, c, 'API');
  return r.json();
};
const report = (x) => process.stdout.write('PASS ' + x + '\n');
function pg(sql) {
  return execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'pulseflow',
      '-d',
      'pulseflow',
      '-At',
      '-c',
      sql,
    ],
    { encoding: 'utf8' },
  ).trim();
}
const sqlId = (id) => {
  assert.match(id, /^[a-f0-9-]{36}$/);
  return id;
};
async function oidc(user) {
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
const bearer = (t) => ({ authorization: 'Bearer ' + t });
const data = Buffer.from('PulseFlow E2E ♫\n'.repeat(500));
const create = (token, key, mime = 'text/plain') => {
  const f = new FormData();
  f.append('file', new Blob([data], { type: mime }), 'fixture.txt');
  return fetch(P + '/tasks', {
    method: 'POST',
    headers: { ...bearer(token), 'idempotency-key': key },
    body: f,
  });
};
const note = (sock, timeout = 40000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Error('WebSocket event timeout')), timeout);
    sock.once('task.event', (e) => {
      clearTimeout(t);
      resolve(e);
    });
  });
const listen = (sock) =>
  new Promise((resolve, reject) => {
    sock.once('connect', resolve);
    sock.once('connect_error', reject);
  });
async function main() {
  await json(await fetch(base + '/health/ready'));
  assert.equal(pg('SELECT rolsuper FROM pg_roles WHERE rolname=current_user'), 'f');
  await json(await fetch('http://localhost:4010/health/live'));
  await expect(await fetch(P + '/users/me'), 401, 'guest');
  report('readiness, Prism and guest access');
  let dev = await oidc('dev@pulseflow.io');
  const admin = await oidc('admin@pulseflow.io');
  const renew = (r) =>
    fetch(P + '/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: r }),
    });
  const old = dev.refreshToken;
  dev = await json(await renew(old));
  await expect(await renew(old), 401, 'refresh reuse');
  const me = await json(await fetch(P + '/users/me', { headers: bearer(dev.accessToken) })),
    adm = await json(await fetch(P + '/users/me', { headers: bearer(admin.accessToken) }));
  assert.equal(me.role, 'USER');
  assert.equal(adm.role, 'ADMIN');
  report('real Keycloak code/PKCE flow, state binding, refresh rotation and roles');
  const sk = io(base, {
    auth: { token: dev.accessToken },
    transports: ['websocket'],
    autoConnect: false,
    reconnection: false,
  });
  const conn = listen(sk);
  sk.connect();
  await conn;
  try {
    const event = note(sk);
    event.catch(() => {});
    const key = randomUUID();
    const r = await json(await create(dev.accessToken, key), 201),
      id = sqlId(r.id);
    const e = await event;
    assert.equal(e.taskId, id);
    assert.equal(e.status, 'COMPLETED');
    const task = await json(await fetch(P + '/tasks/' + id, { headers: bearer(dev.accessToken) }));
    assert.equal(task.status, 'COMPLETED');
    assert.equal(task.metrics.sha256, createHash('sha256').update(data).digest('hex'));
    const artifact = await fetch(task.resultUrl);
    await expect(artifact, 200, 'signed object');
    const manifest = JSON.parse(gunzipSync(Buffer.from(await artifact.arrayBuffer())));
    assert.deepEqual(Buffer.from(manifest.payloadBase64, 'base64'), data);
    const probe = await json(
      await fetch(P + '/tasks/' + id + '/probe', {
        method: 'POST',
        headers: bearer(dev.accessToken),
      }),
    );
    assert.equal(probe.bytes, data.length);
    assert.equal(probe.mime, 'text/plain');
    const keysBefore = (await json(await fetch(base + '/.well-known/jwks.json'))).keys;
    execFileSync('sh', ['infra/scripts/gen-keys.sh', '.local/keys']);
    const keysAfter = (await json(await fetch(base + '/.well-known/jwks.json'))).keys;
    assert.equal(keysAfter.length, keysBefore.length + 1);
    assert.ok(keysAfter.every((k) => !('d' in k)));
    assert.equal(
      (await json(await fetch(P + '/users/me', { headers: bearer(dev.accessToken) }))).id,
      me.id,
    );
    assert.equal(
      (
        await json(
          await fetch(P + '/tasks/' + id + '/probe', {
            method: 'POST',
            headers: bearer(dev.accessToken),
          }),
        )
      ).bytes,
      data.length,
    );
    report('overlapping gateway keys and immediate worker JWKS refresh without restart');

    assert.equal(pg("SELECT status FROM tasks WHERE id='" + id + "'"), 'COMPLETED');
    const count = await docker([
        'compose',
        'exec',
        '-T',
        'mongo',
        'sh',
        '-ec',
        'mongosh --quiet --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin pulseflow --eval "$1"',
        'test',
        'db.processing_traces.countDocuments({taskId:"' + id + '"})',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(count.trim(), '1');
    report(
      'Nest multipart → BullMQ → Bun checksum → Mongo/PG → WebSocket and signed gzip artifact; double-auth probe',
    );
    const duplicate = await json(await create(dev.accessToken, key));
    assert.equal(duplicate.id, id);
    const userId = sqlId(me.id);
    assert.equal(pg("SELECT quota_used FROM users WHERE id='" + userId + "'"), '1');
    await expect(
      await fetch(P + '/tasks/' + id, { headers: bearer(admin.accessToken) }),
      404,
      'tenant isolation',
    );
    await expect(
      await fetch(P + '/admin/users/' + userId + '/reset-quota', {
        method: 'POST',
        headers: bearer(dev.accessToken),
      }),
      403,
      'role denial',
    );
    pg("UPDATE users SET quota_limit=quota_used WHERE id='" + userId + "'");
    const denied = await json(await create(dev.accessToken, randomUUID()), 429);
    assert.equal(denied.errorCode, 'ERR_QUOTA');
    assert.equal((await json(await create(dev.accessToken, key))).id, id);
    pg("UPDATE users SET quota_limit=100 WHERE id='" + userId + "'");
    await json(
      await fetch(P + '/admin/users/' + userId + '/reset-quota', {
        method: 'POST',
        headers: bearer(admin.accessToken),
      }),
    );
    report('idempotency, exact quota charge, ownership and RBAC');
    const cross = await json(await create(admin.accessToken, key), 201);
    assert.notEqual(cross.id, id);
    const same = randomUUID();
    const responses = await Promise.all([
      create(dev.accessToken, same),
      create(dev.accessToken, same),
    ]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    assert.equal(bodies[0].id, bodies[1].id);
    report('concurrent duplicate and independent tenant namespace');
    const signed = (ts, b, signature) =>
      fetch(P + '/webhooks/inbound/external', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': randomUUID(),
          'x-timestamp': ts,
          'x-signature-256':
            signature ||
            'sha256=' +
              createHmac('sha256', env.WEBHOOK_HMAC)
                .update(ts + '.' + b)
                .digest('hex'),
        },
        body: b,
      });
    const body = JSON.stringify({ event: 'fixture', id: randomUUID() }),
      ts = String(Date.now());
    assert.equal(
      (await json(await signed(String(Date.now() - 301000), body), 401)).errorCode,
      'ERR_SIGNATURE_EXPIRED',
    );
    assert.equal(
      (await json(await signed(ts, body, 'sha256=' + '0'.repeat(64)), 401)).errorCode,
      'ERR_SIGNATURE',
    );
    await json(await signed(ts, body), 202);
    assert.equal((await json(await signed(ts, body), 401)).errorCode, 'ERR_REPLAY');
    assert.equal(
      (
        await json(
          await signed(String(Date.now()), JSON.stringify({ type: 'media.reconcile', taskId: id })),
          403,
        )
      ).errorCode,
      'ERR_WEBHOOK_ROUTE',
    );
    report(
      'webhook raw signature, expiry, altered signature, changed-ID replay and route authorization',
    );
    const linked = await json(
      await fetch(P + '/users/me/telegram-link', {
        method: 'POST',
        headers: bearer(dev.accessToken),
      }),
    );
    assert.equal(linked.expiresIn, 600);
    assert.match(linked.link_token, /^[\w-]{43}$/);
    report('one-time Telegram link issuance; no external message sent');
    // Stop worker, submit then deliberately remove this test object via its authenticated SDK. Restart for 3 attempts and inspect DLQ.
    await docker(['compose', 'stop', 'media-worker']);
    let failed;
    try {
      failed = await json(await create(dev.accessToken, randomUUID()), 201);
      const fid = sqlId(failed.id);
      await docker([
        'compose',
        'exec',
        '-T',
        'api-gateway',
        'node',
        '-e',
        "const {Runtime,RAW}=require('./dist/packages/runtime');const x=new Runtime();x.s3.removeObject(RAW,process.argv[1]).then(()=>process.exit(0),()=>process.exit(1))",
        fid,
      ]);
    } finally {
      await docker(['compose', 'start', 'media-worker']);
    }
    let state;
    for (let i = 0; i < 80; i++) {
      state = await json(
        await fetch(P + '/tasks/' + failed.id, { headers: bearer(dev.accessToken) }),
      );
      if (state.status === 'FAILED') break;
      await sleep(500);
    }
    assert.equal(state.status, 'FAILED');
    let dlq = false;
    for (let i = 0; i < 10 && !dlq; i++) {
      const out = await docker([
          'compose',
          'exec',
          '-T',
          'api-gateway',
          'node',
          '-e',
          "const {Runtime}=require('./dist/packages/runtime');const x=new Runtime();x.dlq.getJob(process.argv[1]).then(j=>{process.stdout.write(j?'yes':'no');process.exit()})",
          failed.id,
        ],
        { encoding: 'utf8' },
      );
      dlq = out === 'yes';
      if (!dlq) await sleep(250);
    }
    assert.ok(dlq);
    report('worker restart, terminal failure and durable dead-letter queue');
    for(const [method,path] of [['GET','overview'],['GET','tasks'],['GET','tasks/'+failed.id+'/trace'],['GET','dlq'],['GET','users'],['GET','audit-logs'],['PATCH','users/'+me.id+'/quota'],['POST','dlq/'+failed.id+'/retry']]){
      await expect(await fetch(P+'/admin/'+path,{method,headers:bearer(dev.accessToken)}),403,'non-admin '+path);
      await expect(await fetch(P+'/admin/'+path,{method}),401,'guest '+path);
    }
    const hdr=bearer(admin.accessToken), a=P+'/admin/';
    for(const x of ['overview','tasks?status=FAILED','users','audit-logs','tasks/'+failed.id+'/trace'])await json(await fetch(a+x,{headers:hdr}));
    assert.ok((await json(await fetch(a+'dlq',{headers:hdr}))).items.some(i=>i.jobId===failed.id));
    const retry=()=>fetch(a+'dlq/'+failed.id+'/retry',{method:'POST',headers:hdr});
    const retried=await Promise.all([retry(),retry()].map(r=>r.then(x=>json(x))));
    assert.deepEqual(retried.map(r=>r.replayed).sort(),[false,true]);
    const edit=await json(await fetch(a+'users/'+me.id+'/quota',{method:'PATCH',headers:{...hdr,'content-type':'application/json'},body:JSON.stringify({quota_limit:110,reset:true})}));
    assert.equal(edit.quota_limit,110);assert.equal(edit.quota_used,0);
    const audit=await json(await fetch(a+'audit-logs?action=ADMIN_DLQ_RETRY',{headers:hdr}));assert.equal(audit.items.filter(x=>x.resource_id===failed.id).length,1);
    report('all admin endpoints deny anonymous and USER; serialized retry/quota updates and audit');

    let limited = false;
    for (let i = 0; i < 122; i++) {
      const rr = await fetch(P + '/users/me');
      const problem = await rr.json();
      if (rr.status === 429) {
        assert.equal(problem.errorCode, 'ERR_RATE_LIMIT');
        limited = true;
        break;
      }
      assert.equal(rr.status, 401);
    }
    assert.ok(limited, 'shared Redis throttling must enforce the configured window');
    report('public request-rate ceiling');
    await docker(['compose', 'stop', 'redis']);
    try {
      await json(await fetch(base + '/health/live'));
      const readiness = await json(await fetch(base + '/health/ready'), 503);
      assert.equal(readiness.errorCode, 'ERR_READY');
    } finally {
      await docker(['compose', 'start', 'redis']);
    }
    let recovered = false;
    for (let i = 0; i < 60; i++) {
      try {
        const ready = await fetch(base + '/health/ready', { signal: AbortSignal.timeout(3000) });
        if (ready.ok) {
          recovered = true;
          break;
        }
      } catch {}
      await sleep(500);
    }
    assert.ok(recovered, 'readiness must recover after Redis returns');
    report('independent liveness, dependency-aware readiness and recovery');
  } finally {
    sk.disconnect();
  }
}
await main();
