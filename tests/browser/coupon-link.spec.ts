import { test, expect } from "@playwright/test";
import { createClient } from "@libsql/client";
import "./reset-rate";
import { admin, openAdminNav } from "./admin";

async function signIn(page: import("@playwright/test").Page, baseURL: string) {
  const headers = { Origin: baseURL };
  expect(
    (
      await page.request.post("/api/admin/session", { headers, data: admin })
    ).status(),
  ).toBe(200);
  return headers;
}

test("a shared ?coupon= link is remembered and auto-applies on the ticket", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const headers = await signIn(page, baseURL!);
  const created = await page.request.post("/api/admin/coupons", {
    headers,
    data: {
      code: "LINK10",
      kind: "percent",
      value: "10",
      usageMode: "multi",
      expiresAt: "2027-06-01T00:00:00.000Z",
    },
  });
  expect([201, 409]).toContain(created.status());

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/down-town?coupon=link-10");
  await expect(page).not.toHaveURL(/coupon=/);
  expect(
    await page.evaluate(() => sessionStorage.getItem("sushinaa-coupon")),
  ).toBe("LINK10");

  await page.locator("#dish-sushinaa-burger .slide-hit").click();
  await page.locator(".detail-add").click();
  await page.locator(".ticket-close").click();
  await page.locator(".sticky-cta").click();
  await page.getByRole("button", { name: "Order for pickup" }).click();
  await page.locator("#collection-name").fill("Test guest");
  await page.locator("#collection-phone").fill("55551234");
  await page.locator("#collection-plate").fill("0123");
  await page.locator("#collection-brand").click();
  await page.locator("#car-brand-dialog input[type=search]").fill("Toyota");
  await page.locator('[data-brand-id="toyota"]').click();
  await expect(page.locator(".checkout-step-action button")).toBeEnabled({
    timeout: 20000,
  });
  await page.locator(".checkout-step-action button").click();
  await expect(page.locator(".coupon-applied-code")).toHaveText("LINK10");
  await expect(page.locator(".ticket-coupon-discount")).toBeVisible();

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.locator(".coupon-prompt")).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem("sushinaa-coupon")),
  ).toBeNull();

  await page.getByRole("button", { name: "Do you have a coupon?" }).click();
  await page.locator("#coupon-code").fill("LINK10");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator(".coupon-applied-code")).toHaveText("LINK10");
  await page.getByRole("button", { name: "Change" }).click();
  await expect(page.locator("#coupon-code")).toBeVisible();
});

test("admin coupons list shows multi-use badges and the create form", async ({
  page,
  baseURL,
}) => {
  const headers = await signIn(page, baseURL!);
  expect([201, 409]).toContain(
    (
      await page.request.post("/api/admin/coupons", {
        headers,
        data: {
          code: "LISTVIEW",
          kind: "amount",
          value: "5",
          usageMode: "multi",
          expiresAt: "2027-06-01T00:00:00.000Z",
        },
      })
    ).status(),
  );

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Coupons", exact: true }).click();
  const row = page.locator(".coupons-list tr", { hasText: "LIST-VIEW" });
  await expect(row).toBeVisible();
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Copy link" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Pause" })).toBeVisible();

  await page
    .getByRole("button", { name: "Create coupon", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Create coupon" }),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: "Single-use" })).toBeChecked();
  await page.getByRole("textbox", { name: "Code Generate" }).fill("SUMMARY1");
  await page.getByLabel("Percent off").fill("15");
  await expect(
    page.getByText("One redemption, then the code is exhausted."),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Channel" })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Car collection" }),
  ).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Staff POS" })).toBeChecked();
  await expect(page.getByRole("group", { name: "Branches" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Down Town" })).toBeChecked();
  await expect(page.getByRole("group", { name: "Starts" })).toBeVisible();
  await expect(page.getByLabel("Date (Qatar)").first()).toBeVisible();
  await expect(page.locator(".coupons-summary")).toHaveCount(0);
  await page.getByRole("radio", { name: "Multi-use" }).click();
  await expect(
    page.getByText("The code can be redeemed more than once."),
  ).toBeVisible();
  await expect(page.getByText("Cap total redemptions")).toBeVisible();
  await expect(
    page.getByText("One redemption per customer phone"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".coupons-list")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
});

async function fillCreateDates(page: import("@playwright/test").Page) {
  const dates = page.getByLabel("Date (Qatar)");
  const times = page.getByLabel("Time (Qatar)");
  await dates.nth(0).fill("2026-12-24");
  await times.nth(0).fill("12:00");
  await dates.nth(1).fill("2026-12-31");
  await times.nth(1).fill("23:59");
}

test("create dialog posts single-use and multi-use payloads, and edit warns on a legacy open end", async ({
  page,
  baseURL,
}) => {
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const singleCode = `S${suffix}`;
  const multiCode = `M${suffix}`;
  const legacyCode = `L${suffix}`;
  await signIn(page, baseURL!);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Coupons", exact: true }).click();

  await page
    .getByRole("button", { name: "Create coupon", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Code Generate" }).fill(singleCode);
  await page.getByLabel("Percent off").fill("10");
  await fillCreateDates(page);
  const singlePost = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/api/admin/coupons"),
  );
  await page
    .locator("dialog.coupons-dialog")
    .getByRole("button", { name: "Create coupon", exact: true })
    .click();
  const singleBody = (await singlePost).postDataJSON() as Record<
    string,
    unknown
  >;
  expect(singleBody).toMatchObject({
    code: singleCode,
    usageMode: "single",
    maxUses: null,
    channels: "all",
    branchIds: null,
    startsAt: "2026-12-24T09:00:00.000Z",
    expiresAt: "2026-12-31T20:59:00.000Z",
  });
  await expect(page.locator("dialog.coupons-dialog")).toBeHidden();
  await expect(
    page.locator(".coupons-list tr", { hasText: singleCode }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Create coupon", exact: true })
    .click();
  await page.getByRole("radio", { name: "Multi-use" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Cap total redemptions" }),
  ).not.toBeChecked();
  await page.getByRole("textbox", { name: "Code Generate" }).fill(multiCode);
  await page.getByLabel("Percent off").fill("12");
  await fillCreateDates(page);
  const multiPost = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      request.url().endsWith("/api/admin/coupons"),
  );
  await page
    .locator("dialog.coupons-dialog")
    .getByRole("button", { name: "Create coupon", exact: true })
    .click();
  const multiBody = (await multiPost).postDataJSON() as Record<string, unknown>;
  expect(multiBody).toMatchObject({
    code: multiCode,
    usageMode: "multi",
    maxUses: null,
    channels: "all",
    branchIds: null,
    startsAt: "2026-12-24T09:00:00.000Z",
    expiresAt: "2026-12-31T20:59:00.000Z",
  });
  await expect(page.locator("dialog.coupons-dialog")).toBeHidden();
  const multiRow = page.locator(".coupons-list tr", { hasText: multiCode });
  await expect(multiRow).toBeVisible();
  await multiRow.getByRole("button", { name: "Edit" }).click();
  await expect(
    page.getByRole("heading", { name: `Edit ${multiCode}` }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This older coupon had no end date. Saving will apply the end date shown.",
    ),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator("dialog.coupons-dialog")).toBeHidden();

  const url = process.env.CMS_DATABASE_URL || "";
  expect(url.startsWith("file:")).toBe(true);
  const db = createClient({ url });
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO coupons (
      id, code, kind, value, status, created_at, updated_at,
      usage_mode, max_uses, one_per_customer, min_order_minor, max_discount_minor, branch_ids_json, channels, starts_at, expires_at
    ) VALUES (?, ?, 'percent', 10, 'available', ?, ?, 'multi', NULL, 0, 0, NULL, NULL, 'all', NULL, NULL)`,
    args: [`legacy-${suffix}`, legacyCode, now, now],
  });
  db.close();

  await page.reload();
  await openAdminNav(page);
  await page.getByRole("button", { name: "Coupons", exact: true }).click();
  const legacyRow = page.locator(".coupons-list tr", { hasText: legacyCode });
  await expect(legacyRow).toBeVisible();
  await expect(legacyRow.getByText("No end date")).toBeVisible();
  await legacyRow.getByRole("button", { name: "Edit" }).click();
  await expect(
    page.getByRole("heading", { name: `Edit ${legacyCode}` }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This older coupon had no end date. Saving will apply the end date shown.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
});
