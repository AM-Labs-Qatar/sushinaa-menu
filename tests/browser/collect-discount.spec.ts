import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

function amount(text: string | null) {
  const match = /[\d,]+\.\d{2}/.exec(text ?? "");
  if (!match) throw new Error(`no amount in ${JSON.stringify(text)}`);
  return Number.parseFloat(match[0].replace(/,/g, ""));
}

async function openCollect(
  page: import("@playwright/test").Page,
  orderId: string,
) {
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${orderId}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();
  const panel = page.locator(".staff-tender-panel");
  await page.getByRole("button", { name: /^Collect payment/ }).click();
  await expect(panel).toBeVisible();
  return panel;
}

test("percent discount at collection lowers the amount due, then cash collects the new total", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollect(page, order.id);

  const due = panel.locator(".staff-tender-due strong");
  const before = amount(await due.textContent());
  await panel.getByRole("button", { name: "Add discount" }).click();
  await panel.getByLabel("Percent").fill("10");
  await expect(panel.getByText("New total")).toBeVisible();
  await panel.getByRole("button", { name: "Apply discount" }).click();
  await expect(due).toHaveText(
    new RegExp((before * 0.9).toFixed(2).replace(".", "\\.")),
  );

  await expect(panel.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await panel
    .getByLabel("Amount received (QAR)")
    .fill((before * 0.9).toFixed(2));
  await expect(panel.locator(".staff-tender-change")).toContainText("0.00");
  await panel.getByRole("button", { name: "Confirm" }).click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  // A collected order leaves the live queue, so its card disappears.
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({
    timeout: 25000,
  });
});

test("a discount larger than the amount due is refused", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollect(page, order.id);

  const due = panel.locator(".staff-tender-due strong");
  const before = amount(await due.textContent());
  await panel.getByRole("button", { name: "Add discount" }).click();
  await panel.getByRole("tab", { name: "Amount" }).click();
  await panel.getByLabel("Amount (QAR)").fill("9999");
  await expect(
    page.getByText("That discount is larger than the amount due."),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Apply discount" }),
  ).toBeDisabled();
  expect(amount(await due.textContent())).toBe(before);
});

test("a 100% discount at collection brings the amount due to 0 and collects with nothing due", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollect(page, order.id);

  const due = panel.locator(".staff-tender-due strong");
  await panel.getByRole("button", { name: "Add discount" }).click();
  await panel.getByLabel("Percent").fill("100");
  await expect(panel.getByText("New total")).toBeVisible();
  await panel.getByRole("button", { name: "Apply discount" }).click();
  await expect(due).toHaveText(/0\.00/);

  await panel.getByRole("button", { name: /Collect \(nothing due\)/ }).click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({
    timeout: 25000,
  });
});
