import { test, expect } from '@playwright/test';
import './reset-rate';
import { adminOrdersNav, openAdminNav, punchStaffOrder } from './admin';

// Settled badge tokens, reused by the selected tender mode buttons.
const METHOD_COLOURS = {
  cash: { background: 'rgb(231, 242, 236)', color: 'rgb(31, 107, 58)', border: 'rgb(159, 197, 170)' },
  card: { background: 'rgb(230, 238, 252)', color: 'rgb(36, 88, 149)', border: 'rgb(197, 206, 216)' },
  split: { background: 'rgb(243, 238, 231)', color: 'rgb(121, 81, 54)', border: 'rgb(214, 197, 175)' },
} as const;

test('selected tender mode shows its method colour', async ({ page, baseURL }) => {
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

  const modes = page.locator('.staff-tender-modes[aria-label="Payment method"]');
  for (const mode of ['cash', 'card', 'split'] as const) {
    const button = modes.getByRole('button', { name: mode === 'cash' ? 'Cash' : mode === 'card' ? 'Card' : 'Split', exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    // The pressed background transitions in, so assert with auto-waiting
    // matchers instead of reading the style mid-transition.
    await expect(button).toHaveCSS('background-color', METHOD_COLOURS[mode].background);
    await expect(button).toHaveCSS('color', METHOD_COLOURS[mode].color);
    await expect(button).toHaveCSS('border-top-color', METHOD_COLOURS[mode].border);
    const mark = await button.evaluate((el) => {
      const m = getComputedStyle(el, '::before');
      return { content: m.content, width: m.width };
    });
    // The two-square card mark is the non-colour cue; only the card button has it.
    // Its width is 0.55rem, so compare numerically: subpixel rounding differs by environment.
    if (mode === 'card') {
      expect(mark.content).not.toBe('none');
      expect(Math.abs(Number.parseFloat(mark.width) - 8.8)).toBeLessThan(0.5);
    } else {
      expect(mark.content).toBe('none');
    }
  }
});
