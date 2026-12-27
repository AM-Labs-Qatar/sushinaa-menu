import { test, expect, type Page } from "@playwright/test";
import "./reset-rate";
import { admin, adminOrdersNav, openAdminNav } from "./admin";

type Heard =
  | { kind: "clip"; src: string; volume: number }
  | { kind: "synth"; volume: number }
  | { kind: "tone"; freq: number; type: string };

// Records what the tablet would play: unmuted <audio> plays, Web Audio master gains and tones.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as Window & { __heard?: unknown[] };
    w.__heard = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.muted)
        w.__heard!.push({
          kind: "clip",
          src: this.src.split("/").pop(),
          volume: this.volume,
        });
      return play.call(this).catch(() => undefined);
    };
    const connect = GainNode.prototype.connect as (
      this: GainNode,
      ...args: unknown[]
    ) => unknown;
    GainNode.prototype.connect = function (this: GainNode, ...args: unknown[]) {
      if (args[0] instanceof AudioDestinationNode)
        w.__heard!.push({
          kind: "synth",
          volume: Math.round(this.gain.value * 100) / 100,
        });
      return connect.apply(this, args);
    } as typeof GainNode.prototype.connect;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      w.__heard!.push({
        kind: "tone",
        freq: this.frequency.value,
        type: this.type,
      });
      return start.apply(this, args);
    };
  });
});

const heard = (page: Page) =>
  page.evaluate(() => (window as Window & { __heard?: Heard[] }).__heard ?? []);
const forget = (page: Page) =>
  page.evaluate(() => {
    (window as Window & { __heard?: unknown[] }).__heard = [];
  });
const settingsButton = (page: Page) =>
  page.getByRole("button", { name: "Sound settings", exact: true });
const panel = (page: Page) =>
  page.getByRole("dialog", { name: "Sounds on this tablet" });

async function openLiveOrders(page: Page, baseURL: string) {
  const response = await page.request.post("/api/admin/session", {
    headers: { Origin: baseURL },
    data: admin,
  });
  expect(response.status(), await response.text()).toBe(200);
  await page.goto("/admin");
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await expect(
    page.locator('[aria-controls="order-sound-settings"]'),
  ).toBeVisible();
}

test.use({ viewport: { width: 1024, height: 768 } });

test("the sound settings popover opens and closes with the button, Escape and an outside tap", async ({
  page,
  baseURL,
}) => {
  await openLiveOrders(page, baseURL!);
  const button = settingsButton(page);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toHaveAttribute("aria-controls", "order-sound-settings");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toHaveAttribute("id", "order-sound-settings");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await page.getByRole("combobox", { name: "Customer arrived" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(button).toBeFocused();

  await button.click();
  await expect(panel(page)).toBeVisible();
  await page.locator(".admin-heading").click({ position: { x: 4, y: 4 } });
  await expect(panel(page)).toHaveCount(0);

  await button.click();
  await expect(panel(page)).toBeVisible();
  await button.click();
  await expect(panel(page)).toHaveCount(0);
});

test("per-event sounds and volume drive the preview, persist across a reload, and work with mute", async ({
  page,
  baseURL,
}) => {
  await openLiveOrders(page, baseURL!);
  await settingsButton(page).click();
  const dialog = panel(page);
  for (const label of ["New order", "Customer arrived", "Order amended"]) {
    await expect(dialog.getByRole("combobox", { name: label })).toHaveValue(
      "voice",
    );
    await expect(
      dialog.getByRole("combobox", { name: label }).locator("option:checked"),
    ).toHaveText("Voice alerts");
  }
  await expect(
    dialog.getByText("Alerts are muted. Preview still plays."),
  ).toHaveCount(0);
  await expect(dialog.locator("output")).toHaveText("100%");
  await expect(dialog).toContainText(
    "This volume works within the tablet's media volume.",
  );

  // Default: each event's voice alert at full volume, played once.
  await forget(page);
  await dialog.getByRole("button", { name: "Preview new order sound" }).click();
  await expect
    .poll(() => heard(page))
    .toEqual([{ kind: "clip", src: "voice-new-order.mp3", volume: 1 }]);

  await dialog
    .getByRole("combobox", { name: "New order" })
    .selectOption({ label: "Double bell" });
  await dialog
    .getByRole("combobox", { name: "Customer arrived" })
    .selectOption({ label: "Kitchen ping" });
  await dialog.getByRole("slider", { name: "Volume" }).fill("40");
  await expect(dialog.locator("output")).toHaveText("40%");

  await forget(page);
  await dialog
    .getByRole("button", { name: "Preview customer arrived sound" })
    .click();
  await expect
    .poll(async () => (await heard(page)).filter((h) => h.kind === "synth"))
    .toEqual([{ kind: "synth", volume: 0.4 }]);
  const tones = (await heard(page)).filter((h) => h.kind === "tone");
  expect(tones.map((t) => t.freq)).toContain(2093);
  expect((await heard(page)).some((h) => h.kind === "clip")).toBe(false);

  await forget(page);
  await dialog
    .getByRole("button", { name: "Preview order amended sound" })
    .click();
  await expect
    .poll(() => heard(page))
    .toEqual([{ kind: "clip", src: "voice-order-amended.mp3", volume: 0.4 }]);

  expect(
    JSON.parse(
      await page.evaluate(
        () => localStorage.getItem("sushinaa-order-sound-settings") ?? "null",
      ),
    ),
  ).toEqual({
    volume: 40,
    sounds: { newOrder: "bell", arrived: "ping", amended: "voice" },
  });

  // Mute stays separate: Preview still plays, and says so.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Sound on", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Enable sound", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await settingsButton(page).click();
  await expect(
    dialog.getByText("Alerts are muted. Preview still plays."),
  ).toBeVisible();
  await forget(page);
  await dialog.getByRole("button", { name: "Preview new order sound" }).click();
  await expect
    .poll(async () => (await heard(page)).filter((h) => h.kind === "synth"))
    .toEqual([{ kind: "synth", volume: 0.4 }]);
  expect(
    (await heard(page)).filter((h) => h.kind === "tone").map((t) => t.freq),
  ).toContain(1318.5);
  await expect(
    page.getByRole("button", { name: "Enable sound", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");

  // A reload keeps this tablet's choices and the mute.
  await page.reload();
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await expect(
    page.getByRole("button", { name: "Enable sound", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await settingsButton(page).click();
  await expect(dialog.getByRole("combobox", { name: "New order" })).toHaveValue(
    "bell",
  );
  await expect(
    dialog.getByRole("combobox", { name: "Customer arrived" }),
  ).toHaveValue("ping");
  await expect(
    dialog.getByRole("combobox", { name: "Order amended" }),
  ).toHaveValue("voice");
  await expect(dialog.getByRole("slider", { name: "Volume" })).toHaveValue(
    "40",
  );
  await expect(
    dialog.getByText("Alerts are muted. Preview still plays."),
  ).toBeVisible();

  // Turning sound back on plays the chosen new-order sound (three rounds) at the chosen volume.
  await page.keyboard.press("Escape");
  await forget(page);
  await page.getByRole("button", { name: "Enable sound", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Sound on", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await heard(page)).filter((h) => h.kind === "synth"))
    .toEqual([{ kind: "synth", volume: 0.4 }]);
  expect(
    (await heard(page)).filter((h) => h.kind === "tone" && h.freq === 1318.5),
  ).toHaveLength(6);
});

test("a corrupt saved value falls back to the defaults", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addInitScript(() =>
    localStorage.setItem(
      "sushinaa-order-sound-settings",
      '{"volume":"loud","sounds":{"newOrder":"siren"}',
    ),
  );
  await openLiveOrders(page, baseURL!);
  await settingsButton(page).click();
  await expect(
    panel(page).getByRole("combobox", { name: "New order" }),
  ).toHaveValue("voice");
  await expect(panel(page).locator("output")).toHaveText("100%");
});

test("a tablet that saved the classic chime keeps it, and switching to voice alerts survives a reload", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem(
        "sushinaa-order-sound-settings",
        '{"volume":60,"sounds":{"newOrder":"original","arrived":"original","amended":"beeps"}}',
      );
    }
  });
  await openLiveOrders(page, baseURL!);
  await settingsButton(page).click();
  const dialog = panel(page);
  await expect(
    dialog
      .getByRole("combobox", { name: "New order" })
      .locator("option:checked"),
  ).toHaveText("Classic chime");
  await expect(
    dialog.getByRole("combobox", { name: "Order amended" }),
  ).toHaveValue("beeps");
  await forget(page);
  await dialog
    .getByRole("button", { name: "Preview customer arrived sound" })
    .click();
  await expect
    .poll(() => heard(page))
    .toEqual([{ kind: "clip", src: "arrived-chime.wav", volume: 0.6 }]);

  await dialog
    .getByRole("combobox", { name: "Customer arrived" })
    .selectOption({ label: "Voice alerts" });
  await forget(page);
  await dialog
    .getByRole("button", { name: "Preview customer arrived sound" })
    .click();
  await expect
    .poll(() => heard(page))
    .toEqual([
      { kind: "clip", src: "voice-customer-arrived.mp3", volume: 0.6 },
    ]);

  await page.reload();
  await openAdminNav(page);
  await adminOrdersNav(page).click();
  await settingsButton(page).click();
  await expect(dialog.getByRole("combobox", { name: "New order" })).toHaveValue(
    "original",
  );
  await expect(
    dialog.getByRole("combobox", { name: "Customer arrived" }),
  ).toHaveValue("voice");
  await expect(
    dialog.getByRole("combobox", { name: "Order amended" }),
  ).toHaveValue("beeps");
  await expect(dialog.getByRole("slider", { name: "Volume" })).toHaveValue(
    "60",
  );
});

test("the three voice MP3s are served as audio", async ({ request }) => {
  for (const path of [
    "/voice-new-order.mp3",
    "/voice-customer-arrived.mp3",
    "/voice-order-amended.mp3",
  ]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()["content-type"], path).toMatch(/^audio\/mpeg/);
    const body = await res.body();
    expect(body.length, path).toBeGreaterThan(10_000);
    expect(
      body.subarray(0, 3).toString("ascii") === "ID3" ||
        (body[0] === 0xff && (body[1] & 0xe0) === 0xe0),
      path,
    ).toBe(true);
  }
});

for (const viewport of [
  { width: 1024, height: 768 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
]) {
  test(`the sound settings popover stays on screen at ${viewport.width}×${viewport.height}`, async ({
    page,
    baseURL,
  }, info) => {
    await page.setViewportSize(viewport);
    await openLiveOrders(page, baseURL!);
    await settingsButton(page).click();
    const dialog = panel(page);
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("slider", { name: "Volume" })).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`sound-settings-${viewport.width}.png`),
    });
  });
}

test("Arabic Live orders shows the sound settings right-to-left and on screen", async ({
  page,
  context,
  baseURL,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([
    { name: "sushina-lang", value: "ar", url: baseURL! },
  ]);
  await openLiveOrders(page, baseURL!);
  await page.getByRole("button", { name: "إعدادات الصوت" }).click();
  const dialog = page.getByRole("dialog", { name: "أصوات هذا الجهاز" });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(
    dialog.getByRole("button", { name: "معاينة صوت طلب جديد" }),
  ).toBeVisible();
  await expect(dialog.locator("output")).toHaveText(/100|١٠٠/);
  await page.screenshot({ path: info.outputPath("sound-settings-ar-390.png") });
});
