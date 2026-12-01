import { test, expect } from '@playwright/test';
import './reset-rate';
import { adminOrdersNav, openAdminNav, punchStaffOrder } from './admin';

async function openCollectSplit(page: import('@playwright/test').Page, orderId: string) {
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole('radio', { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${orderId}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();
  const panel = page.locator('.staff-tender-panel');
  await page.getByRole('button', { name: /^Collect payment/ }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Split' }).click();
  return panel;
}

test('card split: typing the card portion leaves cash as the rest, then collects', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollectSplit(page, order.id);
  const splitBy = panel.getByRole('group', { name: 'Split by' });
  await expect(splitBy.getByRole('button', { name: 'Cash' })).toHaveAttribute('aria-pressed', 'true');
  await splitBy.getByRole('button', { name: 'Card' }).click();
  await panel.getByLabel('Card portion').fill('20.00');
  await expect(panel.locator('.staff-tender-split-summary')).toContainText('33.00');
  await expect(panel.locator('.staff-tender-split-summary')).toContainText('20.00');
  await expect(panel.locator('.staff-tender-split-summary')).toContainText('%');
  await expect(panel.locator('.staff-tender-confirm-line')).toContainText('Split');
  await expect(panel.locator('.staff-tender-confirm-line')).toContainText('53.00');
  await panel.getByLabel('Last 4 digits of the card').fill('4242');
  await panel.getByRole('button', { name: 'Confirm' }).click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({ timeout: 25000 });
});

test('switching the split side clears the typed portion, and 50 / 50 fills half with percentages', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollectSplit(page, order.id);
  await panel.getByLabel('Cash portion').fill('10.00');
  await expect(panel.locator('.staff-tender-split-summary')).toContainText('43.00');
  await panel.getByRole('group', { name: 'Split by' }).getByRole('button', { name: 'Card' }).click();
  await expect(panel.getByLabel('Card portion')).toHaveValue('');
  await panel.getByRole('button', { name: '50 / 50' }).click();
  const summary = panel.locator('.staff-tender-split-summary');
  await expect(summary).toContainText('Cash');
  await expect(summary).toContainText('Card');
  await expect(summary).toContainText(/\(\d+%\)/);
});
