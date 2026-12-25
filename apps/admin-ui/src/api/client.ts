import createClient from 'openapi-fetch';
import type { paths, components } from '../../../../contracts/generated/api-types';
export const apiClient = (token: string) =>
  createClient<paths>({
    baseUrl: location.origin,
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    cache: 'no-store',
  });
export type Api = ReturnType<typeof apiClient>;
export type User = components['schemas']['AdminUser'];
export type Task = components['schemas']['AdminTask'];
export type Audit = components['schemas']['AdminAudit'];
export type Dlq = components['schemas']['AdminDlq'];
export async function data<T>(promise: Promise<{ data?: T; response: Response }>): Promise<T> {
  const r = await promise;
  if (!r.response.ok || r.data === undefined)
    throw Error('Request failed (' + r.response.status + ').');
  return r.data;
}
