import { metricRoutes } from '../../contracts/generated/metric-routes';
import { collectDefaultMetrics, Registry, Counter, Histogram, Gauge } from 'prom-client';
import { timingSafeEqual } from 'node:crypto';
import type { Runtime } from './index';
export const registry = new Registry();
collectDefaultMetrics({ register: registry });
const buckets = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];
export const requests = new Counter({
  name: 'pulseflow_http_requests_total',
  help: 'Completed gateway responses.',
  labelNames: ['method', 'route', 'status_code'],
  registers: [registry],
});
export const latency = new Histogram({
  name: 'pulseflow_http_request_duration_seconds',
  help: 'Gateway response time.',
  labelNames: ['method', 'route'],
  buckets,
  registers: [registry],
});
export const tasksCreated = new Counter({
  name: 'pulseflow_tasks_created_total',
  help: 'New, charged tasks; replay does not increment.',
  labelNames: ['status'],
  registers: [registry],
});
export const jobs = new Histogram({
  name: 'pulseflow_worker_job_duration_seconds',
  help: 'Elapsed worker attempt time including failures.',
  buckets,
  registers: [registry],
});
export const storageTime = new Histogram({
  name: 'pulseflow_s3_operation_duration_seconds',
  help: 'Storage request time by logical bucket role.',
  labelNames: ['operation', 'bucket'],
  buckets,
  registers: [registry],
});
const queues = new Gauge({
  name: 'pulseflow_bullmq_queue_jobs',
  help: 'Jobs observed during scrape.',
  labelNames: ['queue', 'state'],
  registers: [registry],
});
export function authorizeMetric(
  header: string | null | undefined,
  secret = process.env.METRICS_BEARER_TOKEN,
) {
  if (!secret || secret.length < 32 || !header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7)),
    b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function httpLabel(method: string, route: unknown) {
  const m = ['GET', 'POST', 'PATCH', 'HEAD', 'OPTIONS'].includes(method) ? method : 'OTHER';
  // Express route.path is a controller route template, never the incoming URL.
  const candidate = typeof route === 'string' ? (route.startsWith('/') ? route : '/' + route) : '';
  const path = metricRoutes.has(candidate) ? candidate : 'unmatched';
  return { method: m, route: path };
}
export async function renderMetrics(rt: Runtime) {
  const [counts, dead] = await Promise.all([
    rt.queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
    rt.dlq.getWaitingCount(),
  ]);
  for (const key of ['waiting', 'active', 'delayed', 'failed'])
    queues.set({ queue: 'processing', state: key }, counts[key] ?? 0);
  queues.set({ queue: 'dead-letter', state: 'dlq' }, dead);
  return registry.metrics();
}
