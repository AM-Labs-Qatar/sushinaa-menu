import { test, expect } from "@playwright/test";
import "./reset-rate";
import { admin } from "./admin";
import { testPassword } from "../helpers/credentials";

test("the cashier PIN is masked, numeric, and locks after 5 wrong tries", async ({
  page,
  baseURL,
}) => {
  const headers = { Origin: baseURL!, "content-type": "application/json" };
  expect(
    (
      await page.request.post("/api/admin/session", { headers, data: admin })
    ).status(),
  ).toBe(200);
  const username = `cashier-${Date.now().toString(36)}`;
  const created = await page.request.post("/api/admin/staff", {
    headers,
    data: {
      username,
      password: testPassword(),
      role: "branch_staff",
      branchId: "down-town",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  expect(
    (
      await page.request.post(`/api/admin/staff/${id}/pin`, {
        headers,
        data: { pin: "4826" },
      })
    ).status(),
  ).toBe(200);

  await page.goto("/admin");
  await page.getByRole("combobox", { name: "Cashier" }).selectOption(username);
  const pin = page.getByLabel("Cashier PIN");
  await expect(pin).toHaveAttribute("type", "password");
  await expect(pin).toHaveAttribute("inputmode", "numeric");

  for (let i = 0; i < 5; i++) {
    await pin.fill("1111");
    await page.getByRole("button", { name: "Switch", exact: true }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Could not switch cashier." }),
    ).toBeVisible();
    await expect(pin).toHaveValue("");
  }
  await pin.fill("4826");
  await page.getByRole("button", { name: "Switch", exact: true }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Too many wrong PINs. Try again in 15 minutes." }),
  ).toBeVisible();
});
