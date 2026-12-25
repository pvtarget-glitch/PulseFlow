import { mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Transform, Readable } from 'node:stream';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import {
  type Runtime,
  type Row,
  RAW,
  RESULT,
  CAP,
  type Metrics,
  log,
} from '../../../packages/runtime';
export async function boundedRead(rt: Runtime, r: Row, path: string) {
  const s = await rt.s3.getObject(RAW, r.source_s3_key);
  const freq = new Uint32Array(256),
    hasher = new Bun.CryptoHasher('sha256');
  let bytes = 0;
  await pipeline(
    s,
    new Transform({
      transform(chunk: Buffer, _e, cb) {
        bytes += chunk.length;
        if (bytes > CAP) {
          cb(Error('object exceeds limit'));
          return;
        }
        hasher.update(chunk);
        for (const n of chunk) freq[n]++;
        cb(null, chunk);
      },
    }),
    createWriteStream(path, { mode: 0o600, flags: 'wx' }),
    { signal: AbortSignal.timeout(60000) },
  );
  if (!bytes) throw Error('empty object');
  let entropy = 0;
  for (const n of freq)
    if (n) {
      const p = n / bytes;
      entropy -= p * Math.log2(p);
    }
  return { bytes, sha256: hasher.digest('hex'), mime: r.mime, entropy };
}
async function* envelope(path: string, metrics: Metrics) {
  yield '{"v":1,"metrics":' + JSON.stringify(metrics) + ',"payloadBase64":"';
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(path)) {
    const x = Buffer.concat([tail, chunk as Buffer]);
    const end = x.length - (x.length % 3);
    yield x.subarray(0, end).toString('base64');
    tail = x.subarray(end);
  }
  yield tail.toString('base64') + '"}';
}
export async function processTask(rt: Runtime, id: string, generation = 0) {
  const [row] = await rt.db.query<Row[]>(
    "WITH active AS (UPDATE tasks SET status='PROCESSING' WHERE id=$1 AND attempt_generation=$2 AND status IN ('PENDING','PROCESSING') RETURNING *) SELECT * FROM active",
    [id, generation],
  );
  if (!row) return;
  const start = performance.now(),
    dir = await mkdtemp(join(tmpdir(), 'pulse-worker-'));
  let stage = 'read';
  const mark = (value: string) => {
    stage = value;
    log.debug({ taskId: id, stage }, 'media stage');
  };
  try {
    mark('read');
    const path = join(dir, 'payload'),
      artifact = join(dir, 'result.gz');
    const stats = await boundedRead(rt, row, path),
      readMs = performance.now() - start;
    const metrics = { ...stats, durationMs: Math.round(readMs) };
    mark('encode');
    await pipeline(
      Readable.from(envelope(path, metrics)),
      createGzip(),
      createWriteStream(artifact, { mode: 0o600 }),
      { signal: AbortSignal.timeout(60000) },
    );
    const result = id + '.json.gz',
      bz = Buffer.from(
        Bun.gzipSync(Buffer.from(JSON.stringify({ version: 1, taskId: id, ...metrics }))),
      );
    mark('manifest');
    await rt.s3.putObject(RESULT, id + '.manifest.json.gz', bz, bz.length, {
      'Content-Type': 'application/gzip',
    });
    const size = Bun.file(artifact).size;
    mark('artifact');
    await rt.s3.putObject(RESULT, result, createReadStream(artifact), size, {
      'Content-Type': 'application/gzip',
    });
    metrics.durationMs = Math.round(performance.now() - start);
    mark('trace');
    await rt.events.collection('processing_traces').updateOne(
      { taskId: id },
      {
        $set: {
          taskId: id,
          traceId: row.trace_id,
          stages: [
            { name: 'read-hash', durationMs: Math.round(readMs) },
            { name: 'encode-upload', durationMs: Math.round(performance.now() - start - readMs) },
          ],
          metrics,
          sha256: metrics.sha256,
          finishedAt: new Date(),
        },
      },
      { upsert: true },
    );
    mark('commit');
    await rt.db.transaction(async (tx) => {
      const out = await tx.query(
        "WITH done AS (UPDATE tasks SET status='COMPLETED',result_s3_key=$2,metrics=$3,completed_at=now() WHERE id=$1 AND attempt_generation=$4 AND status='PROCESSING' RETURNING id) SELECT * FROM done",
        [id, result, metrics, generation],
      );
      if (out.length)
        await tx.query(
          "INSERT INTO outbox(kind,task_id) VALUES('terminal',$1) ON CONFLICT DO NOTHING",
          [id],
        );
    });
  } catch (e) {
    // Operations get a bounded failure class, never SDK messages, object names or URLs.
    const name = e instanceof Error ? e.name : '';
    const reason = [
      'TimeoutError',
      'AbortError',
      'NoSuchKey',
      'AccessDenied',
      'Error',
      'TypeError',
      'InvalidRequest',
      'NotImplemented',
      'SignatureDoesNotMatch',
    ].includes(name)
      ? name
      : 'OTHER';
    log.warn({ taskId: id, stage, reason }, 'media stage');
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function terminalFail(rt: Runtime, id: string, generation = 0) {
  await rt.db.transaction(async (tx) => {
    const out = await tx.query(
      "WITH dead AS (UPDATE tasks SET status='FAILED',completed_at=now(),error_message='Processing attempts exhausted' WHERE id=$1 AND attempt_generation=$2 AND status IN ('PENDING','PROCESSING') RETURNING id,trace_id) SELECT * FROM dead",
      [id, generation],
    );
    if (out.length) {
      await rt.events.collection('processing_traces').updateOne(
        { taskId: id },
        {
          $set: {
            taskId: id,
            traceId: out[0].trace_id,
            stages: [{ name: 'failed', durationMs: 0 }],
            finishedAt: new Date(),
            error: 'Processing attempts exhausted',
          },
        },
        { upsert: true },
      );
      await tx.query(
        "INSERT INTO outbox(kind,task_id) VALUES('terminal',$1),('dlq',$1) ON CONFLICT DO NOTHING",
        [id],
      );
    }
  });
}
