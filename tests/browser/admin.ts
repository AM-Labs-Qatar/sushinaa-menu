import type { Page } from "@playwright/test";

// The e2e admin account. playwright.config.ts makes it up for each run and
// hands it to the server it starts, so no credential lives in the repository.
export const admin = {
  username: process.env.CMS_ADMIN_USERNAME ?? "",
  password: process.env.CMS_ADMIN_PASSWORD ?? "",
};

/** Phone widths hide the sidebar until this control opens it. Wider screens no-op. */
export async function openAdminNav(page: Page) {
  const open = page.getByRole("button", { name: /^(Open navigation|فتح التنقل)$/ });
  const item = page
    .getByRole("navigation", { name: /^(Administration navigation|التنقل الإداري)$/ })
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
    .getByRole("navigation", { name: /^(Administration navigation|التنقل الإداري)$/ })
    .getByRole("button", { name: /^(Orders|الطلبات المباشرة)$/ });
}
