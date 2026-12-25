import Redis from 'ioredis';
import { MongoClient } from 'mongodb';
import { Objects } from './s3';
import { storageConfig, storageBuckets } from './s3-config';
import { Queue } from 'bullmq';
import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';
import { env, database } from './db';
import type { components } from '../../contracts/generated/api-types';
import { Fault } from '../shared-crypto';
export const log = pino({
  level: 'info',
  base: { service: process.env.SERVICE_NAME || 'pulseflow' },
  mixin: () => ({ traceId: ctx.getStore() }),
});
export const ctx = new AsyncLocalStorage<string>();
const buckets = storageBuckets(process.env);
export const RAW = buckets.raw,
  RESULT = buckets.processed,
  CAP = 8 * 1024 * 1024;
export const supported = new Set([
  'application/pdf',
  'application/octet-stream',
  'image/png',
  'image/jpeg',
  'text/plain',
  'application/json',
]);

export type Metrics = components['schemas']['Metrics'];
export interface Row {
  id: string;
  user_id: string;
  status: components['schemas']['Status'];
  mime: string;
  source_s3_key: string;
  attempt_generation: number;
  result_s3_key: string | null;
  error_message: string | null;
  created_at: Date;
  completed_at: Date | null;
  metrics: Metrics | null;
  trace_id: string;
}
export class Runtime {
  db = database();
  redis = new Redis(env('REDIS_URL'), {
    maxRetriesPerRequest: 1,
    connectTimeout: 4000,
    commandTimeout: 10000,
  });
  mongo = new MongoClient(env('MONGO_URL'), { serverSelectionTimeoutMS: 4000 });
  storage = storageConfig();
  s3 = new Objects(this.storage.internal, this.storage);
  publicS3 = new Objects(this.storage.public, this.storage);
  events = this.mongo.db('pulseflow');
  queue: Queue;
  dlq: Queue;
  constructor() {
    const url = new URL(env('REDIS_URL'));
    const connection = {
      host: url.hostname,
      port: Number(url.port) || 6379,
      password: decodeURIComponent(url.password),
      maxRetriesPerRequest: 1,
    };
    this.queue = new Queue('media-processing', { connection });
    this.dlq = new Queue('media-processing-dlq', { connection });
  }
  async start(migrate = false) {
    await Promise.all(
      [this.storage.raw, this.storage.processed].map((b) => this.s3.ensureBucket(b)),
    );
    await this.db.initialize();
    if (migrate) {
      const r = this.db.createQueryRunner();
      await r.connect();
      try {
        await r.query('SELECT pg_advisory_lock(294853)');
        await this.db.runMigrations();
      } finally {
        await r.query('SELECT pg_advisory_unlock(294853)');
        await r.release();
      }
    }
    await this.mongo.connect();
    if (migrate) {
      await this.events
        .collection('webhook_events')
        .createIndex({ receivedAt: 1 }, { expireAfterSeconds: 2592000 });
      await this.events
        .collection('webhook_events')
        .createIndex(
          { dispatchState: 1, receivedAt: 1 },
          { partialFilterExpression: { dispatchState: 'pending' } },
        );
      await this.events
        .collection('processing_traces')
        .createIndex({ taskId: 1 }, { unique: true });
    }
  }
  async ready() {
    await Promise.all([
      this.db.query('SELECT 1'),
      this.events.command({ ping: 1 }),
      this.redis.ping(),
      ...[RAW, RESULT].map(async (b) => {
        if (!(await this.s3.bucketExists(b))) throw Error('bucket unavailable');
      }),
    ]);
  }
  consume = async (k: string, ms: number) =>
    (await this.redis.set(k, '1', 'PX', ms, 'NX')) === 'OK';
  async taskView(r: Row): Promise<components['schemas']['Task']> {
    return {
      id: r.id,
      status: r.status,
      created_at: r.created_at.toISOString(),
      completed_at: r.completed_at?.toISOString() ?? null,
      metrics: r.metrics,
      error_message: r.error_message,
      resultUrl: r.result_s3_key
        ? await this.publicS3.presignedGetObject(RESULT, r.result_s3_key, 120)
        : null,
    };
  }
  async own(id: string, user: string) {
    const [row] = await this.db.query<Row[]>('SELECT * FROM tasks WHERE id=$1 AND user_id=$2', [
      id,
      user,
    ]);
    if (!row) throw new Fault(404, 'ERR_NOT_FOUND', 'Task not found');
    return row;
  }
  async close() {
    this.s3.close();
    this.publicS3.close();
    await Promise.allSettled([
      this.queue.close(),
      this.dlq.close(),
      this.mongo.close(),
      this.redis.quit(),
      this.db.destroy(),
    ]);
  }
}
