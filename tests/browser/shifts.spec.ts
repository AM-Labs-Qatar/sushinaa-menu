import { test, expect } from "@playwright/test";
import "./reset-rate";
import { admin, openAdminNav } from "./admin";
import { testPassword } from "../helpers/credentials";

const PASSWORD = testPassword();

async function selectShiftBranch(
  page: import("@playwright/test").Page,
  branchId: string,
) {
  await page.getByLabel("Order branch").selectOption(branchId);
}

async function confirmCloseDay(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "End of day" }).click();
  const confirm = page.getByRole("button", { name: "Confirm end of day" });
  await confirm.waitFor();
  const tick = page.getByRole("checkbox", {
    name: "Close the day with these orders still open",
  });
  if (await tick.count()) await tick.check();
  await expect(confirm).toBeEnabled();
  await confirm.click();
}

test("admin opens a shift, closes it without closing the day, then closes the day", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Shifts", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Opening float (QAR)").fill("250.00");
  await page.getByRole("button", { name: "Open shift" }).click();

  await expect(
    page.getByRole("heading", { name: "Close shift", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Expected cash")).toHaveCount(0);
  await expect(page.getByText("Orders so far")).toHaveCount(0);
  await expect(page.locator(".ops-shift-grid")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Counted cash in drawer (QAR)").fill("250.00");
  await page.getByLabel("Card terminal total (optional)").fill("0.00");
  await page.getByRole("button", { name: "Close shift" }).click();

  await expect(
    page.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
  const receipt = page.locator(".ops-shift-receipt-paper .ticket-sheet");
  await expect(receipt).toContainText("Cashier-Out Report");
  await expect(receipt).not.toContainText("POS/ID:");
  await expect(receipt).toContainText("Sign In Time:");
  await expect(receipt).toContainText("Sign Out Time:");
  await expect(receipt).toContainText("A. Cash In/Out");
  await expect(receipt).toContainText("Cashier-Out (Cash)");
  await expect(receipt).toContainText("Pay Type");
  await expect(receipt).toContainText("Sadad");
  await expect(receipt).not.toContainText("Sadad App");
  await expect(receipt).not.toContainText("Website (Sadad)");
  await expect(receipt).toContainText("Pay at pickup");
  await expect(receipt).not.toContainText("Snoonu");
  await expect(receipt).not.toContainText("Talabat");
  await expect(receipt).not.toContainText("Visa");
  await expect(receipt).not.toContainText("Master Card");
  await expect(receipt).not.toContainText("American Express");
  await expect(receipt).not.toContainText("Service Provider");
  await expect(receipt).not.toContainText("Vendor Payment");
  await expect(
    page.getByRole("button", { name: "Print receipt" }),
  ).toBeVisible();

  await expect(
    page.getByRole("heading", { name: "Today's business day is closed" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Close shift", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "End of day", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Day close settings" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Closed shifts" }),
  ).toBeVisible();

  await confirmCloseDay(page);
  await expect(
    page.getByRole("heading", { name: "Final day closing report" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Today's business day is closed" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Open shift" })).toHaveCount(0);
});

test("branch staff sees no Dashboard in nav, cannot view closed shifts history, and cannot open closed shift URL", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  const username = `shiftstaff-${Date.now().toString(36)}`;
  const created = await page.request.post("/api/admin/staff", {
    headers: { Origin: baseURL!, "content-type": "application/json" },
    data: {
      username,
      password: PASSWORD,
      role: "branch_staff",
      branchId: "al-thumama",
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  const staffCtx = await browser.newContext();
  const staffPage = await staffCtx.newPage();
  expect(
    (
      await staffPage.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: { username, password: PASSWORD },
      })
    ).status(),
  ).toBe(200);

  await staffPage.goto("/admin");
  await openAdminNav(staffPage);
  await expect(
    staffPage.getByRole("button", { name: "Dashboard", exact: true }),
  ).toHaveCount(0);

  await staffPage.getByRole("button", { name: "Shifts", exact: true }).click();
  await expect(
    staffPage.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await staffPage.getByRole("button", { name: "Enter total instead" }).click();
  await staffPage.getByLabel("Opening float (QAR)").fill("100.00");
  await staffPage.getByRole("button", { name: "Open shift" }).click();

  await expect(
    staffPage.getByRole("heading", { name: "Close shift", exact: true }),
  ).toBeVisible();
  await expect(staffPage.getByText("Expected cash")).toHaveCount(0);
  await expect(staffPage.getByText("Orders so far")).toHaveCount(0);
  await expect(staffPage.locator(".ops-shift-grid")).toHaveCount(0);
  await staffPage.getByRole("button", { name: "Enter total instead" }).click();
  await staffPage.getByLabel("Counted cash in drawer (QAR)").fill("100.00");
  await staffPage.getByRole("button", { name: "Close shift" }).click();

  await expect(
    staffPage.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
  await expect(
    staffPage.locator(".ops-shift-receipt-paper .ticket-sheet"),
  ).toContainText("Cashier-Out Report");
  await expect(
    staffPage.locator(".ops-shift-receipt-paper .ticket-sheet"),
  ).toContainText("Pay Type");
  await expect(
    staffPage.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await expect(
    staffPage.getByRole("heading", { name: "End of day" }),
  ).toHaveCount(0);
  await expect(
    staffPage.getByRole("heading", { name: "Closed shifts" }),
  ).toHaveCount(0);

  await staffPage.goto("/cms/shifts/SH-00000000-0000-0000-0000-000000000000");
  await expect(staffPage).toHaveURL(/\/admin$/);
  await staffCtx.close();
});

test("denomination counter and total override work on open and close, including a card terminal count", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-24T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Shifts", exact: true }).click();
  await selectShiftBranch(page, "west-bay");

  await expect(
    page.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Quantity of QAR 200").fill("1");
  await page.getByLabel("Quantity of QAR 50", { exact: true }).fill("1");
  await expect(page.getByText("Counted total:")).toBeVisible();
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await expect(page.getByLabel("Opening float (QAR)")).toHaveValue("250.00");
  await page.getByRole("button", { name: "Count by denomination" }).click();
  await page.getByRole("button", { name: "Open shift" }).click();

  await expect(
    page.getByRole("heading", { name: "Close shift", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Expected cash")).toHaveCount(0);
  await page.getByLabel("Quantity of QAR 200").fill("1");
  await page.getByLabel("Quantity of QAR 50", { exact: true }).fill("1");
  await page.getByLabel("Card terminal total (optional)").fill("12.00");
  await page.getByRole("button", { name: "Close shift" }).click();

  await expect(
    page.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
  const receipt = page.locator(".ops-shift-receipt-paper .ticket-sheet");
  await expect(receipt).toContainText("Cashier-Out (Cash)");
  await expect(receipt).toContainText("250.00");
  await expect(receipt).toContainText("Card Over/Short");
  await expect(receipt).toContainText("12.00");
});

test("cashier can record and void a cash movement while the shift is open", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-25T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Shifts", exact: true }).click();
  await selectShiftBranch(page, "al-khor");
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Opening float (QAR)").fill("100.00");
  await page.getByRole("button", { name: "Open shift" }).click();

  await expect(
    page.getByRole("heading", { name: "Cash movements", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Safe drop" }).click();
  await expect(
    page.getByText("Safe drop: cash moved from the drawer to the safe"),
  ).toBeVisible();
  await page.getByLabel("Amount (QAR)").fill("20.00");
  await page.getByLabel("Reason").fill("Afternoon drop");
  await page.getByRole("button", { name: "Record movement" }).click();
  await expect(page.getByText("Afternoon drop")).toBeVisible();
  await page.getByRole("button", { name: "Void", exact: true }).click();
  await page.getByLabel("Void reason").fill("Entered in error");
  await page.getByRole("button", { name: "Confirm void" }).click();
  await expect(page.locator(".ops-cash-movements li.is-voided")).toContainText(
    "Afternoon drop",
  );
  await expect(page.getByText("Expected cash")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Counted cash in drawer (QAR)").fill("100.00");
  await page.getByRole("button", { name: "Close shift" }).click();
  await expect(
    page.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
});

test("open orders show a non-blocking Close Shift notice and a Close Day confirmation tick", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  const customer = await browser.newContext({ baseURL });
  await customer.request.get("/api/orders");
  const menu = (await (await customer.request.get("/api/menu")).json()).menu;
  const dish = menu.dishes.find(
    (d: { kind: { type: string } }) => d.kind.type === "simple",
  );
  const placed = await customer.request.post("/api/orders", {
    headers: { Origin: baseURL!, "Idempotency-Key": crypto.randomUUID() },
    data: {
      branchId: "al-thumama",
      paymentMethod: "pay_at_pickup",
      customer: {
        brand: "toyota",
        name: "Test",
        phone: "55551234",
        plate: "Q555",
      },
      lines: [
        {
          dishId: dish.id,
          selection: {},
          quantity: 1,
          note: "",
          expectedUnitMinor: dish.kind.priceQar * 100,
        },
      ],
    },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  await customer.close();

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Shifts", exact: true }).click();
  await selectShiftBranch(page, "al-thumama");

  await expect(
    page.getByRole("heading", { name: "Shift", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Business day", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "End of day", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Closing a shift hands over the drawer. The business day stays open.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Manager final daily close. Locks today's sales and creates the final day closing report.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Day close settings" }),
  ).toHaveCount(0);

  const panelText = await page.locator(".ops-shifts").innerText();
  expect(panelText.includes("·")).toBe(false);
  expect(panelText).not.toMatch(/\b[A-Z]{4,}\b/);

  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await expect(
    page.getByRole("heading", { name: "الوردية", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "نهاية اليوم", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "ملخص اليوم حتى الآن", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "التبديل إلى الإنجليزية" }).click();

  await expect(
    page.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Opening float (QAR)").fill("100.00");
  await page.getByRole("button", { name: "Open shift" }).click();

  await expect(
    page.getByText(
      /orders still open, .* unpaid\. The next shift can finish them\./,
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Close shift", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Close shift", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "End of day", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Close the open shift first. End of day stays inactive until the drawer is handed over.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "End of day" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show orders" }).click();
  await expect(page.locator(".ops-open-orders")).toContainText("Unpaid");
  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await expect(page.locator(".ops-open-orders")).toContainText("تم الاستلام");
  await expect(page.locator(".ops-open-orders")).not.toContainText("placed");
  await page.getByRole("button", { name: "التبديل إلى الإنجليزية" }).click();

  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Counted cash in drawer (QAR)").fill("100.00");
  await page.getByRole("button", { name: "Close shift" }).click();
  await expect(
    page.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: "End of day" }).click();
  await expect(
    page.getByText(/orders are still open, .* unpaid/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm end of day" }),
  ).toBeDisabled();
  await page.getByLabel("Close the day with these orders still open").check();
  await expect(
    page.getByRole("button", { name: "Confirm end of day" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Confirm end of day" }).click();
  await expect(
    page.getByRole("heading", { name: "Final day closing report" }),
  ).toBeVisible();
});

test("admin can view and print today so far and closed business days history", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Shifts", exact: true }).click();
  await selectShiftBranch(page, "west-bay");

  await expect(
    page.getByRole("heading", { name: "Today so far", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "View live summary" }).click();
  await expect(
    page.getByRole("heading", { name: "Today so far", exact: true }),
  ).toHaveCount(2);
  await expect(page.locator(".ops-x-report")).toContainText(
    "This does not close the shift or the business day.",
  );
  await expect(page.locator(".ops-x-report")).toContainText("Day totals");
  await expect(
    page.locator(".ops-x-report-print .ticket-sheet").first(),
  ).toContainText("Today So Far");
  await expect(page.locator(".ops-shifts")).not.toContainText("X-report");
  await expect(page.locator(".ops-shifts")).not.toContainText("تقرير س");
  await expect(
    page.getByRole("button", { name: "Print", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await expect(page.getByRole("heading", { name: "End of day" })).toBeVisible();
  await confirmCloseDay(page);
  await expect(
    page.getByRole("heading", { name: "Final day closing report" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();

  await expect(
    page.getByRole("heading", { name: "Closed business days" }),
  ).toBeVisible();
  const history = page.locator(".ops-shift-history", {
    hasText: "Closed business days",
  });
  await history.getByRole("button", { name: "View" }).first().click();
  await expect(
    page.getByRole("heading", { name: "Final day closing report" }),
  ).toBeVisible();
  await expect(
    history.getByRole("link", { name: "Print" }).first(),
  ).toHaveAttribute("href", /\/cms\/business-days\//);
});

test("today so far shows dash for uncounted card and Arabic branch name", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Shifts", exact: true }).click();
  await selectShiftBranch(page, "al-khor");

  await expect(
    page.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Opening float (QAR)").fill("100.00");
  await page.getByRole("button", { name: "Open shift" }).click();
  await expect(
    page.getByRole("heading", { name: "Close shift", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Day close settings" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Variance alert threshold (QAR)")).toHaveCount(
    0,
  );
  await expect(page.getByLabel("Owner emails")).toHaveCount(0);

  await page.getByRole("button", { name: "View live summary" }).click();
  await expect(
    page.getByRole("heading", { name: "Today so far", exact: true }),
  ).toHaveCount(2);
  const slip = page.locator(".ops-x-report-print .ticket-sheet").first();
  await expect(slip).toContainText("Cashier-Out (Card)");
  await expect(
    slip
      .locator(".thermal-row", { hasText: "Card Over/Short" })
      .locator("span")
      .nth(1),
  ).toHaveText("-");
  await expect(
    slip
      .locator(".thermal-row", { hasText: "Cashier-Out (Card)" })
      .locator("span")
      .nth(1),
  ).toHaveText("-");
  const daySlip = page.locator(".ops-x-report-print .ticket-sheet").nth(1);
  await expect(
    daySlip
      .locator(".thermal-row", { hasText: "- Counted Cash" })
      .last()
      .locator("span")
      .nth(1),
  ).toHaveText("-");
  await expect(
    daySlip
      .locator(".thermal-row", { hasText: "- Over/Short" })
      .last()
      .locator("span")
      .nth(1),
  ).toHaveText("-");

  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await expect(
    page
      .getByRole("heading", { name: "ملخص اليوم حتى الآن", exact: true })
      .first(),
  ).toBeVisible();
  await expect(page.locator(".ops-x-report-meta")).toContainText("الخور");
  await page.getByRole("button", { name: "التبديل إلى الإنجليزية" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Enter total instead" }).click();
  await page.getByLabel("Counted cash in drawer (QAR)").fill("100.00");
  await page.getByRole("button", { name: "Close shift" }).click();
  await expect(
    page.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
});

test("branch staff must enter supervisor PIN to record safe drop or void a cash movement", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  const pinSet = await page.request.post("/api/admin/supervisor-pin", {
    headers: { Origin: baseURL!, "content-type": "application/json" },
    data: { branchId: "al-khor", pin: "4321" },
  });
  expect(pinSet.status(), await pinSet.text()).toBe(200);

  const username = `cashstaff-${Date.now().toString(36)}-${testInfo.repeatEachIndex}`;
  const created = await page.request.post("/api/admin/staff", {
    headers: { Origin: baseURL!, "content-type": "application/json" },
    data: {
      username,
      password: PASSWORD,
      role: "branch_staff",
      branchId: "al-khor",
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  const staffCtx = await browser.newContext();
  const staffPage = await staffCtx.newPage();
  await staffPage.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  expect(
    (
      await staffPage.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: { username, password: PASSWORD },
      })
    ).status(),
  ).toBe(200);

  await staffPage.goto("/admin");
  await openAdminNav(staffPage);
  await staffPage.getByRole("button", { name: "Shifts", exact: true }).click();
  await expect(
    staffPage.getByRole("heading", { name: "Open shift", exact: true }),
  ).toBeVisible();
  await staffPage.getByRole("button", { name: "Enter total instead" }).click();
  await staffPage.getByLabel("Opening float (QAR)").fill("100.00");
  await staffPage.getByRole("button", { name: "Open shift" }).click();
  await expect(
    staffPage.getByRole("heading", { name: "Cash movements", exact: true }),
  ).toBeVisible();

  await staffPage.getByRole("button", { name: "Safe drop" }).click();
  await staffPage.getByLabel("Amount (QAR)").fill("15.00");
  await staffPage.getByLabel("Reason").fill("Midday safe drop");
  await staffPage.getByRole("button", { name: "Record movement" }).click();
  await expect(staffPage.getByRole("dialog")).toBeVisible();
  await staffPage.getByLabel("Supervisor PIN").fill("4321");
  await staffPage.getByRole("button", { name: "Approve" }).click();
  await expect(staffPage.getByText("Midday safe drop")).toBeVisible();

  await staffPage.getByRole("button", { name: "Void", exact: true }).click();
  await staffPage.getByLabel("Void reason").fill("Wrong amount");
  await staffPage.getByRole("button", { name: "Confirm void" }).click();
  await expect(staffPage.getByRole("dialog")).toBeVisible();
  await staffPage.getByLabel("Supervisor PIN").fill("4321");
  await staffPage.getByRole("button", { name: "Approve" }).click();
  await expect(
    staffPage.locator(".ops-cash-movements li.is-voided"),
  ).toContainText("Midday safe drop");

  // Close the shift cleanly so repeat runs stay isolated.
  await staffPage.getByRole("button", { name: "Enter total instead" }).click();
  await staffPage.getByLabel("Counted cash in drawer (QAR)").fill("100.00");
  await staffPage.getByRole("button", { name: "Close shift" }).click();
  await expect(
    staffPage.getByRole("heading", { name: "Cashier-out report" }),
  ).toBeVisible();
  await staffCtx.close();
});
