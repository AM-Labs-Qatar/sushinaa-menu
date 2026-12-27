import { test } from "node:test";
import assert from "node:assert/strict";
import {
  kitchenFulfilmentLabel,
  ORDER_SURFACE_PICKUP,
  ORDER_SURFACE_STAFF,
} from "../src/ordering/surface";
import { CMS_KITCHEN } from "../src/ordering/visibility";

test("staff and pickup surfaces are CMS kitchen only", () => {
  assert.equal(kitchenFulfilmentLabel(ORDER_SURFACE_STAFF), "STAFF POS");
  assert.equal(kitchenFulfilmentLabel(ORDER_SURFACE_PICKUP), "CAR PICKUP");
  assert.match(CMS_KITCHEN, /order_surface = 'staff'/);
});

test("CMS board shows paid or pay-at-pickup pickup tickets and all staff tickets, nothing else", async () => {
  const { createClient } = await import("@libsql/client");
  const client = createClient({ url: ":memory:" });
  await client.execute(
    "CREATE TABLE orders (id TEXT, order_surface TEXT, payment_method TEXT, paid_at TEXT)",
  );
  const rows: [string, string | null, string, string | null][] = [
    ["legacy-null-paid", null, "sadad", "2026-01-01"],
    ["legacy-null-unpaid", null, "sadad", null],
    ["pickup-at-pickup", "pickup", "pay_at_pickup", null],
    ["pickup-unpaid", "pickup", "sadad", null],
    ["staff-counter", "staff", "counter", null],
    ["old-restaurant", "restaurant", "pay_at_pickup", "2026-01-01"],
  ];
  for (const args of rows)
    await client.execute({ sql: "INSERT INTO orders VALUES (?,?,?,?)", args });
  const shown = (
    await client.execute(
      `SELECT id FROM orders WHERE ${CMS_KITCHEN} ORDER BY id`,
    )
  ).rows.map((row) => String(row.id));
  assert.deepEqual(shown, [
    "legacy-null-paid",
    "pickup-at-pickup",
    "staff-counter",
  ]);
  client.close();
});
