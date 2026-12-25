import { generationKey } from './admin';
import { dispatchWebhook } from './webhooks';
import { type Runtime, type Row, ctx, log, RAW } from './index';
export async function deliver(rt: Runtime) {
  return rt.db.transaction(async (tx) => {
    const [w] = await tx.query<{ id: string; kind: string; task_id: string }[]>(
      'SELECT * FROM outbox ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1',
    );
    if (!w) return false;
    const [r] = await tx.query<Row[]>('SELECT * FROM tasks WHERE id=$1', [w.task_id]);
    await ctx.run(r.trace_id, async () => {
      const gen = r.attempt_generation;
      const jobId = generationKey(r.id, gen);
      const data = { taskId: r.id, traceId: r.trace_id, generation: gen };
      if (w.kind === 'job') {
        await rt.queue.add('process', data, {
          jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: { age: 86400, count: 10000 },
          removeOnFail: { age: 604800, count: 10000 },
        });
        if (gen > 0) await rt.dlq.remove(generationKey(r.id, gen - 1));
      } else if (w.kind === 'dlq') {
        await rt.dlq.add(
          'failed',
          { ...data, reason: r.error_message },
          { jobId, removeOnComplete: { age: 604800 } },
        );
      } else {
        await rt.redis.publish(
          'task.events',
          JSON.stringify({ ...data, userId: r.user_id, status: r.status, metrics: r.metrics }),
        );
      }
      await tx.query('DELETE FROM outbox WHERE id=$1', [w.id]);
    });
    return true;
  });
}
export async function collect(rt: Runtime) {
  await rt.db.transaction(async (tx) => {
    const [row] = await tx.query<{ id: string }[]>(
      'SELECT id FROM staging WHERE expires_at<now() LIMIT 1 FOR UPDATE SKIP LOCKED',
    );
    if (row) {
      await rt.s3.removeObject(RAW, row.id);
      await tx.query('DELETE FROM staging WHERE id=$1', [row.id]);
    }
  });
  await rt.db.query('DELETE FROM refresh_sessions WHERE expires_at<now()');
}
export function dispatcher(rt: Runtime) {
  let stop = false;
  let wake = 0,
    hookWake = 0;
  const done = (async () => {
    while (!stop) {
      try {
        let i = 0;
        while (!stop && i++ < 25 && (await deliver(rt))) {}
        if (Date.now() > hookWake) {
          let n = 0;
          while (!stop && n++ < 10 && (await dispatchWebhook(rt))) {}
          hookWake = Date.now() + 1000;
        }
        if (Date.now() > wake) {
          await collect(rt);
          wake = Date.now() + 60000;
        }
      } catch {
        log.warn('outbox delivery deferred');
      }
      if (!stop) await new Promise((r) => setTimeout(r, 250));
    }
  })();
  return async () => {
    stop = true;
    await done;
  };
}
