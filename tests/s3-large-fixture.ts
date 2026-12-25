/** Disposable live adapter test. No signed queries, credentials or provider error messages in logs. */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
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
    await rt.putFileObject(cfg.processed, key, Bun.file(p), 'application/gzip');
    assert.deepEqual(await buffer(await rt.getObject(cfg.processed, key)), payload);
  } finally {
    try {
      await rt.removeObject(cfg.processed, key);
    } finally {
      rt.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}
// A pending Promise alone cannot keep a Bun process alive. Fail instead of returning
// exit 0 if the runtime closes the last I/O handle without settling an upload.
const watchdog = setTimeout(() => {
  process.stderr.write('Native MinIO roundtrip exceeded its bound\n');
  process.exit(1);
}, 30000);
void main().then(
  () => {
    clearTimeout(watchdog);
    process.stdout.write('PASS signed native Bun file PUT and exact 4 MiB readback on MinIO\n');
  },
  () => {
    clearTimeout(watchdog);
    process.stderr.write('Native MinIO roundtrip failed\n');
    process.exitCode = 1;
  },
);
