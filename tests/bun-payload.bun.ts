import { test, expect } from 'bun:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { boundedRead } from '../services/media-worker/src/process';
import { CAP, type Runtime, type Row } from '../packages/runtime';
test('Bun streams exact bytes, computes entropy/checksum and rejects oversized sources', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-bun-test-'));
  try {
    const input = Buffer.from([1, 2, 1, 2, 1, 2]);
    const rt = (chunks: Buffer[]) =>
      ({ s3: { getObject: async () => Readable.from(chunks) } }) as unknown as Runtime;
    const row = { mime: 'application/octet-stream', source_s3_key: 'fixture' } as Row;
    const info = await boundedRead(
      rt([input.subarray(0, 3), input.subarray(3)]),
      row,
      join(dir, 'a'),
    );
    expect(info.sha256).toBe(createHash('sha256').update(input).digest('hex'));
    expect(info.entropy).toBe(1);
    expect(Buffer.compare(await readFile(join(dir, 'a')), input)).toBe(0);
    await expect(
      boundedRead(rt([Buffer.alloc(CAP), Buffer.alloc(1)]), row, join(dir, 'b')),
    ).rejects.toThrow('object exceeds limit');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('native S3 artifact upload signs bounded file length and does not follow redirects', async () => {
  const { Objects } = await import('../packages/runtime/s3');
  const { storageConfig } = await import('../packages/runtime/s3-config');
  const { writeFile } = await import('node:fs/promises');
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 31, 81),
    dir = await mkdtemp(join(tmpdir(), 'pf-native-put-'));
  let redirected = 0,
    verified = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.endsWith('/redirect'))
        return new Response(null, { status: 307, headers: { location: '/must-not-receive' } });
      if (u.pathname === '/must-not-receive') {
        redirected++;
        return new Response(null, { status: 200 });
      }
      expect(req.method).toBe('PUT');
      expect(req.headers.get('content-length')).toBe(String(bytes.length));
      expect(u.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-length');
      expect(u.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-type');
      expect(Buffer.compare(Buffer.from(await req.arrayBuffer()), bytes)).toBe(0);
      verified++;
      return new Response(null, { status: 200 });
    },
  });
  const cfg = storageConfig({
    S3_INTERNAL_ENDPOINT: server.url.origin,
    S3_ACCESS_KEY_ID: 'fixture',
    S3_SECRET_ACCESS_KEY: 'fixture',
  });
  const o = new Objects(cfg.internal, cfg);
  try {
    const p = join(dir, 'object');
    await writeFile(p, bytes);
    await o.putFileObject(cfg.processed, 'fixture', Bun.file(p), 'application/gzip');
    await expect(
      o.putFileObject(cfg.processed, 'redirect', Bun.file(p), 'application/gzip'),
    ).rejects.toThrow('Artifact upload failed');
    expect(verified).toBe(1);
    expect(redirected).toBe(0);
  } finally {
    o.close();
    await server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});
