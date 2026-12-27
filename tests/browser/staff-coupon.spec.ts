import { test, expect } from "@playwright/test";
import "./reset-rate";
import { admin, openAdminNav } from "./admin";

function amount(text: string | null) {
  const match = /[\d,]+\.\d{2}/.exec(text ?? "");
  if (!match) throw new Error(`no amount in ${JSON.stringify(text)}`);
  return Number.parseFloat(match[0].replace(/,/g, ""));
}

async function createCoupon(
  page: import("@playwright/test").Page,
  baseURL: string,
  code: string,
) {
  const headers = { Origin: baseURL };
  expect(
    (
      await page.request.post("/api/admin/session", { headers, data: admin })
    ).status(),
  ).toBe(200);
  const response = await page.request.post("/api/admin/coupons", {
    headers,
    data: {
      code,
      kind: "percent",
      value: "10",
      expiresAt: "2027-12-01T00:00:00.000Z",
    },
  });
  expect(response.status()).toBe(201);
}

async function openPunch(
  page: import("@playwright/test").Page,
  baseURL: string,
) {
  const headers = { Origin: baseURL };
  expect(
    (
      await page.request.post("/api/admin/session", { headers, data: admin })
    ).status(),
  ).toBe(200);
  const original = await (await page.request.get("/api/admin/menu")).json();
  const menu = structuredClone(original.menu);
  for (const branch of menu.branches) {
    if (branch.slug === "down-town") branch.orderingModes = ["pickup", "staff"];
  }
  expect(
    (
      await page.request.put("/api/admin/menu", {
        headers,
        data: { menu, revision: original.revision },
      })
    ).status(),
  ).toBe(200);
  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "New order", exact: true }).click();
  await expect(page.locator(".staff-punch")).toBeVisible();
  const dish = page.locator(".staff-punch-dish").first();
  await dish.click();
  const sheet = page.locator(".staff-punch-sheet");
  if (await sheet.isVisible()) {
    await sheet.locator("button.primary").click();
  }
  await expect(page.locator(".staff-punch-lines li").first()).toBeVisible();
  return { headers, original };
}

test("staff punch with a POS coupon shows the discounted total and places the order", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  await createCoupon(page, baseURL!, "E2E10");
  const { headers, original } = await openPunch(page, baseURL!);
  try {
    const cart = page.locator(".staff-punch-cart");
    const subtotal =
      amount(await cart.locator(".staff-punch-total strong").textContent()) *
      100;
    const discount = Math.floor((subtotal * 10 + 50) / 100);
    await cart.getByLabel("Coupon code").fill("E2E10");
    await cart.getByRole("button", { name: "Apply" }).click();
    await expect(cart.locator(".staff-punch-subtotal")).toContainText(
      (subtotal / 100).toFixed(2),
    );
    await expect(cart.locator(".staff-punch-discount")).toContainText("E2E10");
    await expect(cart.locator(".staff-punch-discount")).toContainText(
      (discount / 100).toFixed(2),
    );
    await expect(cart.locator(".staff-punch-total")).toContainText(
      ((subtotal - discount) / 100).toFixed(2),
    );
    await expect(cart.locator(".staff-punch-coupon.is-applied")).toContainText(
      "E2E10",
    );
    await page.locator(".staff-punch-plate input").fill("Q12345");
    const placed = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/admin/orders") &&
        r.request().method() === "POST",
    );
    await page.locator("button.staff-punch-place").click();
    const response = await placed;
    expect(response.status()).toBe(201);
    const body = await response.json();
    expect(body.totalMinor).toBe(subtotal - discount);
    await expect(page.locator(".staff-punch-place.is-sent")).toBeVisible();
  } finally {
    const latest = await (await page.request.get("/api/admin/menu")).json();
    expect(
      (
        await page.request.put("/api/admin/menu", {
          headers,
          data: { menu: original.menu, revision: latest.revision },
        })
      ).status(),
    ).toBe(200);
  }
});

test("an unknown POS coupon code is refused in the punch cart", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const { headers, original } = await openPunch(page, baseURL!);
  try {
    const cart = page.locator(".staff-punch-cart");
    await cart.getByLabel("Coupon code").fill("NOPE99");
    await cart.getByRole("button", { name: "Apply" }).click();
    await expect(cart.getByText("Code not found.")).toBeVisible();
  } finally {
    const latest = await (await page.request.get("/api/admin/menu")).json();
    expect(
      (
        await page.request.put("/api/admin/menu", {
          headers,
          data: { menu: original.menu, revision: latest.revision },
        })
      ).status(),
    ).toBe(200);
  }
});
