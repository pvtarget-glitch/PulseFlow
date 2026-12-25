import { Fault } from '../shared-crypto';
import { uuid4 } from '../shared-crypto/identity';
import type { EntityManager } from 'typeorm';
export const generationKey = (id: string, n: number) => (n ? id + '-r' + n : id);
export const adminID = (id: string) => {
  if (!uuid4.test(id)) throw new Fault(400, 'ERR_ID', 'Invalid identifier');
  return id;
};
export function page(q: Record<string, unknown>) {
  const l = q.limit ?? '25',
    o = q.offset ?? '0';
  if (
    typeof l !== 'string' ||
    typeof o !== 'string' ||
    !/^\d{1,3}$/.test(l) ||
    !/^\d{1,8}$/.test(o) ||
    +l < 1 ||
    +l > 100
  )
    throw new Fault(400, 'ERR_FILTER', 'Invalid page');
  return { limit: +l, offset: +o };
}
export function quotaEdit(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new Fault(400, 'ERR_QUOTA_EDIT', 'Invalid quota edit');
  const v = body as Record<string, unknown>,
    n = v.quota_limit,
    reset = v.reset;
  if (
    Object.keys(v).some((k) => !['quota_limit', 'reset'].includes(k)) ||
    (n === undefined && reset !== true) ||
    (n !== undefined &&
      (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 2147483647)) ||
    (reset !== undefined && reset !== true)
  )
    throw new Fault(400, 'ERR_QUOTA_EDIT', 'Invalid quota edit');
  return { limit: n as number | undefined, reset: reset === true };
}
export function parseJob(job: string) {
  const m = /^([0-9a-f-]{36})(?:-r([1-9]\d{0,8}))?$/.exec(job);
  if (!m) throw new Fault(400, 'ERR_ID', 'Invalid job identifier');
  return { id: adminID(m[1]), generation: Number(m[2] || 0) };
}
/** Retry generation belongs to BullMQ transport metadata, not the v1.0 wire payload. */
export function jobGeneration(taskId: string, key: string | undefined) {
  if (!key) return undefined;
  try {
    const v = parseJob(key);
    return v.id === taskId ? v.generation : undefined;
  } catch {
    return undefined;
  }
}
export async function editQuota(
  tx: EntityManager,
  actor: string,
  id: string,
  v: ReturnType<typeof quotaEdit>,
) {
  const [before] = await tx.query(
    'SELECT quota_limit,quota_used FROM users WHERE id=$1 FOR UPDATE',
    [id],
  );
  if (!before) throw new Fault(404, 'ERR_NOT_FOUND', 'User not found');
  const [after] = await tx.query(
    'WITH x AS (UPDATE users SET quota_limit=COALESCE($2::int,quota_limit),quota_used=CASE WHEN $3::bool THEN 0 ELSE quota_used END,updated_at=now() WHERE id=$1 RETURNING quota_limit,quota_used) SELECT * FROM x',
    [id, v.limit ?? null, v.reset],
  );
  await tx.query(
    "INSERT INTO audit_logs(actor_id,action,resource_id,metadata) VALUES($1,'ADMIN_QUOTA_UPDATED',$2,$3)",
    [actor, id, JSON.stringify({ before, after })],
  );
  return after;
}
export async function retryGeneration(
  tx: EntityManager,
  actor: string,
  id: string,
  gen: number,
  inDlq: () => Promise<boolean>,
) {
  const [t] = await tx.query('SELECT status,attempt_generation FROM tasks WHERE id=$1 FOR UPDATE', [
    id,
  ]);
  if (!t) throw new Fault(404, 'ERR_NOT_FOUND', 'Task not found');
  if (t.attempt_generation > gen)
    return { taskId: id, generation: t.attempt_generation, replayed: true };
  if (t.status !== 'FAILED' || gen !== t.attempt_generation || !(await inDlq()))
    throw new Fault(409, 'ERR_RETRY_STATE', 'Task is not in this dead-letter generation');
  await tx.query(
    "UPDATE tasks SET status='PENDING',completed_at=NULL,error_message=NULL,attempt_generation=attempt_generation+1 WHERE id=$1",
    [id],
  );
  await tx.query("DELETE FROM outbox WHERE task_id=$1 AND kind IN ('terminal','dlq')", [id]);
  await tx.query("INSERT INTO outbox(kind,task_id) VALUES('job',$1) ON CONFLICT DO NOTHING", [id]);
  await tx.query(
    "INSERT INTO audit_logs(actor_id,action,resource_id,metadata) VALUES($1,'ADMIN_DLQ_RETRY',$2,$3)",
    [actor, id, JSON.stringify({ generation: gen + 1 })],
  );
  return { taskId: id, generation: gen + 1, replayed: false };
}
