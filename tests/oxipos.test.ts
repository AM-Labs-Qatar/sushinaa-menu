import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { menuSchema } from "../src/cms/schema";
import { checkoutSchema } from "../src/ordering/checkout/validation";
import { quoteOrder } from "../src/ordering/checkout/quote";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import {
  ORDER_SURFACE_PICKUP,
  ORDER_SURFACE_RESTAURANT,
} from "../src/ordering/surface";
import { toOxiposOrder } from "../src/ordering/vendors/oxipos/map-order";

const sampleLines = [
  {
    dishId: "d1",
    name: "California Roll",
    nameAr: "كاليفورنيا",
    kind: { type: "simple" as const, priceQar: 25 },
    freeDips: undefined,
    extras: undefined,
    categoryId: "c",
    categoryName: "Rolls",
    categoryNameAr: "",
    categoryOrder: 0,
    selection: { size: "8" },
    quantity: 2,
    note: "No mayo",
    unitMinor: 2500,
    totalMinor: 5000,
    posSku: "SKU-CALI",
  },
];

test("toOxiposOrder maps At restaurant and SKU with exact field names", () => {
  const order = toOxiposOrder({
    posExportId: 42,
    branchName: "Down Town",
    customerName: "Ali",
    customerPhone: "97455551234",
    instructions: "window seat",
    lines: sampleLines,
  });
  assert.equal(order.id, 42);
  assert.equal(order.customer_name, "Ali");
  assert.equal(order.customer_phone, "+97455551234");
  assert.equal(order.address_text, "At restaurant · Down Town · window seat");
  assert.doesNotMatch(order.address_text!, /Car collection|Plate|Camry/);
  assert.equal(order.items.length, 1);
  assert.deepEqual(order.items[0], {
    item_name: "California Roll",
    quantity: 2,
    price_sold: 25,
    product_id: "SKU-CALI",
    options_display: "size: 8",
    notes: "No mayo",
  });
  assert.equal(JSON.parse(JSON.stringify(order)) instanceof Array, false);
});

let dir: string;
const menu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const dish = menu.dishes.find(
  (d) =>
    d.channels.pickup.visible &&
    d.channels.pickup.available &&
    d.kind.type === "simple",
)!;
dish.posSku = "SKU-TEST-01";

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-oxipos-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.CMS_ENV_GUARD = "report";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  process.env.OXIPOS_API_KEY = "test-pos-key";
  process.env.OXIPOS_SHOP_IDS = JSON.stringify({ "down-town": "101" });
  delete process.env.STOREFRONT_MODE;
  const { seedMenu } = await import("../src/cms/repository");
  await seedMenu(menu);
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.OXIPOS_API_KEY;
  delete process.env.OXIPOS_SHOP_IDS;
  delete process.env.STOREFRONT_MODE;
});

async function placeOrder(
  paymentMethod: "pay_at_pickup" | "mock",
  surface: typeof ORDER_SURFACE_PICKUP | typeof ORDER_SURFACE_RESTAURANT,
  name: string,
  plate: string,
  session = randomBytes(32).toString("hex"),
) {
  const { persistPendingOrder } = await import(
    "../src/ordering/checkout/repository"
  );
  const selection = defaultSelection(dish);
  const input = checkoutSchema.parse({
    branchId: "down-town",
    paymentMethod,
    customer: {
      name,
      phone: "97455551234",
      brand: "toyota",
      plate,
      colour: "",
      car: "",
      instructions: "",
    },
    lines: [
      {
        dishId: dish.id,
        selection,
        quantity: 1,
        note: "",
        expectedUnitMinor: Math.round(unitPrice(dish, selection) * 100),
      },
    ],
  });
  const snapshot = await quoteOrder(input, menu, new Date("2026-10-22T15:00:00+03:00"));
  return persistPendingOrder(
    session,
    `pos-${randomUUID()}`.slice(0, 80),
    `hash-${plate}`,
    snapshot,
    1,
    paymentMethod,
    surface,
  );
}

test("POS pull refuses the pickup storefront even with a valid key", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  process.env.STOREFRONT_MODE = "pickup";
  const denied = await listRoute.GET(
    new Request("http://localhost/api/pos/orders?shop_id=101", {
      headers: { "X-POS-API-Key": "test-pos-key" },
    }),
  );
  assert.equal(denied.status, 503);
  assert.deepEqual(await denied.json(), { code: "POS_UNAVAILABLE_ON_PICKUP" });
  delete process.env.STOREFRONT_MODE;
});

test("pickup-surface orders never appear in the POS pending list", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  await placeOrder("pay_at_pickup", ORDER_SURFACE_PICKUP, "Pickup Guest", "Q999");
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", {
      headers: { "X-POS-API-Key": "test-pos-key" },
    }),
  );
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.ok(Array.isArray(body));
  assert.equal(
    body.filter((o: { customer_name: string }) => o.customer_name === "Pickup Guest")
      .length,
    0,
  );
});

test("GET pending list is a root array; accept removes the restaurant order", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  const acceptRoute = await import(
    "../src/app/api/pos/orders/[id]/accepted/route"
  );

  await placeOrder("pay_at_pickup", ORDER_SURFACE_RESTAURANT, "POS Guest", "Q888");

  const unauthorized = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101"),
  );
  assert.equal(unauthorized.status, 401);

  const headers = { "X-POS-API-Key": "test-pos-key" };
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", {
      headers,
    }),
  );
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.ok(Array.isArray(body));
  const mine = body.filter(
    (o: { customer_name: string }) => o.customer_name === "POS Guest",
  );
  assert.equal(mine.length, 1);
  assert.equal(typeof mine[0].id, "number");
  assert.equal(mine[0].items[0].product_id, "SKU-TEST-01");

  const emptyShop = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=999", {
      headers,
    }),
  );
  assert.deepEqual(await emptyShop.json(), []);

  const posId = mine[0].id as number;
  assert.match(mine[0].address_text ?? "", /^At restaurant/);
  assert.doesNotMatch(mine[0].address_text ?? "", /Car collection/);

  const accepted = await acceptRoute.POST(
    new Request(
      `http://menu.localhost/api/pos/orders/${posId}/accepted/?shop_id=101`,
      { method: "POST", headers, body: "{}" },
    ),
    { params: Promise.resolve({ id: String(posId) }) },
  );
  assert.equal(accepted.status, 200);

  const again = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", {
      headers,
    }),
  );
  const againBody = await again.json();
  assert.equal(
    againBody.filter((o: { customer_name: string }) => o.customer_name === "POS Guest")
      .length,
    0,
  );

  const idempotent = await acceptRoute.POST(
    new Request(
      `http://menu.localhost/api/pos/orders/${posId}/accepted/?shop_id=101`,
      { method: "POST", headers, body: "{}" },
    ),
    { params: Promise.resolve({ id: String(posId) }) },
  );
  assert.equal(idempotent.status, 200);
});

test("POST accepted with and without trailing slash returns the same result", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  const acceptRoute = await import(
    "../src/app/api/pos/orders/[id]/accepted/route"
  );
  const { rewritePosTrailingSlash } = await import("../src/proxy");

  await placeOrder("pay_at_pickup", ORDER_SURFACE_RESTAURANT, "Slash Guest", "Q777");
  const headers = { "X-POS-API-Key": "test-pos-key" };
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  const mine = (await listed.json()).filter(
    (o: { customer_name: string }) => o.customer_name === "Slash Guest",
  );
  assert.equal(mine.length, 1);
  const posId = mine[0].id as number;

  const withSlash = `/api/pos/orders/${posId}/accepted/`;
  const withoutSlash = `/api/pos/orders/${posId}/accepted`;
  assert.equal(rewritePosTrailingSlash(withSlash), withoutSlash);
  assert.equal(rewritePosTrailingSlash(withoutSlash), null);

  const first = await acceptRoute.POST(
    new Request(`http://menu.localhost${withSlash}?shop_id=101`, {
      method: "POST",
      headers,
      body: "{}",
    }),
    { params: Promise.resolve({ id: String(posId) }) },
  );
  const second = await acceptRoute.POST(
    new Request(`http://menu.localhost${withoutSlash}?shop_id=101`, {
      method: "POST",
      headers,
      body: "{}",
    }),
    { params: Promise.resolve({ id: String(posId) }) },
  );
  const firstBody = await first.text();
  const secondBody = await second.text();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(firstBody, secondBody);
});

test("unpaid restaurant orders still pull for POS (payment is out of band)", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  await placeOrder("mock", ORDER_SURFACE_RESTAURANT, "Unpaid Guest", "Q111");
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", {
      headers: { "X-POS-API-Key": "test-pos-key" },
    }),
  );
  const body = await listed.json();
  assert.ok(Array.isArray(body));
  assert.ok(
    body.some((o: { customer_name: string }) => o.customer_name === "Unpaid Guest"),
  );
});

test("POS accept rejects malformed ids and the wrong shop", async () => {
  const acceptRoute = await import(
    "../src/app/api/pos/orders/[id]/accepted/route"
  );
  const listRoute = await import("../src/app/api/pos/orders/route");
  const { db } = await import("../src/cms/db");
  const headers = { "X-POS-API-Key": "test-pos-key" };
  const placed = await placeOrder(
    "pay_at_pickup",
    ORDER_SURFACE_RESTAURANT,
    "Scope Guest",
    "Q222",
  );
  await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  await db.execute({
    sql: "UPDATE orders SET pos_export_id=? WHERE id=?",
    args: [1000, placed.id],
  });

  for (const id of ["1e3", "0x10", " 1", "0", ""]) {
    const res = await acceptRoute.POST(
      new Request(`http://menu.localhost/api/pos/orders/${encodeURIComponent(id)}/accepted?shop_id=101`, {
        method: "POST",
        headers,
        body: "{}",
      }),
      { params: Promise.resolve({ id }) },
    );
    assert.equal(res.status, 404, id);
  }

  const still = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  const mine = (await still.json()).filter(
    (o: { customer_name: string }) => o.customer_name === "Scope Guest",
  );
  assert.equal(mine.length, 1);
  assert.equal(mine[0].id, 1000);

  const missingShop = await acceptRoute.POST(
    new Request(`http://menu.localhost/api/pos/orders/1000/accepted`, {
      method: "POST",
      headers,
      body: "{}",
    }),
    { params: Promise.resolve({ id: "1000" }) },
  );
  assert.equal(missingShop.status, 404);

  const unknownShop = await acceptRoute.POST(
    new Request(`http://menu.localhost/api/pos/orders/1000/accepted?shop_id=999`, {
      method: "POST",
      headers,
      body: "{}",
    }),
    { params: Promise.resolve({ id: "1000" }) },
  );
  assert.equal(unknownShop.status, 404);

  process.env.OXIPOS_SHOP_IDS = JSON.stringify({ "down-town": "101", "west-bay": "202" });
  try {
    const otherBranch = await acceptRoute.POST(
      new Request(`http://menu.localhost/api/pos/orders/1000/accepted?shop_id=202`, {
        method: "POST",
        headers,
        body: "{}",
      }),
      { params: Promise.resolve({ id: "1000" }) },
    );
    assert.equal(otherBranch.status, 404);
  } finally {
    process.env.OXIPOS_SHOP_IDS = JSON.stringify({ "down-town": "101" });
  }

  const remains = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  assert.equal(
    (await remains.json()).filter(
      (o: { customer_name: string }) => o.customer_name === "Scope Guest",
    ).length,
    1,
  );
});

test("cancelled-after-export appears in the POS feed until accepted", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  const acceptRoute = await import(
    "../src/app/api/pos/orders/[id]/accepted/route"
  );
  const { db } = await import("../src/cms/db");
  const headers = { "X-POS-API-Key": "test-pos-key" };
  const session = randomBytes(32).toString("hex");

  // mock + shared session: a later checkout cancels the unpaid row via persistPendingOrder.
  const placed = await placeOrder(
    "mock",
    ORDER_SURFACE_RESTAURANT,
    "Cancel Guest",
    "Q333",
    session,
  );
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  const mine = (await listed.json()).filter(
    (o: { customer_name: string }) => o.customer_name === "Cancel Guest",
  );
  assert.equal(mine.length, 1);
  assert.equal(mine[0].cancelled, undefined);
  const posId = mine[0].id as number;

  const acked = await acceptRoute.POST(
    new Request(
      `http://menu.localhost/api/pos/orders/${posId}/accepted?shop_id=101`,
      { method: "POST", headers, body: "{}" },
    ),
    { params: Promise.resolve({ id: String(posId) }) },
  );
  assert.equal(acked.status, 200);

  // Real cancel path (not a raw UPDATE): same-session re-checkout cancels the stale unpaid order.
  await placeOrder("mock", ORDER_SURFACE_RESTAURANT, "Cancel Guest 2", "Q334", session);

  assert.equal(
    String((await db.execute({ sql: "SELECT status FROM orders WHERE id=?", args: [placed.id] })).rows[0].status),
    "cancelled",
  );

  const again = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  const cancelled = (await again.json()).filter(
    (o: { customer_name: string; id: number }) => o.id === posId,
  );
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].cancelled, true);

  const outbox = await db.execute({
    sql: "SELECT id FROM order_outbox WHERE order_id=? AND event='order.cancelled'",
    args: [placed.id],
  });
  assert.equal(outbox.rows.length, 1);
  assert.equal(String(outbox.rows[0].id), placed.id);

  // Idempotent second cancel side-effect (another stale cancel would no-op).
  const { recordOxiposCancellation } = await import(
    "../src/ordering/vendors/oxipos/repository"
  );
  await recordOxiposCancellation(placed.id);
  assert.equal(
    Number((await db.execute({
      sql: "SELECT COUNT(*) AS n FROM order_outbox WHERE order_id=? AND event='order.cancelled'",
      args: [placed.id],
    })).rows[0].n),
    1,
  );

  const accepted = await acceptRoute.POST(
    new Request(
      `http://menu.localhost/api/pos/orders/${posId}/accepted?shop_id=101`,
      { method: "POST", headers, body: "{}" },
    ),
    { params: Promise.resolve({ id: String(posId) }) },
  );
  assert.equal(accepted.status, 200);

  const cleared = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  assert.equal(
    (await cleared.json()).filter((o: { id: number }) => o.id === posId).length,
    0,
  );
});

test("POS-outage queue drains each export once when polling resumes", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  const acceptRoute = await import(
    "../src/app/api/pos/orders/[id]/accepted/route"
  );
  const headers = { "X-POS-API-Key": "test-pos-key" };
  const names = ["Outage A", "Outage B", "Outage C"];
  for (const [i, name] of names.entries()) {
    await placeOrder("pay_at_pickup", ORDER_SURFACE_RESTAURANT, name, `Q44${i}`);
  }
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  const pending = (await listed.json()).filter((o: { customer_name: string }) =>
    names.includes(o.customer_name),
  );
  assert.equal(pending.length, 3);
  const ids = pending.map((o: { id: number }) => o.id);
  assert.equal(new Set(ids).size, 3);

  for (const id of ids) {
    const res = await acceptRoute.POST(
      new Request(
        `http://menu.localhost/api/pos/orders/${id}/accepted?shop_id=101`,
        { method: "POST", headers, body: "{}" },
      ),
      { params: Promise.resolve({ id: String(id) }) },
    );
    assert.equal(res.status, 200);
  }

  const after = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", { headers }),
  );
  assert.equal(
    (await after.json()).filter((o: { customer_name: string }) =>
      names.includes(o.customer_name),
    ).length,
    0,
  );
});

test("a cancel before export stays out of the POS feed", async () => {
  const listRoute = await import("../src/app/api/pos/orders/route");
  const { recordOxiposCancellation } = await import(
    "../src/ordering/vendors/oxipos/repository"
  );
  const { db } = await import("../src/cms/db");
  const placed = await placeOrder(
    "pay_at_pickup",
    ORDER_SURFACE_RESTAURANT,
    "Never Exported",
    "Q555",
  );
  await db.execute({
    sql: "UPDATE orders SET status='cancelled' WHERE id=?",
    args: [placed.id],
  });
  await recordOxiposCancellation(placed.id);
  await recordOxiposCancellation(placed.id);
  const listed = await listRoute.GET(
    new Request("http://menu.localhost/api/pos/orders?shop_id=101", {
      headers: { "X-POS-API-Key": "test-pos-key" },
    }),
  );
  assert.equal(
    (await listed.json()).filter(
      (o: { customer_name: string }) => o.customer_name === "Never Exported",
    ).length,
    0,
  );
  const outbox = await db.execute({
    sql: "SELECT id FROM order_outbox WHERE order_id=? AND event='order.cancelled'",
    args: [placed.id],
  });
  assert.equal(outbox.rows.length, 0);
});

test("POS accept is rate-limited per credential", async () => {
  const acceptRoute = await import(
    "../src/app/api/pos/orders/[id]/accepted/route"
  );
  const previous = process.env.OXIPOS_API_KEY;
  process.env.OXIPOS_API_KEY = "rate-limit-key";
  const headers = { "X-POS-API-Key": "rate-limit-key" };
  const post = (forwardedFor?: string) =>
    acceptRoute.POST(
      new Request("http://menu.localhost/api/pos/orders/999999999999/accepted?shop_id=101", {
        method: "POST",
        headers: forwardedFor
          ? { ...headers, "x-forwarded-for": forwardedFor }
          : headers,
        body: "{}",
      }),
      { params: Promise.resolve({ id: "999999999999" }) },
    );
  try {
    for (let i = 0; i < 120; i++) {
      const res = await post();
      assert.equal(res.status, 404, `call ${i}`);
    }
    const blocked = await post("203.0.113.9");
    assert.equal(blocked.status, 429);
    assert.deepEqual(await blocked.json(), { code: "RATE_LIMIT" });
  } finally {
    process.env.OXIPOS_API_KEY = previous;
  }
});
