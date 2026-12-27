import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

// Auto-print focused its hidden ticket frame, so a cashier typing "Amount received"
// lost the keystrokes and the field stayed empty (CI run 50610418617).
test("auto-print does not take focus from the amount a cashier is typing", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  await page.context().addInitScript(() => {
    localStorage.setItem("sushinaa-auto-print", "true");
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
  // Staff Punch prints its own order right after placing it, so print/done may already
  // have fired before this point. Wait on the stored state instead of the response.
  await expect
    .poll(
      async () => {
        const body = await (
          await page.request.get(
            "/api/admin/orders?page=1&limit=50&view=active",
          )
        ).json();
        const row = (
          body.rows as { id: string; printedAt: string | null }[]
        ).find((r) => r.id === order.id);
        return Boolean(row?.printedAt);
      },
      { timeout: 25000 },
    )
    .toBe(true);
  await card.click();

  await page.getByRole("button", { name: /^Collect payment/ }).click();
  const panel = page.locator(".staff-tender-panel");
  const amount = panel.getByLabel("Amount received (QAR)");
  await expect(amount).toBeFocused();

  // A new order arrives and auto-prints while the cashier is on the amount field.
  // The storefront issues its guest session on this read.
  expect((await page.request.get("/api/orders")).ok()).toBeTruthy();
  const created = await page.request.post("/api/orders", {
    headers: {
      Origin: baseURL!,
      "idempotency-key": `focus-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    },
    data: {
      branchId: "down-town",
      paymentMethod: "mock",
      customer: {
        brand: "toyota",
        name: "Test guest",
        phone: "97455551234",
        plate: "Q123456",
        colour: "silver",
        car: "test car",
        instructions: "",
      },
      lines: [
        {
          dishId: "shrimp-kunafa",
          selection: {},
          quantity: 1,
          note: "",
          expectedUnitMinor: 3500,
        },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const next = (await created.json()).id as string;
  const nextPrint = page.waitForResponse(
    (r) => r.url().endsWith(`/api/staff/orders/${next}/print/done`),
    { timeout: 25000 },
  );
  expect(
    (
      await page.request.post(`/api/orders/${next}/mock-pay`, {
        headers: { Origin: baseURL! },
        data: {},
      })
    ).status(),
  ).toBe(200);
  await nextPrint;

  await expect(amount).toBeFocused();
  await page.keyboard.type("100");
  await expect(amount).toHaveValue("100");
  await expect(
    panel.getByRole("button", { name: "Confirm", exact: true }),
  ).toBeEnabled();
});
