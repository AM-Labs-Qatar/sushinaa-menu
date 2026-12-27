import { test, expect } from "@playwright/test";
import "./reset-rate";
import { admin, openAdminNav } from "./admin";
import { testPassword } from "../helpers/credentials";

test("staff disable shows the reason for your own account and works for another admin", async ({
  page,
  baseURL,
}, testInfo) => {
  const headers = { Origin: baseURL! };
  expect(
    (
      await page.request.post("/api/admin/session", { headers, data: admin })
    ).status(),
  ).toBe(200);
  const otherUsername = `other-admin-${Date.now()}`;
  expect(
    (
      await page.request.post("/api/admin/staff", {
        headers,
        data: {
          username: otherUsername,
          password: testPassword(),
          role: "admin",
          branchId: null,
        },
      })
    ).status(),
  ).toBe(201);

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Staff" })).toBeVisible();

  const ownRow = page.locator("tr", { hasText: admin.username });
  await expect(ownRow).toBeVisible();
  await ownRow.getByRole("button", { name: "Disable" }).click();
  await expect(page.locator("p.staff-error")).toHaveText(
    "You are signed in with this account. You cannot disable it.",
  );
  await expect(ownRow.getByRole("button", { name: "Disable" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("staff-disable-self.png"),
  });

  const otherRow = page.locator("tr", { hasText: otherUsername });
  await expect(otherRow).toBeVisible();
  await otherRow.getByRole("button", { name: "Disable" }).click();
  await expect(otherRow.getByRole("button", { name: "Enable" })).toBeVisible();
});
