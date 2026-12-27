import { test, expect } from "@playwright/test";
import "./reset-rate";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

async function placeMockOrder(
  page: import("@playwright/test").Page,
  baseURL: string | undefined,
  lang: "en" | "ar",
) {
  await page
    .context()
    .addCookies([{ name: "sushina-lang", value: lang, url: baseURL! }]);
  await page.goto("/down-town");
  await page.locator("#dish-sushinaa-burger .slide-hit").click();
  await page.locator(".detail-add").click();
  await page.locator(".ticket-close").click();
  await page.locator(".sticky-cta").click();
  await page
    .getByRole("button", {
      name: lang === "ar" ? "اطلب للاستلام" : "Order for pickup",
    })
    .click();
  await page.locator("#collection-name").fill("Return guest");
  await page.locator("#collection-phone").fill("55551234");
  await page.locator("#collection-plate").fill("123456");
  await page.locator("#collection-brand").click();
  await page.locator("#car-brand-dialog input").fill("Toyota");
  await page.locator('[data-brand-id="toyota"]').click();
  await page.locator(".checkout-step-action button").click();
  await page.locator(".checkout-step-action button").click();
  const paid = page.waitForResponse(
    (r) => r.url().includes("/mock-pay") && r.request().method() === "POST",
  );
  await page.locator(".sadad-pay").click();
  const id = (await (await paid).json()).id;
  const confirmed = page.locator(`[data-order-id="${id}"]`);
  await expect(confirmed).toContainText("Return guest");
  const numberText = await confirmed.locator(".order-number").innerText();
  const number = numberText.replace(/\D/g, "");
  return { id, number };
}

for (const lang of ["en", "ar"] as const)
  test(`sadad return loads the receipt and drops ?paid= from the url (${lang})`, async ({
    page,
    baseURL,
  }) => {
    const { id } = await placeMockOrder(page, baseURL, lang);
    await page.goto(`/down-town/order?paid=${id}`);
    await expect(page.locator(`[data-order-id="${id}"]`)).toContainText(
      "Return guest",
    );
    await expect(page).toHaveURL(/\/down-town\/order$/);
  });

test("failed return fetch shows a retry screen, retry loads the receipt", async ({
  page,
  baseURL,
}) => {
  const { id, number } = await placeMockOrder(page, baseURL, "en");
  await page.route(`**/api/orders/${id}`, (route) => route.abort());
  await page.goto(`/down-town/order?paid=${id}`);
  const notice = page.locator(".checkout-notice");
  await expect(notice).toContainText("We could not load your order");
  await expect(notice.locator(".order-number")).toContainText(number);
  await expect(page).toHaveURL(/paid=SU-/);
  await page.unroute(`**/api/orders/${id}`);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(`[data-order-id="${id}"]`)).toContainText(
    "Return guest",
  );
  await expect(page).toHaveURL(/\/down-town\/order$/);
});

test("unparsable return body shows a retry screen, retry loads the receipt", async ({
  page,
  baseURL,
}) => {
  const { id, number } = await placeMockOrder(page, baseURL, "en");
  await page.route(`**/api/orders/${id}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<html>not json</html>",
    }),
  );
  await page.goto(`/down-town/order?paid=${id}`);
  const notice = page.locator(".checkout-notice");
  await expect(notice).toContainText("We could not load your order");
  await expect(notice.locator(".order-number")).toContainText(number);
  await expect(page).toHaveURL(/paid=SU-/);
  await page.unroute(`**/api/orders/${id}`);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(`[data-order-id="${id}"]`)).toContainText(
    "Return guest",
  );
  await expect(page).toHaveURL(/\/down-town\/order$/);
});

test("return with an unknown id keeps ?paid= and offers the menu", async ({
  page,
}) => {
  await page.goto(
    "/down-town/order?paid=SU-00000000-0000-0000-0000-000000000000",
  );
  const notice = page.locator(".checkout-notice");
  await expect(notice).toContainText("We could not find your order");
  await expect(notice.locator(".order-number")).toHaveCount(0);
  await expect(page).toHaveURL(/paid=SU-/);
  await page.getByRole("button", { name: "Back to menu" }).click();
  await expect(page.locator(".feed")).toBeVisible();
});

test("late payment return shows received notice and never the failed-payment notice", async ({
  page,
}) => {
  await page.addInitScript(() => {
    try {
      for (const store of [localStorage, sessionStorage]) {
        const keys = [];
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (k) keys.push(k);
        }
        for (const k of keys) store.removeItem(k);
      }
    } catch {
      /* ignore */
    }
  });
  await page.goto("/down-town/order?pay=received");
  const notice = page.locator('[data-pay-received="1"]');
  await expect(notice).toContainText("Payment received");
  await expect(page.locator(".checkout-notice-fail")).toHaveCount(0);
  await expect(page).not.toHaveURL(/pay=failed/);
});
