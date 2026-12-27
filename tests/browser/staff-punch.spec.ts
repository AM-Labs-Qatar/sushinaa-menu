import { test, expect } from "@playwright/test";
import "./reset-rate";
import { admin, adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

test.use({ viewport: { width: 390, height: 844 } });

test("staff POS end-to-end punch places one kitchen ticket", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const body = await punchStaffOrder(page, baseURL!);

  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${body.id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
});

test("staff POS allows selecting multiple toppings and exclusive None on Tempura California roll", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const headers = { Origin: baseURL! };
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

  try {
    await page.goto("/admin");
    await openAdminNav(page);
    await page.getByRole("button", { name: "New order", exact: true }).click();
    await expect(page.locator(".staff-punch")).toBeVisible();

    await page.getByPlaceholder("Search menu…").fill("Tempura California roll");
    await page
      .locator(".staff-punch-dish", { hasText: "Tempura California roll" })
      .first()
      .click();

    const sheet = page.locator(".staff-punch-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet).not.toContainText("·");
    const toppingGroup = sheet.getByRole("group", { name: "Topping" });
    const sesame = toppingGroup.getByRole("checkbox", { name: "Sesame" });
    const caviar = toppingGroup.getByRole("checkbox", {
      name: "Orange caviar",
    });
    const none = toppingGroup.getByRole("checkbox", { name: "None" });

    await expect(sesame).toHaveAttribute("aria-checked", "true");
    await expect(caviar).toHaveAttribute("aria-checked", "false");

    await caviar.click();
    await expect(sesame).toHaveAttribute("aria-checked", "true");
    await expect(caviar).toHaveAttribute("aria-checked", "true");

    await none.click();
    await expect(none).toHaveAttribute("aria-checked", "true");
    await expect(sesame).toHaveAttribute("aria-checked", "false");
    await expect(caviar).toHaveAttribute("aria-checked", "false");

    await sesame.click();
    await caviar.click();
    await expect(none).toHaveAttribute("aria-checked", "false");
    await expect(sesame).toHaveAttribute("aria-checked", "true");
    await expect(caviar).toHaveAttribute("aria-checked", "true");

    await sheet.locator("button.primary").click();
    await expect(page.locator(".staff-punch-lines li").first()).toContainText(
      "Sesame, Orange caviar",
    );

    await page.locator(".staff-punch-plate input").fill("Q54321");
    const placed = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/admin/orders") &&
        r.request().method() === "POST",
    );
    await page.locator("button.staff-punch-place").click();
    const response = await placed;
    expect(response.status()).toBe(201);
    const body = (await response.json()) as { id: string };

    await openAdminNav(page);
    await adminOrdersNav(page).click();
    await page.getByRole("radio", { name: /Staff POS/ }).click();
    const card = page.locator(`[data-order-id="${body.id}"]`);
    await expect(card).toBeVisible({ timeout: 25000 });
    await card.click();
    await expect(page.getByRole("article")).toContainText(
      "Sesame, Orange caviar",
    );
  } finally {
    const latest = await (await page.request.get("/api/admin/menu")).json();
    await page.request.put("/api/admin/menu", {
      headers,
      data: { menu: original.menu, revision: latest.revision },
    });
  }
});

test("staff POS auto-print switch is off by default and persists on this device", async ({
  page,
  baseURL,
}) => {
  const headers = { Origin: baseURL! };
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

  try {
    await page.goto("/admin");
    await page.evaluate(() => localStorage.removeItem("sushinaa-auto-print"));
    await page.reload();
    await openAdminNav(page);
    await page.getByRole("button", { name: "New order", exact: true }).click();
    const toggle = page
      .locator(".staff-punch")
      .getByRole("button", { name: "Auto-print on this device" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(
      await page.evaluate(() => localStorage.getItem("sushinaa-auto-print")),
    ).toBe("true");

    await page.reload();
    await openAdminNav(page);
    await page.getByRole("button", { name: "New order", exact: true }).click();
    await expect(
      page
        .locator(".staff-punch")
        .getByRole("button", { name: "Auto-print on this device" }),
    ).toHaveAttribute("aria-pressed", "true");
  } finally {
    await page
      .evaluate(() => localStorage.removeItem("sushinaa-auto-print"))
      .catch(() => undefined);
    const latest = await (await page.request.get("/api/admin/menu")).json();
    await page.request.put("/api/admin/menu", {
      headers,
      data: { menu: original.menu, revision: latest.revision },
    });
  }
});
