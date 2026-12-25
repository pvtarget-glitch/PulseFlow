import { useState } from 'react';
import { data, type Api, type Task, type Dlq } from '../api/client';
import { Feedback, Json, Modal, Pages, useLoad } from '../components/common';
const statuses = ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'] as const;
export function TasksDlqPage({ api }: { api: Api }) {
  const [mode, tab] = useState('tasks'),
    [offset, go] = useState(0),
    [filter, setFilter] = useState(''),
    [search, setSearch] = useState(''),
    [status, change] = useState<Task['status'] | ''>(''),
    [detail, show] = useState<Task | null>(null),
    [confirm, ask] = useState<Dlq | null>(null),
    [busy, wait] = useState(false),
    [msg, notify] = useState('');
  const tasks = useLoad(
    () =>
      data(
        api.GET('/api/v1/admin/tasks', {
          params: {
            query: { limit: 20, offset, status: status || undefined, search: search || undefined },
          },
        }),
      ),
    [api, offset, status, search],
  );
  const dlq = useLoad(
    () => data(api.GET('/api/v1/admin/dlq', { params: { query: { limit: 20, offset } } })),
    [api, offset],
  );
  const trace = useLoad(
    () =>
      detail
        ? data(api.GET('/api/v1/admin/tasks/{id}/trace', { params: { path: { id: detail.id } } }))
        : Promise.resolve(null),
    [api, detail?.id ?? ''],
  );
  const current = mode === 'tasks' ? tasks : dlq;
  async function retry() {
    if (!confirm || busy) return;
    wait(true);
    try {
      const v = await data(
        api.POST('/api/v1/admin/dlq/{jobId}/retry', { params: { path: { jobId: confirm.jobId } } }),
      );
      notify(v.replayed ? 'Retry already recorded.' : 'Task queued for retry.');
      ask(null);
      dlq.reload();
      tasks.reload();
    } catch {
      notify('Retry failed. Reload the queue before trying again.');
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <p className="eyebrow">02 / PROCESSING</p>
      <h1>Tasks & dead letters</h1>
      <div className="pills">
        {['tasks', 'dlq'].map((m) => (
          <button
            key={m}
            aria-pressed={mode === m}
            onClick={() => {
              tab(m);
              go(0);
            }}
          >
            {m === 'tasks' ? 'Tasks' : 'Dead letters'}
          </button>
        ))}
      </div>
      {mode === 'tasks' && (
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(filter);
            go(0);
          }}
        >
          <label>
            Task ID or idempotency key
            <input value={filter} maxLength={128} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <label>
            Status
            <select
              value={status}
              onChange={(e) => {
                change(e.target.value as typeof status);
                go(0);
              }}
            >
              <option value="">All statuses</option>
              {statuses.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <button>Apply</button>
        </form>
      )}
      <Feedback error={current.error} loading={!current.value} retry={current.reload} />
      {current.value && (
        <>
          <div className="tablebox">
            <table>
              <thead>
                <tr>
                  <th>Task</th>
                  <th>{mode === 'tasks' ? 'Status' : 'Reason'}</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {mode === 'tasks'
                  ? tasks.value?.items.map((t) => (
                      <tr key={t.id}>
                        <td>{t.id}</td>
                        <td>{t.status}</td>
                        <td>
                          <button onClick={() => show(t)}>Inspect</button>
                        </td>
                      </tr>
                    ))
                  : dlq.value?.items.map((d) => (
                      <tr key={d.jobId}>
                        <td>{d.taskId}</td>
                        <td>
                          {d.reason} · {d.attempts ?? '?'} attempts
                        </td>
                        <td>
                          <button onClick={() => ask(d)}>Retry job</button>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          {!current.value.items.length && <p className="empty">No records match this view.</p>}
          <Pages n={offset} size={20} count={current.value.items.length} go={go} />
        </>
      )}
      <p role="status">{msg}</p>
      {detail && (
        <Modal title="Task trace" onClose={() => show(null)}>
          <Feedback error={trace.error} loading={!trace.value} retry={trace.reload} />
          {trace.value && <Json value={trace.value} />}
        </Modal>
      )}
      {confirm && (
        <Modal title="Retry this task?" onClose={() => !busy && ask(null)}>
          <p>
            Queue another processing attempt for {confirm.taskId}. Its owner will not be charged
            again.
          </p>
          <button disabled={busy} onClick={retry}>
            Confirm retry
          </button>
        </Modal>
      )}
    </>
  );
}
