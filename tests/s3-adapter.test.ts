import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { storageConfig } from '../packages/runtime/s3-config';
import { Objects } from '../packages/runtime/s3';
const external = {
  S3_INTERNAL_ENDPOINT: 'https://internal.example.test',
  S3_PUBLIC_ENDPOINT: 'https://downloads.example.test',
  S3_ACCESS_KEY_ID: 'fixture',
  S3_SECRET_ACCESS_KEY: 'fixture-only',
  S3_REGION: 'ru-central1',
};
test('path and virtual-host signatures use the public origin and actual provider region', async () => {
  for (const pathStyle of [true, false]) {
    const c = storageConfig({ ...external, S3_FORCE_PATH_STYLE: String(pathStyle) });
    assert.equal(c.autoCreate, false);
    assert.equal(c.verifyTls, true);
    const a = new Objects(c.public, c);
    try {
      const u = new URL(await a.presignedGetObject(c.processed, 'a b.gz', 60));
      assert.equal(
        u.hostname,
        pathStyle ? 'downloads.example.test' : 'pulseflow-processed.downloads.example.test',
      );
      assert.equal(u.pathname, pathStyle ? '/pulseflow-processed/a%20b.gz' : '/a%20b.gz');
      assert.match(u.searchParams.get('X-Amz-Credential') || '', /\/ru-central1\/s3\//);
    } finally {
      a.close();
    }
  }
  assert.throws(() =>
    storageConfig({ ...external, S3_PUBLIC_ENDPOINT: 'https://u:pass@example.test' }),
  );
  assert.throws(() => storageConfig({ ...external, S3_TLS_REJECT_UNAUTHORIZED: 'false' }));
  assert.throws(() => storageConfig({ ...external, S3_AUTO_CREATE_BUCKETS: 'yes' }));
  assert.throws(() => storageConfig({ ...external, S3_BUCKET_RAW: 'pulseflow-processed' }));
});
test('bucket bootstrap only creates on explicit 404, never on a denied HEAD', async () => {
  let status = 404;
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.method!);
    if (req.method === 'PUT') status = 200;
    res.writeHead(status);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const c = storageConfig({
    ...external,
    S3_INTERNAL_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
  });
  const a = new Objects(c.internal, c);
  try {
    await assert.rejects(a.ensureBucket(c.raw), /ERR_S3_BUCKET_NOT_FOUND/);
    status = 403;
    await assert.rejects(a.ensureBucket(c.raw, true), /ERR_S3_BUCKET_ACCESS/);
    assert.deepEqual(calls, ['HEAD', 'HEAD']);
    status = 404;
    await a.ensureBucket(c.raw, true);
    assert.deepEqual(calls.slice(-3), ['HEAD', 'PUT', 'HEAD']);
  } finally {
    a.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
test('the v1.0 non-default S3_ORIGIN and S3_APP_SECRET still work without explicit new keys', () => {
  const c = storageConfig({
    S3_ORIGIN: 'https://existing.example.test',
    S3_PUBLIC_ORIGIN: 'https://public.example.test',
    S3_APP_SECRET: 'old-installation-fixture',
  });
  assert.equal(c.credentials.accessKeyId, 'pulseflow-app');
  assert.equal(c.public, 'https://public.example.test');
  assert.equal(c.autoCreate, false);
});
