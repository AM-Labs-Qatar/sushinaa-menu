import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { prepareTestDb } from "./helpers/test-db";
import { menuSchema } from "../src/cms/schema";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { staffCreateBody } from "../src/ordering/staff-create/input";
import { applyOrderDiscount } from "../src/ordering/coupons/discount";

let db: (typeof import("../src/cms/db"))["db"];
let coupons: typeof import("../src/ordering/coupons/repository");
let staff: typeof import("../src/ordering/staff-create");
let edits: typeof import("../src/ordering/order-edits");
let dir: string;

const baseMenu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const menu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) =>
    branch.slug === "down-town"
      ? {
          ...branch,
          orderingModes: withOrderingMode(
            branch.orderingModes ?? ["pickup"],
            "staff",
            true,
          ),
          hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
        }
      : branch,
  ),
};
const dish = menu.dishes.find(
  (item) =>
    item.channels.pickup.visible &&
    item.channels.pickup.available &&
    item.kind.type === "simple" &&
    unitPrice(item, defaultSelection(item)) > 1,
)!;
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);
const at = new Date("2026-10-23T15:00:00+03:00");
const ctx = { actor: "edit-staff", ip: null, userAgent: null };
const admin = { kind: "all" as const };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-coupon-edits-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  process.env.PAYMENT_PROVIDER = "mock";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  ({ db } = await import("../src/cms/db"));
  coupons = await import("../src/ordering/coupons/repository");
  staff = await import("../src/ordering/staff-create");
  edits = await import("../src/ordering/order-edits");
  const repository = await import("../src/ordering/checkout/repository");
  await repository.initOrders();
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(menu)],
  });
});
after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function punch(code: string, plate: string) {
  return staff.createStaffOrder(
    staffCreateBody.parse({
      branchId: "down-town",
      plate,
      couponCode: code,
      idempotencyKey: randomUUID().replace(/-/g, ""),
      lines: [
        {
          dishId: dish.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    }),
    menu,
    1,
    admin,
    ctx,
    "edit-staff",
    at,
  );
}

async function redemption(orderId: string) {
  return (
    await db.execute({
      sql: "SELECT discount_minor, order_total_minor, state FROM coupon_redemptions WHERE order_id=?",
      args: [orderId],
    })
  ).rows[0];
}

test("a percent coupon without a cap is recomputed after a quantity edit", async () => {
  await coupons.createCoupon(
    {
      code: "EDITPCT",
      kind: "percent",
      value: 10,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
    },
    at,
  );
  const order = await punch("EDITPCT", "Q20001");
  const first = applyOrderDiscount(unit, { kind: "percent", value: 10 });
  assert.equal(order.totalMinor, first.totalMinor);
  await edits.applyOrderEdit(
    admin,
    order.id,
    { kind: "qty", lineId: "L0", quantity: 2, reasonCode: "customer_request" },
    ctx,
    "admin",
    at,
  );
  const next = applyOrderDiscount(unit * 2, { kind: "percent", value: 10 });
  const stored = (
    await db.execute({
      sql: "SELECT total_minor, snapshot FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  assert.equal(Number(stored.total_minor), next.totalMinor);
  assert.equal(
    JSON.parse(String(stored.snapshot)).coupon.discountMinor,
    next.discountMinor,
  );
  const held = await redemption(order.id);
  assert.equal(Number(held.discount_minor), next.discountMinor);
  assert.equal(Number(held.order_total_minor), next.totalMinor);
});

test("a capped percent coupon stays at the cap after the order grows", async () => {
  const cap = Math.max(1, Math.floor(unit / 20));
  await coupons.createCoupon(
    {
      code: "EDITCAP",
      kind: "percent",
      value: 50,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
      maxDiscountMinor: cap,
    },
    at,
  );
  const order = await punch("EDITCAP", "Q20002");
  assert.equal(order.totalMinor, unit - cap);
  await edits.applyOrderEdit(
    admin,
    order.id,
    { kind: "qty", lineId: "L0", quantity: 3, reasonCode: "customer_request" },
    ctx,
    "admin",
    at,
  );
  const stored = (
    await db.execute({
      sql: "SELECT total_minor, snapshot FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  assert.equal(Number(stored.total_minor), unit * 3 - cap);
  assert.equal(JSON.parse(String(stored.snapshot)).coupon.discountMinor, cap);
  const held = await redemption(order.id);
  assert.equal(Number(held.discount_minor), cap);
  assert.equal(Number(held.order_total_minor), unit * 3 - cap);
});

test("a fixed amount coupon keeps its discount after an item is added", async () => {
  await coupons.createCoupon(
    {
      code: "EDITFIX",
      kind: "amount",
      value: 100,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
    },
    at,
  );
  const order = await punch("EDITFIX", "Q20003");
  assert.equal(order.totalMinor, unit - 100);
  await edits.applyOrderEdit(
    admin,
    order.id,
    {
      kind: "add_item",
      dishId: dish.id,
      selection,
      quantity: 1,
      reasonCode: "customer_request",
    },
    ctx,
    "admin",
    at,
  );
  const stored = (
    await db.execute({
      sql: "SELECT total_minor, snapshot FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  assert.equal(Number(stored.total_minor), unit * 2 - 100);
  assert.equal(JSON.parse(String(stored.snapshot)).coupon.discountMinor, 100);
  const held = await redemption(order.id);
  assert.equal(Number(held.discount_minor), 100);
  assert.equal(Number(held.order_total_minor), unit * 2 - 100);
});

test("editing a coupon order honors its locked checkout snapshot even if the live coupon changes", async () => {
  const originalCap = Math.max(1, Math.floor(unit / 20));
  const newCap = unit * 10;
  await coupons.createCoupon(
    {
      code: "EDITLOCK",
      kind: "percent",
      value: 50,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
      maxDiscountMinor: originalCap,
    },
    at,
  );
  const order = await punch("EDITLOCK", "Q20004");
  assert.equal(order.totalMinor, unit - originalCap);

  // Mutate the live coupon row to a much higher cap and percentage.
  await db.execute({
    sql: "UPDATE coupons SET value=90, max_discount_minor=? WHERE code=?",
    args: [newCap, "EDITLOCK"],
  });

  await edits.applyOrderEdit(
    admin,
    order.id,
    { kind: "qty", lineId: "L0", quantity: 2, reasonCode: "customer_request" },
    ctx,
    "admin",
    at,
  );
  const stored = (
    await db.execute({
      sql: "SELECT total_minor, snapshot FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  const snapCoupon = JSON.parse(String(stored.snapshot)).coupon;
  assert.equal(Number(stored.total_minor), unit * 2 - originalCap);
  assert.equal(snapCoupon.kind, "percent");
  assert.equal(snapCoupon.value, 50);
  assert.equal(snapCoupon.maxDiscountMinor, originalCap);
  assert.equal(snapCoupon.discountMinor, originalCap);
});

test("legacy coupon snapshot lacking kind/value falls back to coupons table and locks fields on edit", async () => {
  await coupons.createCoupon(
    {
      code: "EDITLEG",
      kind: "percent",
      value: 10,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
    },
    at,
  );
  const order = await punch("EDITLEG", "Q20005");
  const beforeRow = (
    await db.execute({
      sql: "SELECT snapshot FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  const snap = JSON.parse(String(beforeRow.snapshot));
  delete snap.coupon.kind;
  delete snap.coupon.value;
  await db.execute({
    sql: "UPDATE orders SET snapshot=? WHERE id=?",
    args: [JSON.stringify(snap), order.id],
  });

  await edits.applyOrderEdit(
    admin,
    order.id,
    { kind: "qty", lineId: "L0", quantity: 2, reasonCode: "customer_request" },
    ctx,
    "admin",
    at,
  );
  const afterRow = (
    await db.execute({
      sql: "SELECT total_minor, snapshot FROM orders WHERE id=?",
      args: [order.id],
    })
  ).rows[0];
  const next = applyOrderDiscount(unit * 2, { kind: "percent", value: 10 });
  const nextCoupon = JSON.parse(String(afterRow.snapshot)).coupon;
  assert.equal(Number(afterRow.total_minor), next.totalMinor);
  assert.equal(nextCoupon.kind, "percent");
  assert.equal(nextCoupon.value, 10);
  assert.equal(nextCoupon.discountMinor, next.discountMinor);
});

test("voiding the last line of a coupon order auto-cancels instead of throwing BELOW_ZERO", async () => {
  await coupons.createCoupon(
    {
      code: "EDITVOIDP",
      kind: "percent",
      value: 15,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
    },
    at,
  );
  const pctOrder = await punch("EDITVOIDP", "Q20006");
  const pctRes = await edits.applyOrderEdit(
    admin,
    pctOrder.id,
    { kind: "void", lineId: "L0", reasonCode: "customer_request" },
    ctx,
    "admin",
    at,
  );
  assert.equal(pctRes.totalMinor, 0);
  assert.equal(pctRes.cancelled, true);
  const pctRow = (
    await db.execute({
      sql: "SELECT status, total_minor FROM orders WHERE id=?",
      args: [pctOrder.id],
    })
  ).rows[0];
  assert.equal(String(pctRow.status), "cancelled");
  assert.equal(Number(pctRow.total_minor), 0);
  assert.equal(String((await redemption(pctOrder.id)).state), "released");

  await coupons.createCoupon(
    {
      code: "EDITVOIDF",
      kind: "amount",
      value: 100,
      expiresAt: "2027-06-01T00:00:00.000Z",
      usageMode: "multi",
    },
    at,
  );
  const fixOrder = await punch("EDITVOIDF", "Q20007");
  const fixRes = await edits.applyOrderEdit(
    admin,
    fixOrder.id,
    { kind: "void", lineId: "L0", reasonCode: "customer_request" },
    ctx,
    "admin",
    at,
  );
  assert.equal(fixRes.totalMinor, 0);
  assert.equal(fixRes.cancelled, true);
  const fixRow = (
    await db.execute({
      sql: "SELECT status, total_minor FROM orders WHERE id=?",
      args: [fixOrder.id],
    })
  ).rows[0];
  assert.equal(String(fixRow.status), "cancelled");
  assert.equal(Number(fixRow.total_minor), 0);
  assert.equal(String((await redemption(fixOrder.id)).state), "released");
});
