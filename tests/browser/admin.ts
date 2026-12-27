import { expect, type Page } from "@playwright/test";

// The e2e admin account. playwright.config.ts makes it up for each run and
// hands it to the server it starts, so no credential lives in the repository.
export const admin = {
  username: process.env.CMS_ADMIN_USERNAME ?? "",
  password: process.env.CMS_ADMIN_PASSWORD ?? "",
};

/** Phone widths hide the sidebar until this control opens it. Wider screens no-op. */
export async function openAdminNav(page: Page) {
  const open = page.getByRole("button", {
    name: /^(Open navigation|فتح التنقل)$/,
  });
  const item = page
    .getByRole("navigation", {
      name: /^(Administration navigation|التنقل الإداري)$/,
    })
    .getByRole("button")
    .first();
  await open.or(item).first().waitFor({ state: "visible" });
  // Desktop hides this control; the sidebar is already on screen.
  if (!(await open.isVisible())) return;
  // aria-expanded follows the open state. A sidebar button stays visible for the
  // whole close transition, so "is it visible?" would skip the click and the next
  // action would hit a drawer that is already sliding shut.
  if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
  await item.waitFor({ state: "visible" });
}

/** Live Orders in the admin sidebar (never the Dashboard chart toggle). */
export function adminOrdersNav(page: Page) {
  return page
    .getByRole("navigation", {
      name: /^(Administration navigation|التنقل الإداري)$/,
    })
    .getByRole("button", { name: /^(Orders|الطلبات المباشرة)$/ });
}

/**
 * Punch one staff order on down-town and return its id and number.
 * Turns staff ordering on for down-town first and restores the menu after,
 * so the caller never leaves the branch toggled. The caller sets the fake
 * clock before calling when the time matters.
 */
export async function punchStaffOrder(page: Page, baseURL: string) {
  const headers = { Origin: baseURL };
  expect(
    (
      await page.request.post("/api/admin/session", { headers, data: admin })
    ).status(),
  ).toBe(200);
  const original = await (await page.request.get("/api/admin/menu")).json();
  const menu = structuredClone(original.menu);
  for (const branch of menu.branches) {
    if (branch.slug === "down-town") {
      branch.orderingModes = ["pickup", "staff"];
    }
  }
  expect(
    (
      await page.request.put("/api/admin/menu", {
        headers,
        data: { menu, revision: original.revision },
      })
    ).status(),
  ).toBe(200);

  try {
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
    expect(body.id).toMatch(/^SU-/);
    expect(Number.isSafeInteger(body.orderNumber)).toBe(true);
    await expect(page.locator(".staff-punch-place.is-sent")).toBeVisible();
    return { id: body.id as string, orderNumber: body.orderNumber as number };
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
}
