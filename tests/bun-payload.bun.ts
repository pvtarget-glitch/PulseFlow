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
