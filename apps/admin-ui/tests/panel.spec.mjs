import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const accounts = new Map(
  readFileSync(new URL('../../../.local/demo-accounts', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split(' ')),
);
async function login(page, name) {
  await page.goto('/admin/');
  await page.getByRole('link', { name: 'Sign in with Keycloak' }).click();
  await page.locator('#username').fill(name);
  await page.locator('#password').fill(accounts.get(name));
  const exchanged=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/admin-auth/exchange'&&r.status()===200);
  await page.locator('#kc-login').click();
  return (await (await exchanged).json()).accessToken;
}
test('operator: real OIDC, live stream, inspect, quota and filtered audit', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const token=await login(page, 'admin@pulseflow.io');
  await expect(page.getByRole('heading', { name: 'System overview' })).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  const response=await page.request.post('http://localhost:3000/api/v1/tasks',{headers:{authorization:'Bearer '+token,'idempotency-key':'panel-'+crypto.randomUUID()},multipart:{file:{name:'example.txt',mimeType:'text/plain',buffer:Buffer.from('Panel acceptance')}}});
  expect(response.status()).toBe(201);const {id}=await response.json();
  await expect(page.getByRole('listitem').filter({hasText:id})).toContainText('COMPLETED',{timeout:30000});
  await page.getByRole('button', { name: 'Tasks & DLQ' }).click();
  await page.getByRole('row').filter({hasText:id}).getByRole('button',{name:'Inspect'}).click();await expect(page.getByRole('dialog')).toContainText('read-hash');await page.getByRole('button',{name:'Close dialog'}).click();
  await page.getByRole('button', { name: 'Dead letters' }).click();
  await expect(page.getByRole('columnheader', { name: 'Reason' })).toBeVisible();
  await page.getByRole('button', { name: 'Users & quotas' }).click();
  await page
    .getByRole('row')
    .filter({ hasText: 'admin@pulseflow.io' })
    .getByRole('button', { name: 'Edit quota' })
    .click();
  await page.getByLabel('Quota limit').fill('105');
  await page.getByRole('button', { name: 'Confirm change' }).click();
  await expect(page.getByText('Quota updated.')).toBeVisible();
  await page.getByRole('button', { name: 'Audit log' }).click();
  await page.getByLabel('Action', { exact: true }).fill('ADMIN_QUOTA_UPDATED');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('button', { name: 'ADMIN_QUOTA_UPDATED', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toContainText('105');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBeTruthy();
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  expect(errors).toEqual([]);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in with Keycloak' })).toBeVisible();
});
test('signed-in ordinary user receives a usable 403 and can sign out', async ({ page }) => {
  await login(page, 'dev@pulseflow.io');
  await expect(page.getByRole('heading', { name: '403 · Access denied' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in with Keycloak' })).toBeVisible();
});
