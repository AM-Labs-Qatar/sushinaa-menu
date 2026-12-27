/**
 * Generates opaque RGB PWA home-screen icons and favicons for Menu/Order (Red)
 * and Admin (Black). Opaque RGB (no alpha channel) keeps the background and
 * sticker artwork identical across device dark/light modes and adaptive masks.
 *
 * Run: npx tsx scripts/generate-pwa-icons.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const MENU_BG = "#D52029";
const ADMIN_BG = "#14110F";

type PngSpec = {
  path: string;
  size: number;
  logoRatio: number;
  background: string;
  sourceSvg: Buffer;
};

async function renderOpaquePng(spec: PngSpec): Promise<void> {
  const inner = Math.round(spec.size * spec.logoRatio);
  const foreground = await sharp(spec.sourceSvg, { density: 320 })
    .resize(inner, inner, { fit: "inside" })
    .png()
    .toBuffer();

  await sharp({
    create: {
      width: spec.size,
      height: spec.size,
      channels: 4,
      background: spec.background,
    },
  })
    .composite([{ input: foreground, gravity: "center" }])
    .flatten({ background: spec.background })
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toFile(spec.path);
}

async function main() {
  const logoSvg = readFileSync("public/brand/logo.svg");
  const menuFaviconText = readFileSync("public/favicon.svg", "utf8");
  const adminFaviconText = menuFaviconText.replace(
    /<path fill="#d52029" d="M65\.17-106\.41/,
    '<path fill="#14110f" d="M65.17-106.41',
  );
  if (adminFaviconText === menuFaviconText) {
    throw new Error(
      "Could not replace outer background path in public/favicon.svg",
    );
  }
  writeFileSync("public/admin-favicon.svg", adminFaviconText);

  const specs: PngSpec[] = [
    // Menu / Order (Solid Red #D52029)
    {
      path: "public/icon-512.png",
      size: 512,
      logoRatio: 0.7,
      background: MENU_BG,
      sourceSvg: logoSvg,
    },
    {
      path: "public/icon-192.png",
      size: 192,
      logoRatio: 0.7,
      background: MENU_BG,
      sourceSvg: logoSvg,
    },
    {
      path: "public/apple-touch-icon.png",
      size: 180,
      logoRatio: 0.74,
      background: MENU_BG,
      sourceSvg: logoSvg,
    },
    {
      path: "public/favicon-32.png",
      size: 32,
      logoRatio: 1.0,
      background: MENU_BG,
      sourceSvg: Buffer.from(menuFaviconText),
    },
    // Admin (Solid Black #14110F)
    {
      path: "public/admin-icon-512.png",
      size: 512,
      logoRatio: 0.7,
      background: ADMIN_BG,
      sourceSvg: logoSvg,
    },
    {
      path: "public/admin-icon-192.png",
      size: 192,
      logoRatio: 0.7,
      background: ADMIN_BG,
      sourceSvg: logoSvg,
    },
    {
      path: "public/admin-apple-touch-icon.png",
      size: 180,
      logoRatio: 0.74,
      background: ADMIN_BG,
      sourceSvg: logoSvg,
    },
    {
      path: "public/admin-favicon-32.png",
      size: 32,
      logoRatio: 1.0,
      background: ADMIN_BG,
      sourceSvg: Buffer.from(adminFaviconText),
    },
  ];

  await Promise.all(specs.map(renderOpaquePng));
  console.log(
    `Generated ${specs.length} opaque RGB PNGs and public/admin-favicon.svg`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
