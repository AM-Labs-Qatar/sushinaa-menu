import { test, expect } from "@playwright/test";

test("menu and admin pages serve distinct red and black PWA icons and manifests", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/apple-touch-icon.png",
  );

  const menuManifestRes = await request.get("/manifest.webmanifest");
  expect(menuManifestRes.status()).toBe(200);
  const menuManifest = (await menuManifestRes.json()) as {
    background_color: string;
    icons: { src: string }[];
  };
  expect(menuManifest.background_color).toBe("#D52029");
  expect(menuManifest.icons.map((i) => i.src)).toContain(
    "/apple-touch-icon.png",
  );
  expect(menuManifest.icons.map((i) => i.src)).toContain("/icon-512.png");

  await page.goto("/admin/login");
  const appleIcons = page.locator('link[rel="apple-touch-icon"]');
  await expect(appleIcons).toHaveCount(1);
  await expect(appleIcons).toHaveAttribute(
    "href",
    "/admin-apple-touch-icon.png",
  );
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/admin-manifest.webmanifest",
  );

  const adminManifestRes = await request.get("/admin-manifest.webmanifest");
  expect(adminManifestRes.status()).toBe(200);
  const adminManifest = (await adminManifestRes.json()) as {
    name: string;
    start_url: string;
    background_color: string;
    icons: { src: string }[];
  };
  expect(adminManifest.name).toBe("Sushinaa Admin");
  expect(adminManifest.start_url).toBe("/admin");
  expect(adminManifest.background_color).toBe("#14110F");
  expect(adminManifest.icons.map((i) => i.src)).toContain(
    "/admin-apple-touch-icon.png",
  );
  expect(adminManifest.icons.map((i) => i.src)).toContain(
    "/admin-icon-512.png",
  );

  const adminHostManifestRes = await request.get("/manifest.webmanifest", {
    headers: { "x-forwarded-host": "admin.sushinaa.qa" },
  });
  expect(adminHostManifestRes.status()).toBe(200);
  const adminHostManifest = (await adminHostManifestRes.json()) as {
    name: string;
    start_url: string;
    icons: { src: string }[];
  };
  expect(adminHostManifest.name).toBe("Sushinaa Admin");
  expect(adminHostManifest.start_url).toBe("/");
  expect(adminHostManifest.icons.map((i) => i.src)).toContain(
    "/admin-icon-512.png",
  );
});
