import { authorizeMetric, registry, renderMetrics, jobs } from '../../../packages/runtime/metrics';
import { generationKey, jobGeneration } from '../../../packages/runtime/admin';
import { BucketError } from '../../../packages/runtime/s3-config';
import { Elysia } from 'elysia';
import { Worker } from 'bullmq';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Runtime, RAW, ctx, log } from '../../../packages/runtime';
import { env } from '../../../packages/runtime/db';
import { Fault, verifyMessage, accessPolicy } from '../../../packages/shared-crypto';
import { uuid4, correlation } from '../../../packages/shared-crypto/identity';
import { processTask, terminalFail } from './process';
import type { components } from '../../../contracts/generated/api-types';
const rt = new Runtime(),
  keys = createRemoteJWKSet(new URL(env('JWKS_URL')), {
    cooldownDuration: 0,
    timeoutDuration: 3000,
  });
async function boot() {
  await rt.start();
  const u = new URL(env('REDIS_URL'));
  const worker = new Worker(
    'media-processing',
    (job) =>
      ctx.run(job.data.traceId, async () => {
        log.info({ taskId: job.data.taskId, attempt: job.attemptsMade + 1 }, 'processing started');
        const end = jobs.startTimer();
        try {
          const gen = jobGeneration(job.data.taskId, job.id);
          if (gen === undefined) throw Error('Invalid queue job identity');
          await processTask(rt, job.data.taskId, gen);
          log.info({ taskId: job.data.taskId }, 'processing finished');
        } catch (error) {
          log.warn(
            { taskId: job.data.taskId, attempt: job.attemptsMade + 1 },
            'processing attempt failed',
          );
          throw error;
        } finally {
          end();
        }
      }),
    {
      connection: {
        host: u.hostname,
        port: Number(u.port) || 6379,
        password: decodeURIComponent(u.password),
        maxRetriesPerRequest: null,
      },
      concurrency: 2,
      maxStalledCount: 1,
    },
  );
  worker.on('error', () => log.error('queue worker error'));
  worker.on('failed', (j) => {
    const gen = j ? jobGeneration(j.data.taskId, j.id) : undefined;
    if (j && gen !== undefined && j.attemptsMade >= (j.opts.attempts ?? 1))
      void terminalFail(rt, j.data.taskId, gen).catch(() => log.error('terminal update deferred'));
  });
  const app = new Elysia({ serve: { maxRequestBodySize: 16384 } })
    .onError(({ error, set, request }) => {
      const f = error instanceof Fault ? error : new Fault(500, 'ERR_INTERNAL', 'Request failed');
      set.status = f.status;
      set.headers['content-type'] = 'application/problem+json';
      return {
        statusCode: f.status,
        errorCode: f.code,
        message: f.message,
        traceId: correlation(request.headers.get('x-request-id') || undefined),
        timestamp: new Date().toISOString(),
      };
    })
    .get('/metrics', async ({ request, set }) => {
      if (!authorizeMetric(request.headers.get('authorization')))
        throw new Fault(401, 'ERR_METRICS_AUTH', 'Authentication required');
      set.headers['content-type'] = registry.contentType;
      return await renderMetrics(rt);
    })
    .get('/health', async () => {
      try {
        await rt.ready();
        if (!worker.isRunning()) throw Error('not running');
        return { ok: true };
      } catch {
        throw new Fault(503, 'ERR_READY', 'Dependencies unavailable');
      }
    })
    .post(
      '/internal/v1/tasks/sync-probe',
      async ({ request }) => {
        const h = request.headers,
          raw = Buffer.from(await request.arrayBuffer());
        if (raw.length > 4096) throw new Fault(413, 'ERR_SIZE', 'Message too large');
        const id = h.get('x-request-id') || '';
        return ctx.run(id, async () => {
          // Only a signed first-party request can trigger an unknown-kid network refresh.
          await verifyMessage(
            env('INTERNAL_HMAC'),
            'worker:probe',
            id,
            h.get('x-timestamp') || '',
            h.get('x-signature-256') || '',
            raw,
            rt.consume,
          );
          const tok = h.get('authorization') || '';
          let sub;
          try {
            if (!tok.startsWith('Bearer ')) throw Error();
            const { payload } = await jwtVerify(
              tok.slice(7),
              keys,
              accessPolicy(env('TOKEN_ISSUER'), 'pulseflow-worker'),
            );
            if (!payload.sub || !uuid4.test(payload.sub) || payload.role !== 'PROBE') throw Error();
            sub = payload.sub;
          } catch {
            throw new Fault(401, 'ERR_AUTH', 'Authentication failed');
          }
          let data: components['schemas']['Probe'];
          try {
            data = JSON.parse(raw.toString());
            if (!uuid4.test(data.taskId)) throw Error();
          } catch {
            throw new Fault(400, 'ERR_BODY', 'Invalid probe');
          }
          const row = await rt.own(data.taskId, sub);
          const stat = await rt.s3.statObject(RAW, row.source_s3_key);
          return { bytes: stat.size, mime: row.mime };
        });
      },
      { parse: 'none' },
    )
    .listen({ port: 3001, hostname: '0.0.0.0' });
  let stopped = false;
  const recovery = (async () => {
    let cursor = '00000000-0000-0000-0000-000000000000';
    while (!stopped) {
      try {
        const rows = await rt.db.query<{ id: string; attempt_generation: number }[]>(
          "SELECT id,attempt_generation FROM tasks WHERE status IN ('PENDING','PROCESSING') AND created_at<now()-interval '30 seconds' AND id>$1 ORDER BY id LIMIT 50",
          [cursor],
        );
        for (const r of rows) {
          const j = await rt.queue.getJob(generationKey(r.id, r.attempt_generation));
          if (!j) {
            await rt.db.query(
              "INSERT INTO outbox(kind,task_id) VALUES('job',$1) ON CONFLICT DO NOTHING",
              [r.id],
            );
          } else if ((await j.getState()) === 'failed')
            await terminalFail(rt, r.id, r.attempt_generation);
        }
        cursor = rows.length === 50 ? rows[49].id : '00000000-0000-0000-0000-000000000000';
      } catch {
        log.warn('reconciliation deferred');
      }
      for (let i = 0; i < 20 && !stopped; i++) await Bun.sleep(250);
    }
  })();
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await app.stop();
    await worker.close();
    await recovery;
    await rt.close();
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  log.info('worker ready');
}
boot().catch((e: unknown) => {
  log.fatal({ code: e instanceof BucketError ? e.code : 'ERR_STARTUP' }, 'worker startup failed');
  process.exit(1);
});
