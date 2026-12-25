import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Objects } from '../packages/runtime/s3';
import { storageConfig } from '../packages/runtime/s3-config';
test(
  'unanswered S3 HEAD aborts instead of logging a warning and monopolizing a worker',
  { timeout: 7000 },
  async () => {
    let connections = 0;
    const server = createServer(() => {
      connections++;
    }); // real accepted TCP request, intentionally no reply
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const cfg = storageConfig({
      S3_INTERNAL_ENDPOINT: origin,
      S3_ACCESS_KEY_ID: 'fixture',
      S3_SECRET_ACCESS_KEY: 'fixture',
    });
    const client = new Objects(origin, cfg, 120);
    try {
      await assert.rejects(client.bucketExists(cfg.raw), (e: Error) => e.name === 'TimeoutError');
      assert.ok(connections >= 1);
      assert.throws(() => new Objects(origin, cfg, 0), /deadline/);
    } finally {
      client.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  },
);
