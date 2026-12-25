/** Offline one-shot copier. Object keys never become filesystem paths. */
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { storageConfig } from './s3-config';
import { Agent } from 'node:https';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { join } from 'node:path';
type RecordEntry = { key: string; type?: string; size: number; metadata?: Record<string, string> };
async function main() {
  const action = process.argv[2];
  if (!['save', 'restore', 'empty'].includes(action)) throw Error();
  const cfg = storageConfig(),
    c = new S3Client({
      endpoint: cfg.internal,
      region: cfg.region,
      credentials: cfg.credentials,
      forcePathStyle: cfg.pathStyle,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: {
        httpsAgent: new Agent({ rejectUnauthorized: cfg.verifyTls }),
        connectionTimeout: 5000,
        requestTimeout: 60000,
        throwOnRequestTimeout: true,
      },
    });
  try {
    for (const [role, bucket] of [
      ['raw', cfg.raw],
      ['processed', cfg.processed],
    ]) {
      const dir = join('/snapshot', role);
      if (action === 'empty') {
        if (
          (await c.send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 1 }))).Contents?.length
        )
          throw Error('Destination bucket is not empty');
        continue;
      }
      if (action === 'save') {
        await mkdir(dir, { recursive: false });
        const entries: RecordEntry[] = [];
        let cursor: string | undefined;
        do {
          const page = await c.send(
            new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: cursor }),
          );
          for (const obj of page.Contents || []) {
            if (!obj.Key) throw Error('Missing object key');
            const data = await c.send(
              new GetObjectCommand({ Bucket: bucket, Key: obj.Key, IfMatch: obj.ETag }),
            );
            if (!(data.Body instanceof Readable)) throw Error('No object stream');
            const dest = join(dir, String(entries.length));
            await pipeline(data.Body, createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
            const size = (await stat(dest)).size;
            if (size !== data.ContentLength) throw Error('Short object');
            entries.push({ key: obj.Key, type: data.ContentType, size, metadata: data.Metadata });
          }
          cursor = page.NextContinuationToken;
          if (page.IsTruncated && !cursor) throw Error('Missing continuation token');
        } while (cursor);
        await writeFile(join(dir, 'index.json'), JSON.stringify(entries), {
          flag: 'wx',
          mode: 0o600,
        });
      } else {
        const entries: RecordEntry[] = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
        for (const [i, entry] of entries.entries()) {
          if (
            typeof entry.key !== 'string' ||
            !entry.key ||
            Buffer.byteLength(entry.key) > 1024 ||
            !Number.isSafeInteger(entry.size) ||
            entry.size < 0
          )
            throw Error('Invalid object index');
          const src = join(dir, String(i));
          if ((await stat(src)).size !== entry.size) throw Error('Invalid object size');
          await c.send(
            new PutObjectCommand({
              Bucket: bucket,
              Key: entry.key,
              Body: createReadStream(src),
              ContentLength: entry.size,
              ContentType: entry.type,
              Metadata: entry.metadata,
              IfNoneMatch: '*',
            }),
          );
        }
      }
    }
  } finally {
    c.destroy();
  }
}
main().catch(() => {
  process.stderr.write(
    'Object snapshot operation failed; check endpoint, permissions and destination emptiness.\n',
  );
  process.exitCode = 1;
});
