import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import sharp from "sharp";

const base = process.argv[2] || "http://localhost:3015";
const outDir = process.argv[3] || "/opt/cursor/artifacts";

const shots = [
  ["/loyalty-preview/otp", "01-menu-otp-3x.png"],
  ["/loyalty-preview/checkout-returning", "02-checkout-returning-3x.png"],
  ["/loyalty-preview/checkout-loopy", "03-checkout-loopy-3x.png"],
  ["/loyalty-preview/app", "04-phase2-loyalty-app-3x.png"],
];

mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 3,
});

const failures = [];

for (const [path, file] of shots) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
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

  const report = await page.evaluate(() => {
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
    };
  });

  const dest = `${outDir}/${file}`;
  await page.screenshot({ path: dest, fullPage: false, type: "png" });
  const meta = await sharp(dest).metadata();
  if (meta.width !== 1179 || meta.height !== 2556) {
    failures.push(`${file} is ${meta.width}x${meta.height}, expected 1179x2556`);
  }
  if (report.broken.length) failures.push(`${file} broken images: ${report.broken.join(", ")}`);
  if (report.middot) failures.push(`${file} contains a middot`);
  if (report.uppercaseCss) failures.push(`${file} has text-transform uppercase`);
  console.log(`${file} ${meta.width}x${meta.height} images_ok=${report.broken.length === 0}`);
}

await browser.close();

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log("loyalty preview screenshots ok");
