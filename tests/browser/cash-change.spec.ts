import { test, expect } from '@playwright/test';
import './reset-rate';
import { adminOrdersNav, openAdminNav, punchStaffOrder } from './admin';

test('cash collection requires amount received, displays automatic change, and confirms collection', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  const order = await punchStaffOrder(page, baseURL!);

  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole('radio', { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${order.id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();

  const panel = page.locator('.staff-tender-panel');
  await page.getByRole('button', { name: /^Collect payment/ }).click();
  await expect(panel).toBeVisible();

  const confirm = panel.getByRole('button', { name: 'Confirm', exact: true });
  const receivedInput = panel.getByLabel('Amount received (QAR)');

  // Empty cash received blocks confirmation until entered.
  await expect(confirm).toBeDisabled();

  // Insufficient cash shows an error and keeps Confirm disabled.
  await receivedInput.fill('40');
  await expect(panel.getByRole('alert')).toContainText('Amount received must be at least 53.00');
  await expect(confirm).toBeDisabled();

  // Entering 100 QAR (or tapping the 100 QAR quick note) computes 47.00 QAR change.
  await panel.getByRole('button', { name: '100 QAR', exact: true }).click();
  await expect(panel.locator('.staff-tender-change')).toContainText('Change to return');
  await expect(panel.locator('.staff-tender-change')).toContainText('47.00');
  await expect(confirm).toBeEnabled();

  // Tapping Exact computes 0.00 QAR change.
  await panel.getByRole('button', { name: 'Exact', exact: true }).click();
  await expect(receivedInput).toHaveValue('53.00');
  await expect(panel.locator('.staff-tender-change')).toContainText('0.00');

  // Re-enter 100 QAR and confirm cash collection.
  await receivedInput.fill('100');
  await expect(panel.locator('.staff-tender-change')).toContainText('47.00');
  await confirm.click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(card).toBeHidden({ timeout: 25000 });
});
