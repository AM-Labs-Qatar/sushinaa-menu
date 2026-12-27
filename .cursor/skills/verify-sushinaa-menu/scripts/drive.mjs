#!/usr/bin/env node
// Headless smoke drive of the public Sushinaa menu as a guest (390px phone width).
// Run from the repo checkout so @playwright/test resolves from node_modules:
//   node .cursor/skills/verify-sushinaa-menu/scripts/drive.mjs [baseUrl] [outDir]
// Exit 0 = flow passed with no page errors. Evidence (png + aria snapshot per step) lands in outDir.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const { chromium } = createRequire(process.cwd() + "/")("@playwright/test");
const base = process.argv[2] || "http://localhost:3015";
const out = process.argv[3] || `/tmp/verify-evidence/sushinaa-${Date.now()}`;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.addInitScript(() => {
  if (!sessionStorage.getItem("v")) {
    localStorage.clear();
    sessionStorage.setItem("v", "1");
  }
});
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const step = async (name) => {
  await page.screenshot({ path: `${out}/${name}.png` });
  writeFileSync(
    `${out}/${name}.aria.txt`,
    await page.locator("body").ariaSnapshot(),
  );
  console.log(`captured ${name}`);
};
const must = async (cond, msg) => {
  if (!(await cond)) {
    errors.push(`ASSERT: ${msg}`);
  }
};
try {
  await page.goto(base + "/");
  await page
    .locator(".branch-switch", { hasText: "Branches & hours" })
    .waitFor(); // a menu-host root opens the menu
  await step("00-menu-root");
  await page.goto(base + "/?pick=1");
  await page.getByRole("navigation", { name: "Branches" }).waitFor(); // the header link opens the branch picker
  await step("00-branches");
  await page.goto(base + "/down-town");
  await page.locator("#dish-sushinaa-burger").waitFor();
  await step("01-feed");
  await page.locator("#dish-sushinaa-burger .slide-hit").click();
  await page
    .getByRole("dialog")
    .filter({ hasText: "Sushinaa burger" })
    .waitFor();
  await step("02-dish-sheet");
  await page.getByRole("button", { name: /Add to cart ·/ }).click();
  await page.locator(".sticky-cta").filter({ hasText: "53" }).waitFor();
  await step("03-saved-cta");
  await page.reload();
  await page.locator(".sticky-cta").filter({ hasText: "53" }).waitFor(); // cart persisted on device
  await page.locator(".sticky-cta").click();
  await page
    .getByRole("dialog")
    .filter({ hasText: "Sushinaa burger" })
    .waitFor();
  await step("04-selections-after-reload");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Switch to Arabic" }).click();
  await must(
    page
      .locator("html")
      .getAttribute("dir")
      .then((d) => d === "rtl"),
    "html dir=rtl after switching to Arabic",
  );
  await step("05-arabic");
  await page.getByRole("button", { name: "التبديل إلى الإنجليزية" }).click();
  for (const p of [
    "/contact",
    "/privacy",
    "/terms",
    "/thank-you",
    "/admin/login",
  ]) {
    const r = await page.goto(base + p);
    console.log(`${p} -> ${r.status()}`);
    if (r.status() !== 200) errors.push(`${p} returned ${r.status()}`);
  }
} catch (e) {
  errors.push(String(e));
  await step("99-failure").catch(() => {});
}
console.log(
  errors.length ? `FAIL:\n${errors.join("\n")}` : "PASS: no page errors",
);
console.log(`evidence: ${out}`);
await browser.close();
process.exit(errors.length ? 1 : 0);
