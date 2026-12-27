import { test, expect, type Page } from "@playwright/test";
import "./reset-rate";
import { admin, openAdminNav } from "./admin";
import { testPassword } from "../helpers/credentials";

const SCOPED_NAV = [
  "Dashboard",
  "Orders",
  "Order history",
  "Voided invoices",
  "Shifts",
  "Payments",
] as const;

const GLOBAL_NAV = [
  "Menu",
  "Categories",
  "Coupons",
  "Branches",
  "Users",
  "Supervisor PIN",
  "Settings",
  "Activity",
] as const;

async function signInAdmin(page: Page, baseURL: string) {
  expect(
    (
      await page.request.post("/api/admin/session", {
        headers: { Origin: baseURL },
        data: admin,
      })
    ).status(),
  ).toBe(200);
  await page.goto("/admin");
  await openAdminNav(page);
}

async function openSection(page: Page, name: string) {
  await openAdminNav(page);
  await page.getByRole("button", { name, exact: true }).click();
}

async function enableStaffPunch(page: Page, baseURL: string) {
  const headers = { Origin: baseURL };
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
  return original;
}

async function restoreMenu(
  page: Page,
  baseURL: string,
  original: { menu: unknown; revision: number },
) {
  const latest = await (await page.request.get("/api/admin/menu")).json();
  expect(
    (
      await page.request.put("/api/admin/menu", {
        headers: { Origin: baseURL },
        data: { menu: original.menu, revision: latest.revision },
      })
    ).status(),
  ).toBe(200);
}

test("admin top-bar branch selector shows on branch-scoped views and hides on global views", async ({
  page,
  baseURL,
}) => {
  await signInAdmin(page, baseURL!);
  const original = await enableStaffPunch(page, baseURL!);
  try {
    await page.goto("/admin");
    await openAdminNav(page);
    await expect(page.getByLabel("Order branch")).toBeVisible();
    await expect(
      page.getByLabel("Order branch").locator('option[value=""]'),
    ).toHaveText("All branches");

    for (const name of SCOPED_NAV) {
      await openSection(page, name);
      await expect(page.getByLabel("Order branch"), name).toBeVisible();
    }

    await openSection(page, "New order");
    await expect(page.getByLabel("Order branch")).toBeVisible();

    for (const name of GLOBAL_NAV) {
      await openSection(page, name);
      await expect(page.getByLabel("Order branch"), name).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "View all branches" }),
      ).toHaveCount(0);
    }
  } finally {
    await restoreMenu(page, baseURL!, original);
  }
});

test("Payments uses the shared top-bar branch and has no local branch dropdown", async ({
  page,
  baseURL,
}) => {
  await signInAdmin(page, baseURL!);
  await openSection(page, "Dashboard");
  await page.getByLabel("Order branch").selectOption("west-bay");

  const westBay = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/admin/payments" &&
      url.searchParams.get("branchId") === "west-bay"
    );
  });
  await openSection(page, "Payments");
  await westBay;

  await expect(page.getByLabel("Order branch")).toHaveValue("west-bay");
  await expect(page.getByLabel("Branch", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Payment status")).toBeVisible();

  const allBranches = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/admin/payments" &&
      !url.searchParams.has("branchId")
    );
  });
  await page.getByLabel("Order branch").selectOption("");
  await allBranches;
  await expect(page.getByLabel("Order branch")).toHaveValue("");
});

test("Shifts uses the shared top-bar branch and never shows a second dropdown", async ({
  page,
  baseURL,
}) => {
  await signInAdmin(page, baseURL!);
  await openSection(page, "Dashboard");
  await expect(page.getByLabel("Order branch")).toHaveValue("");

  const downTown = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/admin/shifts" &&
      url.searchParams.get("branch") === "down-town"
    );
  });
  await openSection(page, "Shifts");
  await downTown;

  await expect(page.locator(".ops-shift-branch-pick")).toHaveCount(0);
  await expect(page.getByLabel("Order branch")).toBeVisible();
  await expect(page.getByLabel("Order branch")).toHaveValue("down-town");
  await expect(
    page.getByLabel("Order branch").locator('option[value=""]'),
  ).toHaveCount(0);
  await expect(page.locator(".ops-shifts").getByLabel("Branch")).toHaveCount(0);

  const westBay = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/admin/shifts" &&
      url.searchParams.get("branch") === "west-bay"
    );
  });
  await page.getByLabel("Order branch").selectOption("west-bay");
  await westBay;
  await expect(page.getByLabel("Order branch")).toHaveValue("west-bay");

  await openSection(page, "Payments");
  await expect(page.getByLabel("Order branch")).toHaveValue("west-bay");
  await openSection(page, "Orders");
  await expect(page.getByLabel("Order branch")).toHaveValue("west-bay");
});

test("branch staff keep the fixed branch badge on scoped views and lose it on global views", async ({
  page,
  browser,
  baseURL,
}) => {
  await signInAdmin(page, baseURL!);
  const username = `opsbranch-${Date.now().toString(36)}`;
  const password = testPassword();
  const created = await page.request.post("/api/admin/staff", {
    headers: { Origin: baseURL!, "content-type": "application/json" },
    data: { username, password, role: "branch_staff", branchId: "al-thumama" },
  });
  expect(created.status(), await created.text()).toBe(201);

  const staffCtx = await browser.newContext();
  const staff = await staffCtx.newPage();
  expect(
    (
      await staff.request.post("/api/admin/session", {
        headers: { Origin: baseURL! },
        data: { username, password },
      })
    ).status(),
  ).toBe(200);

  await staff.goto("/admin");
  await openAdminNav(staff);
  await expect(staff.locator(".ops-branch-fixed")).toContainText("Al-Thumama");
  await expect(
    staff.getByRole("button", { name: "View all branches" }),
  ).toBeVisible();
  await expect(staff.getByLabel("Order branch")).toHaveCount(0);

  await staff.getByRole("button", { name: "Shifts", exact: true }).click();
  await expect(staff.locator(".ops-branch-fixed")).toContainText("Al-Thumama");
  await expect(
    staff.getByRole("button", { name: "View all branches" }),
  ).toBeVisible();
  await expect(staff.locator(".ops-shift-branch-pick")).toHaveCount(0);

  await staff.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(staff.locator(".ops-branch-fixed")).toHaveCount(0);
  await expect(
    staff.getByRole("button", { name: "View all branches" }),
  ).toHaveCount(0);

  await staff.getByRole("button", { name: "Orders", exact: true }).click();
  await expect(
    staff.getByRole("button", { name: "View all branches" }),
  ).toBeVisible();
  await staff.getByRole("button", { name: "View all branches" }).click();
  await expect(staff.getByRole("dialog")).toBeVisible();
  await staffCtx.close();
});
