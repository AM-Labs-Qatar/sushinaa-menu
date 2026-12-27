import { test, expect } from "@playwright/test";
import "./reset-rate";
import { openAdminNav, punchStaffOrder } from "./admin";

test("admin corrects a card + card split: the split seeds stored kinds and last 4, then saves a new split", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const { id, orderNumber } = await punchStaffOrder(page, baseURL!);
  // Settle as card + card through the status route, so the correction has stored tenders to seed from.
  const settled = await page.request.post(`/api/admin/orders/${id}/status`, {
    headers: { Origin: baseURL! },
    data: {
      to: "completed",
      expected: "preparing",
      tenders: [
        { kind: "card", amountMinor: 2650, cardLast4: "1111" },
        { kind: "card", amountMinor: 2650, cardLast4: "2222" },
      ],
    },
  });
  expect(settled.status()).toBe(200);

  await page.goto("/admin");
  await openAdminNav(page);
  await page
    .getByRole("button", { name: "Order history", exact: true })
    .click();
  await page
    .getByRole("searchbox", { name: "Search orders" })
    .fill(String(orderNumber));
  const row = page.locator(`[data-order-id="${id}"]`);
  await expect(row).toBeVisible({ timeout: 25000 });
  await row.click();
  await page
    .getByText("Correct payment method", { exact: true })
    .first()
    .click();
  const panel = page.getByRole("group", { name: "Correct payment method" });
  await panel.getByRole("button", { name: "Split" }).click();

  // Seeded from the stored tenders: both portions card, each with its own last 4.
  await expect(
    panel
      .getByRole("group", { name: "Portion 1 method" })
      .getByRole("button", { name: "Card" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    panel
      .getByRole("group", { name: "Portion 2 method" })
      .getByRole("button", { name: "Card" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    panel.getByLabel("Last 4 digits of the card · Portion 1"),
  ).toHaveValue("1111");
  await expect(
    panel.getByLabel("Last 4 digits of the card · Portion 2"),
  ).toHaveValue("2222");

  // Change portion 1 to cash: it now needs cash received before Save enables.
  await panel
    .getByRole("group", { name: "Portion 1 method" })
    .getByRole("button", { name: "Cash" })
    .click();
  await panel.getByLabel("Portion 1 amount").fill("20.00");
  await panel
    .getByPlaceholder("Why is this being corrected?")
    .fill("Customer paid part in cash");
  const save = panel.getByRole("button", { name: "Save correction" });
  await expect(save).toBeDisabled();
  await panel.getByLabel("Cash received (QAR) · Portion 1").fill("20");
  await expect(save).toBeEnabled();
  await save.click();

  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/admin/orders/${id}`)).json())
          .tenders,
      { timeout: 25000 },
    )
    .toEqual([
      { kind: "cash", amountMinor: 2000 },
      { kind: "card", amountMinor: 3300, cardLast4: "2222" },
    ]);
});
