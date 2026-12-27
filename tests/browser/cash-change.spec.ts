import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

test("cash collection requires manual amount received, displays automatic change, and confirms collection", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);

  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${order.id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();

  const panel = page.locator(".staff-tender-panel");
  await page.getByRole("button", { name: /^Collect payment/ }).click();
  await expect(panel).toBeVisible();

  const confirm = panel.getByRole("button", { name: "Confirm", exact: true });
  const receivedInput = panel.getByLabel("Amount received (QAR)");

  // No shortcut buttons; cashier types the amount received directly.
  await expect(
    panel.getByRole("button", { name: "Exact", exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "100 QAR", exact: true }),
  ).toHaveCount(0);

  // Empty cash received blocks confirmation until entered.
  await expect(confirm).toBeDisabled();

  // Insufficient cash shows an error and keeps Confirm disabled.
  await receivedInput.fill("40");
  await expect(panel.getByRole("alert")).toContainText(
    "Amount received must be at least 53.00",
  );
  await expect(confirm).toBeDisabled();

  // Entering exact 53.00 QAR shows 0.00 QAR change and enables Confirm.
  await receivedInput.fill("53.00");
  await expect(panel.locator(".staff-tender-change")).toContainText(
    "Change to return",
  );
  await expect(panel.locator(".staff-tender-change")).toContainText("0.00");
  await expect(confirm).toBeEnabled();

  // Entering 100 QAR computes 47.00 QAR change and confirms collection.
  await receivedInput.fill("100");
  await expect(panel.locator(".staff-tender-change")).toContainText("47.00");
  await confirm.click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(card).toBeHidden({ timeout: 25000 });
});
