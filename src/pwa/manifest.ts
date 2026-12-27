import type { Metadata, MetadataRoute } from "next";

export type PwaSurface = "menu" | "pickup" | "admin";

const ADMIN_HOST = "admin.sushinaa.qa";
const RED_BG = "#D52029";
const INK_BG = "#14110F";

export function isAdminHost(hostHeader: string | null | undefined): boolean {
  const host = (hostHeader ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .split(":")[0];
  return host === ADMIN_HOST || host.startsWith("admin.");
}

/**
 * Opaque Red (#D52029) icons for the Menu and Order storefronts.
 * Never sets media prefers-color-scheme so device dark/light mode keeps the red tile.
 */
export const MENU_PWA_ICONS: NonNullable<Metadata["icons"]> = {
  icon: [
    { url: "/favicon.svg", type: "image/svg+xml" },
    { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
    { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
  apple: [
    { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  ],
};

/**
 * Opaque Black (#14110F) icons for the Admin / CMS app.
 * Never sets media prefers-color-scheme so device dark/light mode keeps the black tile.
 */
export const ADMIN_PWA_ICONS: NonNullable<Metadata["icons"]> = {
  icon: [
    { url: "/admin-favicon.svg", type: "image/svg+xml" },
    { url: "/admin-favicon-32.png", sizes: "32x32", type: "image/png" },
    { url: "/admin-icon-192.png", sizes: "192x192", type: "image/png" },
    { url: "/admin-icon-512.png", sizes: "512x512", type: "image/png" },
  ],
  apple: [
    { url: "/admin-apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  ],
};

export function buildPwaManifest(input: {
  surface: PwaSurface;
  lang: "en" | "ar";
  brand: string;
  startUrl: string;
  scope: string;
}): MetadataRoute.Manifest {
  const ar = input.lang === "ar";

  if (input.surface === "admin") {
    const adminName = ar ? "إدارة سوشينا" : "Sushinaa Admin";
    return {
      id:
        input.startUrl === "/admin"
          ? "/admin?surface=admin"
          : "/?surface=admin",
      name: adminName,
      short_name: adminName,
      description: ar
        ? "لوحة تحكم ومطبخ سوشينا."
        : "Sushinaa staff POS, kitchen, and CMS.",
      start_url: input.startUrl,
      scope: input.scope,
      display: "standalone",
      orientation: "any",
      background_color: INK_BG,
      theme_color: INK_BG,
      lang: ar ? "ar-QA" : "en-QA",
      dir: "ltr",
      categories: ["business", "food"],
      icons: [
        {
          src: "/admin-icon-192.png",
          sizes: "192x192",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "/admin-icon-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "/admin-icon-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
        {
          src: "/admin-apple-touch-icon.png",
          sizes: "180x180",
          type: "image/png",
          purpose: "any",
        },
      ],
    };
  }

  const pickup = input.surface === "pickup";
  const name = pickup
    ? ar
      ? "طلب سوشينا"
      : "Sushinaa pickup"
    : ar
      ? "قائمة سوشينا"
      : "Sushinaa menu";
  const description = pickup
    ? ar
      ? "اطلب للاستلام من سوشينا في قطر."
      : "Order Sushinaa for car-collection pickup in Qatar."
    : ar
      ? "قائمة سوشينا في قطر."
      : "Let the good times roll. QR menu for Sushinaa in Qatar.";

  return {
    id: pickup ? "/?storefront=pickup" : "/?storefront=menu",
    name,
    short_name: input.brand,
    description,
    start_url: input.startUrl,
    scope: input.scope,
    display: "standalone",
    orientation: "portrait-primary",
    background_color: RED_BG,
    theme_color: INK_BG,
    lang: ar ? "ar-QA" : "en-QA",
    dir: ar ? "rtl" : "ltr",
    categories: ["food", "lifestyle"],
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
