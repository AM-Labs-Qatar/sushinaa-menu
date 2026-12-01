import { test, expect } from '@playwright/test';
import './reset-rate';
import { adminOrdersNav, openAdminNav, punchStaffOrder } from './admin';

test.use({ viewport: { width: 390, height: 844 } });

test('staff POS end-to-end punch places one kitchen ticket', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
  const body = await punchStaffOrder(page, baseURL!);

  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole('radio', { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${body.id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
});
