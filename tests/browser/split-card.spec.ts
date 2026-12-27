import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

async function openCollectSplit(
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
  await panel.getByRole("button", { name: "Split" }).click();
  return panel;
}

async function setPortionMethod(
  panel: import("@playwright/test").Locator,
  portion: 1 | 2,
  method: "Cash" | "Card",
) {
  const group = panel.getByRole("group", { name: `Portion ${portion} method` });
  await group.getByRole("button", { name: method }).click();
  await expect(group.getByRole("button", { name: method })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
}

async function fillReceived(
  panel: import("@playwright/test").Locator,
  portion: 1 | 2,
  value: string,
) {
  await panel
    .getByLabel(`Cash received (QAR) · Portion ${portion}`)
    .fill(value);
}

async function expectPortionChange(
  panel: import("@playwright/test").Locator,
  portion: 1 | 2,
  text: string,
) {
  const field = panel.locator(".staff-tender-cash", {
    hasText: `Cash received (QAR) · Portion ${portion}`,
  });
  await expect(field.locator(".staff-tender-change")).toContainText(text);
}

test("split defaults to cash then card, typing portion 1 leaves portion 2 as the rest, then collects", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollectSplit(page, order.id);
  await expect(
    panel
      .getByRole("group", { name: "Portion 1 method" })
      .getByRole("button", { name: "Cash" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    panel
      .getByRole("group", { name: "Portion 2 method" })
      .getByRole("button", { name: "Card" }),
  ).toHaveAttribute("aria-pressed", "true");
  await setPortionMethod(panel, 1, "Card");
  await setPortionMethod(panel, 2, "Cash");
  await panel.getByLabel("Portion 1 amount").fill("20.00");
  await expect(panel.locator(".staff-tender-split-summary")).toContainText(
    "33.00",
  );
  await expect(panel.locator(".staff-tender-split-summary")).toContainText(
    "20.00",
  );
  await expect(panel.locator(".staff-tender-split-summary")).toContainText("%");
  await expect(panel.locator(".staff-tender-confirm-line")).toContainText(
    "Split",
  );
  await expect(panel.locator(".staff-tender-confirm-line")).toContainText(
    "53.00",
  );
  await panel.getByLabel("Last 4 digits of the card · Portion 1").fill("4242");
  // The cash portion needs its received amount before Confirm enables.
  const confirm = panel.getByRole("button", { name: "Confirm" });
  await expect(confirm).toBeDisabled();
  await fillReceived(panel, 2, "40");
  await expectPortionChange(panel, 2, "7.00");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({
    timeout: 25000,
  });
});

test("card + card split: two card portions each with their own last 4 digits, stored in portion order", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollectSplit(page, order.id);
  await setPortionMethod(panel, 1, "Card");
  await setPortionMethod(panel, 2, "Card");
  await panel.getByLabel("Portion 1 amount").fill("26.50");
  await expect(panel.locator(".staff-tender-split-summary")).toContainText(
    "Portion 1",
  );
  await expect(panel.locator(".staff-tender-split-summary")).toContainText(
    "Portion 2",
  );
  await expect(panel.getByLabel("Cash received (QAR)")).toHaveCount(0);
  await panel.getByLabel("Last 4 digits of the card · Portion 1").fill("1111");
  await panel.getByLabel("Last 4 digits of the card · Portion 2").fill("2222");
  await panel.getByRole("button", { name: "Confirm" }).click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  const detail = await page.request.get(`/api/admin/orders/${order.id}`);
  expect(detail.ok()).toBeTruthy();
  const body = await detail.json();
  expect(body.tenders).toEqual([
    { kind: "card", amountMinor: 2650, cardLast4: "1111" },
    { kind: "card", amountMinor: 2650, cardLast4: "2222" },
  ]);
});

test("cash + cash split: each cash portion takes received and shows its change, then collects", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollectSplit(page, order.id);
  await setPortionMethod(panel, 2, "Cash");
  await panel.getByLabel("Portion 1 amount").fill("10.00");
  await expect(panel.locator(".staff-tender-split-summary")).toContainText(
    "10.00",
  );
  await expect(panel.locator(".staff-tender-split-summary")).toContainText(
    "43.00",
  );
  await expect(panel.getByLabel("Last 4 digits of the card")).toHaveCount(0);
  const confirm = panel.getByRole("button", { name: "Confirm" });
  await expect(confirm).toBeDisabled();
  await fillReceived(panel, 1, "20");
  await expectPortionChange(panel, 1, "10.00");
  await expect(confirm).toBeDisabled();
  await fillReceived(panel, 2, "43");
  await expectPortionChange(panel, 2, "0.00");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({
    timeout: 25000,
  });
});

test("50 / 50 fills half the total with percentages, then collects with received and last 4", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);
  const panel = await openCollectSplit(page, order.id);
  await panel.getByRole("button", { name: "50 / 50" }).click();
  const summary = panel.locator(".staff-tender-split-summary");
  await expect(summary).toContainText("26.50");
  await expect(summary).toContainText("Cash");
  await expect(summary).toContainText("Card");
  await expect(summary).toContainText(/\(\d+%\)/);
  await fillReceived(panel, 1, "30");
  await expectPortionChange(panel, 1, "3.50");
  await panel.getByLabel("Last 4 digits of the card · Portion 2").fill("4242");
  await panel.getByRole("button", { name: "Confirm" }).click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({
    timeout: 25000,
  });
});
