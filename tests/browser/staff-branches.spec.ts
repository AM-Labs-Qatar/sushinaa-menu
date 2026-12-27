import { test, expect } from "@playwright/test";
import "./reset-rate";
import { admin, openAdminNav } from "./admin";
import { testPassword } from "../helpers/credentials";

test("multi-branch staff picks a working branch at login, locks it for the session, and can sign out before choosing", async ({
  page,
  browser,
  baseURL,
}) => {
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: admin,
      })
    ).status(),
  ).toBe(200);

  const username = `multibranch-${Date.now().toString(36)}`;
  const password = testPassword();

  await page.goto("/admin");
  await openAdminNav(page);
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await page
    .getByRole("button", { name: "Create new user", exact: true })
    .click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Username").fill(username);
  await dialog.getByLabel("Password").fill(password);
  await dialog.getByLabel("Al-Thumama").check();
  await dialog
    .getByRole("button", { name: "Create user", exact: true })
    .click();

  const row = page.locator("tr").filter({ hasText: username });
  await expect(row).toContainText("Down Town");
  await expect(row).toContainText("Al-Thumama");

  // Context 1: login -> select-branch -> pre-selection guards -> select Al-Thumama -> locked
  const staffCtx = await browser.newContext();
  const staffPage = await staffCtx.newPage();
  await staffPage.goto("/admin/login");
  await staffPage.getByLabel("Username").fill(username);
  await staffPage.getByLabel("Password").fill(password);
  await staffPage.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(staffPage).toHaveURL(/\/admin\/select-branch$/);
  await expect(
    staffPage.getByRole("heading", { name: "Select your branch" }),
  ).toBeVisible();

  // Attempting to visit /admin before picking redirects back to /admin/select-branch
  await staffPage.goto("/admin");
  await expect(staffPage).toHaveURL(/\/admin\/select-branch$/);

  // Operational APIs reject unselected multi-branch sessions with 403
  const shiftsBefore = await staffPage.request.get(
    "/api/admin/shifts?branch=down-town",
  );
  expect(shiftsBefore.status()).toBe(403);
  const orderBefore = await staffPage.request.post("/api/admin/orders", {
    headers: { Origin: baseURL!, "Content-Type": "application/json" },
    data: {
      branchId: "down-town",
      plate: "Q12345",
      phone: "",
      instructions: "",
      couponCode: "",
      idempotencyKey: `e2e-${Date.now()}`,
      lines: [],
    },
  });
  expect(orderBefore.status()).toBe(403);

  // Select Al-Thumama and continue
  await staffPage.getByLabel("Al-Thumama").check();
  await staffPage
    .getByRole("button", { name: "Continue", exact: true })
    .click();
  await expect(staffPage).toHaveURL(/\/admin$/);

  // Visiting /admin/select-branch after picking bounces back to /admin
  await staffPage.goto("/admin/select-branch");
  await expect(staffPage).toHaveURL(/\/admin$/);

  // Attempting to switch branch mid-session fails with 409
  const switchRes = await staffPage.request.post("/api/admin/session/branch", {
    headers: { Origin: baseURL!, "Content-Type": "application/json" },
    data: { branchId: "down-town" },
  });
  expect(switchRes.status()).toBe(409);
  await staffCtx.close();

  // Context 2: Sign out button on /admin/select-branch logs out and returns to /admin/login
  const signOutCtx = await browser.newContext();
  const signOutPage = await signOutCtx.newPage();
  await signOutPage.goto("/admin/login");
  await signOutPage.getByLabel("Username").fill(username);
  await signOutPage.getByLabel("Password").fill(password);
  await signOutPage
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await expect(signOutPage).toHaveURL(/\/admin\/select-branch$/);
  await signOutPage
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await expect(signOutPage).toHaveURL(/\/admin\/login$/);
  expect((await signOutPage.request.get("/api/admin/session")).status()).toBe(
    401,
  );
  await signOutCtx.close();
});
