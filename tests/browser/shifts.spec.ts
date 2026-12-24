import { test, expect } from '@playwright/test';
import './reset-rate';
import { admin, openAdminNav } from './admin';
import { testPassword } from '../helpers/credentials';

const PASSWORD = testPassword();

test('admin opens a shift, closes it without closing the day, then closes the day', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  expect((await page.request.post('/api/admin/session', { headers: { Origin: baseURL! }, data: admin })).status()).toBe(200);

  await page.goto('/admin');
  await openAdminNav(page);
  await page.getByRole('button', { name: 'Shifts', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Open shift', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Enter total instead' }).click();
  await page.getByLabel('Opening float (QAR)').fill('250.00');
  await page.getByRole('button', { name: 'Open shift' }).click();

  await expect(page.getByRole('heading', { name: 'Close shift', exact: true })).toBeVisible();
  await expect(page.getByText('Expected cash')).toHaveCount(0);
  await expect(page.getByText('Orders so far')).toHaveCount(0);
  await expect(page.locator('.ops-shift-grid')).toHaveCount(0);
  await page.getByRole('button', { name: 'Enter total instead' }).click();
  await page.getByLabel('Counted cash in drawer (QAR)').fill('250.00');
  await page.getByLabel('Card terminal total (optional)').fill('0.00');
  await page.getByRole('button', { name: 'Close shift' }).click();

  await expect(page.getByRole('heading', { name: 'Shift closing report' })).toBeVisible();
  const receipt = page.locator('.ops-shift-receipt-paper .ticket-sheet');
  await expect(receipt).toContainText('Shift Closing Report');
  await expect(receipt).toContainText('Cashier-Out (Cash)');
  await expect(receipt).toContainText('Website Orders (Sadad)');
  await expect(receipt).toContainText('Total Sales (QAR)');
  await expect(page.getByRole('button', { name: 'Print receipt' })).toBeVisible();

  await expect(page.getByRole('heading', { name: "Today's business day is closed" })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Open shift', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Close business day' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Closed shifts' })).toBeVisible();

  await page.getByRole('button', { name: 'Close day' }).click();
  await page.getByRole('button', { name: 'Confirm close day' }).click();
  await expect(page.getByRole('heading', { name: 'Final day closing report' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "Today's business day is closed" })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open shift' })).toHaveCount(0);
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

  await staffPage.getByRole('button', { name: 'Shifts', exact: true }).click();
  await expect(staffPage.getByRole('heading', { name: 'Open shift', exact: true })).toBeVisible();
  await staffPage.getByRole('button', { name: 'Enter total instead' }).click();
  await staffPage.getByLabel('Opening float (QAR)').fill('100.00');
  await staffPage.getByRole('button', { name: 'Open shift' }).click();

  await expect(staffPage.getByRole('heading', { name: 'Close shift', exact: true })).toBeVisible();
  await expect(staffPage.getByText('Expected cash')).toHaveCount(0);
  await expect(staffPage.getByText('Orders so far')).toHaveCount(0);
  await expect(staffPage.locator('.ops-shift-grid')).toHaveCount(0);
  await staffPage.getByRole('button', { name: 'Enter total instead' }).click();
  await staffPage.getByLabel('Counted cash in drawer (QAR)').fill('100.00');
  await staffPage.getByRole('button', { name: 'Close shift' }).click();

  await expect(staffPage.getByRole('heading', { name: 'Shift closing report' })).toBeVisible();
  await expect(staffPage.locator('.ops-shift-receipt-paper .ticket-sheet')).toContainText('Shift Closing Report');
  await expect(staffPage.locator('.ops-shift-receipt-paper .ticket-sheet')).toContainText('Total Sales (QAR)');
  await expect(staffPage.getByRole('heading', { name: 'Open shift', exact: true })).toBeVisible();
  await expect(staffPage.getByRole('heading', { name: 'Close business day' })).toHaveCount(0);
  await expect(staffPage.getByRole('heading', { name: 'Closed shifts' })).toHaveCount(0);

  await staffPage.goto('/cms/shifts/SH-00000000-0000-0000-0000-000000000000');
  await expect(staffPage).toHaveURL(/\/admin$/);
  await staffCtx.close();
});

test('denomination counter and total override work on open and close, including a card terminal count', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-24T15:00:00+03:00'));
  expect((await page.request.post('/api/admin/session', { headers: { Origin: baseURL! }, data: admin })).status()).toBe(200);

  await page.goto('/admin');
  await openAdminNav(page);
  await page.getByRole('button', { name: 'Shifts', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Open shift', exact: true })).toBeVisible();
  await page.getByLabel('Quantity of QAR 200').fill('1');
  await page.getByLabel('Quantity of QAR 50').fill('1');
  await expect(page.getByText('Counted total:')).toBeVisible();
  await page.getByRole('button', { name: 'Enter total instead' }).click();
  await expect(page.getByLabel('Opening float (QAR)')).toHaveValue('250.00');
  await page.getByRole('button', { name: 'Count by denomination' }).click();
  await page.getByRole('button', { name: 'Open shift' }).click();

  await expect(page.getByRole('heading', { name: 'Close shift', exact: true })).toBeVisible();
  await expect(page.getByText('Expected cash')).toHaveCount(0);
  await page.getByLabel('Quantity of QAR 200').fill('1');
  await page.getByLabel('Quantity of QAR 50').fill('1');
  await page.getByLabel('Card terminal total (optional)').fill('12.00');
  await page.getByRole('button', { name: 'Close shift' }).click();

  await expect(page.getByRole('heading', { name: 'Shift closing report' })).toBeVisible();
  const receipt = page.locator('.ops-shift-receipt-paper .ticket-sheet');
  await expect(receipt).toContainText('Card Terminal Count');
  await expect(receipt).toContainText('QAR 200 x 1');
});

test('cashier can record and void a cash movement while the shift is open', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-25T15:00:00+03:00'));
  expect((await page.request.post('/api/admin/session', { headers: { Origin: baseURL! }, data: admin })).status()).toBe(200);

  await page.goto('/admin');
  await openAdminNav(page);
  await page.getByRole('button', { name: 'Shifts', exact: true }).click();
  await page.getByRole('button', { name: 'Enter total instead' }).click();
  await page.getByLabel('Opening float (QAR)').fill('100.00');
  await page.getByRole('button', { name: 'Open shift' }).click();

  await expect(page.getByRole('heading', { name: 'Cash movements', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Safe drop' }).click();
  await expect(page.getByText('Safe drop: cash moved from the drawer to the safe')).toBeVisible();
  await page.getByLabel('Amount (QAR)').fill('20.00');
  await page.getByLabel('Reason').fill('Afternoon drop');
  await page.getByRole('button', { name: 'Record movement' }).click();
  await expect(page.getByText('Afternoon drop')).toBeVisible();
  await page.getByRole('button', { name: 'Void' }).click();
  await expect(page.locator('.ops-cash-movements li.is-voided')).toContainText('Afternoon drop');
  await expect(page.getByText('Expected cash')).toHaveCount(0);
});
