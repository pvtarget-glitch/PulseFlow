/** A live alternate-endpoint test against disposable MinIO, not a commercial-provider claim. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { S3Client, DeleteBucketCommand } from '@aws-sdk/client-s3';
import { storageConfig } from '../packages/runtime/s3-config';
import { Objects } from '../packages/runtime/s3';
async function main() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  const key = readFileSync('.env', 'utf8').match(/^MINIO_ROOT_PASSWORD=(.+)$/m)?.[1];
  assert.ok(key);
  const n = 'pf-compat-' + randomUUID().slice(0, 8),
    c = storageConfig({
      S3_INTERNAL_ENDPOINT: 'http://127.0.0.1:9000',
      S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
      S3_ACCESS_KEY_ID: 'pulseflow-root',
      S3_SECRET_ACCESS_KEY: key,
      S3_BUCKET_RAW: n + '-raw',
      S3_BUCKET_PROCESSED: n + '-processed',
      S3_AUTO_CREATE_BUCKETS: 'false',
    });
  const app = new Objects(c.internal, c),
    publicClient = new Objects(c.public, c),
    fixture = new S3Client({
      endpoint: c.internal,
      region: c.region,
      credentials: c.credentials,
      forcePathStyle: true,
    }),
    created: string[] = [];
  try {
    for (const bucket of [c.raw, c.processed]) {
      await assert.rejects(app.ensureBucket(bucket), /ERR_S3_BUCKET_NOT_FOUND/);
      await app.ensureBucket(bucket, true);
      created.push(bucket);
      await app.ensureBucket(bucket);
      const payload = randomBytes(4096),
        object = 'folder/fixture with spaces.txt';
      await app.putObject(bucket, object, payload, payload.length, {
        'Content-Type': 'application/octet-stream',
      });
      try {
        const u = new URL(await publicClient.presignedGetObject(bucket, object, 60));
        assert.equal(u.origin, c.public);
        const r = await fetch(u, { redirect: 'error' });
        assert.equal(r.status, 200);
        assert.deepEqual(Buffer.from(await r.arrayBuffer()), payload);
      } finally {
        await app.removeObject(bucket, object);
      }
    }
    process.stdout.write(
      'PASS alternate localhost S3 endpoints, custom buckets, missing/explicit create and signed bytes\n',
    );
  } finally {
    for (const Bucket of created) await fixture.send(new DeleteBucketCommand({ Bucket }));
    app.close();
    publicClient.close();
    fixture.destroy();
  }
}
main().catch(() => {
  process.stderr.write('Alternate S3 endpoint acceptance failed\n');
  process.exitCode = 1;
});
