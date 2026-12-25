/** Disposable live adapter test. No signed queries, credentials or provider error messages in logs. */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { buffer } from 'node:stream/consumers';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Objects } from '../packages/runtime/s3';
import { storageConfig } from '../packages/runtime/s3-config';
async function main() {
  assert.equal(process.env.PF_S3_FIXTURE, 'disposable');
  const cfg = storageConfig();
  assert.equal(cfg.internal, 'http://minio:9000');
  const rt = new Objects(cfg.internal, cfg),
    dir = await mkdtemp(join(tmpdir(), 'pulse-large-')),
    key = 'ci-fixture-' + randomUUID(),
    p = join(dir, 'fixture');
  const payload = randomBytes(4 * 1024 * 1024);
  try {
    await writeFile(p, payload);
    // Characterise the old transport on the same server. Its result is evidence, not an acceptance criterion.
    const before = Date.now();
    try {
      await rt.putObject(cfg.processed, key + '-stream', createReadStream(p), payload.length, {
        'Content-Type': 'application/gzip',
      });
      process.stdout.write(
        'PF_S3_LEGACY ' + JSON.stringify({ result: 'accepted', ms: Date.now() - before }) + '\n',
      );
    } catch (e) {
      const err = e as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
      const names = [
        'XAmzContentSHA256Mismatch',
        'BadDigest',
        'RequestTimeout',
        'TimeoutError',
        'NetworkingError',
        'InvalidRequest',
        'NotImplemented',
        'InvalidArgument',
        'AccessDenied',
        'SignatureDoesNotMatch',
        'InternalError',
        'PreconditionFailed',
        'SlowDown',
        'InvalidChunkSizeError',
        'NoSuchKey',
        'TypeError',
        'RangeError',
        'Error',
        'Unknown',
        'InvalidAccessKeyId',
        'MissingContentLength',
        'IncompleteBody',
        'MissingRequestBodyError',
        'InvalidDigest',
        'MissingContentMD5',
        'MalformedXML',
        'AuthorizationHeaderMalformed',
        'InvalidPartSize',
        'BadRequest',
        'ServiceUnavailable',
        'UnexpectedEOF',
        'RequestTimeTooSkewed',
        'EntityTooLarge',
        'S3ServiceException',
      ];
      const code = names.find((x) => x === err.name || x === err.Code) || 'OTHER';
      process.stdout.write(
        'PF_S3_LEGACY ' +
          JSON.stringify({
            result: 'rejected',
            code,
            status: err.$metadata?.httpStatusCode ?? null,
            ms: Date.now() - before,
          }) +
          '\n',
      );
    }
    await rt.putFileObject(cfg.processed, key, Bun.file(p), 'application/gzip');
    assert.deepEqual(await buffer(await rt.getObject(cfg.processed, key)), payload);
    process.stdout.write('PASS signed native Bun file PUT and exact 4 MiB readback on MinIO\n');
  } finally {
    try {
      await Promise.all([key, key + '-stream'].map((k) => rt.removeObject(cfg.processed, k)));
    } finally {
      rt.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}
void main();
