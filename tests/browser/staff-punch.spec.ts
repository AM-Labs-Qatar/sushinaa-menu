import { test, expect } from '@playwright/test';
import './reset-rate';
import { admin, adminOrdersNav, openAdminNav } from './admin';

test.use({ viewport: { width: 390, height: 844 } });

test('staff POS end-to-end punch places one kitchen ticket', async ({ page, baseURL }) => {
  const headers = { Origin: baseURL! };
  expect((await page.request.post('/api/admin/session', { headers, data: admin })).status()).toBe(200);
  const original = await (await page.request.get('/api/admin/menu')).json();
  const menu = structuredClone(original.menu);
  for (const branch of menu.branches) {
    if (branch.slug === 'down-town') {
      branch.orderingModes = ['pickup', 'staff'];
    }
  }
  expect((await page.request.put('/api/admin/menu', {
    headers,
    data: { menu, revision: original.revision },
  })).status()).toBe(200);

  try {
    await page.clock.setFixedTime(new Date('2026-10-23T15:00:00+03:00'));
    await page.goto('/admin');
    await openAdminNav(page);
    await page.getByRole('button', { name: 'New order', exact: true }).click();
    await expect(page.locator('.staff-punch')).toBeVisible();

    const dish = page.locator('.staff-punch-dish').first();
    await dish.click();
    const sheet = page.locator('.staff-punch-sheet');
    if (await sheet.isVisible()) {
      await sheet.locator('button.primary').click();
    }
    await expect(page.locator('.staff-punch-lines li').first()).toBeVisible();
    await page.locator('.staff-punch-plate input').fill('Q12345');
    const placed = page.waitForResponse(
      (r) => r.url().endsWith('/api/admin/orders') && r.request().method() === 'POST',
    );
    await page.locator('button.staff-punch-place').click();
    const response = await placed;
    expect(response.status()).toBe(201);
    const body = await response.json();
    expect(body.id).toMatch(/^SU-/);
    expect(Number.isSafeInteger(body.orderNumber)).toBe(true);
    await expect(page.locator('.staff-punch-place.is-sent')).toBeVisible();

    await openAdminNav(page);
    await adminOrdersNav(page).click();
    await page.getByRole('radio', { name: /Staff POS/ }).click();
    const card = page.locator(`[data-order-id="${body.id}"]`);
    await expect(card).toBeVisible({ timeout: 25000 });
  } finally {
    const latest = await (await page.request.get('/api/admin/menu')).json();
    expect((await page.request.put('/api/admin/menu', {
      headers,
      data: { menu: original.menu, revision: latest.revision },
    })).status()).toBe(200);
  }
});
