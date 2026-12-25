import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import sharp from "sharp";

const base = process.argv[2] || "http://localhost:3015";
const outDir = process.argv[3] || "/opt/cursor/artifacts";

const mobileShots = [
  ["/loyalty-preview/otp", "01-menu-otp-3x.png"],
  ["/loyalty-preview/checkout-returning", "02-checkout-returning-3x.png"],
  ["/loyalty-preview/checkout-loopy", "03-checkout-loopy-3x.png"],
  ["/loyalty-preview/app", "04-phase2-loyalty-app-3x.png"],
];

const landscapeShot = ["/loyalty-preview/staff-punch-loopy", "05-staff-punch-loopy-2x.png"];

mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const failures = [];

async function waitForPaint(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const images = [...document.images];
    await Promise.all(
      images.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              img.addEventListener("load", resolve, { once: true });
              img.addEventListener("error", resolve, { once: true });
            }),
      ),
    );
  });
  await page.waitForTimeout(400);
}

async function inspect(page) {
  return page.evaluate(() => {
    const broken = [...document.images]
      .filter((img) => {
        const src = img.currentSrc || img.src;
        if (src.endsWith(".svg") || src.includes(".svg?")) return !img.complete;
        return img.naturalWidth === 0;
      })
      .map((img) => img.currentSrc || img.src);
    const text = document.body.innerText;
    return {
      broken,
      middot: text.includes("·"),
      uppercaseCss: [...document.querySelectorAll("*")].some((el) => {
        const value = getComputedStyle(el).textTransform;
        return value === "uppercase";
      }),
      text,
    };
  });
}

async function capture(page, path, file, width, height) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await waitForPaint(page);
  const report = await inspect(page);
  const dest = `${outDir}/${file}`;
  await page.screenshot({ path: dest, fullPage: false, type: "png" });
  const meta = await sharp(dest).metadata();
  if (meta.width !== width || meta.height !== height) {
    failures.push(`${file} is ${meta.width}x${meta.height}, expected ${width}x${height}`);
  }
  if (report.broken.length) failures.push(`${file} broken images: ${report.broken.join(", ")}`);
  if (report.middot) failures.push(`${file} contains a middot`);
  if (report.uppercaseCss) failures.push(`${file} has text-transform uppercase`);
  console.log(`${file} ${meta.width}x${meta.height} images_ok=${report.broken.length === 0}`);
  return report;
}

const mobile = await browser.newPage({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 3,
});

for (const [path, file] of mobileShots) {
  await capture(mobile, path, file, 1179, 2556);
}

await mobile.close();

const landscape = await browser.newPage({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
});

const staffReport = await capture(landscape, landscapeShot[0], landscapeShot[1], 2560, 1600);
const clipped = await landscape.evaluate(() => {
  const names = [".staff-punch-place", ".staff-punch-total", ".staff-punch-plate", ".loyalty-staff-stamps", ".loyalty-staff-guest"];
  return names.flatMap((sel) => {
    const el = document.querySelector(sel);
    if (!el) return [`missing ${sel}`];
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight + 0.5 || r.top < 0 || r.right > window.innerWidth + 0.5) {
      return [`${sel} clipped at ${Math.round(r.top)}-${Math.round(r.bottom)}`];
    }
    return [];
  });
});
if (clipped.length) failures.push(...clipped.map((item) => `${landscapeShot[1]} ${item}`));
const required = [
  "Sara",
  "+974 5512 8840",
  "8 of 10 stamps",
  "Free maki roll unlocked",
  "Cheese roll is ready to redeem",
  "Applied",
  "Reward applied",
  "59 QAR",
  "The Philadelphia roll",
  "Sushinaa burger",
];
for (const phrase of required) {
  if (!staffReport.text.includes(phrase)) {
    failures.push(`${landscapeShot[1]} missing ${phrase}`);
  }
}

await landscape.close();
await browser.close();

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log("loyalty preview screenshots ok");
