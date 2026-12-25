import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { apiClient, data } from './api/client';
import { exchange, refresh, logout, type Pair } from './auth/session';
import { OverviewPage } from './pages/OverviewPage';
import { TasksDlqPage } from './pages/TasksDlqPage';
import { UsersQuotasPage } from './pages/UsersQuotasPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import './style.css';
const pages = ['Overview', 'Tasks & DLQ', 'Users & quotas', 'Audit log'];
function App() {
  const [pair, set] = useState<Pair | null>(null),
    [state, setState] = useState('loading'),
    [page, nav] = useState(0);
  useEffect(() => {
    void exchange().then(
      (v) => {
        set(v);
        setState(v ? 'loading' : 'guest');
      },
      () => setState('error'),
    );
  }, []);
  const api = useMemo(() => apiClient(pair?.accessToken ?? ''), [pair?.accessToken]);
  useEffect(() => {
    if (!pair) return;
    let active = true;
    void data(api.GET('/api/v1/users/me')).then(
      (u) => {
        if (active) setState(u.role === 'ADMIN' ? 'admin' : 'denied');
      },
      () => {
        if (active) setState('error');
      },
    );
    const t = setTimeout(
      () => {
        void refresh(pair).then(
          (v) => {
            if (active) set(v);
          },
          () => {
            if (active) {
              set(null);
              setState('guest');
            }
          },
        );
      },
      Math.max(1000, (pair.expiresIn - 60) * 1000),
    );
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [pair, api]);
  const signout = () => {
    if (pair) void logout(pair).catch(() => {});
    set(null);
    nav(0);
    setState('guest');
  };
  return (
    <>
      <header className="mast">
        <div className="mark" aria-hidden="true">
          ∿
        </div>
        <div>
          <b>PulseFlow</b>
          <span>Operations console</span>
        </div>
        {pair && <button onClick={signout}>Sign out</button>}
      </header>
      {state === 'admin' && pair ? (
        <div className="shell">
          <nav aria-label="Console sections">
            {pages.map((v, i) => (
              <button key={v} aria-current={page === i ? 'page' : undefined} onClick={() => nav(i)}>
                {v}
              </button>
            ))}
          </nav>
          <main>
            {
              [
                <OverviewPage key="overview" api={api} token={pair.accessToken} />,
                <TasksDlqPage key="tasks" api={api} />,
                <UsersQuotasPage key="users" api={api} />,
                <AuditLogsPage key="audit" api={api} />,
              ][page]
            }
          </main>
        </div>
      ) : (
        <main className="welcome">
          <p className="eyebrow">PULSEFLOW / OPERATOR ACCESS</p>
          <h1>
            {state === 'denied'
              ? '403 · Access denied'
              : state === 'loading'
                ? 'Checking session…'
                : state === 'error'
                  ? 'Service unavailable'
                  : 'Operations console'}
          </h1>
          <p>
            {state === 'denied'
              ? 'This account does not have the ADMIN role.'
              : state === 'guest'
                ? 'Sign in to inspect jobs, recover failed work and manage quotas.'
                : ''}
          </p>
          {state === 'guest' && (
            <a className="primary" href="/api/v1/admin-auth/login">
              Sign in with Keycloak
            </a>
          )}
          {state === 'error' && <button onClick={() => location.reload()}>Try again</button>}
        </main>
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
