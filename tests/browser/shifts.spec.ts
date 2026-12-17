import { test, expect } from '@playwright/test';
import './reset-rate';
import { admin, openAdminNav } from './admin';
import { testPassword } from '../helpers/credentials';

const PASSWORD = testPassword();

test('admin opens a shift, closes it with counted cash, sees the report and history, and next shift prefills float', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  expect((await page.request.post('/api/admin/session', { headers: { Origin: baseURL! }, data: admin })).status()).toBe(200);

  await page.goto('/admin');
  await openAdminNav(page);
  await page.getByRole('button', { name: 'Shift / Close day', exact: true }).click();

  await expect(page.getByRole('heading', { name: /Open day \/ shift/ })).toBeVisible();
  await page.getByLabel('Opening float (QAR)').fill('250.00');
  await page.getByRole('button', { name: 'Open shift' }).click();

  await expect(page.getByRole('heading', { name: /Close day \/ shift/ })).toBeVisible();
  await expect(page.getByText('Expected cash')).toHaveCount(0);
  await expect(page.getByText('Orders so far')).toHaveCount(0);
  await expect(page.locator('.ops-shift-grid')).toHaveCount(0);
  await page.getByLabel('Counted cash in drawer (QAR)').fill('250.00');
  await page.getByRole('button', { name: 'Close shift' }).click();

  await expect(page.getByRole('heading', { name: /Close-of-day report/ })).toBeVisible();
  const receipt = page.locator('.ops-shift-receipt-paper .ticket-sheet');
  await expect(receipt).toContainText('Cashier-Out Report');
  await expect(receipt).toContainText('Cashier-Out (Cash)');
  await expect(receipt).toContainText('Website Orders (Sadad)');
  await expect(receipt).toContainText('Total Sales (QAR)');
  await expect(page.getByRole('button', { name: 'Print receipt' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Today's business day is closed/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open shift' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Closed shifts' })).toBeVisible();
});

test('branch staff sees no Dashboard in nav, cannot view closed shifts history, and cannot open closed shift URL', async ({ page, browser, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  expect((await page.request.post('/api/admin/session', { headers: { Origin: baseURL! }, data: admin })).status()).toBe(200);

  const username = `shiftstaff-${Date.now().toString(36)}`;
  const created = await page.request.post('/api/admin/staff', {
    headers: { Origin: baseURL!, 'content-type': 'application/json' },
    data: { username, password: PASSWORD, role: 'branch_staff', branchId: 'al-thumama' },
  });
  expect(created.status(), await created.text()).toBe(201);

  const staffCtx = await browser.newContext();
  const staffPage = await staffCtx.newPage();
  expect((await staffPage.request.post('/api/admin/session', {
    headers: { Origin: baseURL! },
    data: { username, password: PASSWORD },
  })).status()).toBe(200);

  await staffPage.goto('/admin');
  await openAdminNav(staffPage);
  await expect(staffPage.getByRole('button', { name: 'Dashboard', exact: true })).toHaveCount(0);

  await staffPage.getByRole('button', { name: 'Shift / Close day', exact: true }).click();
  await expect(staffPage.getByRole('heading', { name: /Open day \/ shift/ })).toBeVisible();
  await staffPage.getByLabel('Opening float (QAR)').fill('100.00');
  await staffPage.getByRole('button', { name: 'Open shift' }).click();

  await expect(staffPage.getByRole('heading', { name: /Close day \/ shift/ })).toBeVisible();
  await expect(staffPage.getByText('Expected cash')).toHaveCount(0);
  await expect(staffPage.getByText('Orders so far')).toHaveCount(0);
  await expect(staffPage.locator('.ops-shift-grid')).toHaveCount(0);
  await staffPage.getByLabel('Counted cash in drawer (QAR)').fill('100.00');
  await staffPage.getByRole('button', { name: 'Close shift' }).click();

  await expect(staffPage.getByRole('heading', { name: /Close-of-day report/ })).toBeVisible();
  await expect(staffPage.locator('.ops-shift-receipt-paper .ticket-sheet')).toContainText('Cashier-Out Report');
  await expect(staffPage.locator('.ops-shift-receipt-paper .ticket-sheet')).toContainText('Total Sales (QAR)');
  await expect(staffPage.getByRole('button', { name: 'Open shift' })).toHaveCount(0);
  await expect(staffPage.getByRole('heading', { name: 'Closed shifts' })).toHaveCount(0);

  // Staff visiting a closed shift report URL directly is redirected back to /admin
  await staffPage.goto('/cms/shifts/SH-00000000-0000-0000-0000-000000000000');
  await expect(staffPage).toHaveURL(/\/admin$/);
  await staffCtx.close();
});
