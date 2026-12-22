import Busboy from 'busboy';
import { mkdtemp, rm, stat, open } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { CAP, RAW, supported, type Row, log } from '../../../packages/runtime';
import { Fault, digest } from '../../../packages/shared-crypto';
import { rt } from './auth';
const bad = (msg: string) => new Fault(400, 'ERR_UPLOAD', msg);
export async function upload(req: Request, id: string) {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-')),
    path = join(dir, 'input');
  try {
    let mime = '',
      n = 0,
      bytes = 0,
      error: unknown;
    const writers: Promise<void>[] = [];
    const parser = Busboy({
      headers: req.headers,
      limits: { files: 1, fields: 0, parts: 2, fileSize: CAP + 1, headerPairs: 32 },
    });
    parser.on('file', (name, file, info) => {
      n++;
      if (name !== 'file' || !supported.has(info.mimeType)) {
        error = new Fault(415, 'ERR_MIME', 'Unsupported file field or media type');
        file.resume();
        return;
      }
      mime = info.mimeType;
      file.on('limit', () => {
        error = new Fault(413, 'ERR_SIZE', 'File is too large');
      });
      writers.push(
        pipeline(file, createWriteStream(path, { flags: 'wx', mode: 0o600 })).catch((e) => {
          error = e;
        }),
      );
    });
    for (const ev of ['filesLimit', 'fieldsLimit', 'partsLimit'])
      parser.on(ev, () => {
        error = bad('Exactly one file is required');
      });
    const deadline = AbortSignal.timeout(60000);
    try {
      await pipeline(
        req,
        new Transform({
          transform(chunk, _, cb) {
            bytes += chunk.length;
            cb(
              bytes > CAP + 65536 ? new Fault(413, 'ERR_SIZE', 'Request is too large') : null,
              chunk,
            );
          },
        }),
        parser,
        { signal: deadline },
      );
    } catch (e) {
      if (!error) error = e instanceof Fault ? e : bad('Invalid or incomplete multipart upload');
    } finally {
      await Promise.all(writers);
    }
    if (error) throw error;
    if (n !== 1 || !mime) throw bad('Missing file');
    const size = (await stat(path)).size;
    if (size > CAP) throw new Fault(413, 'ERR_SIZE', 'File is too large');
    if (size === 0) throw bad('Empty file');
    const fh = await open(path, 'r');
    try {
      const head = Buffer.alloc(10);
      await fh.read(head, 0, 10, 0);
      if (
        (mime === 'image/png' && head.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') ||
        (mime === 'image/jpeg' && head.subarray(0, 3).toString('hex') !== 'ffd8ff') ||
        (mime === 'application/pdf' && head.subarray(0, 5).toString() !== '%PDF-')
      )
        throw new Fault(415, 'ERR_MIME', 'Media signature mismatch');
    } finally {
      await fh.close();
    }
    await rt.s3.putObject(RAW, id, createReadStream(path), size, { 'Content-Type': mime });
    return mime;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const release =
  "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end";
export async function ingest(req: Request, user: string, key: string, trace: string) {
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(key)) throw bad('Invalid Idempotency-Key');
  const existing = async () =>
    (
      await rt.db.query<Row[]>('SELECT * FROM tasks WHERE user_id=$1 AND idempotency_key=$2', [
        user,
        key,
      ])
    )[0];
  const prev = await existing();
  if (prev) {
    req.resume();
    return { code: 200, body: await rt.taskView(prev) };
  }
  const lock = 'lock:idem:' + user + ':' + digest(key),
    token = randomUUID(),
    id = randomUUID();
  if (!(await rt.redis.set(lock, token, 'PX', 30000, 'NX'))) {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const old = await existing();
      if (old) {
        req.resume();
        return { code: 200, body: await rt.taskView(old) };
      }
    }
    throw new Fault(409, 'ERR_IN_PROGRESS', 'Retry with the same key');
  }
  try {
    const [available] = await rt.db.query<{ room: boolean }[]>(
      'SELECT quota_used<quota_limit AS room FROM users WHERE id=$1',
      [user],
    );
    if (!available?.room) {
      const duplicate = await existing();
      req.resume();
      if (duplicate) return { code: 200, body: await rt.taskView(duplicate) };
      throw new Fault(429, 'ERR_QUOTA', 'Quota exhausted');
    }
    if (!/^multipart\/form-data\s*;/i.test(req.header('content-type') || ''))
      throw new Fault(415, 'ERR_MIME', 'Expected multipart/form-data');
    await rt.db.query('INSERT INTO staging(id) VALUES ($1)', [id]);
    const mime = await upload(req, id);
    const result = await rt.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user]);
      const [old] = await tx.query<Row[]>(
        'SELECT * FROM tasks WHERE user_id=$1 AND idempotency_key=$2',
        [user, key],
      );
      if (old) return { code: 200, row: old };
      const charged = await tx.query<{ id: string }[]>(
        'WITH charged AS (UPDATE users SET quota_used=quota_used+1,updated_at=now() WHERE id=$1 AND quota_used<quota_limit RETURNING id) SELECT * FROM charged',
        [user],
      );
      if (!charged.length) throw new Fault(429, 'ERR_QUOTA', 'Quota exhausted');
      const [row] = await tx.query<Row[]>(
        'INSERT INTO tasks(id,user_id,idempotency_key,mime,source_s3_key,trace_id) VALUES($1::uuid,$2,$3,$4,$1::uuid::text,$5) RETURNING *',
        [id, user, key, mime, trace],
      );
      await tx.query(
        "INSERT INTO audit_logs(actor_id,action,resource_id) VALUES($1,'task.created',$2)",
        [user, id],
      );
      await tx.query("INSERT INTO outbox(kind,task_id) VALUES('job',$1)", [id]);
      await tx.query('DELETE FROM staging WHERE id=$1', [id]);
      return { code: 201, row };
    });
    return { code: result.code, body: await rt.taskView(result.row) };
  } finally {
    // Accepted objects lose the staging row in the same commit; never remove a committed input.
    await rt.db
      .query('UPDATE staging SET expires_at=now() WHERE id=$1', [id])
      .catch(() => log.warn({ traceId: trace }, 'staging cleanup deferred'));
    await rt.redis
      .eval(release, 1, lock, token)
      .catch(() => log.warn({ traceId: trace }, 'lease release deferred to expiry'));
  }
}
