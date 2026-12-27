import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import sharp from "sharp";
import {
  ADMIN_PWA_ICONS,
  MENU_PWA_ICONS,
  buildPwaManifest,
  isAdminHost,
} from "../src/pwa/manifest";

const MENU_PNGS = [
  ["public/icon-512.png", 512],
  ["public/icon-192.png", 192],
  ["public/apple-touch-icon.png", 180],
  ["public/favicon-32.png", 32],
] as const;

const ADMIN_PNGS = [
  ["public/admin-icon-512.png", 512],
  ["public/admin-icon-192.png", 192],
  ["public/admin-apple-touch-icon.png", 180],
  ["public/admin-favicon-32.png", 32],
] as const;

test("Menu (red) and Admin (black) PWA icons exist and are opaque RGB", async () => {
  for (const path of ["public/favicon.svg", "public/admin-favicon.svg"]) {
    assert.ok(existsSync(path), path);
  }

  for (const [path, size] of MENU_PNGS) {
    assert.ok(existsSync(path), path);
    const meta = await sharp(path).metadata();
    assert.equal(meta.width, size, `${path} width`);
    assert.equal(meta.height, size, `${path} height`);
    assert.equal(meta.channels, 3, `${path} must have no alpha channel`);
    assert.equal(meta.hasAlpha, false, `${path} must be opaque`);
    const corner = await sharp(path)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.ok(
      corner[0] > 190 && corner[1] < 50 && corner[2] < 60,
      `${path} corner must be red, got rgb(${corner[0]},${corner[1]},${corner[2]})`,
    );
  }

  for (const [path, size] of ADMIN_PNGS) {
    assert.ok(existsSync(path), path);
    const meta = await sharp(path).metadata();
    assert.equal(meta.width, size, `${path} width`);
    assert.equal(meta.height, size, `${path} height`);
    assert.equal(meta.channels, 3, `${path} must have no alpha channel`);
    assert.equal(meta.hasAlpha, false, `${path} must be opaque`);
    const corner = await sharp(path)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.ok(
      corner[0] < 30 && corner[1] < 30 && corner[2] < 30,
      `${path} corner must be black, got rgb(${corner[0]},${corner[1]},${corner[2]})`,
    );
  }
});

test("PWA manifests and metadata keep Menu and Admin distinct regardless of scheme", () => {
  assert.equal(isAdminHost("admin.sushinaa.qa"), true);
  assert.equal(isAdminHost("admin.localhost:3005"), true);
  assert.equal(isAdminHost("menu.sushinaa.qa"), false);
  assert.equal(isAdminHost("order.sushinaa.qa"), false);

  const menuManifest = buildPwaManifest({
    surface: "menu",
    lang: "en",
    brand: "Sushinaa",
    startUrl: "/",
    scope: "/",
  });
  const adminManifest = buildPwaManifest({
    surface: "admin",
    lang: "en",
    brand: "Sushinaa",
    startUrl: "/admin",
    scope: "/admin",
  });

  assert.notEqual(menuManifest.id, adminManifest.id);
  assert.equal(menuManifest.background_color, "#D52029");
  assert.equal(adminManifest.background_color, "#14110F");
  assert.equal(adminManifest.name, "Sushinaa Admin");
  assert.ok(menuManifest.icons?.every((icon) => !icon.src.includes("admin-")));
  assert.ok(
    adminManifest.icons?.every((icon) => icon.src.startsWith("/admin-")),
  );

  // Neither icon set carries a prefers-color-scheme media query that swaps tiles in dark/light mode.
  assert.equal(
    JSON.stringify(MENU_PWA_ICONS).includes("prefers-color-scheme"),
    false,
  );
  assert.equal(
    JSON.stringify(ADMIN_PWA_ICONS).includes("prefers-color-scheme"),
    false,
  );
});
