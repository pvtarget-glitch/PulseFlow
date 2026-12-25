import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { data, type Api } from '../api/client';
import { Feedback, useLoad } from '../components/common';
type Event = { taskId: string; status: string; at: string };
export function OverviewPage({ api, token }: { api: Api; token: string }) {
  const s = useLoad(() => data(api.GET('/api/v1/admin/overview')), [api]);
  const [events, set] = useState<Event[]>([]),
    [live, conn] = useState('Connecting');
  useEffect(() => {
    const socket = io(location.origin + '/admin', { auth: { token }, transports: ['websocket'] });
    socket.on('connect', () => conn('Connected'));
    socket.on('disconnect', () => conn('Disconnected'));
    socket.on('connect_error', () => conn('Disconnected'));
    socket.on('admin.task', (e: Event) => set((x) => [e, ...x].slice(0, 40)));
    return () => {
      socket.disconnect();
    };
  }, [token]);
  return (
    <>
      <div className="title">
        <div>
          <p className="eyebrow">01 / OPERATIONS</p>
          <h1>System overview</h1>
        </div>
        <button onClick={s.reload}>Refresh</button>
      </div>
      <Feedback error={s.error} loading={!s.value} retry={s.reload} />
      {s.value && (
        <>
          <h2>Service health</h2>
          <div className="gridcards">
            {Object.entries(s.value.dependencies).map(([k, v]) => (
              <article key={k}>
                <span>{k}</span>
                <strong className={v ? 'good' : 'bad'}>{v ? 'Healthy' : 'Unavailable'}</strong>
              </article>
            ))}
          </div>
          <h2>Processing</h2>
          <div className="gridcards">
            {Object.entries(s.value.tasks ?? {}).map(([k, n]) => (
              <article key={k}>
                <span>{k}</span>
                <strong>{n}</strong>
              </article>
            ))}
          </div>
          <h2>Queue depth</h2>
          <div className="pills">
            {Object.entries(s.value.queue ?? {}).map(([k, v]) => (
              <span key={k}>
                {k}: {v}
              </span>
            ))}
            <span>DLQ: {s.value.dlq ?? 'Unavailable'}</span>
          </div>
        </>
      )}
      <h2>
        Live activity <small>{live}</small>
      </h2>
      {events.length ? (
        <ol>
          {events.map((e, i) => (
            <li key={i}>
              {e.status} · {e.taskId} · {new Date(e.at).toLocaleTimeString()}
            </li>
          ))}
        </ol>
      ) : (
        <p className="empty">Terminal task events will appear here while this view is open.</p>
      )}
    </>
  );
}
