import { useEffect, useRef, useState, type ReactNode } from 'react';
export function useLoad<T>(loader: () => Promise<T>, deps: (string | number | object)[]) {
  const [state, set] = useState<{ value?: T; error?: string }>({}),
    [n, again] = useState(0);
  useEffect(() => {
    let active = true;
    set({});
    void loader().then(
      (value) => {
        if (active) set({ value });
      },
      () => {
        if (active) set({ error: 'Unable to load this view. Check the service and try again.' });
      },
    );
    return () => {
      active = false;
    };
  }, [...deps, n]);
  return { ...state, reload: () => again((n) => n + 1) };
}
export function Feedback({
  error,
  loading,
  retry,
}: {
  error?: string;
  loading?: boolean;
  retry: () => void;
}) {
  return error ? (
    <p role="alert">
      {error} <button onClick={retry}>Retry</button>
    </p>
  ) : loading ? (
    <p role="status">Loading…</p>
  ) : null;
}
export function Pages({
  n,
  size,
  count,
  go,
}: {
  n: number;
  size: number;
  count: number;
  go: (n: number) => void;
}) {
  return (
    <div className="pager">
      <button disabled={!n} onClick={() => go(Math.max(0, n - size))}>
        Previous
      </button>
      <span>Page {Math.floor(n / size) + 1}</span>
      <button disabled={count < size} onClick={() => go(n + size)}>
        Next
      </button>
    </div>
  );
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onCancel={onClose} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button onClick={onClose} aria-label="Close dialog">
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
export const Json = ({ value }: { value: unknown }) => <pre>{JSON.stringify(value, null, 2)}</pre>;
