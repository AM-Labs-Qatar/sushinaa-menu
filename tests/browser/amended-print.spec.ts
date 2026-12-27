import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

test("editing an already-printed order alerts on Live orders and auto-prints an AMENDED ticket with Changes", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  await page.context().addInitScript(() => {
    localStorage.setItem("sushinaa-auto-print", "false");
    window.print = () => {
      const root = window.top as Window & { __printed?: string[] };
      root.__printed = root.__printed ?? [];
      root.__printed.push(document.documentElement?.innerHTML ?? "");
      window.dispatchEvent(new Event("afterprint"));
    };
  });

  const order = await punchStaffOrder(page, baseURL!);

  // Mark initial print complete via API so this order is already printed.
  const claim = await page.request.post(`/api/staff/orders/${order.id}/print`, {
    headers: { Origin: baseURL!, "content-type": "application/json" },
    data: { mode: "manual" },
  });
  expect(claim.ok(), await claim.text()).toBeTruthy();
  const { claimId } = await claim.json();
  const done = await page.request.post(
    `/api/staff/orders/${order.id}/print/done`,
    {
      headers: { Origin: baseURL!, "content-type": "application/json" },
      data: { claimId },
    },
  );
  expect(done.ok(), await done.text()).toBeTruthy();

  // Apply a 10% order discount edit.
  const edited = await page.request.post(
    `/api/admin/orders/${order.id}/edits`,
    {
      headers: { Origin: baseURL!, "content-type": "application/json" },
      data: {
        kind: "order_discount",
        mode: "percent",
        bp: 1000,
        reasonCode: "goodwill",
      },
    },
  );
  expect(edited.ok(), await edited.text()).toBeTruthy();

  // Open Live orders with auto-print OFF: alert banner appears.
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  const alert = page.locator(".ops-amended-alert");
  await expect(alert).toBeVisible({ timeout: 20000 });
  await expect(alert).toContainText("1 amended order waiting to print");

  // Enable auto-print: amended ticket prints automatically with AMENDED + Changes.
  await page.getByRole("button", { name: "Auto-print on this device" }).click();
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const printed =
            (window as Window & { __printed?: string[] }).__printed ?? [];
          return printed.find((html) => html.includes(id)) ?? "";
        }, order.id),
      { timeout: 20000 },
    )
    .toContain("Order discount: 10%");

  const printedHtml = await page.evaluate((id) => {
    const printed =
      (window as Window & { __printed?: string[] }).__printed ?? [];
    return printed.find((html) => html.includes(id)) ?? "";
  }, order.id);
  expect(printedHtml).toContain("AMENDED");
  expect(printedHtml).toContain("Reprint 1");
  expect(printedHtml).toContain("Changes");
  expect(printedHtml).toContain("Order discount: 10%");
});
