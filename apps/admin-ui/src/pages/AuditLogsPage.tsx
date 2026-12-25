import { useState } from 'react';
import { data, type Api, type Audit } from '../api/client';
import { Feedback, Modal, Json, Pages, useLoad } from '../components/common';
export function AuditLogsPage({ api }: { api: Api }) {
  const [off, go] = useState(0),
    [draft, set] = useState(''),
    [action, apply] = useState(''),
    [detail, show] = useState<Audit | null>(null);
  const s = useLoad(
    () =>
      data(
        api.GET('/api/v1/admin/audit-logs', {
          params: { query: { action: action || undefined, offset: off, limit: 20 } },
        }),
      ),
    [api, off, action],
  );
  return (
    <>
      <p className="eyebrow">04 / GOVERNANCE</p>
      <h1>Audit log</h1>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
          go(0);
        }}
      >
        <label>
          Action
          <input
            value={draft}
            onChange={(e) => set(e.target.value)}
            placeholder="ADMIN_QUOTA_UPDATED"
          />
        </label>
        <button>Filter</button>
      </form>
      <Feedback error={s.error} loading={!s.value} retry={s.reload} />
      {s.value && (
        <>
          <div className="tablebox">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Action</th>
                  <th>Resource</th>
                </tr>
              </thead>
              <tbody>
                {s.value.items.map((a) => (
                  <tr key={a.id}>
                    <td>{new Date(a.created_at).toLocaleString()}</td>
                    <td>
                      <button onClick={() => show(a)}>{a.action}</button>
                    </td>
                    <td>{a.resource_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pages n={off} size={20} count={s.value.items.length} go={go} />
        </>
      )}
      {detail && (
        <Modal title="Audit entry" onClose={() => show(null)}>
          <Json value={detail} />
        </Modal>
      )}
    </>
  );
}
