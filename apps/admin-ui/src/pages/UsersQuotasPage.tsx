import { useState } from 'react';
import { data, type Api, type User } from '../api/client';
import { Feedback, Modal, Pages, useLoad } from '../components/common';
export function UsersQuotasPage({ api }: { api: Api }) {
  const [offset, go] = useState(0),
    [user, select] = useState<User | null>(null),
    [limit, set] = useState(''),
    [reset, toggle] = useState(false),
    [busy, wait] = useState(false),
    [msg, notify] = useState('');
  const s = useLoad(
    () => data(api.GET('/api/v1/admin/users', { params: { query: { limit: 20, offset } } })),
    [api, offset],
  );
  async function save() {
    if (!user || busy) return;
    wait(true);
    try {
      await data(
        api.PATCH('/api/v1/admin/users/{id}/quota', {
          params: { path: { id: user.id } },
          body: { quota_limit: Number(limit), ...(reset ? { reset: true as const } : {}) },
        }),
      );
      select(null);
      notify('Quota updated.');
      s.reload();
    } catch {
      notify('Quota could not be updated.');
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <p className="eyebrow">03 / ACCESS</p>
      <h1>Users & quotas</h1>
      <p>Manage capacity without changing a user’s role.</p>
      <Feedback error={s.error} loading={!s.value} retry={s.reload} />
      {s.value && (
        <>
          <div className="tablebox">
            <table>
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Usage / limit</th>
                  <th>Telegram</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {s.value.items.map((u) => (
                  <tr key={u.id}>
                    <td>{u.email}</td>
                    <td>{u.role}</td>
                    <td>
                      {u.quota_used} / {u.quota_limit}
                    </td>
                    <td>{u.telegramLinked ? 'Linked' : 'Not linked'}</td>
                    <td>
                      <button
                        onClick={() => {
                          select(u);
                          set(String(u.quota_limit));
                          toggle(false);
                        }}
                      >
                        Edit quota
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pages n={offset} size={20} count={s.value.items.length} go={go} />
        </>
      )}
      <p role="status">{msg}</p>
      {user && (
        <Modal title="Edit quota" onClose={() => !busy && select(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <p>{user.email}</p>
            <label>
              Quota limit
              <input
                type="number"
                min="0"
                max="2147483647"
                step="1"
                required
                value={limit}
                onChange={(e) => set(e.target.value)}
              />
            </label>
            <label className="check">
              <input type="checkbox" checked={reset} onChange={(e) => toggle(e.target.checked)} />
              Reset current usage to zero
            </label>
            <button disabled={busy}>Confirm change</button>
          </form>
        </Modal>
      )}
    </>
  );
}
