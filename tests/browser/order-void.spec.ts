import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

test("admin voids a paid invoice: receipt shows the branch phone, voided view keeps it, live list loses it", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const { id, orderNumber } = await punchStaffOrder(page, baseURL!);

  // The customer receipt (invoice) shows the stored branch phone number.
  await page.goto(`${baseURL}/cms/orders/${id}/receipt`);
  await expect(page.locator(".thermal-branch")).toHaveText(
    "Down Town - +974 55075933",
  );

  // Collect the payment in cash, so the invoice is a paid one.
  await page.goto("/admin");
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();
  await page.getByRole("button", { name: "Collect payment" }).click();
  await page
    .locator(".staff-tender-panel")
    .getByLabel("Amount received (QAR)")
    .fill("100");
  await page.locator(".staff-tender-panel button.staff-tender-pay").click();
  // Collecting completes the order, and the live detail closes.
  await expect(page.locator(".staff-order-detail")).toHaveCount(0);

  // The completed invoice is in Order history; void it from there.
  await openAdminNav(page);
  await page
    .getByRole("button", { name: "Order history", exact: true })
    .click();
  await page
    .getByRole("searchbox", { name: "Search orders" })
    .fill(String(orderNumber));
  const historyRow = page.locator(`[data-order-id="${id}"]`);
  await expect(historyRow).toBeVisible({ timeout: 25000 });
  await historyRow.click();
  await expect(page.locator(".staff-order-detail")).toBeVisible();
  await page.getByRole("button", { name: "Void invoice" }).click();
  await page.getByLabel("Void reason").selectOption("duplicate");
  await page.getByRole("button", { name: "Confirm void" }).click();
  await expect(page.locator(".staff-void-banner")).toContainText("Voided");
  await expect(page.getByRole("button", { name: "Void invoice" })).toHaveCount(
    0,
  );

  // The voided view keeps the invoice, marked Voided.
  await openAdminNav(page);
  await page
    .getByRole("button", { name: "Voided invoices", exact: true })
    .click();
  const voidedRow = page.locator(`[data-order-id="${id}"]`);
  await expect(voidedRow).toBeVisible({ timeout: 25000 });
  await expect(voidedRow.locator(".ops-pay-badge.is-voided")).toHaveText(
    "Voided",
  );

  // The live list no longer has it.
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page
    .getByRole("searchbox", { name: "Search orders" })
    .fill(String(orderNumber));
  await expect(page.locator("[data-order-id]")).toHaveCount(0);
});
