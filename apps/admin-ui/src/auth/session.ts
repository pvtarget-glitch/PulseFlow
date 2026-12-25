export type Pair = { accessToken: string; refreshToken: string; expiresIn: number };
async function request(path: string, body: unknown) {
  const r = await fetch('/api/v1/' + path, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error('Session unavailable (' + r.status + ').');
  return r.json();
}
export async function exchange() {
  const r = await request('admin-auth/exchange', {});
  return r.authenticated ? (r as Pair) : null;
}
export const refresh = (pair: Pair): Promise<Pair> =>
  request('auth/refresh', { refreshToken: pair.refreshToken });
export const logout = (pair: Pair) =>
  request('admin-auth/logout', { refreshToken: pair.refreshToken });
