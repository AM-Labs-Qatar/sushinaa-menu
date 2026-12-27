import { test, expect } from "@playwright/test";
import "./reset-rate";
import { adminOrdersNav, openAdminNav, punchStaffOrder } from "./admin";

// True-representation tokens: tinted when unselected, solid vivid fill when selected.
const UNSELECTED_COLOURS = {
  cash: {
    background: "rgb(231, 242, 236)",
    color: "rgb(31, 107, 58)",
    border: "rgb(159, 197, 170)",
  },
  card: {
    background: "rgb(230, 238, 252)",
    color: "rgb(36, 88, 149)",
    border: "rgb(197, 206, 216)",
  },
  split: {
    background: "rgb(243, 238, 231)",
    color: "rgb(121, 81, 54)",
    border: "rgb(214, 197, 175)",
  },
  sadad_app: {
    background: "rgb(251, 240, 220)",
    color: "rgb(156, 117, 30)",
    border: "rgb(224, 210, 188)",
  },
} as const;

const SELECTED_COLOURS = {
  cash: {
    background: "rgb(31, 107, 58)",
    color: "rgb(255, 255, 255)",
    border: "rgb(31, 107, 58)",
  },
  card: {
    background: "rgb(36, 88, 149)",
    color: "rgb(255, 255, 255)",
    border: "rgb(36, 88, 149)",
  },
  split: {
    background: "rgb(121, 81, 54)",
    color: "rgb(255, 255, 255)",
    border: "rgb(121, 81, 54)",
  },
  sadad_app: {
    background: "rgb(156, 117, 30)",
    color: "rgb(255, 255, 255)",
    border: "rgb(156, 117, 30)",
  },
} as const;

const MODE_LABELS = {
  cash: "Cash",
  card: "Card",
  split: "Split",
  sadad_app: "Sadad Payment",
} as const;

test("tender mode buttons always show true colours and darken when selected", async ({
  page,
  baseURL,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-23T15:00:00+03:00"));
  const order = await punchStaffOrder(page, baseURL!);

  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await page.getByRole("radio", { name: /Staff POS/ }).click();
  const card = page.locator(`[data-order-id="${order.id}"]`);
  await expect(card).toBeVisible({ timeout: 25000 });
  await card.click();

  const panel = page.locator(".staff-tender-panel");
  await page.getByRole("button", { name: /^Collect payment/ }).click();
  await expect(panel).toBeVisible();

  const modes = page.locator(
    '.staff-tender-modes[aria-label="Payment method"]',
  );
  const allModes = ["cash", "card", "split", "sadad_app"] as const;
  for (const mode of allModes) {
    const button = modes.getByRole("button", {
      name: MODE_LABELS[mode],
      exact: true,
    });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    // The pressed background transitions in, so assert with auto-waiting
    // matchers instead of reading the style mid-transition.
    await expect(button).toHaveCSS(
      "background-color",
      SELECTED_COLOURS[mode].background,
    );
    await expect(button).toHaveCSS("color", SELECTED_COLOURS[mode].color);
    await expect(button).toHaveCSS(
      "border-top-color",
      SELECTED_COLOURS[mode].border,
    );

    // Other unselected buttons retain their tinted true colours.
    for (const other of allModes.filter((m) => m !== mode)) {
      const otherBtn = modes.getByRole("button", {
        name: MODE_LABELS[other],
        exact: true,
      });
      await expect(otherBtn).toHaveCSS(
        "background-color",
        UNSELECTED_COLOURS[other].background,
      );
      await expect(otherBtn).toHaveCSS(
        "color",
        UNSELECTED_COLOURS[other].color,
      );
    }

    const mark = await button.evaluate((el) => {
      const m = getComputedStyle(el, "::before");
      return { content: m.content };
    });
    expect(mark.content).toBe("none");
  }

  // Collecting with Sadad Payment requires no card last 4 digits and settles the order.
  await expect(panel.getByLabel("Last 4 digits of the card")).toHaveCount(0);
  await expect(panel.locator(".staff-tender-confirm-line")).toContainText(
    "Sadad Payment",
  );
  await panel.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(panel).toBeHidden({ timeout: 25000 });
  await expect(page.locator(`[data-order-id="${order.id}"]`)).toBeHidden({
    timeout: 25000,
  });
});
