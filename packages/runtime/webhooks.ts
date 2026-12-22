import type { Runtime } from './index';
import { Fault } from '../shared-crypto';
import { uuid4 } from '../shared-crypto/identity';
type Source = { secret: string; owner?: string };
export function sources(secret: string, owner?: string, extra?: string) {
  const items = new Map<string, Source>(),
    keys = new Set<string>();
  function add(name: string, v: Source) {
    if (
      !/^[a-z][a-z0-9-]{0,31}$/.test(name) ||
      items.has(name) ||
      !v ||
      typeof v.secret !== 'string' ||
      v.secret.length < 32 ||
      keys.has(v.secret) ||
      (v.owner !== undefined && !uuid4.test(v.owner))
    )
      throw Error('Invalid webhook source configuration');
    items.set(name, v);
    keys.add(v.secret);
  }
  add('external', { secret, ...(owner ? { owner } : {}) });
  if (extra) {
    const cfg = JSON.parse(extra) as Record<string, Source>;
    for (const [k, v] of Object.entries(cfg)) add(k, v);
  }
  return items;
}
export function intent(source: Source, payload: Record<string, unknown>) {
  if (payload.type !== 'media.reconcile') return {};
  if (!source.owner)
    throw new Fault(403, 'ERR_WEBHOOK_ROUTE', 'This source cannot schedule media work');
  if (typeof payload.taskId !== 'string' || !uuid4.test(payload.taskId))
    throw new Fault(400, 'ERR_PAYLOAD', 'Expected a task UUID');
  return { dispatchState: 'pending', routeOwner: source.owner, routeTask: payload.taskId };
}
export const enqueueForOwner =
  "INSERT INTO outbox(kind,task_id) SELECT 'job',id FROM tasks WHERE id=$1 AND user_id=$2 AND status IN ('PENDING','PROCESSING') ON CONFLICT DO NOTHING";
export async function dispatchWebhook(rt: Runtime) {
  const coll = rt.events.collection('webhook_events');
  const e = await coll.findOne(
    { dispatchState: 'pending' },
    { sort: { receivedAt: 1 }, projection: { routeOwner: 1, routeTask: 1 } },
  );
  if (!e) return false;
  await rt.db.query(enqueueForOwner, [e.routeTask, e.routeOwner]);
  await coll.updateOne(
    { _id: e._id, dispatchState: 'pending' },
    { $set: { dispatchState: 'handled', handledAt: new Date() } },
  );
  return true;
}
