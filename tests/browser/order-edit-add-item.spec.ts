import { test, expect, type Page } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

// Landscape tablet, the device staff edit orders on.
test.use({ viewport: { width: 1024, height: 768 } });

type MenuDish = {
  id: string;
  channels: { pickup: { visible: boolean; available: boolean } };
};

async function openAddItem(page: Page, id: string) {
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();
  await page
    .locator(".order-edit-fold > summary", { hasText: "Edit order" })
    .click();
  await page
    .locator(".order-edit-bar")
    .getByRole("button", { name: "Add item", exact: true })
    .click();
  const dialog = page.locator("dialog.order-edit-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("Edit order > Add item browses the full pickup menu with category tabs and English, Arabic and id search", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const headers = { Origin: baseURL! };
  const { id } = await punchStaffOrder(page, baseURL!);

  // Hide one drink from pickup and mark another unavailable; both must stay out of Add item.
  const original = await (await page.request.get("/api/admin/menu")).json();
  const menu = structuredClone(original.menu);
  const dishes = menu.dishes as MenuDish[];
  dishes.find((dish) => dish.id === "redbull")!.channels.pickup.visible = false;
  dishes.find((dish) => dish.id === "kinza")!.channels.pickup.available = false;
  expect(
    (
      await page.request.put("/api/admin/menu", {
        headers,
        data: { menu, revision: original.revision },
      })
    ).status(),
  ).toBe(200);

  try {
    const pickup = (await (await page.request.get("/api/admin/menu")).json())
      .menu as {
      categories: { id: string }[];
      dishes: (MenuDish & { section: string })[];
    };
    const active = pickup.dishes.filter(
      (dish) => dish.channels.pickup.visible && dish.channels.pickup.available,
    );
    expect(active.length).toBeGreaterThan(8);

    await page.reload();
    const dialog = await openAddItem(page, id);
    const results = dialog.locator(".order-edit-results");
    const items = results.getByRole("button");
    const tabs = dialog
      .getByRole("tablist", { name: "Categories" })
      .getByRole("tab");

    // Uncapped: every active pickup dish is listed, and the list scrolls inside the sheet.
    await expect(items).toHaveCount(active.length);
    expect(
      await results.evaluate((el) => el.scrollHeight > el.clientHeight),
    ).toBe(true);
    const beyondCap = items.nth(active.length - 1);
    await beyondCap.scrollIntoViewIfNeeded();
    await expect(beyondCap).toBeInViewport();
    await expect(items.filter({ hasText: "Red Bull" })).toHaveCount(0);
    await expect(items.filter({ hasText: "Kinza" })).toHaveCount(0);

    // Row prices: each row shows the dish base price, formatted as Staff Punch does.
    await expect(items.first()).toHaveText("Sushinaa burger53.00 QAR");
    await expect(items.first().locator(".staff-punch-dish-price")).toHaveText(
      "53.00 QAR",
    );

    // Category tabs: All plus each category that still has active pickup dishes.
    const sections = new Set(active.map((dish) => dish.section));
    await expect(tabs).toHaveCount(
      pickup.categories.filter((category) => sections.has(category.id)).length +
        1,
    );
    await expect(tabs.first()).toHaveText("All");
    await tabs.filter({ hasText: /^Drinks$/ }).click();
    await expect(items).toHaveText(["Still water3.00 QAR", "Shani5.00 QAR"]);

    // Search works inside the chosen category, by English name, Arabic name and dish id.
    const search = dialog.getByPlaceholder("Search the menu");
    await search.fill("shani");
    await expect(items).toHaveText(["Shani5.00 QAR"]);
    await tabs.first().click();
    await search.fill("STILL WATER");
    await expect(items).toHaveText(["Still water3.00 QAR"]);
    await search.fill("شاني");
    await expect(items).toHaveText(["Shani5.00 QAR"]);
    await search.fill("cereal-killer");
    await expect(items).toHaveText(["Cereal-killer roll45.00 QAR"]);
    await search.fill("redbull");
    await expect(items).toHaveCount(0);
    await expect(dialog.getByText("No items match.")).toBeVisible();

    // An item past the old 8-item cap is added to the order.
    await search.fill("");
    await tabs.filter({ hasText: /^Drinks$/ }).click();
    await items.filter({ hasText: /^Shani/ }).click();
    // Step 2: the selected dish and its base price sit above the quantity stepper, with Switch back to the list.
    const picked = dialog.locator(".order-edit-picked");
    await expect(picked.locator(".order-edit-picked-name")).toHaveText("Shani");
    await expect(picked.locator(".staff-punch-dish-price")).toHaveText(
      "5.00 QAR",
    );
    const stepperBox = await dialog
      .locator(".order-edit-stepper")
      .boundingBox();
    const pickedBox = await picked.boundingBox();
    expect(pickedBox!.y + pickedBox!.height).toBeLessThanOrEqual(stepperBox!.y);
    await picked.getByRole("button", { name: "Switch", exact: true }).click();
    await expect(picked).toHaveCount(0);
    await expect(results).toBeVisible();
    await items.filter({ hasText: /^Still water/ }).click();
    await expect(picked.locator(".order-edit-picked-name")).toHaveText(
      "Still water",
    );
    await expect(picked.locator(".staff-punch-dish-price")).toHaveText(
      "3.00 QAR",
    );
    // Back to Shani for the add below.
    await picked.getByRole("button", { name: "Switch", exact: true }).click();
    await items.filter({ hasText: /^Shani/ }).click();
    await expect(picked.locator(".order-edit-picked-name")).toHaveText("Shani");
    const saved = page.waitForResponse(
      (r) =>
        r.url().endsWith(`/api/admin/orders/${id}/edits`) &&
        r.request().method() === "POST",
    );
    await dialog
      .locator(".admin-dialog-foot")
      .getByRole("button", { name: "Add item", exact: true })
      .click();
    expect((await saved).status()).toBe(200);
    await expect(dialog).toBeHidden();
    const added = page.locator(".order-edit-lines li", { hasText: "Shani" });
    await expect(added).toHaveCount(1);
    await expect(added).toContainText("Added");

    // The server still refuses a dish that is hidden or unavailable for pickup.
    for (const dishId of ["redbull", "kinza"]) {
      const refused = await page.request.post(`/api/admin/orders/${id}/edits`, {
        headers: { ...headers, "content-type": "application/json" },
        data: {
          kind: "add_item",
          dishId,
          selection: {},
          quantity: 1,
          reasonCode: "customer_request",
        },
      });
      expect(refused.status(), await refused.text()).toBe(409);
    }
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
