import { test, expect } from '@playwright/test';
import './reset-rate';
import { admin, openAdminNav } from './admin';

test('order history date pickers allow a date older than 31 days', async ({ page, baseURL }) => {
  expect((await page.request.post('/api/admin/session', { headers: { Origin: baseURL! }, data: admin })).status()).toBe(200);
  await page.goto('/admin');
  await openAdminNav(page);
  await page.getByRole('navigation', { name: /^(Administration navigation|التنقل الإداري)$/ })
    .getByRole('button', { name: /^(Order history|سجل الطلبات)$/ }).click();
  await page.getByLabel(/History period|فترة السجل/).selectOption('custom');
  const from = page.getByLabel(/^(From|من)$/);
  await expect(from).toBeVisible();
  await expect(from).not.toHaveAttribute('min');
  await from.fill('2020-01-15');
  await expect(from).toHaveValue('2020-01-15');
  await expect(page.getByText(/last 31 days only|آخر ٣١ يوماً فقط/)).toHaveCount(0);
});
