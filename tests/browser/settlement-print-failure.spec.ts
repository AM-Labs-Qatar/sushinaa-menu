import { copyFileSync, mkdirSync } from "node:fs";
import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

// CI cannot write the agent store path; capture under /tmp then copy when present.
const shots = "/tmp/sushinaa-settlement-print-shots";
const media =
  "/cursor/stores/bc-f9de17c6-bc79-44d6-8aa9-0d84ae324fd0/media/auto-printing";
const artifacts = "/opt/cursor/artifacts";
mkdirSync(shots, { recursive: true });
function publishShot(name: string) {
  for (const dir of [media, artifacts]) {
    try {
      mkdirSync(dir, { recursive: true });
      copyFileSync(`${shots}/${name}`, `${dir}/${name}`);
    } catch {
      /* Optional outside the agent VM. */
    }
  }
}

test("Live Collect keeps settlement print failure visible with a reprint control", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  await page.context().addInitScript(() => {
    window.print = () => {
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  const order = await punchStaffOrder(page, baseURL!);

  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${order.id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();

  await page.route("**/api/staff/orders/*/settlement-print", async (route) => {
    if (route.request().method() === "POST") {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "TEMPORARILY_UNAVAILABLE" }),
      });
      return;
    }
    await route.continue();
  });

  await page.getByRole("button", { name: /^Collect payment/ }).click();
  const panel = page.locator(".staff-tender-panel");
  await panel.getByLabel("Amount received (QAR)").fill("100");
  await panel.getByRole("button", { name: "Confirm", exact: true }).click();

  const detail = page.locator(".staff-order-detail");
  const failure = page.locator(".staff-error");
  await expect(failure).toContainText(/Unable to print this payment receipt/i, {
    timeout: 25000,
  });
  await expect(detail).toBeVisible();
  const reprint = detail.getByRole("button", {
    name: /Print payment receipt|Reprint payment receipt/,
  });
  await expect(reprint).toBeVisible();
  await page.screenshot({
    path: `${shots}/09-settlement-print-failure-live.png`,
    fullPage: true,
  });
  publishShot("09-settlement-print-failure-live.png");

  await page.unroute("**/api/staff/orders/*/settlement-print");

  await reprint.click();
  await expect(page.getByText("Payment receipt sent to print")).toBeVisible({
    timeout: 25000,
  });
  // Live detail may close after a successful recovery print; confirm reprint from history.
  await openAdminNav(page);
  await page
    .getByRole("button", { name: "Order history", exact: true })
    .click();
  await page
    .getByRole("searchbox", { name: "Search orders" })
    .fill(String(order.orderNumber));
  const historyRow = page.locator(`[data-order-id="${order.id}"]`);
  await expect(historyRow).toBeVisible({ timeout: 25000 });
  await historyRow.click();
  await expect(
    page
      .locator(".staff-order-detail")
      .getByRole("button", { name: "Reprint payment receipt" }),
  ).toBeVisible({ timeout: 25000 });
  await page.screenshot({
    path: `${shots}/10-settlement-print-reprint-after-failure.png`,
    fullPage: true,
  });
  publishShot("10-settlement-print-reprint-after-failure.png");
});
