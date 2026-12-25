import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Req,
  Body,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { Access, rt, Roles, type UserReq } from './auth';
import {
  adminID,
  page,
  quotaEdit,
  editQuota,
  retryGeneration,
  parseJob,
} from '../../../packages/runtime/admin';
import { Fault } from '../../../packages/shared-crypto';
const taskColumns =
  'id,user_id,status,mime,created_at,completed_at,trace_id,metrics,attempt_generation';
const invalid = () => new Fault(400, 'ERR_FILTER', 'Invalid filter');
const text = (v: unknown) => {
  if (v === undefined) return null;
  if (typeof v !== 'string' || v.length > 128) throw invalid();
  return v;
};
@Controller('api/v1/admin')
@Roles('ADMIN')
@UseGuards(Access)
export class Admin {
  @Get('overview') async overview() {
    const ready = async (f: () => Promise<unknown>) => {
      try {
        await f();
        return true;
      } catch {
        return false;
      }
    };
    const [postgres, mongo, redis, s3] = await Promise.all(
      [
        () => rt.db.query('SELECT 1'),
        () => rt.events.command({ ping: 1 }),
        () => rt.redis.ping(),
        () => Promise.all([rt.storage.raw, rt.storage.processed].map((b) => rt.s3.bucketExists(b))),
      ].map(ready),
    );
    const stats: Record<string, number> = { PENDING: 0, PROCESSING: 0, COMPLETED: 0, FAILED: 0 };
    if (postgres)
      for (const r of await rt.db.query(
        'SELECT status,count(*)::int AS n FROM tasks GROUP BY status',
      ))
        stats[r.status] = r.n;
    return {
      dependencies: { postgres, mongo, redis, s3 },
      tasks: postgres ? stats : null,
      queue: redis ? await rt.queue.getJobCounts('waiting', 'active', 'delayed', 'failed') : null,
      dlq: redis ? await rt.dlq.getWaitingCount() : null,
    };
  }
  @Get('tasks') async tasks(@Query() q: Record<string, unknown>) {
    const { limit, offset } = page(q),
      status = text(q.status),
      user = text(q.userId),
      search = text(q.search);
    if (status && !['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(status))
      throw invalid();
    if (user) adminID(user);
    const items = await rt.db.query(
      'SELECT ' +
        taskColumns +
        ' FROM tasks WHERE ($1::task_status IS NULL OR status=$1) AND ($2::uuid IS NULL OR user_id=$2) AND ($3::text IS NULL OR strpos(id::text,$3)>0 OR strpos(idempotency_key,$3)>0) ORDER BY created_at DESC,id LIMIT $4 OFFSET $5',
      [status, user, search, limit, offset],
    );
    return { items, limit, offset };
  }
  @Get('tasks/:id/trace') async trace(@Param('id') id: string) {
    const [task] = await rt.db.query('SELECT ' + taskColumns + ' FROM tasks WHERE id=$1', [
      adminID(id),
    ]);
    if (!task) throw new Fault(404, 'ERR_NOT_FOUND', 'Task not found');
    const trace = await rt.events
      .collection('processing_traces')
      .findOne(
        { taskId: id },
        {
          projection: {
            _id: 0,
            taskId: 1,
            traceId: 1,
            stages: 1,
            metrics: 1,
            finishedAt: 1,
            sha256: 1,
          },
        },
      );
    return { task, trace };
  }
  @Get('dlq') async dlq(@Query() q: Record<string, unknown>) {
    const { limit, offset } = page(q),
      jobs = await rt.dlq.getJobs(['waiting'], offset, offset + limit - 1, false);
    const items = await Promise.all(
      jobs.map(async (j) => ({
        jobId: j.id!,
        taskId: j.data.taskId,
        attempts: (await rt.queue.getJob(j.id!))?.attemptsMade ?? null,
        reason: 'Processing attempts exhausted',
        payload: { taskId: j.data.taskId, traceId: j.data.traceId },
      })),
    );
    return { items, limit, offset };
  }
  @Post('dlq/:jobId/retry') @HttpCode(200) retry(@Req() req: UserReq, @Param('jobId') job: string) {
    const { id, generation } = parseJob(job);
    return rt.db.transaction((tx) =>
      retryGeneration(tx, req.actor!.id, id, generation, async () => !!(await rt.dlq.getJob(job))),
    );
  }
  @Get('users') async users(@Query() q: Record<string, unknown>) {
    const { limit, offset } = page(q);
    const items = await rt.db.query(
      'SELECT id,email,role,telegram_chat_id IS NOT NULL AS "telegramLinked",quota_limit,quota_used FROM users ORDER BY created_at DESC,id LIMIT $1 OFFSET $2',
      [limit, offset],
    );
    return { items, limit, offset };
  }
  @Patch('users/:id/quota') quota(
    @Req() req: UserReq,
    @Param('id') id: string,
    @Body() v: unknown,
  ) {
    const edit = quotaEdit(v);
    return rt.db.transaction((tx) => editQuota(tx, req.actor!.id, adminID(id), edit));
  }
  @Get('audit-logs') async audits(@Query() q: Record<string, unknown>) {
    const { limit, offset } = page(q),
      action = text(q.action),
      actor = text(q.actorId);
    if (actor) adminID(actor);
    const items = await rt.db.query(
      `SELECT id,actor_id,action,resource_id,created_at,
    CASE WHEN action='ADMIN_QUOTA_UPDATED' THEN jsonb_build_object('before',metadata->'before','after',metadata->'after')
         WHEN action='ADMIN_DLQ_RETRY' THEN jsonb_build_object('generation',metadata->'generation') ELSE '{}'::jsonb END AS metadata
    FROM audit_logs WHERE ($1::text IS NULL OR action=$1) AND ($2::uuid IS NULL OR actor_id=$2) ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`,
      [action, actor, limit, offset],
    );
    return { items, limit, offset };
  }
}
